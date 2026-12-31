import { basename } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Heavy, matched, runners } from "./heavy.ts";
import { checkFlights } from "./heavy/attempts.ts";
import { resumePlace, savePlace } from "./heavy/place.ts";
import { allPassed } from "./heavy/passed.ts";
import { idsOf, refusalText } from "./heavyhold.ts";
import { capExports, capLine, capsOf } from "./heavycaps.ts";
import { full, type HeavyConfig, heavyDirOf, heavyLog, type HeavyLog, type HeavyRequest, type Held, hearersOf, openTable, ordinal, readHeavyConfig, stateReadings, type Table, type Waiting } from "./heavyslots.ts";
import { readJobThreads } from "./host/jobenv.ts";
import { isTier } from "./priority.ts";
import { lockDirOf } from "./server/trainlock.ts";
import { cliCommand, serverCli } from "./server/version.ts";
import { projectOf } from "./lead.ts";
import type { Kit } from "./state.ts";
import type { TurnProof } from "./todoledger.ts";
import { snapshotScan } from "./todo.ts";
import { askClosed } from "./lineops.ts";
import { lineNames, lineOf } from "./lines.ts";
import { ownTodo, turnMark } from "./turnmark.ts";

// The heavy-slot guard (docs/specs/2026-12-05-load-gate.md §4.1, §4.4), in every session sb loads in: at pi's `tool_call`, a heavy `bash` call waits for a slot inside the handler, which pi awaits before
// the tool runs (no process is added). Escape ends the wait, and so do the user's words and, in a session that has MonitorCreate, two minutes for all calls of one message together: the call then ends without running and keeps its place (heavy/place.ts). It holds the slot in this process until that call's `tool_result`, or its `tool_execution_end` when it never ran; a heavy `MonitorCreate`, which
// outlives its call, is rewritten to `cli.mjs heavy run`, which waits and holds the slot for the command's life. A train gate's command is the train guard's (registered before this one) and takes its
// own slot. The command sb lets run carries `SB_HEAVY_HELD`, so a heavy command inside it takes no second slot, and `SB_HEAVY_ID`, by which the server measures its processes (server/slotuse.ts). The boss's own turns and towers pass the line and still count.
// A hold on heavy work (heavyhold.ts) refuses the `bash` call at once, since nobody can leave one waiting for hours; a `MonitorCreate` waits it out in its wrapper.
// A `bash` call that waited in line also gets its runner's caps at the level its slot was taken at (heavycaps.ts; docs/specs/2026-12-09-load-allocation.md §1), and its result says what was set.

const STATUS = "sb-heavy", GATE = / train gate --spec /, WRAPPED = / heavy run --class /;
const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
/** The wrapper a heavy `MonitorCreate` runs instead of its command (server/heavycli.ts), in the one form pi-todo-ledger's CONTRACT.md ("sb's wrapper forms") reads as sb's: no `--matched`, which the run finds again from the command. */
export const heavyRunCommand = (node: string, cli: string, r: HeavyRequest, command: string) =>
	[quote(node), quote(cli), "heavy", "run", "--class", r.class, "--tier", r.tier, "--session", quote(r.session), "--name", quote(r.name), "--label", quote(r.label), ...(r.bypass ? ["--bypass", r.bypass] : []), "--", "sh", "-c", quote(command)].join(" ");
/** The warning of a ledger that loaded after sb: sb's handler would rewrite a check before the ledger's reads it, and no wrapped check would be witnessed. */
export const LEDGER_ORDER = "sb: pi-todo-ledger loaded after pi-straw-boss, so sb's heavy-slot wrapper rewrites a command before the ledger reads it, and the ledger witnesses no wrapped check. List pi-todo-ledger before pi-straw-boss in settings.json packages, then ask the standing main for a reload pass.";

/** `45 s`, `3 min 12 s`, `1 h 4 min`. */
export const span = (ms: number) => { const s = Math.round(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return h ? `${h} h ${m} min` : m ? `${m} min ${s % 60} s` : `${s} s`; };
const names = (list: readonly string[]) => (!list.length ? "none" : list.length > 3 ? `${list.slice(0, 3).join(", ")} and ${list.length - 3} more` : list.join(", "));
/** The first line of a result that waited: `sb: waited 3 min 12 s for a heavy slot (red: 1 of 3 slots; ahead: train web #4).` */
export const waitedLine = (ms: number, a: Waiting) => `sb: waited ${span(ms)} for a heavy slot (${a.count.level}: ${a.count.inForce} of ${a.count.total} slots; ahead: ${names(a.ahead)}).`;

interface GuardPi { on: ExtensionAPI["on"]; getActiveTools?(): string[]; getSessionName?(): string | undefined; events?: { on(event: string, handler: (data: unknown) => void): unknown } }
interface Ctx { cwd?: string; hasPendingMessages?(): boolean; signal?: AbortSignal | undefined; ui?: { setStatus?(key: string, text: string | undefined): void }; sessionManager?: { getSessionId(): string; getSessionFile?(): string | undefined } }
export interface HeavyGuardDeps {
	env: NodeJS.ProcessEnv; stateDir: string; bossTurn(): boolean; tower(): boolean; train?(): boolean;
	/** For tests: the table, the config, the clock, the poll's sleep, the wrapper's node and cli paths, the job threads (`capacity.jobThreads`), the log, and how long still-green may take to answer. */
	askMs?: number; table?: Table; config?(): HeavyConfig; now?(): number; sleep?(ms: number): Promise<void>; node?: string; cli?: string; threads?(): number; log?: HeavyLog;
	/** Says `LEDGER_ORDER` once, at the first command rewritten after pi-todo-ledger was heard loading after sb. */
	warn?(text: string): void;
}

/** Whether one of `sessions` holds a started turn of a resource line. Everybody behind that turn waits for its command, so the command goes first at the slots too: the two queues would else hold each other up
 * (2026-12-27: 23 waited in line `mac` while its holder stood 20 minutes behind others' slots). */
function inTurn(stateDir: string, sessions: readonly (string | undefined)[], env: NodeJS.ProcessEnv, now: () => number): boolean {
	try {
		return lineNames(stateDir).some((name) => lineOf(stateDir, name, env, now).look().holders.some((h) => h.entry?.state === "held" && !h.gone && sessions.includes(h.entry.session)));
	} catch { return false; } // a line that does not read puts nobody first
}

export function heavyGuard(pi: GuardPi, d: HeavyGuardDeps): void {
	const now = d.now ?? Date.now, sleep = d.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms))), config = d.config ?? (() => readHeavyConfig(d.stateDir));
	let table = d.table;
	const log = d.log ?? heavyLog(d.stateDir, d.env), tableOf = () => (table ??= openTable({ dir: heavyDirOf(lockDirOf(d.stateDir)), ...stateReadings(d.stateDir, now, log), now, log }));
	// A slot and how many open calls hold it: the calls of one batch share one (pi runs each call's preflight before any of them, so a second call could never wait for the first one's run).
	const refs = new Map<Held, number>(), calls = new Map<string, { held: Held; line?: string; parent?: string }>();
	const status = (ctx: Ctx, text: string | undefined) => { try { ctx.ui?.setStatus?.(STATUS, text); } catch { /* no UI */ } };
	const drop = (held: Held) => { const n = (refs.get(held) ?? 1) - 1; if (n > 0) refs.set(held, n); else (refs.delete(held), held.release()); };
	const flights = checkFlights(pi.events, d.stateDir, now, log, () => d.warn?.(LEDGER_ORDER));
	const end = (id: string, failed = false) => {
		flights.end(id, failed);
		const call = calls.get(id);
		if (call) (calls.delete(id), drop(call.held));
		for (const [other, c] of calls) if (c.parent === id) (calls.delete(other), drop(c.held)); // the calls a tool made end with it, whether or not they ran
		return call;
	};
	const endAll = (shutdown: boolean) => { flights.clear(shutdown); for (const id of [...calls.keys()]) end(id); };

	const requestOf = (ctx: Ctx, found: Heavy, command: string): HeavyRequest => {
		let session = d.env.PI_SUBAGENT_ID || "session";
		try { session = (!d.env.PI_SUBAGENT_ID && d.env.PI_INTERCOM_SESSION_ID) || ctx.sessionManager?.getSessionId() || session; } catch { /* a replaced session */ }
		const bypass = d.bossTurn() ? "boss" : d.tower() ? "tower" : undefined, name = d.env.PI_SUBAGENT_NAME || pi.getSessionName?.() || session.slice(0, 8);
		return { session, matched: matched(found), unit: d.env.PI_SUBAGENT_ID ?? session, name: name.slice(0, 80), label: `${basename(ctx.cwd ?? "")} ${found.program}`.trim().slice(0, 80), class: found.class, tier: inTurn(d.stateDir, [session, d.env.PI_SUBAGENT_PARENT_SESSION], d.env, now) ? "urgent" : isTier(d.env.SB_TIER) ? d.env.SB_TIER : "normal", head: command.replace(/\s+/g, " ").trim().slice(0, 80), hears: hearersOf(session, d.env), ...(bypass ? { bypass } : {}) };
	};

	const waiting = new Set<AbortController>();
	// pi prepares the calls of one message one after another and gives the model his words only after the last, so all of them share one limit. `waited`: the time any of them waited, up to `at`.
	let message: { waited: number; at?: number; spoke?: true } = { waited: 0 };
	/** His messages that pi still holds: it gives the model one a turn. */
	let unread = 0;
	pi.on("turn_start", () => void (message = { waited: 0 }));
	pi.on("message_start", ({ message: m }) => { if (m.role === "user" && unread) unread--; });
	pi.on("input", ({ source, streamingBehavior }, ctx) => {
		if (ctx.hasPendingMessages?.() === false) unread = 0; // he took back what pi held, which fires no event
		if (source !== "interactive" && source !== "rpc") return;
		message.spoke = true;
		if (streamingBehavior === "steer") unread++;
		for (const wait of waiting) wait.abort();
	});
	/** Most subagents have no MonitorCreate: such a call waits as long as it takes. */
	const canMonitor = () => { try { return pi.getActiveTools?.().includes("MonitorCreate") ?? true; } catch { return true; } };

	// Reserve a ledger check before waiting for a slot. A refused sibling never takes a slot or runs a command.
	pi.on("tool_call", async (event, ctx: Ctx) => {
		if (event.toolName !== "bash" && event.toolName !== "MonitorCreate") return undefined;
		const input = event.input as Record<string, unknown>, attempt = flights.read(event, ctx.sessionManager, input?.command);
		if (typeof input?.command !== "string" || d.env.SB_HEAVY_HELD) return undefined;
		let found: Heavy | undefined, cfg: HeavyConfig, readScript: boolean;
		try {
			cfg = config();
			if (!cfg.slots) return undefined;
			const parsed = runners(input.command, cfg.rules, ctx.cwd ?? process.cwd());
			found = parsed.hits[0];
			readScript = parsed.readScript;
		} catch { return undefined; }
		if (!found) return undefined;
		const req = requestOf(ctx, found, input.command), plain = !GATE.test(input.command) && !WRAPPED.test(input.command);
		if (event.toolName === "MonitorCreate" && (input.herdrPaneId !== undefined || !plain)) return undefined;
		const wrapper = event.toolName === "MonitorCreate" ? heavyRunCommand(d.node ?? process.execPath, d.cli ?? serverCli(), req, input.command) : undefined;
		const decision = flights.start(event, plain && !d.train?.() ? attempt : undefined, req, wrapper, ctx.signal);
		if (decision) { const blocked = await decision; if (blocked) return blocked; }
		if (wrapper) return void (input.command = wrapper, flights.rewritten());
		const asks = { ...req, command: input.command, ids: idsOf(d.env, req.session) }, shared = [...refs.keys()][0];
		let holds = shared ? ((): ReturnType<Table["heldBy"]> => { try { return tableOf().heldBy(asks); } catch { return []; } })() : [], held = holds.length ? undefined : shared, line: string | undefined; // what a hold stops does not go in on the slot of another call
		if (held) refs.set(held, refs.get(held)! + 1);
		else {
			// Where this call would wait: a pass that still-green knows needs no slot. The command stays as it is and still-green answers again in it, so an input that changed meanwhile is tested (this once with no slot), and the ledger sees the check itself end with 0.
			// still-green sees only the typed text, not other runs inside a local script.
			const asked = !readScript && ctx.cwd !== undefined && !req.bypass && allPassed(input.command, { cwd: ctx.cwd, env: d.env, signal: ctx.signal, ms: d.askMs, rules: cfg.rules, waits: () => holds.length > 0 || full(tableOf, asks) });
			if (asked && await asked) return undefined;
			const seen: { first?: Waiting; last?: Waiting } = {}, wait = new AbortController(), batch = message, monitor = canMonitor();
			const resumed = holds.length || req.bypass ? undefined : resumePlace(d.stateDir, req.session, input.command, now()).queuedAt, queuedAt = resumed ?? now(), command = input.command;
			const spoke = () => batch.spoke || (unread > 0 && (ctx.hasPendingMessages?.() ?? false));
			let from: number | undefined;
			/** Counts this call's wait up to now, the looks between two sleeps too: on a busy computer they take long. */
			const count = () => { const at = now(); batch.waited += Math.max(0, at - Math.max(from ?? at, batch.at ?? 0)); from = batch.at = at; return batch.waited; };
			const signal = ctx.signal ? AbortSignal.any([ctx.signal, wait.signal]) : wait.signal;
			if (!holds.length) try {
				held = await tableOf().take({ ...asks, queuedAt, tree: "marked", threads: () => d.threads?.() ?? readJobThreads(d.stateDir) }, {
					signal, onHold: (by) => { holds = [...by]; },
					onWait: (a) => {
						seen.first ??= a;
						from ??= now();
						seen.last = a;
						waiting.add(wait);
						status(ctx, `waiting for a heavy slot · ${ordinal(a.place)} of ${a.waiting} · matched: ${req.matched}`);
					},
					sleep: async (ms) => {
						if (!spoke()) await sleep(Math.max(0, monitor ? Math.min(ms, 120_000 - count()) : ms));
						if (spoke() || (monitor && count() >= 120_000)) wait.abort();
					},
				});
			} catch {
				held = undefined; // a table that cannot be read or written gates nothing
			} finally {
				waiting.delete(wait);
				if (seen.first) status(ctx, undefined);
			}
			if (!held && resumed !== undefined && (ctx.signal?.aborted || holds.length)) savePlace(d.stateDir, req.session, command, resumed, now());
			if (!held && seen.last && wait.signal.aborted && !ctx.signal?.aborted) {
				flights.end(event.toolCallId);
				const saved = savePlace(d.stateDir, req.session, input.command, queuedAt, now());
				return { block: true, reason: `sb: not run: waiting for a heavy slot (${ordinal(seen.last.place)} of ${seen.last.waiting}). This is not a failed run. ${monitor ? "Start the same command with MonitorCreate; its wrapper waits by itself." : "Answer the user first, then start the same command again."} ${saved ? "Your place is saved for 10 minutes." : "Could not save your place."}` };
			}
			if (holds.length) {
				flights.end(event.toolCallId);
				log("heavy-held", { session: req.session, hold: holds[0]!.id, class: req.class });
				return { block: true, reason: refusalText(`this ${req.class} run (${req.matched ?? found.program})`, holds, asks.ids, cliCommand(), now(), monitor) };
			}
			if (!held) { if (ctx.signal?.aborted) flights.end(event.toolCallId); return; } // With slots off or unavailable, bash still runs.
			refs.set(held, 1);
			if (seen.first) line = waitedLine(held.waitedMs, seen.first);
		}
		// The caps of the level the slot's take read (review RV-F002), so a call sharing it gets that level too; a boss-turn or tower call gets none (the spec's Q1).
		const level = held.level, caps = level && !req.bypass ? capsOf(input.command, { level, threads: held.threads ?? d.threads?.() ?? readJobThreads(d.stateDir), env: d.env, rules: cfg.rules }) : undefined;
		for (const [name, value] of caps?.kept ?? []) log("heavy-cap-kept", { id: held.id, var: name, value: value.slice(0, 40) });
		const capped = caps && capLine(caps), lines = [line, capped].filter(Boolean).join("\n");
		calls.set(event.toolCallId, { held, ...(lines ? { line: lines } : {}), ...(event.parentToolCallId ? { parent: event.parentToolCallId } : {}) });
		input.command = [`export SB_HEAVY_HELD=${held.k} SB_HEAVY_ID=${held.id}`, ...(capped ? [capExports(caps!)] : []), input.command].join("\n"); // the same object pi hands the tool: CONTRACT.md's bash form
		flights.rewritten();
		return undefined;
	});
	pi.on("tool_result", (event) => {
		const call = end(event.toolCallId, event.isError);
		if (!call?.line) return undefined;
		const content = [...event.content], i = content.findIndex((c) => c.type === "text"), first = content[i];
		if (first?.type === "text") content[i] = { ...first, text: `${call.line}\n${first.text}` };
		else content.unshift({ type: "text", text: call.line });
		return { content, ...(event.structuredContent !== undefined ? { structuredContent: event.structuredContent } : {}) }; // pi drops it when the content alone is replaced (review F004)
	});
	pi.on("tool_execution_end", (event) => void end(event.toolCallId, event.isError));
	pi.on("agent_end", () => { unread = 0; endAll(false); });
	pi.on("session_shutdown", () => endAll(true));
}

/** A session's run mode (runmode.ts), as the guard reads it. */
export interface RunLike { active(): boolean; readonly kind?: string | undefined }
/** A tower run of this device's own (`local`, or the head's): it passes the line. An ally run, which another device's main asked for, waits in it like any session (review F008). */
export const towerRun = (run: RunLike | undefined) => Boolean(run?.active() && run.kind !== "ally");
/** The guard of a session: the boss's turn is L2's (`registerPriority`; in a child only a witnessed terminal submit), a tower is a tower session or a tower run (`towerRun`). `run` is created before this is
 * registered, so its `tool_call` refusals come first and a call it refuses never waits for a slot. */
export function registerHeavy(kit: Kit, proof?: TurnProof, run?: RunLike): void {
	const bossTurn = () => proof?.(undefined) === "boss-turn", scan = snapshotScan();
	turnMark(kit.pi, { env: kit.cfg.env, bossTurn, remote: () => Boolean(kit.s.remoteOrigin || (run?.active() && run.kind === "ally")), closed: (uids) => void askClosed(lineNames(kit.guiDir).map((name) => lineOf(kit.guiDir, name, kit.cfg.env)), uids).catch(() => { /* a busy line: the entry waits on unasked */ }), ...(kit.cfg.env.PI_SUBAGENT_ID ? {} : { project: () => projectOf(kit.cfg.cwd()), todo: (ctx) => ownTodo(scan(ctx.sessionManager.getBranch())) }) });
	heavyGuard(kit.pi, { env: kit.cfg.env, stateDir: kit.guiDir, bossTurn, train: () => Boolean(kit.s.isTrain), tower: () => Boolean(kit.s.isTower || towerRun(run)), warn: (text) => kit.tell(text, "warning") });
}
