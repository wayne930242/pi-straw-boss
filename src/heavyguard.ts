import { basename } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Heavy, heavyOf, matched } from "./heavy.ts";
import { capExports, capLine, capsOf } from "./heavycaps.ts";
import { type HeavyConfig, heavyDirOf, heavyLog, type HeavyLog, type HeavyRequest, type Held, openTable, ordinal, readHeavyConfig, stateReadings, type Table, type Waiting } from "./heavyslots.ts";
import { readJobThreads } from "./host/jobenv.ts";
import { isTier } from "./priority.ts";
import { lockDirOf } from "./server/trainlock.ts";
import { serverCli } from "./server/version.ts";
import type { Kit } from "./state.ts";
import type { TurnProof } from "./todoledger.ts";

// The heavy-slot guard (docs/specs/2026-12-05-load-gate.md §4.1, §4.4), in every session sb loads in: at pi's `tool_call`, a heavy `bash` call waits for a slot inside the handler, which pi awaits before
// the tool runs (no process is added, Escape ends the wait), and holds it in this process until that call's `tool_result`, or its `tool_execution_end` when it never ran; a heavy `MonitorCreate`, which
// outlives its call, is rewritten to `cli.mjs heavy run`, which waits and holds the slot for the command's life. A train gate's command is the train guard's (registered before this one) and takes its
// own slot. The command sb lets run carries `SB_HEAVY_HELD`, so a heavy command inside it takes no second slot, and `SB_HEAVY_ID`, by which the server measures its processes (server/slotuse.ts). The boss's own turns and towers pass the line and still count.
// A `bash` call that waited in line also gets its runner's caps at the level its slot was taken at (heavycaps.ts; docs/specs/2026-12-09-load-allocation.md §1), and its result says what was set.

const STATUS = "sb-heavy", GATE = / train gate --spec /, WRAPPED = / heavy run --class /;
const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
/** The wrapper a heavy `MonitorCreate` runs instead of its command (server/heavycli.ts), in the one form pi-todo-ledger's CONTRACT.md ("sb's wrapper forms") reads as sb's: no `--matched`, which the run finds again from the command. */
export const heavyRunCommand = (node: string, cli: string, r: HeavyRequest, command: string) =>
	[quote(node), quote(cli), "heavy", "run", "--class", r.class, "--tier", r.tier, "--session", quote(r.session), "--name", quote(r.name), "--label", quote(r.label), ...(r.bypass ? ["--bypass", r.bypass] : []), "--", "sh", "-c", quote(command)].join(" ");
/** The warning of a ledger that loaded after sb: sb's handler would rewrite a check before the ledger's reads it, and no wrapped check would be witnessed. */
export const LEDGER_ORDER = "sb: pi-todo-ledger loaded after pi-straw-boss, so sb's heavy-slot wrapper rewrites a command before the ledger reads it, and the ledger witnesses no wrapped check. List pi-todo-ledger before pi-straw-boss in settings.json packages, then /reload.";

/** `45 s`, `3 min 12 s`, `1 h 4 min`. */
export const span = (ms: number) => { const s = Math.round(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return h ? `${h} h ${m} min` : m ? `${m} min ${s % 60} s` : `${s} s`; };
const names = (list: readonly string[]) => (!list.length ? "none" : list.length > 3 ? `${list.slice(0, 3).join(", ")} and ${list.length - 3} more` : list.join(", "));
/** The first line of a result that waited: `sb: waited 3 min 12 s for a heavy slot (red: 1 of 3 slots; ahead: train web #4).` */
export const waitedLine = (ms: number, a: Waiting) => `sb: waited ${span(ms)} for a heavy slot (${a.count.level}: ${a.count.inForce} of ${a.count.total} slots; ahead: ${names(a.ahead)}).`;

interface GuardPi { on: ExtensionAPI["on"]; getSessionName?(): string | undefined; events?: { on(event: string, handler: (data: unknown) => void): unknown } }
interface Ctx { cwd?: string; signal?: AbortSignal | undefined; ui?: { setStatus?(key: string, text: string | undefined): void }; sessionManager?: { getSessionId(): string } }
export interface HeavyGuardDeps {
	env: NodeJS.ProcessEnv; stateDir: string; bossTurn(): boolean; tower(): boolean;
	/** For tests: the table, the config, the clock, the poll's sleep, the wrapper's node and cli paths, the job threads (`capacity.jobThreads`) and the log. */
	table?: Table; config?(): HeavyConfig; now?(): number; sleep?(ms: number): Promise<void>; node?: string; cli?: string; threads?(): number; log?: HeavyLog;
	/** Says `LEDGER_ORDER` once, at the first command rewritten after pi-todo-ledger was heard loading after sb. */
	warn?(text: string): void;
}

export function heavyGuard(pi: GuardPi, d: HeavyGuardDeps): void {
	const now = d.now ?? Date.now, sleep = d.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms))), config = d.config ?? (() => readHeavyConfig(d.stateDir));
	let table = d.table;
	const tableOf = () => (table ??= openTable({ dir: heavyDirOf(lockDirOf(d.stateDir)), ...stateReadings(d.stateDir, now), now, log: heavyLog(d.stateDir, d.env) }));
	// A slot and how many open calls hold it: the calls of one batch share one (pi runs each call's preflight before any of them, so a second call could never wait for the first one's run).
	const refs = new Map<Held, number>(), log = d.log ?? heavyLog(d.stateDir, d.env), calls = new Map<string, { held: Held; line?: string; parent?: string }>();
	const status = (ctx: Ctx, text: string | undefined) => { try { ctx.ui?.setStatus?.(STATUS, text); } catch { /* no UI */ } };
	const drop = (held: Held) => { const n = (refs.get(held) ?? 1) - 1; if (n > 0) refs.set(held, n); else (refs.delete(held), held.release()); };
	const end = (id: string) => {
		const call = calls.get(id);
		if (call) (calls.delete(id), drop(call.held));
		for (const [other, c] of calls) if (c.parent === id) (calls.delete(other), drop(c.held)); // the calls a tool made end with it, whether or not they ran
		return call;
	};
	const endAll = () => { for (const id of [...calls.keys()]) end(id); }; // never held across a turn

	const requestOf = (ctx: Ctx, found: Heavy, command: string): HeavyRequest => {
		let session = d.env.PI_SUBAGENT_ID || "session";
		try { session = (!d.env.PI_SUBAGENT_ID && d.env.PI_INTERCOM_SESSION_ID) || ctx.sessionManager?.getSessionId() || session; } catch { /* a replaced session */ }
		const bypass = d.tower() ? "tower" : d.bossTurn() ? "boss" : undefined, name = d.env.PI_SUBAGENT_NAME || pi.getSessionName?.() || session.slice(0, 8);
		return { session, matched: matched(found), unit: d.env.PI_SUBAGENT_ID ?? session, name: name.slice(0, 80), label: `${basename(ctx.cwd ?? "")} ${found.program}`.trim().slice(0, 80), class: found.class, tier: isTier(d.env.SB_TIER) ? d.env.SB_TIER : "normal", head: command.replace(/\s+/g, " ").trim().slice(0, 80), ...(bypass ? { bypass } : {}) };
	};

	// pi runs `tool_call` handlers in load order and this one rewrites the call's own input in place: pi-todo-ledger's handler must come first to read the command the agent wrote. Its `todo:ready`,
	// sent as it loads, reaches this listener only when it loaded after sb (CONTRACT.md, "sb's wrapper forms").
	let ledgerAfter = false, warned = false;
	pi.events?.on("todo:ready", () => void (ledgerAfter = true));
	const rewritten = () => void (ledgerAfter && !warned && ((warned = true), d.warn?.(LEDGER_ORDER)));
	pi.on("tool_call", async (event, ctx: Ctx) => {
		if (event.toolName !== "bash" && event.toolName !== "MonitorCreate") return undefined;
		const input = event.input as Record<string, unknown>;
		if (typeof input?.command !== "string" || d.env.SB_HEAVY_HELD) return undefined;
		let found: Heavy | undefined, cfg: HeavyConfig;
		try { cfg = config(); found = cfg.slots > 0 ? heavyOf(input.command, cfg.rules) : undefined; } catch { return undefined; }
		if (!found) return undefined;
		const req = requestOf(ctx, found, input.command);
		if (event.toolName === "MonitorCreate") {
			if (input.herdrPaneId === undefined && !GATE.test(input.command) && !WRAPPED.test(input.command)) (input.command = heavyRunCommand(d.node ?? process.execPath, d.cli ?? serverCli(), req, input.command), rewritten());
			return undefined;
		}
		let held: Held | undefined = [...refs.keys()][0], line: string | undefined;
		if (held) refs.set(held, refs.get(held)! + 1);
		else {
			const seen: { first?: Waiting } = {};
			try {
				held = await tableOf().take({ ...req, tree: "marked", threads: () => d.threads?.() ?? readJobThreads(d.stateDir) }, { sleep, signal: ctx.signal, onWait: (a) => { seen.first ??= a; status(ctx, `waiting for a heavy slot · ${ordinal(a.place)} of ${a.waiting} · matched: ${req.matched}`); } });
			} catch {
				held = undefined; // a table that cannot be read or written gates nothing
			} finally {
				if (seen.first) status(ctx, undefined);
			}
			if (!held) return undefined; // Escape: pi reports the abort; or the slots were turned off meanwhile: it runs with none (review F003)
			refs.set(held, 1);
			if (seen.first) line = waitedLine(held.waitedMs, seen.first);
		}
		// The caps of the level the slot's take read (review RV-F002), so a call sharing it gets that level too; a boss-turn or tower call gets none (the spec's Q1).
		const level = held.level, caps = level && !req.bypass ? capsOf(input.command, { level, threads: held.threads ?? d.threads?.() ?? readJobThreads(d.stateDir), env: d.env, rules: cfg.rules }) : undefined;
		for (const [name, value] of caps?.kept ?? []) log("heavy-cap-kept", { id: held.id, var: name, value: value.slice(0, 40) });
		const capped = caps && capLine(caps), lines = [line, capped].filter(Boolean).join("\n");
		calls.set(event.toolCallId, { held, ...(lines ? { line: lines } : {}), ...(event.parentToolCallId ? { parent: event.parentToolCallId } : {}) });
		input.command = [`export SB_HEAVY_HELD=${held.k} SB_HEAVY_ID=${held.id}`, ...(capped ? [capExports(caps!)] : []), input.command].join("\n"); // the same object pi hands the tool: CONTRACT.md's bash form
		rewritten();
		return undefined;
	});
	pi.on("tool_result", (event) => {
		const call = end(event.toolCallId);
		if (!call?.line) return undefined;
		const content = [...event.content], i = content.findIndex((c) => c.type === "text"), first = content[i];
		if (first?.type === "text") content[i] = { ...first, text: `${call.line}\n${first.text}` };
		else content.unshift({ type: "text", text: call.line });
		return { content, ...(event.structuredContent !== undefined ? { structuredContent: event.structuredContent } : {}) }; // pi drops it when the content alone is replaced (review F004)
	});
	pi.on("tool_execution_end", (event) => void end(event.toolCallId));
	pi.on("agent_end", endAll);
	pi.on("session_shutdown", endAll);
}

/** A session's run mode (runmode.ts), as the guard reads it. */
export interface RunLike { active(): boolean; readonly kind?: string | undefined }
/** A tower run of this device's own (`local`, or the head's): it passes the line. An ally run, which another device's main asked for, waits in it like any session (review F008). */
export const towerRun = (run: RunLike | undefined) => Boolean(run?.active() && run.kind !== "ally");
/** The guard of a session: the boss's turn is L2's (`registerPriority`; in a child only a witnessed terminal submit), a tower is a tower session or a tower run (`towerRun`). `run` is created before this is
 * registered, so its `tool_call` refusals come first and a call it refuses never waits for a slot. */
export function registerHeavy(kit: Kit, proof?: TurnProof, run?: RunLike): void {
	heavyGuard(kit.pi, { env: kit.cfg.env, stateDir: kit.guiDir, bossTurn: () => proof?.(undefined) === "boss-turn", tower: () => Boolean(kit.s.isTower || towerRun(run)), warn: (text) => kit.tell(text, "warning") });
}
