import { mkdtempSync } from "node:fs";
import { join as path } from "node:path";
import { capDir, type DeviceCap, type MainCap, type MainFacts, type Pressure, writeCap } from "../src/capacity.ts";
import { type AllySeen, type CapDeps, type CapEvent, createCapWatch } from "../src/server/capwatch.ts";
import { type Caller, end, join, start } from "../src/lineops.ts";
import { linesDirOf, openLine, type TurnRequest } from "../src/lines.ts";
import { createLinkWaits, type WaitsDeps } from "../src/server/linkwaits.ts";
import { slotOf } from "../src/server/record.ts";
import { lockDirOf } from "../src/server/trainlock.ts";
import { fakeClock } from "./fake-clock.ts";

// The capacity watch over a state folder with real capacity files, resource lines and queues, on the test's clock: the mains are facts the test edits (queued.test.ts, box-idle.test.ts, box-day.test.ts).

export const MIN = 60_000, HOUR = 60 * MIN;
/** What `todoDeadlines` gives a todo that waits with no date. */
export const NEVER = 8.64e15;
/** A pid no process has. */
export const NO_PID = 2 ** 30;

export function boxWorld(o: { budget?: number; unattended?: boolean; over?(w: { root: string }): Partial<CapDeps> } = {}) {
	const root = mkdtempSync(path(process.env.SB_TEST_ROOT!, "box-")), dir = capDir(path(root, "board")), clock = fakeClock(Date.parse("2026-12-24T02:00:00Z"));
	const main = (session: string, over: Partial<MainFacts> = {}): MainFacts => ({ session, name: session, workspace: "w1", role: "main", state: "idle", paneStatus: "idle", workers: [], worked: clock.now(), fileMtime: clock.now(), ...over });
	const w = {
		root, dir, clock, main, told: [] as (CapEvent & { at: number })[], logs: [] as { event: string; [k: string]: unknown }[], reach: true, budget: o.budget, unattended: o.unattended ?? false, pressure: undefined as Pressure | undefined,
		mains: [main("s-a", { name: "api" }), main("s-st", { name: "standing", workspace: "w0", duty: "standing" })], allies: [] as AllySeen[], row: undefined as DeviceCap | undefined,
		/** A main's capacity file: `todos` are open and ready unless they say otherwise; one that waits in words has `on` and `until: NEVER`. */
		cap(session: string, todos: { id: number; subject?: string; uid?: string; until?: number; on?: string; blocked?: true }[] = [], over: Partial<MainCap> = {}) {
			writeCap(dir, { v: 1, session, updated: clock.now(), doing: [], ready: todos.filter((t) => !t.blocked).map((t) => ({ todo: t.id, points: 1, ...(t.until !== undefined ? { until: t.until } : {}) })), open: todos.length, todos: todos.map((t) => ({ id: t.id, subject: t.subject ?? `todo ${t.id}`, ...(t.blocked ? { blocked: true as const } : {}), ...(t.uid ? { uid: t.uid } : {}), ...(t.on ? { on: t.on } : {}), ...(t.until !== undefined ? { until: t.until } : {}) })), runs: [], ...over });
		},
		/** The stale notices and the others of a main, by kind. */
		of: (session: string, kind = "stale") => w.told.filter((e) => e.key === session && e.kind === kind),
		/** The resource line `line` as its commands see it. */
		line(line = "box2") {
			const open = (pid = process.pid) => openLine({ stateDir: root, root: linesDirOf(lockDirOf(root)), line, now: clock.now, mono: clock.now, pid, startOf: () => "start", runs: () => false, heartbeatMs: 2 ** 30 }), l = open();
			const by = (session: string, pid: number): Caller => ({ session, pid, started: "start", name: session, owns: (h) => h === session }), change = <T>(work: Parameters<typeof l.change<T>>[0]) => l.change(work)!.done;
			const req = (session: string, what: string, over: Partial<TurnRequest>): TurnRequest => ({ what, key: `${session}:${what}`, session, est: { low: 10 * MIN, high: 20 * MIN }, cap: 30 * MIN, tier: "normal", head: "", ...over });
			return {
				/** `turn join`; answers what ends it. */
				join(session: string, what = "tests", over: Partial<TurnRequest> = {}, pid = process.pid) {
					clock.advance(1);
					const { id } = change((t) => join(t, line, req(session, what, over), by(session, pid), clock.now()));
					return { id, start: () => change((t) => start(t, line, by(session, pid), id, clock.now())).started, end: () => change((t) => end(t, line, by(session, pid), id, "done", clock.now())) };
				},
				/** `turn run`: `look` is its process looking at the line, as it does each few seconds. */
				run(session: string, what = "tests", over: Partial<TurnRequest> = {}) { clock.advance(1); const t = open().enter(req(session, what, over))!; return { id: t.entry.id, look: () => t.try(), leave: () => t.leave() }; },
				/** The sb server's look: offers go out and lapse. */
				tend: () => change(() => undefined),
				/** The server told the session of its offer. */
				said: (id: string) => change((t) => { const at = t.find(id)!; t.put({ ...at.entry, told: clock.now() }, at.k); }),
			};
		},
	};
	const make = () => createCapWatch({
		dir, stateDir: root, now: clock.now, log: (event, facts) => void w.logs.push({ event, ...facts }), budget: () => w.budget, load: () => ({ load1: 0.2, cores: 8, ...(w.pressure ? { pressure: w.pressure } : {}) }), unattended: () => w.unattended,
		mains: async () => w.mains, allies: () => w.allies, tell: async (e) => (w.reach ? (w.told.push({ ...e, at: clock.now() }), true) : false), ...o.over?.(w),
	});
	/** Looks once a minute for `minutes`, each after `each`. */
	const pass = async (watch: ReturnType<typeof make>, minutes: number, each?: () => void) => { for (let i = 0; i < minutes; i++) (clock.advance(MIN), each?.(), (w.row = (await watch.tick()) ?? w.row)); };
	return { w, make, pass, rowOf: (session: string) => w.row!.mains.find((r) => r.session === session)! };
}

/** A device whose standing main reads what it is sent: a message goes through the real wait router, and comes back as `board_read` shows it. */
export function standingReader(): (text: string, what: string) => Promise<string> {
	const slot = slotOf(path(mkdtempSync(path(process.env.SB_TEST_ROOT!, "mac-")), "state"), { HOME: process.env.HOME!, PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR! });
	const router = createLinkWaits({
		slot, now: Date.now, log: () => {}, locale: () => "en", post: async () => true, send: async () => ({ ok: true }), caps: () => ["tower.wait", "tower.standing"], deviceId: () => "ibzkd5ijmtravej475kmrykvye", selfLabel: () => "mac", workspaces: () => ["w1"],
		net: async () => ({ sessions: [{ id: "s-duty", name: "duty", herdrLocation: { paneId: "p0" } }] as never, ps: [{ pane_id: "p0", workspace_id: "w1", tokens: { sb_role: "main", sb_duty: "standing" } }] as never }),
	} satisfies WaitsDeps);
	let n = 0;
	return async (text, what) => {
		const id = `${++n}`.padStart(32, "0"), item = { v: 1, id, team: "t1", from: "n2knna6dkfud5sura2vst4gsee", fromLabel: "box", fromShort: "n2knna", seq: n, sentAt: 1, received: 1, fromWorkspace: "box", toWorkspace: "", replyExpected: false, text, wait: { id, state: "open", owner: "", what, handle: "", kind: "notice" } };
		if (await router.take(item as never, "w1") !== true) throw new Error("the device did not take it");
		return String(router.view({ workspaces: ["w1"], wait: `L${n}` }).at(-1)!.text);
	};
}
