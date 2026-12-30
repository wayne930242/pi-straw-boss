import { packageGap } from "./whole.ts";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeJson } from "../capacity.ts";
import type { Hub } from "../dialogs.ts";
import type { HerdrCall, HerdrRun, World } from "../herdr.ts";
import type { Found, Net, Unit } from "../net.ts";
import { armedLoop } from "../armedloop.ts";
import { inQueue } from "../queued.ts";
import { handovers, successorOf } from "../peertargets.ts";
import { localeOf } from "../locale.ts";
import type { Acceptance } from "../train/cars.ts";
import { redNow } from "./loadstate.ts";
import { runningTrains } from "./restartguard.ts";
import { starterGate } from "./reloadgate.ts";
import { createReloadPasses, type Pass, progressLine, type ReloadPasses, type Seen, type StartAsk, type Starter } from "./reloadpass.ts";
import type { Reply, Request } from "./socket.ts";
export { redNow };

// The reload pass in the sb server (docs/specs/2026-12-09-command-center.md §5, A server op, not a script): what a look reads (the net, the bridges the hub holds, Herdr's focus), the two Herdr calls of
// a typed reload, and the control requests `reload-start`, `reload-status`, `reload-cancel` that `cli.mjs reload` and `/boss reload` send. Every read is a file, the hub's memory, or Herdr's socket:
// the only spawns are the typed reload's `herdr pane send-text` and `send-keys`, each with its timeout.

/** Each of the two Herdr calls of a typed reload. */
export const TYPE_MS = 5_000;

/** The sessions of a reading as the pass sees them: each unit with its role, its pane's focus, its live subagents, its active loops, and its bridge. */
export function seenOf(net: Net, d: { lookup(key: string): Pick<Found, "pane"> | undefined; bridgeOf: Hub["bridgeOf"]; world?: Pick<World, "panes" | "workspaces">; /** Whether the session has an active loop (its pi-loop-monitor file). */ loops?(session: string, keeps: boolean, monitors: number): boolean; accepting?: ReadonlySet<string>; /** Whether one of these sessions has a place in a queue (queued.ts). */ queued?(ids: string[]): boolean }): Seen[] {
	const focused = (pane: string | undefined) => {
		const p = pane ? d.world?.panes.find((x) => x.pane_id === pane) : undefined, w = p && d.world?.workspaces.find((x) => x.workspace_id === p.workspace_id);
		return Boolean(w?.focused && w.active_tab_id === p!.tab_id);
	};
	// The queues are asked by name: the net shows no place beside a mark that already says working.
	const awaits = (u: Pick<Unit, "key" | "subs" | "background">) => Boolean((u.background && (u.background.kind !== "monitor" || u.background.woken)) || d.queued?.([u.key, ...u.subs.map((x) => x.key)]));
	const one = (u: Pick<Unit, "key" | "name" | "mark" | "subs" | "background"> & { role: string; duty?: string }, remote: boolean): Seen => {
		const pane = d.lookup(u.key)?.pane, b = d.bridgeOf(u.key);
		return {
			session: u.key, name: u.name, role: u.role, ...(d.accepting?.has(u.key) ? { acceptance: true } : {}), ...(u.duty ? { duty: u.duty } : {}), ...(pane ? { pane } : {}), remote, status: u.mark, ...(awaits(u) ? { awaits: true } : {}), focused: focused(pane), subagents: u.subs.filter((x) => !x.ended).length,
			monitors: b ? (b.sb?.keeps ? 0 : b.running) : undefined, loops: !b?.sb?.keeps && (d.loops?.(u.key, false, b?.running ?? 0) ?? false), ...(b ? { bridge: { id: b.id, reload: b.reload, ...(b.sb ? { version: b.sb.version, start: b.sb.start, ...(b.sb.reloaded ? { reloaded: b.sb.reloaded } : {}) } : {}) } } : {}),
		};
	};
	const out: Seen[] = [];
	for (const base of net.bases) {
		const remote = Boolean(base.box);
		for (const u of base.tabs.flatMap((t) => t.units)) (out.push(one(u, remote)), u.subs.forEach((s) => out.push(one({ ...s, role: "subagent" }, remote))));
		base.outside.forEach((u) => out.push(one({ ...u, role: "outside" }, remote)));
		if (base.tower) out.push(one({ key: base.tower.key, name: base.tower.name, mark: base.tower.mark, subs: [], role: "tower" }, remote));
	}
	if (net.head) out.push(one({ key: net.head.key, name: net.head.name, mark: net.head.mark, subs: [], role: "head" }, false));
	return out;
}

/** The rows of a pane read for a load error: pi shows it above the whole conversation. In full screen a pane keeps no older rows, so there it is found only while the conversation is shorter than the screen. */
const PANE_ROWS = 5_000;
/** At most this much of it goes into the pass. */
const ERROR_CUT = 160;
/**
 * The extension load error in a pane's text, as pi shows it after a reload: the heading `[Extension issues]`, then per extension its path (indented by 2) and what went wrong, wrapped at the pane's width without an
 * indent. Only sb's own error is taken, for sb is what did not come back. The heading must start its row, while pi indents the conversation, the first one counts, and the block ends at the first blank row.
 */
export function loadErrorIn(text: string): string | undefined {
	const rows = text.split("\n").map((r) => r.trimEnd()), from = rows.indexOf("[Extension issues]");
	if (from < 0) return undefined;
	const end = rows.indexOf("", from), entries: string[][] = [];
	for (const row of rows.slice(from + 1, end < 0 ? undefined : end)) (/^ {2}\S/.test(row) ? entries.push([row]) : entries.at(-1)?.push(row));
	const errors = entries.flatMap(([path = "", ...said]) => {
		// A wrapped row lost the space it was broken at; a path broken inside a word gains one, which is good enough to read.
		const [error] = /(?:Failed to load extension|Extension does not export a valid factory function): .*/.exec(said.map((r) => r.trim()).join(" ")) ?? [];
		return error && path.includes("straw-boss") ? [error.replace(/ Require stack:.*/, "")] : [];
	});
	return errors[0]?.replace(/[\p{Cc}\p{Cf}]/gu, "").slice(0, ERROR_CUT);
}

/** `/reload` and Enter into the pane: the two Herdr calls, each with its timeout. */
export const typeInto = (run: HerdrRun) => async (pane: string) => {
	await run(["pane", "send-text", pane, "/reload"], TYPE_MS);
	// The text is in the pane's editor now: a failed Enter says so, for whoever reads the pass (the boss clears it by hand).
	await run(["pane", "send-keys", pane, "enter"], TYPE_MS).catch((error: unknown) => { throw new Error(`Enter was not pressed, so \`/reload\` is left in its editor: ${String((error as Error)?.message ?? error)}`); });
};
/** Whether a train step runs on this computer: a live trainboard whose writer's pid lives (a signal 0, no `ps`). */
export const trainsRun = (stateDir: string, now: () => number) => runningTrains(stateDir, { now, alive: (w) => { try { return process.kill(w.pid, 0), true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; } } }).length > 0;
/** The version of the package on disk: the package.json beside the server's own code, read each time (an install replaces it under the running server). */
export function diskVersion(root: string, fallback: string): string {
	try {
		const v = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version?: unknown }).version;
		return typeof v === "string" ? v : fallback;
	} catch {
		return fallback;
	}
}

export interface StartReloads {
	dir: string; stateDir: string; root: string; version: string; priorVersion?: string; now(): number;
	/** pi-loop-monitor's folder (`~/.pi/loops` by default). */ loopsDir?: string;
	log(event: string, facts: Record<string, string | number | boolean>): void;
	/** A fresh reading of the net, with the hub's bridges bound to it. */
	read(): Promise<Net>;
	/** All receipts, not the yard's one representative per train. */
	acceptances?(): Pick<Acceptance, "state" | "by" | "closed">[];
	lookup(key: string): Pick<Found, "pane"> | undefined;
	hub(): Pick<Hub, "bridgeOf" | "reload" | "probe">;
	world(): Promise<Pick<World, "panes" | "workspaces">>;
	run: HerdrRun;
	/** Herdr's socket, for the one pane read of a reload that was not seen; without it no load error is named. */
	call?: HerdrCall;
}
/** The server's passes, wired to the net, the hub, Herdr, and the files. */
export function startReloads(o: StartReloads): ReloadPasses {
	// The prior server record covers the first upgrade from a release without this marker.
	let previous = o.priorVersion;
	try {
		const saved: unknown = JSON.parse(readFileSync(join(o.dir, "version.json"), "utf8"));
		if (typeof saved === "string" && saved) previous = saved;
	} catch { /* first start or unreadable marker */ }
	const versionChanged = Boolean(previous && previous !== o.version);
	if (previous && versionChanged) o.log("reload-install", { from: previous, to: o.version });
	const passes = createReloadPasses({
		versionChanged,
		dir: o.dir, now: o.now, log: o.log, version: () => diskVersion(o.root, o.version), red: () => redNow(o.stateDir, o.now()), trainsRun: () => trainsRun(o.stateDir, o.now),
		may: starterGate, // until C1: the boss and this computer's standing main
		gap: () => packageGap(o.root),
		hold: () => false, // C4 (the maintenance hold) is not built: a train step holds trains and integrators until it ends
		zh: () => localeOf(process.env, o.stateDir) === "zh-TW",
		look: async deadline => {
			const [net, world] = await Promise.all([o.read(), o.world().catch(() => undefined)]);
			const accepting = new Set(o.acceptances?.().flatMap(a => a.state === "checking" && !a.closed && a.by ? [a.by] : []));
			return seenOf(net, { accepting, queued: inQueue(o.stateDir, o.now()), lookup: o.lookup, bridgeOf: (s) => o.hub().bridgeOf(s),
				loops: (s, keeps, monitors) => armedLoop(o.loopsDir ?? join(homedir(), ".pi", "loops"), s, o.now(), { deadline: deadline ?? Infinity, keeps, monitors }), ...(world ? { world } : {}) });
		},
		request: (session, ask) => o.hub().reload(session, ask),
		successor: (id) => {
			const handed = handovers(o.stateDir), old = [...handed.keys()].filter((from) => from.startsWith(id));
			return old.length === 1 ? successorOf(old[0]!, handed, "") : undefined;
		},
		editor: async (session) => ((e) => (e === "empty" ? "empty" : e === "text" || e === "command" ? "text" : "unknown"))((await o.hub().probe(session))?.editor),
		type: typeInto(o.run),
		loadError: async (pane) => {
			const got = (await o.call?.("pane.read", { pane_id: pane, source: "recent", lines: PANE_ROWS, format: "text" }, TYPE_MS)) as { read?: { text?: unknown } } | undefined;
			return typeof got?.read?.text === "string" ? loadErrorIn(got.read.text) : undefined;
		},
	});
	try { writeJson(o.dir, "version.json", o.version); }
	catch (error) { o.log("reload-version-failed", { error: String(error).slice(0, 200) }); }
	return passes;
}

const text = (v: unknown, max: number) => (typeof v === "string" && v.length > 0 && v.length <= max && !/[\r\n]/.test(v) ? v : undefined);
/** Who asks: the boss's own `/boss reload` and a plain shell's `cli.mjs reload` name `boss`; a main's shell names `command` with its session, which the pass holds to a standing main (reloadgate.ts `starterGate`). */
function starterOf(r: Request): Starter | string {
	const session = text(r.session, 64);
	if (r.by === "boss") return { kind: "boss", ...(session ? { session } : {}) };
	if (r.by === "command") return session ? { kind: "command", session } : "a command main names its session";
	return "reload-start needs by: boss or command";
}
/** The wire shape of a pass: its state and one line of where it stands. */
const view = (p: Pass) => ({ pass: p, line: progressLine(p) });

/** The control requests of the reload pass; undefined for any other. */
export function reloadReply(passes: ReloadPasses | undefined, r: Request): Promise<Reply> | undefined {
	if (r.cmd !== "reload-start" && r.cmd !== "reload-status" && r.cmd !== "reload-cancel") return undefined;
	if (!passes) return Promise.resolve({ ok: false, error: "reload passes run in the primary sb server only (the default Herdr's)" });
	if (r.cmd === "reload-status") {
		const p = passes.status(text(r.pass, 16));
		return Promise.resolve(p ? { ok: true, ...view(p) } : { ok: false, error: r.pass ? `no pass ${String(r.pass)}` : "no reload pass has run" });
	}
	if (r.cmd === "reload-cancel") {
		const id = text(r.pass, 16), p = id ? passes.cancel(id) : undefined;
		return Promise.resolve(p ? { ok: true, ...view(p) } : { ok: false, error: id ? `pass ${id} is not running` : "reload-cancel needs a pass" });
	}
	const starter = starterOf(r);
	if (typeof starter === "string") return Promise.resolve({ ok: false, error: starter });
	const sessions = Array.isArray(r.sessions) ? r.sessions.filter((s): s is string => Boolean(text(s, 200))).slice(0, 64) : undefined;
	if (r.except !== undefined && (!Array.isArray(r.except) || !r.except.length || r.except.length > 64 || !r.except.every(s => text(s, 200)?.trim()))) return Promise.resolve({ ok: false, error: "--except needs 1 to 64 session ids" });
	const deadline = typeof r.deadlineMs === "number" && Number.isFinite(r.deadlineMs) && r.deadlineMs >= 60_000 && r.deadlineMs <= 24 * 3_600_000 ? r.deadlineMs : undefined;
	const ask: StartAsk = { starter, ...(Array.isArray(r.except) ? { except: r.except } : {}), ...(sessions?.length ? { sessions } : {}), ...(r.stale === true ? { stale: true } : {}), ...(r.armed === true ? { armed: true } : {}), ...(deadline ? { deadlineMs: deadline } : {}), ...(text(r.why, 200) ? { why: text(r.why, 200)! } : {}) };
	return passes.start(ask).then(({ pass, added, joined }) => ({ ok: true, ...view(pass), added, joined }), (error: unknown) => ({ ok: false, error: String((error as Error)?.message ?? error) }));
}
