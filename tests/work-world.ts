import { mkdirSync, mkdtempSync, realpathSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { capDir, removeCap, writeCap } from "../src/capacity.ts";
import type { Pane, Session } from "../src/herdr.ts";
import { recordPath, type RoleRecord } from "../src/roles.ts";
import { addRoute } from "../src/server/allyroute.ts";
import { slotOf } from "../src/server/record.ts";
import { createWorkLook, type MonitorSeen, type WorkLookDeps } from "../src/server/worklook.ts";
import type { Origin } from "../src/work/piece.ts";
import { openPieces, readPieces, setRecording, takeWork } from "../src/work/store.ts";

// An unattended machine's state folder with made-up mains, and the server's look at their pieces of work on a clock the test moves (work-origin, work-end and work-list.test.ts).

export const MIN = 60_000, HOUR = 60 * MIN;
export const sid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export function workWorld(o: { recording?: boolean } = {}) {
	const root = realpathSync(mkdtempSync(join(process.env.SB_TEST_ROOT!, "work-"))), stateDir = join(root, "state"), sessionsRoot = join(root, "sessions"), checkout = join(root, "harbor-api");
	for (const d of [stateDir, join(stateDir, "roles"), join(sessionsRoot, "--h--"), checkout]) mkdirSync(d, { recursive: true });
	const slot = slotOf(stateDir, { HOME: process.env.HOME!, PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR! });
	let now = Date.now();
	const panes: Pane[] = [], sessions: Session[] = [], logs: string[] = [], s = { recovering: false, unattended: true, monitors: [] as MonitorSeen[], allies: [] as { pane: string; device: string; team?: string }[] };
	const deps: WorkLookDeps = {
		slot, now: () => now, run: async () => "", root: sessionsRoot, unattended: () => s.unattended, recovering: () => s.recovering, monitors: () => s.monitors, allyPanes: () => s.allies,
		log: (event, facts) => void logs.push(`${event} ${facts.why ?? ""}`), git: async () => { throw new Error("no repository"); }, home: root,
	};
	let look = createWorkLook(deps);
	const fileOf = (id: string) => join(sessionsRoot, "--h--", `2026-12-30T00-00-00-000Z_${id}.jsonl`);
	const paneOf = (id: string) => panes.find((p) => p.agent_session?.value === fileOf(id))!;
	const record = (id: string, over: Partial<RoleRecord> = {}) => writeFileSync(recordPath(stateDir, fileOf(id)), JSON.stringify({ role: "main", pane: `w1:p${id.slice(-3)}`, tab: `w1:t${id.slice(-3)}`, workspace: "w1", file: fileOf(id), at: now, ...over }));
	const w = {
		root, stateDir, checkout, slot, panes, sessions, logs, s, fileOf, record,
		now: () => now, pass: (ms: number) => void (now += ms),
		/** The server starts again: it forgets what it saw. */
		restart: () => void (look = createWorkLook(deps)),
		seen: (id: string) => look.seen(id),
		/** A live main in a pane of its own. */
		main(id: string, over: { status?: string; tokens?: Record<string, string>; role?: "main" | "member"; record?: Partial<RoleRecord> } = {}) {
			writeFileSync(fileOf(id), `${JSON.stringify({ type: "session", version: 3, id, cwd: checkout })}\n`);
			w.moved(id);
			if (over.role !== "member") record(id, over.record);
			w.back(id, over);
			return id;
		},
		back(id: string, over: { status?: string; tokens?: Record<string, string>; role?: string } = {}) {
			panes.push({ pane_id: `w1:p${id.slice(-3)}`, tab_id: `w1:t${id.slice(-3)}`, workspace_id: "w1", agent: "pi", agent_status: over.status ?? "idle", cwd: checkout, tokens: { sb_role: over.role ?? "main", ...over.tokens }, agent_session: { value: fileOf(id) } } as unknown as Pane);
			sessions.push({ id, name: `main ${id.slice(-3)}`, herdrLocation: { status: "current", paneId: `w1:p${id.slice(-3)}` } } as unknown as Session);
		},
		status(id: string, status: string) { (paneOf(id) as { agent_status?: string }).agent_status = status; },
		moved(id: string, at = now) { utimesSync(fileOf(id), at / 1000, at / 1000); },
		/** Its open todos, as the main's capacity file says. */
		todos(id: string, open: number) { if (open) writeCap(capDir(join(stateDir, "board")), { v: 1, session: id, updated: now, doing: [], ready: [], open } as never); else removeCap(capDir(join(stateDir, "board")), id); },
		/** Its pane and its pi are gone. */
		gone(id: string) {
			const p = panes.findIndex((x) => x.agent_session?.value === fileOf(id)), i = sessions.findIndex((x) => x.id === id);
			if (p >= 0) panes.splice(p, 1);
			if (i >= 0) sessions.splice(i, 1);
		},
		/** A close on purpose: the role record goes too. */
		closed(id: string) { w.gone(id); unlinkSync(recordPath(stateDir, fileOf(id))); },
		openedFor: (id: string, device: string, team: string) => addRoute(slot, "w1", { kind: "opened", to: id, name: "", device, team, label: "", short: device.slice(0, 6), at: now, pane: `w1:p${id.slice(-3)}` } as never, now),
		take: (id: string, origin: Origin = { kind: "self" }, title?: string) => takeWork(stateDir, { owner: { kind: "session", id }, part: { origin, ...(title ? { title } : {}) }, now, main: true, cwd: checkout })!,
		piece: (id: string) => readPieces(stateDir).findLast((p) => p.owners.some((x) => x.id === id)),
		open: () => openPieces(stateDir),
		async look(ms = 0) { now += ms; await look.look({ sessions, panes }); },
		/** A look a minute. */
		async minutes(n: number, each?: () => void) { for (let i = 0; i < n; i++) { now += MIN; each?.(); await look.look({ sessions, panes }); } },
		done: () => rmSync(root, { recursive: true, force: true }),
	};
	if (o.recording !== false) setRecording(stateDir, true, now);
	return w;
}
export type WorkWorld = ReturnType<typeof workWorld>;
