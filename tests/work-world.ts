import { mkdirSync, mkdtempSync, realpathSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { giveOf } from "../src/pool/give.ts";
import { receivedItem } from "../src/link/pool.ts";
import { findItem, putItem } from "../src/pool/store.ts";
import { giveTick } from "../src/server/gives.ts";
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
	const panes: Pane[] = [], sessions: Session[] = [], logs: string[] = [], s = { recovering: false, unattended: true, monitors: [] as MonitorSeen[], allies: [] as { pane: string; device: string; team?: string }[], /** Ended runs with a call under way. */ calling: new Set<string>() };
	const deps: WorkLookDeps = {
		slot, now: () => now, run: async () => "", root: sessionsRoot, unattended: () => s.unattended, recovering: () => s.recovering, monitors: () => s.monitors, allyPanes: () => s.allies, callsOf: (run) => s.calling.has(run),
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
		/** A helper it launched, at work in a pane of its own; the answer ends it. */
		kid(id: string, kid: string, name: string): () => void {
			const file = join(sessionsRoot, "--h--", `t_${kid}.jsonl`), art = join(sessionsRoot, "--h--", "artifacts", id);
			for (const d of ["subagent-activity", "subagent-scripts"]) mkdirSync(join(art, d), { recursive: true });
			writeFileSync(file, "");
			writeFileSync(join(art, "subagent-activity", `${kid}.json`), JSON.stringify({ phase: "active" }));
			writeFileSync(join(art, "subagent-scripts", `${name}-${kid}.sh`), `PI_SUBAGENT_NAME='${name}' PI_SUBAGENT_ID='${kid}' PI_SUBAGENT_SESSION='${file}' pi`);
			const pane = { pane_id: `w1:${kid}`, tab_id: `w1:t-${kid}`, workspace_id: "w1", agent: "pi", agent_status: "working", cwd: checkout, tokens: {}, agent_session: { value: file } } as unknown as Pane;
			panes.push(pane);
			return () => void panes.splice(panes.indexOf(pane), 1);
		},
		/** `device` gives an item to the main `to`, or to a new one, which `open` opens; the machine's own look at its gives takes it. */
		async give(o: { id: string; subject: string; device: string; team: string; to: string; open?(claim: string): Promise<void> }): Promise<void> {
			const it = receivedItem({ give: giveOf({ device: "lab", to: o.to, brief: "run checks", what: "checks", points: 2, check: "test", ...(o.to === "new" ? { model: "small" } : {}) }), repo: "harbor-api", task: { subject: o.subject }, posted: { at: 1 } } as never, { item: o.id, pushId: "3".repeat(32), team: o.team, device: o.device, project: checkout, label: "desk", now });
			putItem(stateDir, checkout, o.id, () => ({ ...it, from: { ...it.from!, confirmed: now } }));
			writeFileSync(join(stateDir, "config.json"), JSON.stringify({ workers: { models: ["small"] } }));
			const facts = sessions.map((s) => ({ session: s.id, name: s.name!, role: "main" as const }));
			const give = { stateDir, now: () => now, log() {}, checkReceived: () => undefined, reports: () => ({ box: "lab", facts, cwd: () => checkout, allowed: () => true, tell: async () => "delivered" as const }), send: async () => {}, open: async (x: { claim: { id: string } }) => (await o.open?.(x.claim.id), { main: x.claim.id }) };
			await giveTick(give as never, findItem(stateDir, o.id)!.item, async (_x, why) => { throw new Error(why); });
		},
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
