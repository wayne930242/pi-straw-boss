import { mkdtempSync } from "node:fs";
import { join as path } from "node:path";
import { adopt, type Caller, end, extend, attach, join, start } from "../src/lineops.ts";
import { type Entry, openLine, type Table, type Ticket, type Turn, type TurnRequest } from "../src/lines.ts";
import { fakeClock } from "./fake-clock.ts";

// A line with sessions and commands on a clock and pids of its own (lineops.test.ts, linewatch.test.ts).

export const MIN = 60_000, HOUR = 60 * MIN, LINE = "box2";
const req = (what: string, over: Partial<TurnRequest> = {}): TurnRequest => ({ what, key: what, session: `s-${what}`, est: { low: 10 * MIN, high: 20 * MIN }, cap: 30 * MIN, tier: "normal", head: "", ...over });
export function world() {
	const root = mkdtempSync(path(process.env.SB_TEST_ROOT!, "lineops-")), wall = fakeClock(Date.UTC(2026, 11, 24, 1)), gone = new Set<number>(), heirs = new Map<string, string>(), programs = new Set<number>(), /** Pids that another process has now. */ starts = new Map<number, string>(), /** Births (procs/birth.ts), of the pids that a test gives one. */ births = new Map<number, string>(), birthOf = (pid: number) => births.get(pid), startOf = (pid: number) => starts.get(pid) ?? "start";
	let pid = 100;
	const owns = (holder: string, session: string) => holder === session || heirs.get(holder) === session;
	const open = (me = ++pid) => openLine({ root, line: LINE, now: wall.now, mono: wall.now, pid: me, alive: (p) => !gone.has(p), startOf, birthOf, runs: (p) => programs.has(p.pid), heartbeatMs: 2 ** 30, owns });
	const line = open(1), change = <T>(work: (t: Table) => T) => line.change(work)!.done;
	return {
		root, wall, gone, starts, startOf, births, birthOf, heirs, programs, line, change,
		/** A session: the pi it lives in, and its commands. */
		session(name: string, at = ++pid) {
			const birth = births.get(at), by: Caller = { session: name, pid: at, started: "start", ...(birth ? { birth } : {}), name, owns: (h) => owns(h, name) };
			return {
				by, pid: at,
				join: (what: string, over: Partial<TurnRequest> = {}) => { wall.advance(1); return change((t) => join(t, LINE, req(what, { session: name, name, ...over }), by, wall.now())).id; },
				start: (id?: string) => change((t) => start(t, LINE, by, id, wall.now())).started,
				end: (how: "done" | "failed" | "yielded" = "done", id?: string) => change((t) => end(t, LINE, by, id, how, wall.now())),
				extend: (ms: number, id?: string) => change((t) => extend(t, LINE, by, id, ms)),
				attach: (id: string, to: string) => change((t) => attach(t, LINE, by, id, to, wall.now())),
				/** Joins again with the same key and says that its run does the work of `ids` too. */ agree: (what: string, ...ids: string[]) => change((t) => join(t, LINE, req(what, { session: name, name, carries: ids }), by, wall.now())).text,
				adopt: () => change((t) => adopt(t, by)),
			};
		},
		/** A `turn run` of session `s-<what>`. */
		command(what: string, over: Partial<TurnRequest> = {}) { wall.advance(1); const me = ++pid, ticket = open(me).enter(req(what, { head: "npm test", ...over }))!; return { pid: me, ticket, id: ticket.entry.id }; },
		/** The sb server told the session of its offer. */
		told: (id: string) => change((t) => { const at = t.find(id)!; t.put({ ...at.entry, told: wall.now() }, at.k); }),
		entry: (id: string) => change((t) => t.find(id)?.entry),
		/** What the line shows: `offered a`, `held b`, then the waiters in order. */
		seen: () => { const { look } = line.see(); return [...look.holders.map((h) => `${h.entry!.state} ${h.entry!.what}${h.lapsed ? " lapsed" : ""}`), ...look.waiters.map((x) => `${x.kept ? "kept " : x.unmet ? "unmet " : x.carried ? "carried " : ""}${x.entry.what}`)]; },
		over: () => line.see().over.map((e) => [e.what, e.end, e.news]),
		/** Time as it passes for processes that look: every 30 s. */
		pass(ms: number, ...looks: (() => unknown)[]) { for (let left = ms; left > 0; left -= 30_000) { wall.advance(Math.min(left, 30_000)); line.see(); for (const look of looks) look(); } },
	};
}
/** A waiting command that takes its turn when it comes. */
export const taker = (ticket: Ticket) => { const got: { turn?: Turn; over?: Entry } = {}; return { got, look: () => { if (got.turn) return got.turn.beat(); if (!got.over) { const a = ticket.try(); Object.assign(got, a.turn ? { turn: a.turn } : {}, a.over ? { over: a.over } : {}); } } }; };
