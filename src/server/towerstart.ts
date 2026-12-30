import type { Live, Towers, Ensured } from "./towertypes.ts";
import { metered } from "./costmeter.ts";
import type { ClosePane } from "../terminal/operations.ts";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createTab, isHead, isStandin, isSub, type Pane, panes, parentOf, report, STANDIN_HEAD, tabs, TOWER_LABEL, type Workspace, workspaces } from "../herdr.ts";
import { secretDir, towerId, towerName } from "./record.ts";
import { HEAD_TOKEN } from "./head.ts";
import { localeOf } from "../locale.ts";
import { releaseParked } from "./autotower.ts";
import { endLeftTries } from "./headasks.ts";
import { viewerGate } from "./towerstow.ts";
import { claimGate } from "./typegate.ts";
import { bindDir, headDir, listServices, purgeAll, purgeQueues, readHeadService, readService, type ServiceRecord, unbindDir, writeService } from "./towerstore.ts";
import { type Resident, type TowersCore, DEAD_MS, REPUBLISH_MS, REVOKE_MS, REFRESH_MS, RECOVER_MS, RECOVER_POLL_MS, RESIDENT_MS, REGISTER_WAIT_MS, MADE_WITHIN_MS, WATCHED, ORDER_EVENTS } from "./towercore.ts";

/** What a person who asks to see the tower reads while its tab may still come back (head.ts `HEAD_RESTORING` is the head's). */
const TOWER_RESTORING = { en: "The tower's tab is being restored; ask again in a moment", "zh-TW": "塔台的分頁正在復原，請稍後再試" };

export function createTowerStart(core: TowersCore, closePane: ClosePane) {
	const { isHeadL, run, services, slot, log, sleep, error, now, cfg, timers, deadWatch, headless, tabless, headLive, opening } = core;

	// --- the start ------------------------------------------------------------------------------------------------------------------------------------------------------------

	/** The resident tower of an older build that holds the workspace's `tower` token, when it is live. */
	const residentOf = async (l: Live): Promise<Resident | undefined> => {
		// A resident tower of an older build never held the head workspace: there was no head tower then.
		if (isHeadL(l)) return undefined;
		// Fails closed: a read that fails (the server's own broker connection is not up yet, Herdr does not answer) leaves a holder possible, and the service waits.
		const all = await workspaces(run).catch(() => undefined);
		if (!all) return { id: "(unknown)", sure: false };
		const held = all.find((w) => w.workspace_id === l.record.workspace)?.tokens?.tower;
		if (!held || held === l.record.id) return undefined;
		const sessions = await core.o.sessions().catch(() => undefined);
		return !sessions || sessions.some((x) => x.id === held) ? { id: held, sure: Boolean(sessions) } : undefined;
	};
	/** `fresh`: the standing pane was made by this call, so it is known to be a shell nobody has used (standing.ts types into it where Herdr cannot tell an idle shell from a busy one). A pane a resident tower hands over is marked by `standing.handed` once that tower's pi has left it. */
	const adopt = (record: ServiceRecord, fresh = false, seated = false, terminal?: string): Live => {
		const l: Live = { record, state: "registering", stopped: false, requests: new Map(), seated, ...(seated && terminal ? { terminal } : {}), epoch: 0 };
		const prior = services.get(record.workspace);
		// A workspace id is held by one service. A service of another kind under it is a stranger's (Herdr numbered a new workspace as it numbered a lost one): the head's `ensure` ends it first, and nothing else may take its place.
		if (prior && !prior.stopped && isHeadL(prior) !== isHeadL(l)) throw new Error(`workspace ${record.workspace} is held by the ${isHeadL(prior) ? "head tower" : "tower of another workspace"}'s service`);
		if (prior && !prior.stopped) return prior;
		services.set(record.workspace, l);
		// The head's files are in `head/`, whatever the id of its workspace is. Its runs are the hub's too (runs.ts): they resume one conversation and have the head's tools.
		if (isHeadL(l)) bindDir(slot, record.workspace, headDir(slot));
		// Cards left silent by an end of auto mode this tower did not stand for (autotower.ts `releaseParked`).
		if (core.o.auto?.view().on === false) try { releaseParked(slot, now(), record.workspace, core.o.auto?.report?.(), isHeadL(l)); } catch (cause) { error("wait-parked", (cause as Error).message); }
		core.hub.runs.attach(core.hub.refOf(l));
		core.hub.standing.attach({ workspace: record.workspace, label: () => l.record.label, ...(isHeadL(l) ? { agent: STANDIN_HEAD } : {}), pane: () => l.record.pane, live: () => l.state === "live" && !l.stopped && Boolean(l.client?.isConnected()), seated: (pane) => core.hub.holds(l, pane), status: () => core.hub.runs.status(record.workspace), cards: () => core.hub.cardsFor(l), working: () => core.hub.runs.working(record.workspace), ...(isHeadL(l) ? { elsewhere: () => core.hub.cardsElsewhere() } : {}), runWithin: (ms) => core.hub.runs.startsWithin(record.workspace, ms), paneBusy: () => core.hub.runs.paneBusy(record.workspace), busyPids: () => core.hub.runs.busyPids(record.workspace), paneFree: () => core.hub.runs.retry(record.workspace) }, fresh);
		l.starting = (async () => {
			// A resident tower keeps its workspace; the service registers its identity once that session leaves. Two towers never hold one workspace.
			let waited = false, stood = false;
			const over = () => l.stopped || core.n.stopped, wait = () => sleep(core.o.residentMs ?? RESIDENT_MS);
			for (let resident = await residentOf(l); resident && !over(); resident = await residentOf(l)) {
				if (!waited) log.line("tower-waiting", { workspace: record.workspace, resident: resident.id });
				waited = true;
				stood ||= resident.sure;
				l.state = "waiting";
				await wait();
			}
			// A resident that stood there closed its pane when it quit, and with it its tab: nothing is left to stand in, once the minute in which a restore may bring the tab back is over. One that a failed read could not rule
			// out closed nothing: the look decides about the tab, and a lost one ends no tower.
			if (stood && l.record.pane) {
				const find = () => core.hub.locate(l, true).then((p) => p ?? "gone" as const, () => undefined);
				let at = await find();
				for (; at === "gone" && !over() && now() < core.n.recoverUntil; at = await find()) await wait();
				if (at === "gone" && !over()) return void (await core.hub.lose(l, "the resident tower closed its tab"));
				if (at && at !== "gone" && at.pane_id !== l.record.pane) await core.hub.follow(l, at);
			}
			if (over()) return;
			l.state = "registering";
			if (!(await core.hub.register(l))) return;
			l.state = "live";
			core.hub.runs.poke(record.workspace);
			// A record read from `service.json` names a pane whose id may be a stranger's now: the reconcile ends the service when it is, or waits for the tab while a restore brings it back.
			if (!l.seated && (await core.hub.prove(l)) !== "ours") return void core.hub.look();
			core.hub.runs.poke(record.workspace);
			await core.hub.publish(l);
			core.hub.standing.kick(record.workspace);
		})().catch((cause: Error) => error("tower-start", `${record.id}: ${cause.message}`));
		return l;
	};

	/** Records of resident towers (`roles/`) whose pane is in this Herdr become `service.json`, and are deleted. Main records are not touched. */
	const convertRoles = async () => {
		const dir = join(slot.stateDir, "roles");
		let names: string[] = [];
		try {
			names = readdirSync(dir).filter((name) => name.endsWith(".json"));
		} catch { return; }
		const [ps, all] = await Promise.all([panes(run), workspaces(run)]);
		for (const name of names) {
			let record: { role?: unknown; pane?: unknown; tab?: unknown; workspace?: unknown } | undefined;
			try {
				record = JSON.parse(readFileSync(join(dir, name), "utf8"));
			} catch { continue; }
			if (record?.role !== "tower" || typeof record.pane !== "string" || typeof record.workspace !== "string") continue;
			const pane = ps.find((p) => p.pane_id === record!.pane && p.workspace_id === record!.workspace), workspace = all.find((w) => w.workspace_id === record!.workspace);
			// A pane that is not in this Herdr belongs to another one (or to a tab that is gone): the record is left for the server that finds it. Herdr ids are short counters that repeat
			// across Herdr servers and `roles/` is shared by them all, so the id alone proves nothing: the pane must also be in the recorded tab, and that tab a tower tab, or the pane
			// run the record's own session file as a live tower (its `sb_role=tower` mark). The record and the session file are files the session's own shell can write, so they alone
			// never make a seat: the glyph and the mark are Herdr's (docs/specs/2026-11-07-train-workers.md §29).
			if (!pane || !workspace || isSub(workspace) || record.tab !== pane.tab_id) continue;
			const glyph = (await tabs(run, workspace.workspace_id)).some((t) => t.tab_id === pane.tab_id && t.label === TOWER_LABEL);
			if (!glyph && !(pane.tokens?.sb_role === "tower" && typeof (record as { file?: unknown }).file === "string" && pane.agent_session?.value === (record as { file?: string }).file)) continue;
			if (!services.has(workspace.workspace_id) && !readService(slot, workspace.workspace_id)) {
				const made: ServiceRecord = { workspace: workspace.workspace_id, label: workspace.label, id: towerId(slot, workspace.workspace_id), name: towerName(slot, workspace.label), pane: pane.pane_id, tab: pane.tab_id, created: new Date(now()).toISOString(), seq: 0 };
				// A tab that is the tower's by its session file, not by the glyph, gets the glyph: it is what proves the seat after a Herdr restart (typegate.ts `seatGate`).
				if (!glyph) await run(["tab", "rename", pane.tab_id, TOWER_LABEL]).catch(() => {});
				writeService(slot, made);
				log.line("tower-converted", { workspace: made.workspace, pane: made.pane });
			}
			rmSync(join(dir, name), { force: true });
		}
	};

	const begin = async () => {
		core.n.recoverUntil = now() + (core.o.recoverMs ?? RECOVER_MS);
		secretDir(join(slot.dir, "tower"));
		try {
			await convertRoles();
		} catch (cause) {
			error("convert", (cause as Error).message);
		}
		purgeQueues(slot, now());
		try { const left = endLeftTries(slot, now()); if (left.length) log.line("head-tries-left", { asks: left.join(",") }); } catch (cause) { error("head-asks", (cause as Error).message); } // before a run of this server can forward (MIDRUN7)
		const adopted = listServices(slot).map((record) => adopt(record));
		log.line("towers-active", { services: adopted.length });
		// The head tower's record is in `head/`, not in `tower/`.
		// Both records may name one id when Herdr lost its session and numbered anew: the tower holds it, and the head is made again by the next ask.
		const kept = readHeadService(slot), adoptedHead: Live[] = [];
		if (kept) try { adoptedHead.push(adopt(kept)); } catch (cause) { error("head-clash", (cause as Error).message); }
		let connections = 0;
		// A workspace made, closed, or moved changes every tower's place in the net: the keys are written again soon (events in a burst make one pass), not at the next refresh.
		// One timer, re-armed by every event (a trailing debounce), and one pass at a time: an event that lands while a pass runs makes one more pass after it, so the newest key is written last.
		// The refresh joins the same chain, so its publish cannot finish after a newer pass.
		let pass: Promise<void> | undefined, dirty: "changed" | "all" | undefined;
		const publishAll = (force: boolean) => {
			if (pass) {
				dirty = force || dirty === "all" ? "all" : "changed";
				return;
			}
			pass = metered(core.o.meter, "tower-publish", async () => {
				let again: typeof dirty = force ? "all" : "changed";
				while (again) {
					dirty = undefined;
					await Promise.all([...services.values()].filter((l) => l.state === "live").map((l) => core.hub.publish(l, again === "changed").catch((cause: Error) => error("tokens", cause.message))));
					again = dirty;
				}
			})().finally(() => void (pass = undefined));
		};
		const republish = () => {
			if (core.n.stopped) return;
			clearTimeout(core.n.republishTimer);
			core.n.republishTimer = setTimeout(() => publishAll(false), core.o.republishMs ?? REPUBLISH_MS);
			core.n.republishTimer.unref();
		};
		core.n.republishSoon = republish;
		const stop = cfg.events(WATCHED, (event) => {
			// Every acknowledgement after the first is a reconnection (Herdr restarted): the recovery window opens here too, since nothing orders this connection against the watch's
			// takeover, and a tab that is not back yet must not end its service.
			if (event === null && connections++ > 0) core.hub.herdrChanged();
			if (event && ORDER_EVENTS.has(event.event)) core.n.republishSoon();
			if (event) deadWatch.closed(event); // a tab he closed himself (handclose.ts)
			core.hub.look();
		});
		core.n.events = stop;
		timers.push(setInterval(metered(core.o.meter, "tower-refresh", () => {
			if (!core.o.enabled()) return void retire().catch((cause: Error) => error("retire", cause.message));
			// A run that was refused because the seat could not be read is woken again here, at the latest.
			publishAll(true);
			for (const l of services.values()) if (l.state === "live") core.hub.runs.poke(l.record.workspace);
			try {
				purgeQueues(slot, now());
			} catch (cause) {
				error("purge", (cause as Error).message);
			}
		}), core.o.refreshMs ?? REFRESH_MS));
		const revoke = metered(core.o.meter, "tower-revoke", () => core.hub.revoker.sweep());
		const workers = metered(core.o.meter, "tower-workers", () => core.hub.workerEnds.sweep());
		timers.push(setInterval(() => void (revoke(), workers()), core.o.revokeMs ?? REVOKE_MS));
		timers.push(setInterval(metered(core.o.meter, "tower-dead", () => deadWatch.sweep()), core.o.deadMs ?? DEAD_MS));
		// A service whose tab is not found yet (Herdr is restoring) is looked for until the minute is over; one waiting for a resident looks at it. Both stop themselves.
		const poll = core.o.recoverPollMs ?? RECOVER_POLL_MS;
		timers.push(setInterval(() => { if (now() < core.n.recoverUntil + poll) core.hub.look(); }, poll));
		timers.forEach((t) => t.unref());
		core.hub.standing.start(); core.hub.stow.start();
		await Promise.race([Promise.all([...adopted, ...adoptedHead].map((l) => l.starting)), sleep(core.o.registerMs ?? REGISTER_WAIT_MS)]);
		await core.hub.look();
		core.n.loadedAll = true;
	};
	/** Once, however many ask while it runs: a second start would adopt every service twice. */
	const activate = async () => {
		if (core.n.stopped) return;
		if (!core.o.enabled()) return void (await retire());
		core.n.activation ??= begin().catch((cause: Error) => {
			// A start that failed once is tried again by the next ask, from scratch.
			core.n.activation = undefined;
			core.n.loadedAll = false;
			timers.splice(0).forEach(clearInterval);
			clearTimeout(core.n.republishTimer);
			core.n.events?.();
			core.n.events = undefined;
			throw cause;
		});
		await core.n.activation;
	};
	/** The flag is off: the identities leave, our token goes, and service data goes except for quarantine archives and workspaces with an interrupted queue operation. */
	const retire = async () => {
		const all = await workspaces(run).catch(() => []), heads = [...services.values()].filter(isHeadL);
		for (const l of [...services.values()]) {
			services.delete(l.record.workspace);
			await core.hub.standing.detach(l.record.workspace);
			await core.hub.runs.detach(l.record.workspace, "the tower service is off");
			await core.hub.release(l);
			const token = isHeadL(l) ? HEAD_TOKEN : "tower";
			if (all.find((w) => w.workspace_id === l.record.workspace)?.tokens?.[token] === l.record.id) await report(run, "workspace", l.record.workspace, { [token]: null }).catch(() => {});
			log.line("tower-retired", { workspace: l.record.workspace, id: l.record.id });
		}
		const gone = purgeAll(slot);
		for (const l of heads) unbindDir(slot, l.record.workspace);
		if (gone) log.line("towers-purged", { files: gone });
	};

	// --- ensure-tower --------------------------------------------------------------------------------------------------------------------------------------------------------

	const answer = (l: Live, opened: boolean): Ensured => ({ id: l.record.id, workspace: l.record.workspace, label: l.record.label, tab: l.record.tab, pane: l.record.pane, opened, live: l.state === "live" });

	const residing = (target: Workspace, r: Resident): Ensured => ({ id: r.id, workspace: target.workspace_id, label: target.label, opened: false, resident: true, live: true });

	/**
	 * What the server sees of the pane the desk step says it just made (`up --dir`, desk.ts `makeBase`): it is a base the claim is believed for when the claim is seconds old and the pane is the workspace's only pane, and a bare shell
	 * nobody has used (so the prompt may be typed into it where Herdr cannot tell an idle shell from a busy one, F10) when it is marked as a tower and holds no agent. What the claim does with them is typegate.ts `claimGate`.
	 */
	const baseOf = async (ws: string, claim: { pane: string; at: number } | undefined): Promise<{ base: boolean; bare: boolean; terminal: string | undefined }> => {
		if (!claim || Math.abs(now() - claim.at) > MADE_WITHIN_MS) return { base: false, bare: false, terminal: undefined };
		const here = await panes(run, ws).catch(() => []);
		const base = here.length === 1 && here[0]!.pane_id === claim.pane;
		return { base, bare: base && here[0]!.tokens?.sb_role === "tower" && !here[0]!.agent, terminal: base ? here[0]!.terminal_id : undefined };
	};

	const restoringError = () => new Error(TOWER_RESTORING[localeOf(core.o.env, slot.stateDir)]);
	/** The tab to show a person who asks for the tower: in the minute after a restart it may stand under other ids, or not be back yet. */
	const tabToShow = async (l: Live): Promise<string> => {
		if (now() >= core.n.recoverUntil) return l.record.tab;
		const here = await core.hub.locate(l, true);
		if (!here) throw restoringError();
		return here.tab_id;
	};
	/** An ask that began before a Quit tower (`since`: how many there had been) makes no tower after it, and a server that stops makes none. */
	const unlessQuit = (target: Workspace, since: number) => {
		if (core.n.stopped) throw new Error("the sb server is stopping");
		if ((core.quits.get(target.workspace_id)?.n ?? 0) > since) throw new Error(`The tower of ${target.label} was closed while it was being opened`);
	};
	const openFor = async (target: Workspace, hint: string | undefined, cwd: string | undefined, since: number, handedBy?: number, claim?: { pane: string; at: number }, view: boolean | "attended" = false): Promise<Ensured> => {
		const ws = target.workspace_id;
		// A service that is leaving the broker is waited for: it stands again with another record, or it has ended.
		let existing = await core.hub.settled(ws);
		unlessQuit(target, since);
		// Headless runs (docs/specs/2026-11-23-f-entry.md §2.2): the service needs no tab. A tab is made only when a viewer is asked for, and only where none stands; nothing else here types into or marks a pane.
		if (headless() && !hint && !claim) return openHeadless(target, existing, cwd, view);
		// A base the caller made a moment ago is new to the server: a service still registered for its id belongs to a workspace that was lost (Herdr was killed with its session unsaved and numbered the new one alike), and it is
		// dropped now instead of at the next refresh, so the new tower gets its tokens at once, whatever that service did in the pane meanwhile (it may have proven the base by its glyph, started its prompt there, and shows its
		// stand-in). The pane is a fresh shell only if nothing was typed into it since (`claimGate`).
		// A claim is used once: a service opened for this pane after the claim was made has used it, and a replay would drop the live tower and type the prompt again.
		const used = Boolean(claim && existing && existing.record.pane === claim.pane && Date.parse(existing.record.created) >= claim.at);
		const seen = used ? { base: false, bare: false, terminal: undefined } : await baseOf(ws, claim);
		const { fresh } = await claimGate({
			base: seen.base,
			bare: seen.bare,
			used,
			end: async () => {
				existing = await core.hub.settled(ws);
				if (existing) await core.hub.lose(existing, "its workspace was made again");
				existing = undefined;
			},
			typed: () => core.hub.standing.typedSince(claim!.pane, seen.terminal, claim!.at),
		});
		if (existing) {
			const l = existing, record = l.record, restoring = now() < core.n.recoverUntil;
			let here: Pane | undefined, stranger = false;
			if (!tabless(l)) {
				// A pane list that fails is unknown: the ask fails, the service stays. In the minute after a restart the tower's tab may stand under other ids, as the look finds it (towerseat.ts `reconcile`).
				here = await core.hub.locate(l, restoring);
				// A pane under the recorded id that is a stranger's (a lost session's reused id) is no tower: the service ends and a tower is made anew.
				stranger = Boolean(here && !l.seated && (await core.hub.prove(l, here)) === "stranger");
				if (stranger && restoring) {
					const own = await core.hub.locate(l, true, here!.pane_id);
					if (own) (here = own, stranger = false);
				}
			}
			// One that waits for a resident tower needs no tab: the resident is the workspace's tower until it leaves.
			const resident = !here && !hint && !claim && l.state === "waiting" ? await residentOf(l) : undefined;
			// The service moved while Herdr answered (the idle close, a look that followed its tab), or it ended: what was asked of the old record says nothing of the one that stands now.
			if (l.stopped || services.get(ws) !== l || l.record !== record) return openFor(target, hint, cwd, since, handedBy, claim, view);
			if (resident) return residing(target, resident);
			if (here && !stranger) {
				if (here.pane_id !== record.pane || here.tab_id !== record.tab) (await core.hub.follow(l, here), existing = await core.hub.settled(ws), unlessQuit(target, since));
				if (!existing) throw new Error(`The tower of ${target.label} ended while its tab was found again`);
				if (hint === existing.record.pane) core.hub.standing.handed(ws, handedBy);
				if (existing.state !== "waiting") await Promise.race([existing.starting, sleep(core.o.registerMs ?? REGISTER_WAIT_MS)]);
				return answer(existing, false);
			}
			// In the minute after a restart the service's own tab may still come back: a tab made now would be a second one, and a workspace that was renamed is no stranger's yet. The ask is answered with the tower and no
			// pane (a person who asked to see it, with those words), and the look follows the tab or gives it up.
			if (!here && !tabless(l) && restoring && !hint && !claim) {
				if (view === true) throw restoringError();
				return { ...answer(l, false), pane: "", tab: "" };
			}
			// No tab is no proof of whose workspace it is: an unseated service writes to it only while it still carries the label the service made (RVSEAT6-F006).
			if (stranger || (!l.seated && target.label !== record.label)) {
				await core.hub.lose(l, stranger ? "its workspace now holds another tab under the ids it made" : "its tab is gone", true);
				existing = undefined;
			} else if (!hint && !claim) {
				// Its own tab is lost: the tower stands, and gets a tab again. Ended and made anew, it would turn the workspace's mains into chatters in between.
				if (!tabless(l)) await core.hub.untab(l, record);
				const at = (await core.hub.settled(ws)) && (await core.hub.stow.open(ws, "ensure"));
				unlessQuit(target, since);
				if (at) return (await Promise.race([at.starting, sleep(core.o.registerMs ?? REGISTER_WAIT_MS)]), answer(at, false));
				existing = undefined; // its workspace proved a stranger's: a tower is made anew
			}
		}
		// A resident tower of an older build keeps its workspace; it is the tower until it leaves.
		const draft: Live = { record: { workspace: ws, label: target.label, id: towerId(slot, ws), name: towerName(slot, target.label), pane: "", tab: "", created: "", seq: 0 }, state: "registering", stopped: false, requests: new Map(), seated: false, epoch: 0 };
		const resident = await residentOf(draft);
		if (resident) return residing(target, resident);

		// A leftover tower tab is reused: the tab with the pane marked `sb_role=tower`, else a bare one (the tower glyph, one pane, no agent, no marker). With a pane given, that pane is the
		// standing pane: a resident tower of this build hands over the pane it runs in.
		const here = await panes(run, ws);
		const given = hint ? here.find((p) => p.pane_id === hint) : undefined;
		if (hint && !given) throw new Error(`Pane ${hint} is not in workspace ${target.label}`);
		const marked = given ?? here.find((p) => p.tokens?.sb_role === "tower");
		const bare = marked ? [] : (await tabs(run, ws)).filter((t) => t.label === TOWER_LABEL).flatMap((t) => {
			const inside = here.filter((p) => p.tab_id === t.tab_id);
			// The stand-in agent is no agent: the pane of a tower whose tokens lapsed while the prompt went on is still the tower's.
			return inside.length === 1 && (!inside[0]!.agent || isStandin(inside[0]!)) && !inside[0]!.tokens?.sb_role ? [inside[0]!] : [];
		});
		let pane = marked ?? bare[0], dir: string | undefined, made = false;
		if (!pane) {
			dir = target.worktree?.checkout_path ?? cwd ?? slot.stateDir;
			const tab = await createTab(run, ws, dir, [], TOWER_LABEL);
			pane = { pane_id: tab.paneId, tab_id: tab.tabId };
			made = true;
		} else {
			// Other shell-only leftovers are closed; failing to close one leaves a harmless tab.
			for (const extra of bare.slice(1)) await closePane(extra.pane_id).catch(() => {}); // its one pane, never the tab: Herdr closes the emptied tab, and a pane split there since the look stays
			if (given && (await tabs(run, ws)).find((t) => t.tab_id === given.tab_id)?.label !== TOWER_LABEL) await run(["tab", "rename", given.tab_id, TOWER_LABEL]).catch(() => {});
		}
		// Marked at once, so a tab left without its identity is recognised (while the marker lasts); the label stays display only.
		await report(run, "pane", pane.pane_id, { sb_role: "tower" });
		await cfg.api("tab.move", { tab_id: pane.tab_id, insert_index: 0 }).catch((cause: Error) => error("tab-move", cause.message));
		const { stowed: _, ...kept } = existing?.record ?? draft.record;
		const record: ServiceRecord = { ...kept, pane: pane.pane_id, tab: pane.tab_id, ...(pane.cwd ?? dir ? { cwd: pane.cwd ?? dir } : {}), created: new Date(now()).toISOString() };
		// This call chose the pane (a tab it made, a leftover tower tab, or the pane it was handed): it is the tower's seat.
		// A claim the server believes and that `claimGate` finds untouched is a fact the pane is a shell nobody has used, as a pane this call made is.
		const shell = made || (fresh && pane.pane_id === claim?.pane);
		// A tower whose own tab was lost stands (`existing`): it moves into the pane it was handed. Else a service is made.
		const l = existing ? await core.hub.reseat(existing, record, shell, pane.terminal_id) : (writeService(slot, record), adopt(record, shell, true, pane.terminal_id));
		if (!l) {
			if (made && !core.n.stopped) await closePane(pane.pane_id).catch(() => {}); // the pane it made, never the tab
			throw new Error(`The tower of ${target.label} was closed or moved while it was being opened`);
		}
		// A pane a resident tower hands over is a shell nobody has used once that tower's pi has left it (standing.ts).
		if (given && !made) core.hub.standing.handed(ws, handedBy);
		log.line("tower-opened", { workspace: ws, id: record.id, pane: record.pane, tab: record.tab });
		await Promise.race([l.starting, sleep(core.o.registerMs ?? REGISTER_WAIT_MS)]);
		return answer(l, !existing);
	};

	/** The headless `ensure`: a service with no tab, and a viewer tab when towerstow.ts `viewerGate` says so. The tab this call makes is typed into once (standing.ts, typegate.ts `onceGate`). */
	const openHeadless = async (target: Workspace, existing: Live | undefined, cwd: string | undefined, asked: boolean | "attended"): Promise<Ensured> => {
		const ws = target.workspace_id, view = viewerGate({ asked, attended: !core.o.unattended?.(), service: !existing ? "none" : tabless(existing) ? "tabless" : "tab" });
		if (existing && !view) {
			if (existing.state !== "waiting") await Promise.race([existing.starting, sleep(core.o.registerMs ?? REGISTER_WAIT_MS)]);
			return { ...answer(existing, false), ...(asked === true ? { tab: await tabToShow(existing) } : {}) };
		}
		const dir = target.worktree?.checkout_path ?? cwd;
		let record: ServiceRecord = existing?.record ?? { workspace: ws, label: target.label, id: towerId(slot, ws), name: towerName(slot, target.label), pane: "", tab: "", created: new Date(now()).toISOString(), seq: 0, ...(dir ? { cwd: dir } : {}) };
		if (view) {
			const tab = await createTab(run, ws, record.cwd ?? slot.stateDir, [], TOWER_LABEL);
			await report(run, "pane", tab.paneId, { sb_role: "tower" }).catch(() => {});
			await cfg.api("tab.move", { tab_id: tab.tabId, insert_index: 0 }).catch((cause: Error) => error("tab-move", cause.message));
			const { stowed: _, ...kept } = existing?.record ?? record; // read now: the events queued meanwhile moved its `seq`
			record = { ...kept, pane: tab.paneId, tab: tab.tabId };
		}
		const l = existing ? await core.hub.reseat(existing, record, view) : (writeService(slot, record), adopt(record, view, true));
		if (!l) {
			if (view && !core.n.stopped) await closePane(record.pane).catch(() => {}); // the pane it made, never the tab
			throw new Error(`The tower of ${target.label} was closed or moved while its viewer was made`);
		}
		log.line(existing ? "tower-viewer" : "tower-opened", { workspace: ws, id: record.id, ...(view ? { pane: record.pane, tab: record.tab } : { tab: "none" }) });
		await Promise.race([l.starting, sleep(core.o.registerMs ?? REGISTER_WAIT_MS)]);
		return answer(l, !existing);
	};

	const ensure: Towers["ensure"] = async ({ workspace, pane, cwd, pid, made, view }) => {
		if (!core.o.enabled()) throw new Error("towerRuns.enabled is off in config.json, so the sb server stands in for no tower");
		if (core.n.stopped) throw new Error("the sb server is stopping");
		const since = core.n.quits;
		await activate();
		const all = await workspaces(run);
		const asked = all.find((w) => w.workspace_id === workspace) ?? (all.filter((w) => w.label === workspace).length === 1 ? all.find((w) => w.label === workspace) : undefined);
		if (!asked) throw new Error(`${all.filter((w) => w.label === workspace).length > 1 ? "Several workspaces match" : "No workspace matches"} "${workspace}". Workspaces: ${all.map((w) => `${w.workspace_id} (${w.label})`).join(", ")}`);
		// A sub workspace never has a tower: its parent workspace's tower serves it.
		const target = isSub(asked) ? parentOf(all, asked) : asked;
		if (!target) throw new Error(`${asked.label} is a sub workspace with no open parent workspace, so it has no tower; open the parent workspace first`);
		if (isHead(target) || headLive()?.record.workspace === target.workspace_id) throw new Error(`${target.label} is the head tower's workspace: it has no workspace tower, the head tower is its own`);
		/** What is answered stands: an ask that a Quit tower or the end of the workspace overtook fails. */
		const standing = async (got: Ensured) => {
			const stands = got.resident || (await core.hub.settled(target.workspace_id));
			unlessQuit(target, since);
			if (!stands) throw new Error(`The tower of ${target.label} ended while it was being opened`);
			return got;
		};
		await core.quits.get(target.workspace_id)?.over;
		if (view === true) while (opening.has(target.workspace_id)) await opening.get(target.workspace_id); // an ordinary ensure in flight may return without a viewer
		unlessQuit(target, since);
		const pending = opening.get(target.workspace_id) ?? openFor(target, target === asked ? pane : undefined, cwd, since, pid, target === asked ? made : undefined, view ?? false).then(standing).finally(() => opening.delete(target.workspace_id));
		opening.set(target.workspace_id, pending);
		return pending;
	};
	return { residentOf, adopt, activate, answer, ensure, openHeadless, tabToShow };
}
