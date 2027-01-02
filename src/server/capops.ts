import { statSync } from "node:fs";
import { availableParallelism, homedir, loadavg, totalmem } from "node:os";
import { join } from "node:path";
import { armedLoop, wakesItself } from "../armedloop.ts";
export { armedLoop };
import { lineEntries } from "../boardline.ts";
import { capDir, type MainFacts, readBudget, readCaps, readStale } from "../capacity.ts";
import { readAdjust } from "../capadjust.ts";
import type { WatchFact } from "../snooze.ts";
import type { LineReading } from "../lineboard.ts";
import { type HerdrRun, panes as herdrPanes, type Session, workspaces as herdrWorkspaces } from "../herdr.ts";
import { readHolds } from "../link/holds.ts";
import { AWAY_CAP_HINT, HELD_CAP_HINT, HELD_STANDING_HINT, MAIN_CAP_HINT, SNOOZE_HINT } from "../moments.ts";
import {living} from './living.ts';
import { commanding, sessionMark, subagentsOfAll } from "../netdata.ts";
import { nameOf, netMembers } from "../reach.ts";
import { shipTab } from "../ship/events.ts";
import { type AllySeen, type CapDeps, type CapEvent, createCapWatch, loadOf } from "./capwatch.ts";
import { startLoadSampler } from "./loadsampler.ts";
import { noticeTower, stallTarget } from "./stallops.ts";
import { shipSlips } from "../ship/fate.ts";
import { diskFate } from "./carfate.ts";
import { promotionWorkspace } from "./promotewatch.ts";
import { createPoolWatch } from "./poolwatch.ts";
import { createRedNotice, type KnownSession, type RedNoticeDeps } from "./rednotice.ts";
import { poolRound, type PoolRound } from "../pool/round.ts";
import { type JobMeter, metered } from "./costmeter.ts";
import type { Item } from "../pool/rule.ts";
import { autoLook, type PlaceDeps, syncRemote } from "../pool/place.ts";
import { inTestRun } from "./testguard.ts";
import { readTowerRuns } from "./towerruns.ts";
import { createWorked } from "./worked.ts";
import { type LocalNet, wrapHeld } from "../factory.ts";
import { waitedOut, wrapLists } from "./wraplist.ts";
import type { Towers } from "./towertypes.ts";
export { createMainActivity } from "./mainactivity.ts";
export { workerPointsOf } from "./workerwire.ts";

// The server's side of the capacity watch (capwatch.ts): what it reads of this machine (pi-intercom's list, Herdr's panes, the board and capacity files, the load, `capacity.budget`), and whom it tells:
// the tower of the main's workspace (as the stall watch finds it), this device's standing main, and for `under` and `stale` the main itself. Kept out of main.ts.


/** `runs`: only on an unattended device, the runs a main's host record holds open, by its capacity file (`living`).
 * The live mains and trains of one reading, and the tabs of the ship list (src/ship/tabs.ts), which count a point each as a train does; the mains with every running subagent of each main's pane (no dashboard limit), when its session file last moved (and its own last move there, `worked`), and when its board entry was written. */
export function mainFacts(sessions: Session[], ps: Awaited<ReturnType<typeof herdrPanes>>, boardDir: string, now: number, mtime: (file: string) => number | undefined, background?: (session: string, pane: string | undefined) => ReturnType<typeof wakesItself>, selfPoints?: ReadonlyMap<string, number>, watches?: (session: string) => WatchFact[], worked?: (file: string, mtime: number) => number | null | undefined, runs?: (session: string) => readonly string[] | undefined): MainFacts[] {
	const kids = subagentsOfAll(ps, now, Infinity), entries = new Map(lineEntries(boardDir, now).map((e) => [e.session, e.updated]));
	return netMembers(sessions, ps).filter((m) => m.role === "main" || m.role === "train").map((m): MainFacts => {
		const pane = ps.find((p) => p.pane_id === m.s.herdrLocation?.paneId), all = m.role === "main" ? kids(pane).filter((r) => !r.ended) : [], { live: subs, dead } = runs ? living(all, ps, runs(m.s.id), now, mtime) : { live: all, dead: [] }, mark = sessionMark(m.s, pane), file = pane?.agent_session?.value;
		const moved = file ? mtime(file) : undefined, own = file && moved !== undefined && m.role === "main" ? worked?.(file, moved) : undefined, written = entries.get(m.s.id);
		const opener = pane?.tokens?.sb_opened_by;
		const manual = m.role === "main" && (m.duty ?? "coordinator") === "coordinator" && !opener;
		return {
			...(manual && { manual: { pid: m.s.pid } }), ...(opener?.startsWith("link:") && { openedFor: opener.replace(/^(link:)+/, "") }), session: m.s.id, name: nameOf(m.s), workspace: m.workspace.id, ...(m.workspace.label ? { workspaceLabel: m.workspace.label } : {}), ...(m.tab.label ? { tab: m.tab.label } : {}), role: m.role === "train" ? "train" : "main", state: mark, ...(pane?.agent_status ? { paneStatus: pane.agent_status } : {}), commanding: commanding(mark, subs.map((r) => r.mark)) === "commanding",
			...(m.role === "main" ? ((b) => (b === "dead" ? { deadMonitors: true as const } : b ? { background: true, ...(b === "far" ? { farLoops: true as const } : {}) } : {}))(background?.(m.s.id, pane?.pane_id)) : {}), ...(dead.length ? { dead: dead.flatMap((r) => (r.id !== undefined ? [{ id: r.id, name: r.text }] : [])) } : {}), ...(m.duty ? { duty: m.duty } : {}), ...(m.duty === "worker" && selfPoints?.has(m.s.id) ? { selfPoints: selfPoints.get(m.s.id)! } : {}), workers: subs.map((r) => r.text), ...((ids) => (ids.length ? { kids: ids } : {}))(m.role === "main" ? kids(pane).flatMap((r) => (r.id ? [r.id] : [])) : []), writers: subs.filter(r => r.agent === "writer").map(r => r.text), ...(moved !== undefined ? { fileMtime: moved } : {}), ...(typeof own === "number" ? { worked: own } : own === null ? { movedUnknown: true as const } : {}), ...(written !== undefined ? { entryUpdated: written } : {}), ...(m.role === "main" && watches ? { watches: watches(m.s.id) } : {}),
		};
	}).concat(sessions.filter((s) => shipTab(s.id)).map((s) => ({ session: s.id, name: nameOf(s), workspace: s.herdrLocation?.workspace?.id ?? "", role: "train", state: "working", commanding: false, workers: [] })));
}

import type { Cars } from './carops.ts';
import { endOf } from "../train/cars.ts";
export interface StartCap {
	meter?: JobMeter;
	cars?: Cars;
	stateDir: string;
	now(): number;
	log(event: string, facts: Record<string, string | number | boolean>): void;
	run: HerdrRun;
	sessions(): Promise<Session[]>;
	towers(): Pick<Towers, "status" | "head" | "runs"> | undefined;
	unattended(): boolean;
	autoOn?(): boolean;
	monitorPanes(): Set<string>;
	/** An unattended device's way to the standing main of its delegate device (linkwaitsops.ts `toDelegate`). */
	toDelegate?: CapDeps["toDelegate"];
	/** Whether that device may read of a main (linkwaitsops.ts `delegateHears`). */
	delegateHears?: CapDeps["delegateHears"];
	reportOn?():boolean;
	poolReady?(woke:boolean):boolean;
	/** The session's `boss_watch` watches (server/watches.ts `facts`), which hold its stale reminder until their first change (docs/specs/2026-11-28-stale-snooze.md). */
	watches(session: string): WatchFact[];
	/** This server's reading of the resource lines (linewatch.ts), when it keeps one. */
	lines?(): readonly LineReading[] | undefined;
	/** The ally devices the link holder has heard of (none without Straw Link). */
	allies(): AllySeen[];
	/** The points of the workers opened for teammates' devices, by session (their routes). */
	workerPoints?(): Map<string, number>;
	/** The sessions and panes of the minute's reading, for the look at the pieces of work (worklook.ts). */
	work?(net: LocalNet): void;
	/** Latest capacity reading for the Link reporter; no second scan. */
	activity?(facts: MainFacts[], scope: ReadonlyMap<string, { cwd: string; name: string }>): void;
	/** One intercom message from the server to a live session (boardpanel.ts `tellVia`), under its own kind or `kind`. */
	tellSession(session: string, text: string, kind?: "capacity_grant" | "dispatch", o?: { noWake?: boolean; item?: string }): Promise<unknown>;
	/** Tower dispatch (docs/specs/2026-12-11-tower-dispatch.md §4 step 4, §7): the requester tower (by identity) expects a main's milestone; a dispatch outcome goes into the placing tower's logbook. */
	expectFor?(tower: string, main: string): void; bookFor?: import("./dispatch.ts").LookHost["book"];
	/** The work pool's placement across devices (poolwire.ts `placeOf`), while a link holder runs: the minute's `auto` look pushes with it. */
	place?(): PlaceDeps | undefined;
	/** The box's side (poolbox.ts): what ended here goes home, a worker item waiting for a tower is tried again. */
	box?: { tick(round: PoolRound, held: (it: Item) => boolean, bookUnread: boolean): Promise<void> };
	/** This server's intercom id, the sender of its notices: a main's taking of a stale notice is told apart by it (worked.ts, r2-F003). */
	from?: string;
	/** The seams of a test; in a test run there is no watch without them. */
	over?: Partial<CapDeps>;
	/** The red notice's seams (rednotice.ts); with `over` and none of these, a test's watch has no red notice, so it runs no `ps`. */
	red?: Partial<RedNoticeDeps>;
	every?: number;
}

/** Tells an event: as a notice to the tower that hears of the main's workspace (the head tower for an ally device), to this device's standing main, and to the event's own main (`under`, `stale`)
 *  once, even on standing duty; only the owner gets instructions about permission. A device hold's (docs/specs/2026-11-26-device-hold.md): the coordinators of `also` too, `mainOnly` to the main alone, and a held box's `stale` with the held hints. True when any took it. */
export async function tellCap(e: CapEvent, o: Pick<StartCap, "run" | "towers" | "tellSession" | "autoOn"> & Partial<Pick<StartCap, "stateDir" | "unattended">>, at: number, onMain?: () => void): Promise<boolean> {
	// A quota pause, and its resume, need nothing of a tower (docs/specs/2026-12-02-tower-direct.md §5, 3.4): the tower gets its copy only when nobody else took it (RV-F001: the tower wakes only when nobody is
	// found), or when `towerRuns.direct` is off for every kind.
	// A question about waits is the main's and the standing main's (boss 2026-12-25): the tower hears of it on the same terms.
	const quiet = e.kind === "waits" || (e.kind === "quota" || e.kind === "resumed") && (o.stateDir === undefined || Object.values(readTowerRuns(o.stateDir).direct).some(Boolean));
	// The stale reminder's own copy offers its snooze (docs/specs/2026-11-28-stale-snooze.md): the main alone can snooze it.
	const hint = () => e.held ? HELD_CAP_HINT : e.subjectStanding || o.autoOn?.() || o.unattended?.() ? AWAY_CAP_HINT : MAIN_CAP_HINT;
	const textFor = (session: string) => (session === e.main ? `${e.mainText ?? `${e.text}${hint()}`}${e.kind === "stale" ? SNOOZE_HINT : ""}` : session === e.standing && e.held ? `${e.text}${HELD_STANDING_HINT}` : e.text);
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
	const boardDir = join(o.stateDir, "board"), worked = o.from !== undefined ? createWorked(o.from, undefined, undefined, o.unattended) : undefined, cwds = new Map<string, string>();
	let known: (KnownSession & { id: string })[] = []; // the sessions of the last reading with their folders, the red notice's owners
	const tellHead = async (text: string, key: string) => { const t = o.towers(), to = t?.head.status()?.workspace; return to !== undefined && t!.runs.notice(to, text, key); };
	// The work pool's look rides on the same minute (poolwatch.ts): the sessions alive and their folders come from the reading the mains were made of.
	const pool = createPoolWatch({ ...(o.cars?.waitDelivery && { waitCars: () => o.cars!.book.waitCars(), slips: () => [...o.cars!.book.slips(), ...shipSlips(o.stateDir)], fate: (link: string) => o.cars!.book.fate(link) ?? diskFate(o.stateDir, link), todoFate: (ref: string) => o.cars!.book.todoFate(ref), settles: (session: string) => o.cars!.todos?.settles(session) ?? false, waitDelivery: o.cars.waitDelivery }), unread: () => o.cars?.book.unread !== undefined, stateDir: o.stateDir, now: o.now, log: o.log, autoOn: o.autoOn, tell: (to, text) => o.tellSession(to, text).then((r) => r === "delivered" || r === "queued", () => false), budget: () => readBudget(o.stateDir), live: () => new Set(cwds.keys()), cwdOf: (id) => cwds.get(id) || undefined,
		tellTower: async (workspace, text, key, promoteKey) => {
			const t = o.towers();
			if (!t) return false;
			const served = t.status().map(r => r.workspace);
			const to = promoteKey ? promotionWorkspace(promoteKey, workspace, served, net?.ps ?? [])
				: stallTarget(workspace, await herdrWorkspaces(o.run).catch(() => []), served, t.head.status()?.workspace);
			return to !== undefined && t.runs.notice(to, text, key);
		},
		offer: (to, text, item) => o.tellSession(to, text, "dispatch", { item }).then((r) => r === "delivered" || r === "queued", () => false),
		tellHead, note: (to, text) => o.tellSession(to, text, undefined, { noWake: true }).then((r) => r === "delivered" || r === "queued", () => false),
		towerWorkspace: (id) => ((t) => t?.status().find((r) => r.id === id)?.workspace ?? (t?.head.status()?.id === id ? t.head.status()?.workspace : undefined))(o.towers()),
		nameOf: (id) => known.find((k) => k.id === id)?.name, ...(o.expectFor ? { expect: o.expectFor } : {}), ...(o.bookFor ? { book: o.bookFor } : {}),
		ledgerMoves: join(process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"), "todo-ledger", "moves"), auto: async (round, held, bookUnread) => { const p = o.place?.(); if (p) { await autoLook(p, round, held); await syncRemote(p, round); } await o.box?.tick(round, held, bookUnread); return 0; },
		cancelPush: async (a, item) => { const p = o.place?.(); return p ? (await p.send(a.team, a.device, { op: "cancel", pushId: a.pushId, item }), true) : false; } });
	// The local load monitor (loadsampler.ts) samples once a minute on its own timer; the watch reads its latest sample (a test's seams bring their own load).
	const sampler = o.over ? undefined : startLoadSampler({ dir: join(capDir(boardDir), "load"), now: o.now, log: o.log });
	let net: LocalNet | undefined;
	const watch = createCapWatch({
		dir: capDir(boardDir), stateDir: o.stateDir, lines: () => o.lines?.()?.map((r) => r.look), now: o.now, mono: () => performance.now(), every: o.every ?? 60_000, log: o.log, budget: () => readBudget(o.stateDir), adjust: () => ((a) => a && (({ v: _v, ...rest }) => rest)(a))(readAdjust(o.stateDir)), stale: () => readStale(o.stateDir), unattended: o.unattended, allies: o.allies,
		load: (slept) => loadOf(sampler?.latest(), o.now(), () => ({ load1: loadavg()[0] ?? 0, cores: availableParallelism() }), process.platform, performance.now(), slept), holds: () => readHolds(join(o.stateDir, "link"), o.now()),
		reportOn:o.reportOn, ...(o.toDelegate && { toDelegate: o.toDelegate }), ...(o.delegateHears && { delegateHears: o.delegateHears }), leftOpen: (session) => wrapHeld(o.stateDir, session),
		// A slip that has not ended, also one a restart holds without its answer: its main waits for a car.
		cars: () => new Set([...(o.cars?.book.slips() ?? []), ...shipSlips(o.stateDir)].flatMap((s) => (s.life && endOf(s.life.file) ? [] : [s.from]))),
		mains: async () => {
			const sessions = await o.sessions(), panes = await herdrPanes(o.run), monitors = o.monitorPanes(), now = o.now(), files = new Map(readCaps(capDir(boardDir), now, true).map((c) => [c.session, c])), within = readStale(o.stateDir).attendedMs;
			cwds.clear();
			for (const x of sessions) cwds.set(x.id, panes.find((p) => p.pane_id === x.herdrLocation?.paneId)?.cwd ?? "");
			known = sessions.map((x) => ({ id: x.id, name: nameOf(x), cwd: cwds.get(x.id) || x.cwd || "" }));
			const facts = mainFacts(sessions, panes, boardDir, now, (file) => { try { return statSync(file).mtimeMs; } catch { return undefined; } },
				(id, pane) => wakesItself(join(homedir(), ".pi", "loops"), id, now, (pane !== undefined && monitors.has(pane)) || files.get(id)?.background?.kind === "monitor", within), o.workerPoints?.(), o.watches, worked, o.unattended() ? (id) => files.get(id)?.runs : undefined);
			// The same pane facts as the ally board, kept in memory only. Never substitute a session id for a missing name.
			const mains = new Set(panes.filter(p => p.tokens?.sb_role === "main").map(p => p.pane_id));
			o.work?.({ sessions, ps: panes });
			o.activity?.(facts, new Map(sessions.flatMap(x => mains.has(x.herdrLocation?.paneId ?? "") && cwds.get(x.id) ? [[x.id, { cwd: cwds.get(x.id)!, name: x.name ?? "" }] as const] : [])));
			net = { sessions, ps: panes };
			return facts;
		},
		wrapLists: async (facts, caps, now) => { if (net) (await wrapLists(o.stateDir, net, facts, caps, now, o.tellSession), await waitedOut(o.stateDir, net, facts, caps, now, (workspace, text, key) => noticeTower(workspace, text, key, o.run, o.towers()))); },
		tell: (e, onMain) => tellCap(e, o, o.now(), onMain), poolReady:o.poolReady, pool: metered(o.meter, "capacity-pool", (...args) => pool.tick(...args)),
		poolItems: metered(o.meter, "capacity-read", async () => {
			const round = poolRound(o.stateDir), reading = await round.device();
			return reading && { ...reading, round };
		}),
		grant: (session, text, kind) => o.tellSession(session, text, kind === "grant" ? "capacity_grant" : undefined).then((r) => r === "delivered" || r === "queued", () => false), // the launch queue's notices (capqueue.ts)
		alive: () => (cwds.size ? new Set(cwds.keys()) : undefined), // every session of the reading, a main of another Herdr slot's too
		...o.over,
	}, sampler ? sampler.latest()?.sample.level ?? null : undefined);
	// A red held 30 minutes is told to the head tower with the top memory (rednotice.ts): beside the look, never awaited by it, as its `ps` may take seconds.
	const red = o.over && !o.red ? undefined : createRedNotice({ dir: capDir(boardDir), now: o.now, log: o.log, head: () => o.towers()?.head.status()?.workspace !== undefined, tellHead, sessions: () => known, ramBytes: totalmem(), ...o.red });
	const look = metered(o.meter, "capacity-tick", () => watch.tick());
	let busy = false;
	const tick = () => {
		if (busy) return;
		busy = true;
		void look().then((dev) => void (dev && red?.look(dev, watch.slept()))).catch((error: Error) => o.log("capacity-error", { text: error.message.slice(0, 200) })).finally(() => (busy = false));
	};
	const unsubscribe = o.cars?.book.onState(() => { void pool.kick().catch((error: Error) => o.log('wait-error', { text: error.message.slice(0, 200) })); });
	const timer = setInterval(tick, o.every ?? 60_000);
	timer.unref?.();
	tick();
	return () => (unsubscribe?.(), clearInterval(timer), sampler?.stop());
}
