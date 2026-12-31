import type { ClosePane } from "../terminal/operations.ts";
import type { Live } from "./towertypes.ts";
import { createTab, type Pane, panes, report, SEAT_LABEL, tabs, TOWER_LABEL, type Workspace, workspaces } from "../herdr.ts";
import { processReader, type ProcessSource } from "../terminal/herdr-processes.ts";
import { isSessionRole } from "../trainrole.ts";
import { HEAD_TOKEN } from "./head.ts";
import { createStow } from "./towerstow.ts";
import { metered } from "./costmeter.ts";
import { proofGate, seatGate, type SeatVerdict } from "./typegate.ts";
import { deleteService, HEAD_KEY, type ServiceRecord, unbindDir, writeService } from "./towerstore.ts";
import { type TowersCore, RECOVER_MS, FORMER_LABEL } from "./towercore.ts";

export function createTowerSeat(core: TowersCore & ProcessSource, closePane: ClosePane, pool: (l: Live) => boolean) {
	const readProcesses = processReader(core);
	const { run, services, kindOf, now, log, tabless, isHeadL, error, slot, noteHead, cfg, headless } = core;
	const CLEAR = { sb_role: null, sb_order: null, sb_mark: null, sb_indent: null, sb_name: null, sb_tab: null, sb_main_tab: null, sb_member_tab: null };

	// --- finding the tab ---------------------------------------------------------------------------------------------------------------------------------------------------------

	/**
	 * The standing pane: the recorded one when Herdr kept it. After a Herdr restart (`fallback`) a tab labelled with the tower glyph that has a single pane in the workspace stands
	 * in for a pane whose id was not kept. Undefined when neither is there.
	 */
	const locate = async (l: Live, fallback: boolean, notId?: string): Promise<Pane | undefined> => {
		const ps = await panes(run, l.record.workspace);
		// `notId`: the pane under the recorded id is a stranger's (`prove`), so only the tab the glyph names can stand in.
		const byId = notId ? undefined : ps.find((p) => p.pane_id === l.record.pane);
		if (byId || !fallback) return byId;
		const claimed = new Set([...services.values()].filter((x) => x !== l).map((x) => x.record.pane));
		const candidates = (await tabs(run, l.record.workspace)).filter((t) => t.label === SEAT_LABEL[kindOf(l)]).flatMap((t) => {
			const inside = ps.filter((p) => p.tab_id === t.tab_id);
			return inside.length === 1 && !claimed.has(inside[0]!.pane_id) ? [inside[0]!] : [];
		});
		return candidates[0];
	};

	/**
	 * Whether the pane (the recorded one, or the one a restore put the tower's tab in) is this service's own seat: the facts are read here, the answer is typegate.ts `seatGate`'s. A proof of the recorded pane seats the service,
	 * unless the proof was voided or the record moved while Herdr answered. `unknown`: Herdr did not answer, nothing is proven or refuted.
	 */
	const prove = async (l: Live, pane?: Pane): Promise<SeatVerdict | "unknown"> => {
		const record = l.record, epoch = l.epoch;
		try {
			const seat = pane ?? (await panes(run, record.workspace)).find((p) => p.pane_id === record.pane);
			const tab = seat ? (await tabs(run, record.workspace)).find((t) => t.tab_id === seat.tab_id) : undefined;
			const verdict = seatGate({ pane: seat, tab, kind: kindOf(l) });
			// The proof is for the terminal the pane is in now (`terminal` stays undefined where Herdr lists none).
			if (verdict === "ours" && seat?.pane_id === record.pane && l.record === record && l.epoch === epoch && !l.stopped) (l.seated = true, l.terminal = seat.terminal_id);
			return verdict;
		} catch {
			return "unknown";
		}
	};
	/** The proof of one service is void until it is proven again; a look of it that is in flight stops at its next question. */
	const voidSeat = (l: Live) => {
		l.seated = false;
		l.terminal = undefined;
		l.epoch++;
	};
	/** A Herdr came back (or its events connection did): what was proven of the panes is void until it is proven again. */
	const unseat = () => {
		for (const l of services.values()) voidSeat(l);
	};
	/** A new Herdr server holds the ids: every proof is void, and the minute in which a restore brings the tabs back opens (the events connection acknowledging again says the same, up to two seconds later). */
	const herdrChanged = () => {
		unseat();
		core.n.recoverUntil = Math.max(core.n.recoverUntil, now() + (core.o.recoverMs ?? RECOVER_MS));
	};
	/**
	 * Whether the proof still holds for the pane as `pane` lists it (typegate.ts `proofGate`); an act that rests on the proof asks it of a listing it has just read. A pane in another terminal than the one proven means a new Herdr
	 * server (Herdr gives every pane of a new server a new terminal id): the proof is void, the minute opens, and the look proves the seats again, which a pane under a reused id never passes. A proof made for a pane whose
	 * terminal was not known (a tab this server made a moment ago) takes the terminal of the first listing that shows it.
	 */
	const holds = (l: Live, pane: Pane | undefined): boolean => {
		if (!l.seated || l.stopped) return false;
		switch (proofGate({ terminal: l.terminal, pane })) {
			case "holds":
				return true;
			case "bind":
				l.terminal = pane!.terminal_id;
				return true;
			case "moved":
				log.line("tower-unseated", { workspace: l.record.workspace, pane: l.record.pane, why: "the pane is in another terminal than the one proven: a new Herdr server" });
				herdrChanged();
				void look();
				return false;
			default:
				return false;
		}
	};
	/** `holds`, for a listing read now: a run's start and the marks use it; a listing that fails proves nothing. */
	const proven = async (l: Live): Promise<boolean> => {
		if (!l.seated || l.stopped) return false;
		if (tabless(l)) return (await workspaces(run).catch(() => [])).some((w) => w.workspace_id === l.record.workspace);
		const record = l.record, epoch = l.epoch;
		try {
			const pane = (await panes(run, record.workspace)).find((p) => p.pane_id === record.pane);
			return l.record === record && l.epoch === epoch && holds(l, pane);
		} catch {
			return false;
		}
	};

	// --- a service that leaves ------------------------------------------------------------------------------------------------------------------------------------------------------

	/** The services that are leaving the broker (up to `LEAVE_MS`), to be adopted again (`readopt`) or to end (`lose`), by workspace (the head's under its constant key). What the map says of one meanwhile is no answer: whoever opens a tower or makes a head waits here first (`settled`). */
	const leaving = new Map<string, Promise<void>>();
	const leave = <T>(l: Live, work: Promise<T>): Promise<T> => {
		const key = isHeadL(l) ? HEAD_KEY : l.record.workspace;
		const all: Promise<void> = Promise.allSettled([leaving.get(key), work]).then(() => void (leaving.get(key) === all && leaving.delete(key)));
		leaving.set(key, all);
		return work;
	};
	/** The service that stands for the workspace once none is leaving; undefined when none does. */
	const settled = async (key: string): Promise<Live | undefined> => {
		while (leaving.has(key)) await leaving.get(key);
		const l = services.get(key);
		return l && !l.stopped ? l : undefined;
	};
	/**
	 * The service registers again with its record as it is by then: the one way a service moves (its pane lost, closed, made or found under other ids, a resident that holds the workspace). One that ended while its identity
	 * left (Quit tower, its workspace closed, the runs turned off) is not adopted again: undefined. `anew`: the standing pane's state begins anew.
	 */
	const readopt = (l: Live, { fresh = false, seated = false, terminal, anew = false }: { fresh?: boolean; seated?: boolean; terminal?: string; anew?: boolean } = {}): Promise<Live | undefined> => leave(l, (async () => {
		const ws = l.record.workspace;
		await core.hub.release(l);
		if (anew) await core.hub.standing.detach(ws);
		if (services.get(ws) !== l || core.n.stopped) return undefined;
		void look(); // one that came while the service left the broker passed it over: its workspace may have closed
		return core.hub.adopt(l.record, fresh, seated, terminal);
	})());

	/** The boss closed the tower, its workspace is gone, or a stranger holds its ids (a tab that is gone ends no tower: `untab`): the identity leaves, the marks go, `sb_tower_quit` records how many members the base had, and the record goes. The queue stays. A new service holds back rows older than 24 h for the local owner. Only the service that stands can end: what was found out about one that moved meanwhile says nothing of the one adopted in its place. */
	const lose = async (l: Live, why: string, stranger = false) => {
		if (services.get(l.record.workspace) === l) await leave(l, end(l, why, stranger));
		else await settled(isHeadL(l) ? HEAD_KEY : l.record.workspace); // its own end may be under way: what it still deletes is not to be a new service's
	};
	const end = async (l: Live, why: string, stranger: boolean) => {
		// A look of this service that is waiting on Herdr stops at its next question: it types nothing after the service is gone.
		voidSeat(l);
		services.delete(l.record.workspace);
		await core.hub.standing.detach(l.record.workspace);
		await core.hub.runs.detach(l.record.workspace, why);
		await core.hub.release(l);
		log.line("tower-closed", { workspace: l.record.workspace, id: l.record.id, why });
		// A pane that proved to be a stranger's is not ours to mark or clear, not even as a quit tower's.
		if (!stranger) try {
			const [ps, all] = await Promise.all([panes(run, l.record.workspace).catch(() => []), workspaces(run)]);
			const held = all.find((w) => w.workspace_id === l.record.workspace)?.tokens?.[isHeadL(l) ? HEAD_TOKEN : "tower"];
			// Another tower's token (a resident tower that took the workspace) is not ours to clear.
			if (all.some((w) => w.workspace_id === l.record.workspace) && (!held || held === l.record.id)) {
				const members = ps.filter((p) => isSessionRole(p.tokens?.sb_role)).length;
				await report(run, "workspace", l.record.workspace, isHeadL(l) ? { [HEAD_TOKEN]: null } : { tower: null, sb_tower_quit: String(members) }).catch(() => {});
			}
			if (ps.some((p) => p.pane_id === l.record.pane)) await report(run, "pane", l.record.pane, CLEAR).catch(() => {});
		} catch (cause) {
			error("tower-closed", (cause as Error).message);
		}
		deleteService(slot, l.record.workspace, l.record.kind);
		if (isHeadL(l) && !services.has(l.record.workspace)) unbindDir(slot, l.record.workspace);
		if (isHeadL(l) && !core.n.stopped) noteHead("head tower closed");
	};

	/** What the old standing pane may lose: its own shell (the process Herdr started there, `shell_pid`) or a process that carries the run's id (its pi or the wrapper that started it). Anything else, an interpreter running the boss's script included, is the boss's own program. Unknown (an unreadable or empty list) is kept. */
	const closable = async (pane: string, runId: string): Promise<boolean> => {
		try {
			const info = await readProcesses(pane);
			const list = info?.foreground_processes;
			if (!Array.isArray(list) || !list.length) return false;
			return list.every((p) => p.cmdline?.includes(`--sb-run ${runId}`) || (typeof info?.shell_pid === "number" && p.pid === info.shell_pid));
		} catch {
			return false; // unknown is not a shell
		}
	};
	/**
	 * A fresh standing pane for a service whose pane a forced kill left unusable (Windows: a pi ended with TerminateProcess leaves the console in a mode where the next `agent start` there types a mangled command and
	 * times out). The tab is made and marked as `openFor` makes one, the record moves to it as `reconcile` moves it when Herdr kept neither id, and the old standing pane is closed when it holds nothing but a shell or
	 * the run's own pi (never the tab, which may hold ally panes and the boss's splits; never a pane running the boss's program, which only loses its marks); a tab that keeps panes loses the tower label. The service
	 * keeps its runs, queue, and notices. The identity is not live while this runs, so no run wakes in the old pane, and a pi typed into it is told to quit. Returns the new pane.
	 */
	const renew = async (l: Live, runId: string): Promise<string | undefined> => {
		const ws = l.record.workspace, old = l.record, was = l.state;
		const gone = () => core.n.stopped || services.get(ws) !== l;
		if (l.stopped || gone() || l.renewing || isHeadL(l)) return undefined;
		l.state = "registering";
		l.renewing = true;
		let made: Awaited<ReturnType<typeof createTab>> | undefined;
		// The service was closed (or retired) while this ran: the new tab is not left standing.
		const abandon = async () => {
			if (made) await closePane(made.paneId).catch(() => {}); // the pane it made, never the tab (Herdr closes an emptied tab)
			return undefined;
		};
		try {
			const target = (await workspaces(run)).find((w) => w.workspace_id === ws);
			if (!target) throw new Error("its workspace is gone");
			const dir = old.cwd ?? target.worktree?.checkout_path ?? slot.stateDir;
			made = await createTab(run, ws, dir, [], TOWER_LABEL);
			if (gone() || l.stopped) return await abandon();
			await report(run, "pane", made.paneId, { sb_role: "tower" });
			if (gone() || l.stopped) return await abandon();
			await cfg.api("tab.move", { tab_id: made.tabId, insert_index: 0 }).catch((cause: Error) => error("tab-move", cause.message));
			if (gone() || l.stopped) return await abandon();
			l.record = { ...old, pane: made.paneId, tab: made.tabId, cwd: dir };
			writeService(slot, l.record);
			log.line("tower-renewed", { workspace: ws, pane: made.paneId, was: old.pane });
			// The old pane is looked at last: whatever was typed into it meanwhile is seen.
			const closed = (await closable(old.pane, runId)) && (await closePane(old.pane).then(() => true, () => false));
			if (!closed) await report(run, "pane", old.pane, CLEAR).catch(() => {});
			// A tab that keeps a pane (ally runs, the boss's splits, the pane that was kept) is no longer the tower's.
			if ((await panes(run, ws).catch(() => [])).some((p) => p.tab_id === old.tab)) await run(["tab", "rename", old.tab, FORMER_LABEL]).catch(() => {});
			// The record names the new pane now: a server stop leaves it for the next server; only a service that was lost or retired (gone from the map) takes it down. A stop marks `l` stopped as well, so that flag does not tell the two apart.
			if (services.get(ws) !== l) return await abandon();
			if (core.n.stopped || l.stopped) return undefined;
			if (await readopt(l, { seated: true })) return made.paneId;
			return core.n.stopped ? undefined : await abandon();
		} catch (cause) {
			error("tower-renew", `${old.id}: ${(cause as Error).message}`);
			if (l.record === old && !l.stopped) l.state = was;
			return undefined;
		} finally {
			l.renewing = false;
		}
	};

	/**
	 * One look at every service's tab. A tab that is gone takes the service's pane, never the service (`untab`): a tower that ends turns its workspace's mains into chatters. In the minute after a Herdr restart (or this
	 * server's start) it is looked for again first. The record may move while Herdr answers (the idle close, a pane made again): what was asked of the old one says nothing of the new one, and the next look decides.
	 */
	const reconcile = async () => {
		let all: Workspace[];
		try {
			all = await workspaces(run);
		} catch {
			return; // Herdr does not answer: nothing is known, nothing is lost
		}
		const recovering = now() < core.n.recoverUntil;
		if (!all.length && recovering) return;
		for (const l of [...services.values()]) {
			if (l.stopped) continue;
			// A service with no tab stands while its workspace does.
			if (tabless(l)) {
				if (!recovering && !all.some((w) => w.workspace_id === l.record.workspace)) await lose(l, "its workspace is gone");
				continue;
			}
			const record = l.record;
			let found: Pane | undefined;
			try {
				found = all.some((w) => w.workspace_id === l.record.workspace) ? await locate(l, recovering) : undefined;
			} catch {
				continue; // a pane or tab list that failed is unknown, not a tab that is gone
			}
			if (l.stopped || services.get(record.workspace) !== l || l.record !== record) continue;
			if (!found) {
				if (recovering) continue;
				// A service not seated on this Herdr is lost as a stranger's workspace unless it still carries the label of the one the service made: the id may name the boss's own workspace of a lost session (RVSEAT6-F006).
				const ws = all.find((w) => w.workspace_id === record.workspace), own = l.seated || ws?.label === record.label;
				if (ws && !isHeadL(l) && (own || headless())) await untab(l, record);
				else await lose(l, "its tab is gone", !own);
				continue;
			}
			// After a Herdr came back the ids prove nothing: the pane under the recorded id must be in a tab the service made (`seatGate`), else it is a stranger's (a lost session's counters named the boss's own workspace).
			// While the minute after a restore runs the tower's tab may stand under other ids, and is looked for; a stranger is never typed into, marked, or woken in, and the service ends when no tab is found.
			let seated = false;
			if (!l.seated) {
				const verdict = await prove(l, found);
				if (verdict === "stranger") {
					const own = recovering ? await locate(l, true, found.pane_id).catch(() => undefined) : undefined;
					if (!own) {
						if (!recovering) await lose(l, "its workspace now holds another tab under the ids it made", true);
						continue;
					}
					found = own;
				} else if (verdict !== "ours") continue;
				else seated = true;
			}
			if (found.pane_id === l.record.pane && found.tab_id === l.record.tab) {
				// The proof came now: the marks are written, the prompt typed, and a waiting run woken.
				if (seated && l.state === "live") (await core.hub.publish(l), core.hub.standing.kick(l.record.workspace), core.hub.runs.poke(l.record.workspace));
				continue;
			}
			await follow(l, found);
		}
	};
	/** Herdr kept neither id of the tower's tab: the identity registers again with the pane it stands in now, so the broker resolves its place. The service may have ended while its tab was looked for (a close, a stranger found): its record is not written then. */
	const follow = async (l: Live, found: Pane) => {
		if (l.stopped || services.get(l.record.workspace) !== l) return;
		l.record = { ...l.record, pane: found.pane_id, tab: found.tab_id };
		writeService(slot, l.record);
		log.line("tower-found", { workspace: l.record.workspace, pane: found.pane_id });
		// A service that is not live yet (waiting for a resident, registering) publishes when it gets there, with the record as it is by then, and its proof is for the terminal it was found in.
		l.terminal = found.terminal_id;
		if (l.client) await readopt(l);
		else if (l.state === "live") await core.hub.publish(l);
	};
	/** Headless runs: a viewer the idle close took could not be made again; the service stops waiting for one, so its runs start with no tab, and the next look pokes them. */
	const unstow = (l: Live) => {
		if (!headless() || l.stopped || services.get(l.record.workspace) !== l || !l.record.stowed) return;
		const { stowed: _, ...kept } = l.record;
		l.record = kept;
		writeService(slot, kept);
		log.line("tower-unstow-failed", { workspace: kept.workspace });
		core.hub.runs.poke(kept.workspace);
	};
	/** The service's pane is gone, and the service goes on with no tab, as after an idle close (towerstow.ts): the next run, card or ensure-tower opens it again. The identity registers again with no pane, as after a move (`tower-found`). `was`: the record whose pane was not found; one that moved meanwhile is left. */
	const untab = async (l: Live, was: ServiceRecord) => {
		if (l.stopped || services.get(was.workspace) !== l || l.record !== was) return;
		const wait = stow.lost(was.workspace);
		l.record = { ...was, pane: "", tab: "" };
		writeService(slot, l.record);
		log.line("tower-untabbed", { workspace: was.workspace, pane: was.pane, ...(wait ? { againIn: wait } : {}) });
		if (l.client) await readopt(l, { seated: true });
		// The tab still stands with a pane of the boss's or of an ally run in it: it is no longer the tower's, and its glyph would say so after a Herdr restart.
		const left = (await tabs(run, was.workspace).catch(() => [])).find((x) => x.tab_id === was.tab && x.label === TOWER_LABEL);
		if (left) await run(["tab", "rename", left.tab_id, FORMER_LABEL]).catch(() => {});
	};
	const look = () => (core.n.looking = core.n.looking.then(metered(core.o.meter, "tower-look", reconcile)).catch((cause: Error) => error("reconcile", cause.message)));
	/** The service moves to another record (its pane closed or made between runs, a viewer made, a pane handed over): written, its identity registered again with it, and the standing pane's state begun anew. `fresh`: the pane was just made. Undefined, with nothing written, when the service ended or moved meanwhile: a pane made for it is the caller's to close. */
	const reseat = async (l: Live, record: ServiceRecord, fresh: boolean, terminal?: string): Promise<Live | undefined> => {
		if (l.stopped || services.get(record.workspace) !== l) return undefined;
		l.record = record;
		writeService(slot, record);
		return readopt(l, { fresh, seated: true, anew: true, ...(terminal ? { terminal } : {}) });
	};
	const stow = createStow<Live>({ pool, meter: core.o.meter, run, closePane, readProcesses, api: cfg.api, log, now, stateDir: slot.stateDir, ...(core.o.stow ? { timers: core.o.stow } : {}), list: () => [...services.values()].filter((l) => !l.stopped), current: (ws) => ((l) => (l && !l.stopped ? l : undefined))(services.get(ws)), record: (l) => l.record, place: (l, record) => void (l.record = record), head: isHeadL, seated: (l) => l.seated, recovering: () => now() < core.n.recoverUntil,
		ready: (l) => l.state === "live" && l.seated && !l.stopped && !l.renewing && Boolean(l.client?.isConnected()), seat: async (l) => void ((l.seated = true), await core.hub.publish(l)), hold: (l) => ((was) => ((l.state = "registering"), (l.renewing = true), () => void ((l.state = was), (l.renewing = false))))(l.state),
		headless, attended: () => !core.o.unattended?.(), status: (ws) => core.hub.runs.status(ws), queued: (ws) => core.hub.runs.queue(ws).filter((e) => !e.quiet).length, soon: (ws, ms) => core.hub.runs.startsWithin(ws, ms), cards: (l) => core.hub.cardsFor(l), prompt: (ws) => core.hub.standing.here(ws), reseat, lose });
	return { proven, renew, stow, unstow, untab, follow, readopt, settled, holds, locate, lose, prove, herdrChanged, look, reseat, unseat };
}
