import { homedir } from "node:os";
import { inside } from "../link/routing.ts";
import type { Opened, OpenRequest, PeerSender as OpenerPeer } from "../opener.ts";
import { workspaces, type HerdrRun, type Pane } from "../herdr.ts";
import { subagentsOfAll } from "../netdata.ts";
import { readApps } from "../train/appsconfig.ts";
import { addRoute, type answeredAsks, markFinal, openedRoom, type Peer, readRoutes } from "./allyroute.ts";
import { createWorkerEnds } from "./workerrelay.ts";
export { workerReport } from "./workerrelay.ts";
import type { Slot } from "./record.ts";
import { openGate } from "./workergate.ts";
import { servingWorkspaces } from "./opentower.ts";
import type { RunWho } from "./rungate.ts";
import { openWorker, type WorkerSlip } from "./workerally.ts";
import { integrationBases } from "./workeropen.ts";
import { renewBook } from "./workerbook.ts";
import { shortId } from "../link/device.ts";
import { NoTowerYet, TOWER_WAIT_MS, type PoolWorkerOpen } from "./poolbox.ts";

// The towers' side of the worker door (workerally.ts), kept out of towers.ts: the run's peer and asks, the workspace's checkout, the route, and the code's reply to the slip's ask.

/** The points of every worker the ally runs of these workspaces opened, by session: a worker's row counts its own (capacity.ts `joinCaps`). */
export const workerPointsOf = (slot: Slot, workspaces: readonly string[], now: number): Map<string, number> => new Map(workspaces.flatMap((ws) => readRoutes(slot, ws, now).flatMap((r) => (r.worker ? [[r.to, r.worker.points] as const] : []))));
/** The panes of the workers ally runs opened in a workspace: the opener counts them toward neither of the mains' limits. */
export const workerPanes = (slot: Slot, workspace: string, now: number): Set<string> => new Set(readRoutes(slot, workspace, now).flatMap((r) => (r.worker && r.pane ? [r.pane] : [])));

interface LiveLike {
	record: { id: string; workspace: string; cwd?: string };
	openAlly?: (input: OpenRequest) => Promise<Opened>;
	reach?: { read(): Promise<{ sessions: { id: string }[]; ps: { pane_id: string }[] }> };
}
interface Deps {
	slot: Slot;
	ws: string;
	who: RunWho;
	peer: Peer;
	request: OpenRequest & { slip?: WorkerSlip };
	answered: ReturnType<typeof answeredAsks>;
	l: LiveLike;
	o: { env: NodeJS.ProcessEnv; run?: HerdrRun; link?: (body: Record<string, unknown>, identity: string, served?: boolean) => Promise<unknown>; ally?: { project(team: string): string | undefined } };
	now(): number;
	log: { line(event: string, facts: Record<string, string | number | boolean>): void };
	run?: HerdrRun;
	/** The project's own folder, when the tower's workspace is not made in it. */
	checkout?: string;
}

async function workerDoor(d: Deps): Promise<Opened> {
	const { request, who, peer, slot, ws, l } = d;
	if (!request.slip || !request.peer || !l.openAlly) throw new Error("Opening a pool worker needs its checked fields, peer and box opener");
	const ask = request.slip.ask;
	if (ask) d.answered.add(who.id, ask); // the code answers it now, by the worker's report or by a refusal: the run's end sends no receipt for it
	const net = await l.reach?.read().catch(() => undefined), live = net && new Set(net.sessions.map((x) => x.id)), panes = net && new Set(net.ps.map((p) => p.pane_id));
	const project = who.team ? d.o.ally?.project(who.team) : undefined;
	return openWorker({
		stateDir: slot.stateDir, home: d.o.env.HOME || homedir(), now: d.now, inside,
		checkout: async () => d.checkout ?? (d.run ? (await workspaces(d.run)).find((w) => w.workspace_id === ws)?.worktree?.checkout_path : undefined) ?? l.record.cwd ?? slot.stateDir,
		...(project ? { within: project } : who.team ? { within: "" } : {}),
		reserved: (dir) => integrationBases(dir, readApps),
		room: () => openedRoom(slot, ws, peer.device, d.now(), live),
		open: l.openAlly,
		route: (opened, worker, routeAsk) => addRoute(slot, ws, { ...peer, to: opened.main, name: `worker ${worker.label}`.slice(0, 40), kind: "opened", at: d.now(), pane: opened.pane, ...(who.level ? { level: who.level } : {}), ...(routeAsk ? { ask: routeAsk } : {}), worker }, d.now(), live, panes),
		reply: (to, text) => (d.o.link ? d.o.link({ op: "send", device: peer.device, text, reply: false, inReplyTo: to }, l.record.id, true) : Promise.reject(new Error("no link holder"))),
		log: (event, facts) => d.log.line(event, facts),
	}, request.peer as OpenerPeer, request as OpenRequest & { slip: WorkerSlip });
}

/** Pin the project while its tower comes up, then the exact workspace (which can be above the project)
 * through the last await of the launch. A minute retry replaces only its own item's hold. */
export function poolLaunches(now: () => number) {
	const pending = new Map<string, { project: string; workspace?: string; until?: number }>();
	return {
		keeps({ record }: LiveLike) {
			for (const [id, p] of pending) {
				if (p.until !== undefined && now() >= p.until) { pending.delete(id); continue; }
				if (p.workspace ? p.workspace === record.workspace : record.cwd && inside(record.cwd, p.project)) return true;
			}
			return false;
		},
		async open(w: PoolWorkerOpen, launch: (selected: (ws: string) => void) => Promise<Opened>) {
			const id = w.claim.item.id, project = w.project;
			pending.set(id, { project });
			try {
				const result = await launch(workspace => pending.set(id, { project, workspace }));
				pending.delete(id);
				return result;
			} catch (error) {
				const confirmed = w.claim.item.from?.confirmed;
				if (error instanceof NoTowerYet && confirmed !== undefined) pending.set(id, { project, until: confirmed + TOWER_WAIT_MS });
				else pending.delete(id);
				throw error;
			}
		},
	};
}

/**
 * A pool item's worker (docs/specs/2026-12-02-todo-pool.md §8, Phase C; the boss's decision 2): opened by code through the same door as a slip's, as the tower identity of a live tower in the item's project, for the
 * device that pushed it, at `dispatch` (the push was judged so by code). No ally run takes part. NoTowerYet when no tower of the project runs here: `tower` is asked for one, and the item waits a minute.
 */
export async function poolWorkerDoor(t: { selected(ws: string): void; slot: Slot; live(): (LiveLike & { record: { cwd?: string } })[]; answered: ReturnType<typeof answeredAsks>; o: Deps["o"]; now(): number; log: Deps["log"]; run?: HerdrRun; tower?(project: string): void }, w: PoolWorkerOpen): Promise<Opened> {
	const live = () => t.live().filter((x) => x.openAlly);
	let l = live().find((x) => x.record.cwd !== undefined && inside(x.record.cwd, w.project)), checkout: string | undefined;
	const give = w.claim.item.from?.give;
	if (!l && t.run && !give) {
		// A tower made above the project serves it too: opening one would only find it again, so the item would wait for nothing (box 2, 12/30).
		const serving = await servingWorkspaces(t.run, w.project).catch(() => [] as string[]);
		if ((l = live().find((x) => serving.includes(x.record.workspace)))) checkout = w.project;
	}
	// Refused by the box itself, an item opens no tower: the workspace and tower opened for it would stay behind, and draw the waits of the project's other mains (box 1, 12/30).
	if (!l && !give) openGate({ stateDir: t.slot.stateDir, now: t.now }, { id: `link:${w.device}` }, w.spec);
	if (!l) throw (t.tower?.(w.project), new NoTowerYet(`no tower of ${w.project.split("/").at(-1)} runs on this computer yet`));
	t.selected(l.record.workspace);
	const short = shortId(w.device), peer = { device: w.device, label: w.label, short, team: w.team, teamName: w.team.slice(0, 6) };
	if(give&&l.openAlly)return l.openAlly({request:w.brief,sender:`link:${w.device}`,peer:{id:`link:${w.device}`,label:w.label,short},duty:'coordinator',poolClaim:w.claim,label:give.name,model:w.spec.model});
	const who: RunWho = { id: `pool-${w.claim.item.id}`, kind: "ally", workspace: l.record.workspace, device: w.device, deviceLabel: w.label, deviceShort: short, team: w.team, level: "dispatch", pane: "" };
	return workerDoor({ slot: t.slot, ws: l.record.workspace, who, peer, answered: t.answered, l, o: t.o, now: t.now, log: t.log, ...(t.run ? { run: t.run } : {}), ...(checkout ? { checkout } : {}),
		request: { request: w.brief, sender: `link:${w.device}`, peer: { id: `link:${w.device}`, label: w.label, short }, role: "worker", slip: { spec: w.spec, ...(w.ask ? { ask: w.ask } : {}) }, poolClaim: w.claim } });
}

interface ServiceLike {
	record: { id: string; workspace: string };
	reach?: { read(): Promise<{ sessions: { id: string }[]; ps: { pane_id: string; agent_status?: string }[] }> };
	control?: { closeMain(query: string, opts?: { interrupt?: boolean }): Promise<unknown> };
}
/** The towers' worker sweep (workerrelay.ts `createWorkerEnds`) over their live services, the link holder, and the local run's notices. */
export function workerEndsOf(o: { slot: Slot; now(): number; log: Deps["log"]; link?: Deps["o"]["link"]; live(): ServiceLike[]; forget(workspace: string, main: string): void; notice(workspace: string, text: string, key: string): void }) {
	const of = (ws: string) => o.live().find((l) => l.record.workspace === ws);
	return createWorkerEnds({
		now: o.now, log: (event, facts) => o.log.line(event, facts), forget: o.forget, notice: o.notice,
		rows: () => o.live().flatMap((l) => readRoutes(o.slot, l.record.workspace, o.now()).filter((r) => r.kind === "opened" && r.worker).map((route) => ({ workspace: l.record.workspace, route }))),
		look: async ({ workspace, route }) => {
			const net = await of(workspace)?.reach?.read().catch(() => undefined), pane = net?.ps.find((p) => p.pane_id === route.pane);
			// A subagent of its pane that runs (a scout, a reviewer) is work too, whatever the pane shows (RV-F002).
			const kids = net && pane ? subagentsOfAll(net.ps as Pane[], o.now(), Infinity)(pane as Pane).filter((r) => !r.ended).length : 0;
			return { listed: net ? net.sessions.some((s) => s.id === route.to) : true, pane: net ? pane !== undefined : undefined, working: pane?.agent_status === "working" || kids > 0 };
		},
		close: async (ws, main, mode) => void (await of(ws)!.control!.closeMain(main, mode === "interrupt" ? { interrupt: true } : undefined)),
		send: (ws, device, text, ask) => (o.link ? o.link({ op: "send", device, text, reply: false, inReplyTo: ask }, of(ws)?.record.id ?? "", true) : Promise.reject(new Error("no link holder"))),
		stopped: (ws, main) => markFinal(o.slot, ws, main, o.now()),
		renew: (main) => renewBook(o.slot.stateDir, o.now(), main),
	});
}
