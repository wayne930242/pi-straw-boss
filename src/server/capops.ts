import { readFileSync, statSync } from "node:fs";
import { availableParallelism, homedir, loadavg, totalmem } from "node:os";
import { join } from "node:path";
import { safeSession } from "../board.ts";
import { lineEntries } from "../boardline.ts";
import { capDir, type MainFacts, readBudget, readStale } from "../capacity.ts";
import { readAdjust } from "../capadjust.ts";
import type { WatchFact } from "../snooze.ts";
import { type HerdrRun, panes as herdrPanes, type Session, workspaces as herdrWorkspaces } from "../herdr.ts";
import { readHolds } from "../link/holds.ts";
import { HELD_CAP_HINT, HELD_STANDING_HINT, MAIN_CAP_HINT, SNOOZE_HINT } from "../moments.ts";
import { commanding, sessionMark, subagentsOfAll } from "../netdata.ts";
import { nameOf, netMembers } from "../reach.ts";
import { type AllySeen, type CapDeps, type CapEvent, createCapWatch, loadOf } from "./capwatch.ts";
import { startLoadSampler } from "./loadsampler.ts";
import { stallTarget } from "./stallops.ts";
import { createPoolWatch } from "./poolwatch.ts";
import { createRedNotice, type KnownSession, type RedNoticeDeps } from "./rednotice.ts";
import { devicePool, poolLinks } from "../pool/store.ts";
import { autoLook, type PlaceDeps, syncRemote } from "../pool/place.ts";
import { inTestRun } from "./testguard.ts";
import { readTowerRuns } from "./towerruns.ts";
import { createWorked } from "./worked.ts";
import type { Towers } from "./towertypes.ts";
export { createMainActivity } from "./mainactivity.ts";
export { workerPointsOf } from "./workerwire.ts";

// The server's side of the capacity watch (capwatch.ts): what it reads of this machine (pi-intercom's list, Herdr's panes, the board and capacity files, the load, `capacity.budget`), and whom it tells:
// the tower of the main's workspace (as the stall watch finds it), this device's standing main, and for `under` and `stale` the main itself. Kept out of main.ts, which carries a line budget.

/** pi-loop-monitor persists loops-<pi-session-id>.json. No mutating store import; consume only the active flag and expiry. */
export function armedLoop(dir: string, session: string, now: number): boolean {
	if (!safeSession(session)) return false;
	try {
		const { loops } = JSON.parse(readFileSync(join(dir, `loops-${session}.json`), "utf8"));
		return Array.isArray(loops) && loops.some((l) => l?.status === "active" && typeof l.expiresAt === "number" && l.expiresAt > now);
	} catch { return false; }
}

/** The live mains and trains of one reading, with every running subagent of each main's pane (no dashboard limit), when its session file last moved (and its own last move there, `worked`), and when its board entry was written. */
export function mainFacts(sessions: Session[], ps: Awaited<ReturnType<typeof herdrPanes>>, boardDir: string, now: number, mtime: (file: string) => number | undefined, background?: (session: string, pane: string | undefined) => boolean, selfPoints?: ReadonlyMap<string, number>, watches?: (session: string) => WatchFact[], worked?: (file: string, mtime: number) => number | null | undefined): MainFacts[] {
	const kids = subagentsOfAll(ps, now, Infinity), entries = new Map(lineEntries(boardDir, now).map((e) => [e.session, e.updated]));
	return netMembers(sessions, ps).filter((m) => m.role === "main" || m.role === "train").map((m): MainFacts => {
		const pane = ps.find((p) => p.pane_id === m.s.herdrLocation?.paneId), subs = m.role === "main" ? kids(pane).filter((r) => !r.ended) : [], mark = sessionMark(m.s, pane), file = pane?.agent_session?.value;
		const moved = file ? mtime(file) : undefined, own = file && moved !== undefined && m.role === "main" ? worked?.(file, moved) : undefined, written = entries.get(m.s.id);
		return {
			session: m.s.id, name: nameOf(m.s), workspace: m.workspace.id, ...(m.workspace.label ? { workspaceLabel: m.workspace.label } : {}), ...(m.tab.label ? { tab: m.tab.label } : {}), role: m.role === "train" ? "train" : "main", state: mark, ...(pane?.agent_status ? { paneStatus: pane.agent_status } : {}), commanding: commanding(mark, subs.map((r) => r.mark)) === "commanding",
			...(m.role === "main" && background?.(m.s.id, pane?.pane_id) ? { background: true } : {}), ...(m.duty ? { duty: m.duty } : {}), ...(m.duty === "worker" && selfPoints?.has(m.s.id) ? { selfPoints: selfPoints.get(m.s.id)! } : {}), workers: subs.map((r) => r.text), writers: subs.filter(r => r.agent === "writer").map(r => r.text), ...(moved !== undefined ? { fileMtime: moved } : {}), ...(typeof own === "number" ? { worked: own } : own === null ? { movedUnknown: true as const } : {}), ...(written !== undefined ? { entryUpdated: written } : {}), ...(m.role === "main" && watches ? { watches: watches(m.s.id) } : {}),
		};
	});
}

import type { Cars } from './carops.ts';
export interface StartCap {
	cars?: Cars;
	stateDir: string;
	now(): number;
	log(event: string, facts: Record<string, string | number | boolean>): void;
	run: HerdrRun;
	sessions(): Promise<Session[]>;
	towers(): Pick<Towers, "status" | "head" | "runs"> | undefined;
	unattended(): boolean;
	monitorPanes(): Set<string>;
	/** The session's `boss_watch` watches (server/watches.ts `facts`), which hold its stale reminder until their first change (docs/specs/2026-11-28-stale-snooze.md). */
	watches(session: string): WatchFact[];
	/** The ally devices the link holder has heard of (none without Straw Link). */
	allies(): AllySeen[];
	/** The points of the workers opened for teammates' devices, by session (their routes). */
	workerPoints?(): Map<string, number>;
	/** Latest capacity reading for the Link reporter; no second scan. */
	activity?(facts: MainFacts[]): void;
	/** One intercom message from the server to a live session (boardpanel.ts `tellVia`), under its own kind or `kind`. */
	tellSession(session: string, text: string, kind?: "capacity_grant" | "dispatch", o?: { noWake?: boolean; item?: string }): Promise<unknown>;
	/** Tower dispatch (docs/specs/2026-12-11-tower-dispatch.md §4 step 4, §7): the requester tower (by identity) expects a main's milestone; a dispatch outcome goes into the placing tower's logbook. */
	expectFor?(tower: string, main: string): void; bookFor?: import("./dispatch.ts").LookHost["book"];
	/** The work pool's placement across devices (poolwire.ts `placeOf`), while a link holder runs: the minute's `auto` look pushes with it. */
	place?(): PlaceDeps | undefined;
	/** The box's side (poolbox.ts): what ended here goes home, a worker item waiting for a tower is tried again. */
	box?: { tick(): Promise<void> };
	/** This server's intercom id, the sender of its notices: a main's taking of a stale notice is told apart by it (worked.ts, r2-F003). */
	from?: string;
	/** The seams of a test; in a test run there is no watch without them. */
	over?: Partial<CapDeps>;
	/** The red notice's seams (rednotice.ts); with `over` and none of these, a test's watch has no red notice, so it runs no `ps`. */
	red?: Partial<RedNoticeDeps>;
	every?: number;
}

/** Tells an event: as a notice to the tower that hears of the main's workspace (the head tower for an ally device), to this device's standing main, and to the event's own main (`under`, `stale`)
 *  unless it is that standing main; the own main's copy ends with `MAIN_CAP_HINT`. A device hold's (docs/specs/2026-11-26-device-hold.md): the coordinators of `also` too, `mainOnly` to the main alone, and a held box's `stale` with the held hints. True when any took it. */
export async function tellCap(e: CapEvent, o: Pick<StartCap, "run" | "towers" | "tellSession"> & { stateDir?: string }, at: number, onMain?: () => void): Promise<boolean> {
	// A quota pause, and its resume, need nothing of a tower (docs/specs/2026-12-02-tower-direct.md §5, 3.4): the tower gets its copy only when nobody else took it (RV-F001: the tower wakes only when nobody is
	// found), or when `towerRuns.direct` is off for every kind.
	const quiet = (e.kind === "quota" || e.kind === "resumed") && (o.stateDir === undefined || Object.values(readTowerRuns(o.stateDir).direct).some(Boolean));
	// The stale reminder's own copy offers its snooze (docs/specs/2026-11-28-stale-snooze.md): the main alone can snooze it.
	const textFor = (session: string) => (session === e.main ? `${e.mainText ?? `${e.text}${e.held ? HELD_CAP_HINT : MAIN_CAP_HINT}`}${e.kind === "stale" ? SNOOZE_HINT : ""}` : session === e.standing && e.held ? `${e.text}${HELD_STANDING_HINT}` : e.text);
	const tell = (session: string | undefined) => (session ? o.tellSession(session, textFor(session)).then((r) => r === "delivered" || r === "queued", () => false) : Promise.resolve(false));
	const tellMain = async () => { const ok = await tell(e.main); if (ok) onMain?.(); return ok; };
	if (e.mainOnly) return tellMain(); // no tower lookup (or Herdr subprocess) for a main's own wake
	const toTower = async () => {
		const towers = o.towers();
		const to = towers ? stallTarget(e.workspace, await herdrWorkspaces(o.run).catch(() => []), towers.status().map((r) => r.workspace), towers.head.status()?.workspace) : undefined;
		return to !== undefined && towers!.runs.notice(to, e.text, `capacity:${e.kind}:${e.key}:${at}`);
	};
	const tower = quiet ? false : await toTower();
	const told = e.standing !== e.main && (await tell(e.standing)), own = await tellMain();
	let also = false;
	for (const session of new Set((e.also ?? []).filter((x) => x !== e.standing && x !== e.main))) also = (await tell(session)) || also;
	const anyone = tower || told || own || also;
	return anyone || (quiet && (await toTower()));
}

/** The watch of this server, ticking once a minute; none in a test run without seams. Returns its stop. */
export function startCap(o: StartCap): (() => void) | undefined {
	if (inTestRun() && !o.over) return undefined;
	const boardDir = join(o.stateDir, "board"), worked = o.from !== undefined ? createWorked(o.from) : undefined, cwds = new Map<string, string>();
	let known: (KnownSession & { id: string })[] = []; // the sessions of the last reading with their folders, the red notice's owners
	const tellHead = async (text: string, key: string) => { const t = o.towers(), to = t?.head.status()?.workspace; return to !== undefined && t!.runs.notice(to, text, key); };
	// The work pool's look rides on the same minute (poolwatch.ts): the sessions alive and their folders come from the reading the mains were made of.
	const pool = createPoolWatch({ ...(o.cars?.waitDelivery && { waitCars: () => o.cars!.book.waitCars(), waitDelivery: o.cars.waitDelivery }), stateDir: o.stateDir, now: o.now, log: o.log, tell: (to, text) => o.tellSession(to, text).then((r) => r === "delivered" || r === "queued", () => false), budget: () => readBudget(o.stateDir), live: () => new Set(cwds.keys()), cwdOf: (id) => cwds.get(id) || undefined,
		tellTower: async (workspace, text, key) => { const t = o.towers(), to = t ? stallTarget(workspace, await herdrWorkspaces(o.run).catch(() => []), t.status().map((r) => r.workspace), t.head.status()?.workspace) : undefined; return to !== undefined && t!.runs.notice(to, text, key); },
		offer: (to, text, item) => o.tellSession(to, text, "dispatch", { item }).then((r) => r === "delivered" || r === "queued", () => false),
		tellHead, note: (to, text) => o.tellSession(to, text, undefined, { noWake: true }).then((r) => r === "delivered" || r === "queued", () => false),
		towerWorkspace: (id) => ((t) => t?.status().find((r) => r.id === id)?.workspace ?? (t?.head.status()?.id === id ? t.head.status()?.workspace : undefined))(o.towers()),
		nameOf: (id) => known.find((k) => k.id === id)?.name, ...(o.expectFor ? { expect: o.expectFor } : {}), ...(o.bookFor ? { book: o.bookFor } : {}),
		ledgerMoves: join(process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"), "todo-ledger", "moves"), auto: async () => { const p = o.place?.(); if (p) (await autoLook(p), syncRemote(p)); await o.box?.tick(); return 0; },
		cancelPush: async (a, item) => { const p = o.place?.(); return p ? (await p.send(a.team, a.device, { op: "cancel", pushId: a.pushId, item }), true) : false; } });
	// The local load monitor (loadsampler.ts) samples once a minute on its own timer; the watch reads its latest sample (a test's seams bring their own load).
	const sampler = o.over ? undefined : startLoadSampler({ dir: join(capDir(boardDir), "load"), now: o.now, log: o.log });
	const watch = createCapWatch({
		dir: capDir(boardDir), stateDir: o.stateDir, now: o.now, mono: () => performance.now(), every: o.every ?? 60_000, log: o.log, budget: () => readBudget(o.stateDir), adjust: () => ((a) => a && (({ v: _v, ...rest }) => rest)(a))(readAdjust(o.stateDir)), stale: () => readStale(o.stateDir), unattended: o.unattended, allies: o.allies,
		load: (slept) => loadOf(sampler?.latest(), o.now(), () => ({ load1: loadavg()[0] ?? 0, cores: availableParallelism() }), process.platform, performance.now(), slept), holds: () => readHolds(join(o.stateDir, "link"), o.now()),
		mains: async () => {
			const sessions = await o.sessions(), panes = await herdrPanes(o.run), monitors = o.monitorPanes(), now = o.now();
			cwds.clear();
			for (const x of sessions) cwds.set(x.id, panes.find((p) => p.pane_id === x.herdrLocation?.paneId)?.cwd ?? "");
			known = sessions.map((x) => ({ id: x.id, name: nameOf(x), cwd: cwds.get(x.id) || x.cwd || "" }));
			const facts = mainFacts(sessions, panes, boardDir, now, (file) => { try { return statSync(file).mtimeMs; } catch { return undefined; } },
				(id, pane) => (pane !== undefined && monitors.has(pane)) || armedLoop(join(homedir(), ".pi", "loops"), id, now), o.workerPoints?.(), o.watches, worked);
			o.activity?.(facts);
			return facts;
		},
		tell: (e, onMain) => tellCap(e, o, o.now(), onMain), pool: (facts, caps, dev, items) => pool.tick(facts, caps, dev, items), poolItems: () => ((items) => items && { items, link: poolLinks(o.stateDir) })(devicePool(o.stateDir)),
		grant: (session, text, kind) => o.tellSession(session, text, kind === "grant" ? "capacity_grant" : undefined).then((r) => r === "delivered" || r === "queued", () => false), // the launch queue's notices (capqueue.ts)
		alive: () => (cwds.size ? new Set(cwds.keys()) : undefined), // every session of the reading, a main of another Herdr slot's too
		...o.over,
	}, sampler ? sampler.latest()?.sample.level ?? null : undefined);
	// A red held 30 minutes is told to the head tower with the top memory (rednotice.ts): beside the look, never awaited by it, as its `ps` may take seconds.
	const red = o.over && !o.red ? undefined : createRedNotice({ dir: capDir(boardDir), now: o.now, log: o.log, head: () => o.towers()?.head.status()?.workspace !== undefined, tellHead, sessions: () => known, ramBytes: totalmem(), ...o.red });
	let busy = false;
	const tick = () => {
		if (busy) return;
		busy = true;
		void watch.tick().then((dev) => void (dev && red?.look(dev, watch.slept()))).catch((error: Error) => o.log("capacity-error", { text: error.message.slice(0, 200) })).finally(() => (busy = false));
	};
	const unsubscribe = o.cars?.book.onState(() => { void pool.kick().catch((error: Error) => o.log('wait-error', { text: error.message.slice(0, 200) })); });
	const timer = setInterval(tick, o.every ?? 60_000);
	timer.unref?.();
	tick();
	return () => (unsubscribe?.(), clearInterval(timer), sampler?.stop());
}
