import type { Live, Towers, TowerRow, TowersOptions } from "./towertypes.ts";
import { headModel, isHead, isSub, towerModel, workspaces } from "../herdr.ts";
import { keepWorkspace } from "../sbcore/view.ts";
import { herdrOperations } from "../terminal/herdr.ts";
import type { ClosePane } from "../terminal/operations.ts";
import { subagentsOfAll } from "../netdata.ts";
import { inQueue } from "../queued.ts";
import { nameOf } from "../reach.ts";
import { trustDir } from "../trust/files.ts";
import { leadOpen } from "./leadopen.ts";
import { towerId } from "./record.ts";
import { createHead } from "./head.ts";
import { routeCommand } from "./commandroute.ts";
import { parkedRows, parkedText, parkOpen, showParked, type Target } from "./autotower.ts";
import { createStanding } from "./standing.ts";
import { createKids } from "./runkids.ts";
import { resolvePi } from "./runchild.ts";
import { digestOf, headLabel, openCards, waitList, waitRows } from "./waitlist.ts";
import { poolLaunches, poolWorkerDoor, workerEndsOf } from "./workerwire.ts";
import { openTower } from "./opentower.ts";
import { dropOpened, readRoutes, setStop } from "./allyroute.ts";
import { createRevoker, type OpenedMain } from "./revoke.ts";
import { createUnitStop, kindOfPane, type MainFact } from "./unitstop.ts";
import { createRuns, type Runs } from "./runs.ts";
import { sessionsRoot } from "./bossconv.ts";
import { namedOnly, unforwardedSlip, unforwardedWait } from "./runevents.ts";
import { allyReceipts } from "./linkreceipts.ts";
import { localeOf } from "../locale.ts";
import { pressRule } from "./ruleops.ts";
import { lateNotice, pressRequest } from "./waitpress.ts";
import { commandSettle, reopenRequest, settleRequest } from "./waitsettle.ts";
import { noteWaitAnswer, sheetReplyCheck, waitReply } from "./waitanswer.ts";
import { type Entry, memoryRequest } from "./towermemory.ts";
import { readTowerRuns } from "./towerruns.ts";
import { createGate } from "./towergate.ts";
import { rotatedTo } from "../rotationmarks.ts";
import { handovers, successorOf } from "../peertargets.ts";
import { appendQuiet, HEAD_KEY, queueLength, towerDir, unbindDir } from "./towerstore.ts";
import { createTowersCore, RECOVER_MS, REGISTER_WAIT_MS } from "./towercore.ts";
import { createTowerRef } from "./towerref.ts";
import { createTowerIdentity } from "./toweridentity.ts";
import { createTowerSeat } from "./towerseat.ts";
import { createTowerStart } from "./towerstart.ts";
import { createTowerRunTool } from "./towerruntool.ts";

// The tower service without runs (docs/specs/2026-10-26-sb-backend.md, The tower service; build step B4), behind `towerRuns.enabled`. The server stands in for a workspace's tower:
// it makes the tower tab with a standing pane that sits at its shell prompt, registers the tower identity (`sb-tower-<workspace>`, with a cwd of its own) with pi-intercom, writes
// the tokens the guard, `tower_list`, the dashboard, and the sidebar find the tower by, finds the tab again after a Herdr restart, watches the head workspace for the digest, and
// keeps the opener's ledger and the `close-main` channel. Each identity has one pi-intercom connection and one headless kit for opening, closing and sending.

export { RUN_SEND_CAP_MS } from "./towercore.ts";
export function createTowers(o: TowersOptions, close?: ClosePane): Towers {
	const terminal = o.terminal, closePane = close ?? terminal?.closePane.bind(terminal) ?? herdrOperations(o.cfg.run).closePane;
	const core = createTowersCore(o, {
		get runs() { return runs; },
		get proven() { return proven; },
		get standing() { return standing; },
		get renew() { return renew; },
		get stow() { return stow; },
		get unstow() { return unstow; },
		get workerEnds() { return workerEnds; },
		get gate() { return gate; },
		get residentOf() { return residentOf; },
		get adopt() { return adopt; },
		get release() { return release; },
		get publish() { return publish; },
		get cardsFor() { return cardsFor; },
		get refOf() { return refOf; },
		get holds() { return holds; },
		get cardsElsewhere() { return cardsElsewhere; },
		get locate() { return locate; },
		get lose() { return lose; },
		get untab() { return untab; },
		get follow() { return follow; },
		get readopt() { return readopt; },
		get settled() { return settled; },
		get register() { return register; },
		get prove() { return prove; },
		get herdrChanged() { return herdrChanged; },
		get look() { return look; },
		get revoker() { return revoker; },
		get reseat() { return reseat; },
		get need() { return need; },
		get forgetClosed() { return forgetClosed; },
		get tellParked() { return tellParked; },
		get ensure() { return ensure; },
	});
	const { slot, run, sleep, now, log, services, headLive, cfg, headless, noteHead, isHeadL, error, tabless, opening, timers } = core;
	const { allyPort, refOf } = createTowerRef(core);
	const runs: Runs = createRuns({ meter: o.meter, slot, run, sleep, now, log, sessions: sessionsRoot(core.o.env), enabled: core.o.enabled, max: () => readTowerRuns(slot.stateDir).max, retryLoadLimit: () => readTowerRuns(slot.stateDir).retryLoadPerCore, trustDir: trustDir(slot.stateDir), model: () => towerModel(slot.stateDir), headModel: () => headModel(slot.stateDir), ...(allyPort ? { ally: allyPort } : {}), unforwarded: async (run, ws) => unforwardedWait(slot, ws, run, await core.o.sessions().then((x) => new Set(x.map((s) => s.id)), () => undefined), (event, facts) => log.line(event, facts), keptWait), unforwardedSlip: async (run, ws) => unforwardedSlip(slot, ws, run, { live: await core.o.sessions().then((x) => new Set(x.map((s) => s.id)), () => undefined), startedAt: core.o.startedAt, log: (event, facts) => log.line(event, facts) }), namedOnly,
		kids: createKids({ port: { on: () => readTowerRuns(slot.stateDir).headless, pi: () => resolvePi(core.o.env, readTowerRuns(slot.stateDir).pi), env: core.o.env, herdr: slot.herdr, dir: (ws) => towerDir(slot, ws), ...core.o.kidsPort }, log, now }),
		towerHealth: async (ws, runId, state) => {
			const l = services.get(ws), h = headLive(), key = `tower-health:${runId}:${state}`;
			const text = `Tower ${l?.record.label ?? ws} (${ws}) ${state === "held" ? "is held after repeated run failures. Its queue is kept." : "has recovered: a run finished successfully."}`;
			// A full head queue must not prevent the workspace's mains from hearing about the failure.
			try {
				if (!h || !runs.notice(h.record.workspace, text, key)) appendQuiet(slot, HEAD_KEY, { kind: "notice", text, at: new Date(now()).toISOString(), messageId: key });
			} catch (cause) { error("tower-health", String(cause)); }
			if (!l?.control || !l.reach || l.stopped) return;
			const net = await l.reach.read();
			const mainPanes = new Set(net.ps.filter(p => p.workspace_id === ws && p.tokens?.sb_role === "main").map(p => p.pane_id));
			await Promise.all(net.sessions.filter(s => s.herdrLocation?.workspace?.id === ws && mainPanes.has(s.herdrLocation.paneId ?? "")).map(async s => {
				if (!await l.control!.notify(s.id, { text, key, state })) log.line("tower-health-not-taken", { workspace: ws, session: s.id, state });
			}));
		},
		allyEnded: (end) => allyReceipts({ slot, now, unattended: () => core.o.unattended?.() === true, answered: (run, ask) => answered.has(run, ask), label: () => core.o.ally?.selfLabel?.() ?? "the box", log: (event, facts) => log.line(event, facts), send: (ws, device, text, inReplyTo) => core.o.link ? core.o.link({ op: "send", device, text, reply: false, inReplyTo }, services.get(ws)?.record.id ?? "", true) : Promise.reject(new Error("no link holder")) })(end), ...core.o.runs }, terminal);
	const gate = createGate({ slot, now, sleep, lines: core.lines, log: (event, facts) => log.line(event, facts), notice: (workspace, text, key) => runs.notice(workspace, text, key) });
	const standing = createStanding({ meter: o.meter, run, api: cfg.api, world: cfg.world, sleep, now, log, command: core.o.promptCommand ?? (() => undefined), timers: core.o.standing, ...(core.o.standingWait ? { wait: core.o.standingWait } : {}), ...(core.o.runs?.platform ? { platform: core.o.runs.platform } : {}), ...(core.o.runs?.alive ? { alive: core.o.runs.alive } : {}), locale: () => localeOf(core.o.env, slot.stateDir), attended: () => !core.o.unattended?.(), once: () => headless() });
	const { release, publish, register, retryWaits, dropWaits, answeredWait, keptWait } = createTowerIdentity(core);
	const launches = poolLaunches(now);
	const { proven, renew, stow, unstow, untab, follow, readopt, settled, holds, locate, lose, prove, herdrChanged, look, reseat, unseat } = createTowerSeat(core, closePane, launches.keeps);
	const { residentOf, adopt, activate, answer, ensure, openHeadless, tabToShow } = createTowerStart(core, closePane);

	// --- the head tower ------------------------------------------------------------------------------------------------------------------------------------------------------

	const head = createHead<Live>({
		slot, run, workspaces: terminal, api: cfg.api, env: core.o.env, log, sleep, now, registerMs: core.o.registerMs ?? REGISTER_WAIT_MS, enabled: core.o.enabled, stopped: () => core.n.stopped, activate, live: headLive,
		holder: (workspace) => { const l = services.get(workspace); return l && !l.stopped ? l : undefined; }, recovering: () => now() < core.n.recoverUntil,
		locate, prove: (l, pane) => prove(l, pane), lose, adopt: (record) => adopt(record, true, true),
		answer: (l, opened) => ({ ...answer(l, opened), tab: l.record.tab, pane: l.record.pane }),
	});
	const ensureHead = async () => {
		await settled(HEAD_KEY); // a head service that moves or ends is no head that is missing
		const got = await head.ensure();
		if (got.opened) noteHead("head tower opened");
		return got;
	};
	const row = (l: Live): TowerRow => ({ workspace: l.record.workspace, label: l.record.label, id: l.record.id, state: l.state, queue: queueLength(slot, l.record.workspace), ...(runs.status(l.record.workspace) ? { service: runs.status(l.record.workspace)! } : {}) });

	const need = (workspace: string, forHead = false) => {
		const l = services.get(workspace);
		if (!l || l.stopped) throw new Error(`The sb server stands in for no tower of workspace ${workspace}`);
		// The head opens no tabs (HT-D2) and closes no mains: it forwards to the workspace towers, which do (HH1-F006). Its run's own tools come through here with `forHead`.
		if (isHeadL(l) && !forHead) throw new Error(`${l.record.label} is the head tower's workspace: it opens and closes no mains, a workspace tower does`);
		if (l.state !== "live" || (!forHead && (!l.open || !l.control))) throw new Error(`The tower of workspace ${workspace} is not registered with pi-intercom yet (${l.state})`);
		return l;
	};
	/** A main that accepted the close has no use for its opened route (a main the boss closes is let go when the next one opens, or after a week). A route file that cannot be written does not undo the close. */
	const forgetClosed = <T extends { main?: string }>(ws: string, closed: T): T => { try { if (closed.main) dropOpened(slot, ws, closed.main, now()); } catch (cause) { error("ally-route", (cause as Error).message); } return closed; };
	/** The mains ally runs opened end with their controller's dispatch (revoke.ts): asked to quit as `boss_close_main` asks, the admins told through the same notice channel as a run's end. */
	/** The `opened` rows of every live service: a main an ally run opened for a device, with the stop the box accepted for it, if any. */
	const openedRows = (): OpenedMain[] => (core.o.ally ? [...services.values()].filter((l) => !l.stopped && l.state === "live" && l.control && !isHeadL(l)).flatMap((l) => readRoutes(slot, l.record.workspace, now()).filter((r) => r.kind === "opened").map((r) => ({ workspace: l.record.workspace, label: l.record.label, main: r.to, name: r.name, device: r.device, deviceLabel: r.label, team: r.team, ...(r.level ? { level: r.level } : {}), ...(r.pane ? { pane: r.pane } : {}), ...(r.worker ? { worker: true as const } : {}), ...(r.stop ? { stop: r.stop } : {}) }))) : []);
	const workerEnds = workerEndsOf({ slot, now, log, ...(core.o.link ? { link: core.o.link } : {}), live: () => [...services.values()].filter((l) => !l.stopped && l.state === "live" && l.control && !isHeadL(l)), forget: (ws, main) => void forgetClosed(ws, { main }), notice: (ws, text, key) => void runs.notice(ws, text, key) });
	const revoker = createRevoker({
		opened: openedRows,
		known: (team) => core.o.ally?.known?.(team) ?? true, standing: (device, team) => core.o.ally?.standing(device, team),
		close: async (workspace, main, mode) => void (await need(workspace).control!.closeMain(main, mode === "interrupt" ? { interrupt: true } : undefined)), paneGone: async (workspace, pane) => { if (!pane) return false; try { const net = await need(workspace).reach!.read(); return !net.ps.some((p) => p.pane_id === pane); } catch { return false; } }, // Herdr's listing is the second witness that a main is gone; no pane or a failed read confirms nothing
		forget: (workspace, main) => void forgetClosed(workspace, { main }), signal: (s) => core.o.runs?.signal?.(s), log: ({ event, ...rest }) => log.line(String(event), rest as Record<string, string>),
		label: (team, device) => core.o.ally?.label?.(team, device) ?? device.slice(0, 6), audit: (entry) => core.o.ally?.audit?.(entry),
	});
	/** A remote stop (unitstop.ts): which main and whose is decided from the route table, the roster, and the main's pane token; an accepted stop is written on the route and the revoker sweeps at once. */
	const unitStop = createUnitStop({
		box: () => core.o.ally?.box?.(), opened: openedRows, admin: (team, device) => core.o.ally?.admin?.(team, device) ?? false,
		witness: async (row) => {
			const net = await need(row.workspace).reach!.read(), session = net.sessions.find((x) => x.id === row.main);
			const token = net.ps.find((p) => p.pane_id === (session?.herdrLocation?.paneId ?? row.pane))?.tokens?.sb_opened_by;
			return { ...(typeof token === "string" && token.startsWith("link:") ? { device: token.replace(/^(link:)+/, "") } : {}), ...(session ? { name: nameOf(session) } : {}) };
		},
		record: (row, stop, name) => setStop(slot, row.workspace, row.main, stop, now(), name), sweep: () => void revoker.sweep(true), signal: (s) => core.o.runs?.signal?.(s),
		tell: async (team, device, notice) => { if (!core.o.ally?.tell) throw new Error("This server has no link holder to tell the sender"); await core.o.ally.tell(team, device, notice); },
		label: (team, device) => core.o.ally?.label?.(team, device) ?? device.slice(0, 6), audit: (entry) => core.o.ally?.audit?.(entry), now,
	});
	const mains = async (): Promise<MainFact[]> => {
		const out: MainFact[] = [], rows = openedRows();
		// The read is of the whole computer (the broker's sessions and Herdr's panes), so one serves every row.
		const net = rows[0] ? await need(rows[0].workspace).reach!.read().catch(() => undefined) : undefined;
		const kids = net && subagentsOfAll(net.ps, now()), waits = net ? inQueue(slot.stateDir, now()) : () => false;
		for (const row of rows) {
			const session = net?.sessions.find((x) => x.id === row.main);
			const pane = net?.ps.find((p) => p.pane_id === (session?.herdrLocation?.paneId ?? row.pane));
			const kind = kindOfPane(pane?.tokens);
			const rests = ["idle", "done"].includes(pane?.agent_status ?? "") && waits([row.main, ...kids!(pane).map((r) => r.id)]); // a controller reads idle from the state, and one that waits in a queue is not (queued.ts)
			out.push({ row, name: session ? nameOf(session) : row.name, state: rests ? "working" : pane?.agent_status ?? "unknown", ...(kind !== undefined ? { kind } : {}) });
		}
		return out;
	};
	const { answered, runToolFor, runApproveFor } = createTowerRunTool(core, answeredWait, terminal);

	// Auto mode and the towers (§6): the waits open when it turns on are parked, and a raiser is told once under `wait_parked`. The head's memory is read under its constant key while no head service stands, as the list reads it, so its parked cards go back (as `gone`) with the rest (AR-F002).
	const targets = (): Target[] => ((ts) => (ts.some((t) => t.head) ? ts : [...ts, { workspace: HEAD_KEY, label: headLabel(localeOf(core.o.env, slot.stateDir)), head: true as const }]))([...services.values()].map((l) => ({ workspace: l.record.workspace, label: l.record.label, ...(isHeadL(l) ? { head: true as const } : {}) })));
	const tellParked = async (workspace: string, entry: Entry): Promise<void> => {
		const raiser = entry.card?.from?.id, reach = services.get(workspace)?.reach;
		if (raiser && reach) await reach.post(raiser, parkedText(entry.id), "wait_parked", "session", false, undefined, undefined, { wait: entry.id });
	};
	const offAuto = core.o.auto?.onSwitch((change) => {
		if (!change.to.on || change.from.on) return;
		try {
			for (const { target, entry } of parkOpen(slot, now(), targets())) if (entry.parkedTold) void tellParked(target.workspace, entry).catch((cause: Error) => error("wait-parked", cause.message));
		} catch (cause) { error("wait-parked", (cause as Error).message); }
	});

	// The boss's waits for the list and the polls' digests (waitlist.ts): the head's memory is read under its constant key, a workspace's under its id.
	const autoView = () => ((v) => ({ on: v?.on === true, ...(v?.since ? { since: v.since } : {}) }))(core.o.auto?.view());
	const listed = (): Target[] => [...services.values()].filter((l) => !l.stopped && !isHeadL(l)).map((l) => ({ workspace: l.record.workspace, label: l.record.label }));
	/** The cards that make a stand-in wait (standin.ts `standinState`): a tower's own, the head's own at the head; the other towers' are only named on the head's (`cardsElsewhere`, AR-D2). An unreadable memory counts none. */
	const cardsFor = (l: Live): number => openCards(waitRows(slot, isHeadL(l) ? HEAD_KEY : l.record.workspace, now()).rows);
	const cardsElsewhere = (): number => listed().reduce((n, t) => n + openCards(waitRows(slot, t.workspace, now()).rows), 0);
	/**
	 * Quit tower. The standing pane is closed only while it is proven the tower's own (a new Herdr may have given its id to a pane of the boss's); an unproven one is left, and the service ends all the same.
	 * The pane alone, never the tab (boss 2026-11-27): a split of the boss's there stays, the panes of its ally runs close with their runs (`lose` ends them), and Herdr closes the tab its last pane leaves.
	 * The service may move meanwhile (its own closed pane seen as a lost tab, a tab found or made): the one that stands then is the one that ends, and its pane goes too.
	 */
	const quit = async (was: Live) => {
		const { workspace } = was.record, key = isHeadL(was) ? HEAD_KEY : workspace;
		let l: Live | undefined = was, shut: string | undefined;
		while (l && !tabless(l) && l.record.pane !== shut) {
			await settled(key);
			l = services.get(workspace);
			if (!l || l.stopped) break; // a server that stops adopts none again: nothing is left to wait for
			shut = l.record.pane;
			if (!tabless(l) && (l.seated || (await prove(l)) === "ours")) {
				await keepWorkspace(core.o.cfg.run, { env: core.o.env, stateDir: slot.stateDir }, workspace, l.record.pane).catch(() => {});
				if (await proven(l)) await closePane(l.record.pane).catch(() => {});
			}
			l = services.get(workspace);
		}
		if (l) await lose(l, "closed by the boss"); // else it ended meanwhile (its workspace closed, another Quit tower)
	};
	const api: Towers = {
		waitWorkspaces: () => ({ keys: [HEAD_KEY, ...listed().map(t => t.workspace)], complete: core.n.loadedAll && now() >= core.n.recoverUntil }),
		waitList: (only, own, history) => {
			const h = headLive();
			return waitList({ slot, now, locale: localeOf(core.o.env, slot.stateDir), auto: autoView }, listed(), h ? { at: h.record.workspace } : waitRows(slot, HEAD_KEY, now(), history).rows.length ? {} : undefined, only, own, history);
		},
		waitDigest: (workspace) => {
			const l = services.get(workspace);
			return l && !l.stopped ? digestOf(waitRows(slot, isHeadL(l) ? HEAD_KEY : workspace, now()).rows, core.o.auto?.view().on === true) : undefined;
		},
		parked: () => parkedRows(slot, now(), targets()),
		showParked: () => showParked(slot, now(), targets()),
		leadOpen: (ws, session, args) => leadOpen(slot, core.hub.need(ws, false), now, session, args),
		runTool: runToolFor,
		runApprove: runApproveFor,
		servedTowers: () => { const headless = readTowerRuns(slot.stateDir).headless; return [...services.values()].flatMap((l) => (l.stopped || isHeadL(l) || !l.record.cwd ? [] : [{ id: l.record.id, workspace: l.record.workspace, cwd: l.record.cwd, ...(headless && !l.record.pane ? {} : { sends: true as const }) }])); },
		retryWaits: () => retryWaits(), dropWaits,
		confirmed: (dialogId, allow) => runs.confirmed(dialogId, allow, (n) => core.o.allows?.noteRun(n)),
		memory: (workspace, json, via) => {
			// The head's constant key reaches head/ whether or not a head service stands (towerstore.ts `HEAD_KEY`).
			if (workspace !== HEAD_KEY && !services.has(workspace)) throw new Error(`The sb server stands in for no tower of workspace ${workspace}`);
			if (json.op === "sheet-reply") return sheetReplyCheck({ slot, now, autoOn: () => core.o.auto?.view().on === true }, workspace, json);
			if (json.op === "wait-noted" && via === "ask") return noteWaitAnswer(slot, workspace, now(), json);
			if (json.op === "settle" && json.command !== true) return settleRequest({ slot, now, log, successor: (id) => rotatedTo(slot.stateDir, id), away: autoView }, workspace, json, via);
			if (json.op === "press" || json.op === "wait-notice" || json.op === "reopen" || json.op === "settle" || json.op === "reply") {
				const l = workspace === HEAD_KEY ? headLive() : services.get(workspace);
				if (!l) return Promise.resolve({ status: 409, body: { error: "refused", reason: "The tower service is not running, so nothing can be pressed" } });
				const deps: import("./waitpress.ts").PressDeps = {
					slot, now, log, locale: localeOf(core.o.env, slot.stateDir), autoOn: () => core.o.auto?.view().on === true,
					live: async (id) => (await l.reach!.read()).sessions.some((x) => x.id === id),
					send: (to, text, wait) => l.reach!.post(to, text, "wait_card", "session", false, undefined, undefined, { wait }),
					boss: (text) => void runs.boss(l.record.workspace, text, "the boss (wait card)", { press: true }),
					...(core.o.waits ? { linkPress: (card: string, act: string) => core.o.waits!.pressed(workspace, card, act) } : {}),
					...(core.o.lend ? { lend: core.o.lend } : {}),
					rulePress: (ask, option, door, by, row) => pressRule(slot, now(), ask, option, door, by, row),
					...(core.o.shipPress ? { shipPress: core.o.shipPress } : {}),
					successor: id => successorOf(id, handovers(slot.stateDir), ""), // deliver to the current main; ordinary self-settlement above still needs a rotation
				};
				if (json.op === "reply") return waitReply(deps, workspace, json, via ?? "pi");
				if (json.op === "settle") return commandSettle({ ...deps, away: autoView }, workspace, json, via ?? "pi");
				return (json.op === "press" ? pressRequest : json.op === "reopen" ? reopenRequest : lateNotice)(deps, workspace, json, via);
			}
			return memoryRequest(slot, workspace, now(), json, log);
		},
		allyWaiting: (identity) => runs.pokeAllies(identity),
		activate,
		loaded: () => !core.o.enabled() || core.n.loadedAll,
		recovering: () => core.o.enabled() && (!core.n.loadedAll || now() < core.n.recoverUntil),
		ensure,
		async close(workspace) {
			const l = services.get(workspace);
			if (!l) throw new Error(`The sb server stands in for no tower of workspace ${workspace}`);
			const { id } = l.record, ended = quit(l);
			// An ask that comes from now on waits for this end, and for an older ask still under way (it fails): it opens anew.
			core.quits.set(workspace, { n: ++core.n.quits, over: Promise.allSettled([ended, opening.get(workspace)]) });
			await ended;
			return { workspace, id };
		},
		openMain: ({ workspace, localRun, request, sender, label, role }) => need(workspace).open!({ request, sender, ...(localRun ? { localRun } : {}), ...(label ? { label } : {}), ...(role ? { role } : {}) }),
		closeMain: async ({ workspace, query }) => forgetClosed(workspace, await need(workspace).control!.closeMain(query)),
		unitStop: (stop) => unitStop.handle(stop),
		mains,
		async takeover() {
			// A new Herdr server has no tokens and no pane environment: the tabs are looked for (for a minute, since a restore brings them back one by one), and the marks are written again.
			core.n.recoverUntil = now() + (core.o.recoverMs ?? RECOVER_MS);
			// Nothing proven of the panes holds in a new Herdr (a lost session's ids can name the boss's own shells): the look below proves each seat again, and until it does nothing is typed, marked, or woken.
			unseat();
			// Every pane is a fresh shell: the prompt that stood there is gone, and so is the label Herdr kept for it.
			standing.reset();
			// Runs that were live end with outcome `herdr-restart`, and claims are held until this has been processed (the wake protocol, step 2).
			runs.takeoverBegin();
			try {
				if (!core.n.activation) return;
				log.line("towers-takeover", { services: services.size });
				await look();
				for (const l of services.values()) if (l.state === "live") (await publish(l), standing.kick(l.record.workspace));
			} finally {
				await runs.takeoverEnd();
			}
		},
		stateOf: (workspace) => services.get(workspace)?.state,
		// A main closed from the page: its `opened` row goes, unless it carries a stop the box accepted: then the revoker lets it go, with the done audit and the notice, and is asked to sweep now. A row with no stop has neither waiting, and the revoker would never drop it if its device had dispatch again.
		forget(session) {
			let held: OpenedMain[] = [], sweep = false;
			try { held = openedRows().filter((r) => r.main === session); } catch (cause) { error("ally-route", (cause as Error).message); }
			for (const l of services.values()) {
				if (held.some((r) => r.workspace === l.record.workspace && r.stop)) sweep = true;
				else forgetClosed(l.record.workspace, { main: session });
			}
			if (sweep) void revoker.sweep(true);
		},
		owns: (id) => [...services.values()].some((l) => l.record.id === id),
		sweepParked: core.deadWatch.kick,
		reportDeaths:()=>listed().flatMap(t=>core.deadWatch.rows(t.workspace)),
		reviveReport:async(ws,session,delegate,key)=>{
			const service=services.get(ws);
			if(!service?.revive||service.stopped||service.state!=='live'||isHeadL(service))throw Error('Workspace opener unavailable');
			await service.revive({session,reason:'Resume open box work',report:{delegate,key}});
		},
		poolWorker: (w) => launches.open(w, selected => poolWorkerDoor({ selected, slot, live: () => [...services.values()].filter((l) => !l.stopped && !l.renewing && l.state === "live" && l.client?.isConnected() && !isHeadL(l)), answered, o: core.o, now, log, run, tower: (project) => void openTower({ run, workspaces: terminal, towers: () => api, now, home: core.o.env.HOME ?? "", agentDir: core.o.env.PI_CODING_AGENT_DIR ?? "" }, project, undefined, core.o.unattended?.() !== true).catch((cause: Error) => error("pool-tower", cause.message)) }, w)), // a pool item's worker, by code (Phase C)
		watchSend: async (workspace, session, text, facts) => ((l) => (l && l.state === "live" && !l.stopped && !isHeadL(l) && l.control ? l.control.notify(session, { text, ...facts }) : Promise.resolve(false)))(services.get(workspace)),
		async viewExisting(ws, holder) {
			await activate();
			const target = (await workspaces(run)).find(w => w.workspace_id === ws);
			if (!target || isSub(target) || isHead(target) || target.tokens?.tower !== holder) throw new Error("The parent workspace has no live tower");
			if (holder === towerId(slot, ws)) {
				let l: Live | undefined;
				do {
					while (opening.has(ws)) await opening.get(ws);
					l = await settled(ws);
				} while (opening.has(ws));
				if (l && l.state === "live" && l.record.id === holder) {
					if (l.record.tab) return await tabToShow(l);
					if (headless()) {
						const pending = openHeadless(target, l, undefined, true).finally(() => opening.delete(ws));
						opening.set(ws, pending); return (await pending).tab!;
					}
				}
			}
			throw new Error("The parent workspace has no live tower viewer");
		},
		identityOf: (workspace) => ((l) => (l && l.state === "live" && !l.stopped && !isHeadL(l) ? l.record.id : undefined))(services.get(workspace)),
		post: async (workspace, to, text, kind, { quiet, ...extra }) => ((l) => (l?.reach && !l.stopped ? Promise.all(to.map((id) => l.reach!.post(id, text, kind, "session", false, undefined, undefined, extra, false, false, quiet === true))).then((r) => r.every((x) => x.status === "sent")) : false))(services.get(workspace)),
		status: () => [...services.values()].filter((l) => !isHeadL(l)).map(row),
		head: {
			ensure: ensureHead,
			event: async (text, requester, door, answers) => {
				const got = await ensureHead();
				const sent = !answers && await routeCommand(slot.stateDir, headLive()?.client, text, now);
				if (sent) return { workspace: got.workspace, ...sent };
				return { workspace: got.workspace, id: runs.boss(got.workspace, text, "the boss", { present: true, ...(door ? { door } : {}), ...(requester ? { requester } : {}), ...(answers ? { answers: { key: HEAD_KEY, id: answers } } : {}) }).id };
			},
			close: async () => {
				const l = headLive();
				return l ? api.close(l.record.workspace) : undefined;
			},
			status: () => {
				const l = headLive();
				return l ? row(l) : undefined;
			},
		},
		runs,
		async prompt(cmd, workspace, pid, answering = false, draft = false) {
			if (cmd === "prompt-poll") {
				const polled = standing.poll(workspace, pid, draft);
				// The boss answers wait cards at this prompt (its poll says so): the tower's wake is held meanwhile (runs.ts `answering`). A prompt that is told to leave holds nothing.
				return polled.ok ? { ...polled, ...api.waitDigest(workspace), ...(runs.answering(workspace, answering && !polled.leave) ? { holding: true as const } : {}) } : polled;
			}
			return cmd === "prompt-leave" ? standing.leave(workspace, pid) : standing.gone(workspace, pid);
		},
		async stop(opts) {
			core.n.stopped = true;
			offAuto?.();
			await Promise.all([standing.stop(), stow.stop()]);
			await runs.stop(opts);
			timers.forEach(clearInterval);
			clearTimeout(core.n.republishTimer);
			core.n.events?.();
			await Promise.all([...services.values()].map((l) => release(l)));
			// The head's folder is bound for as long as this process stands in for it; the record on disk stays.
			for (const l of services.values()) if (isHeadL(l)) unbindDir(slot, l.record.workspace);
		},
	};
	core.o.expose?.(api);
	return api;
}
