import type { HolderCore } from "./holdertypes.ts";
import { basename } from "node:path";
import { restrictLabel } from "./text.ts";
import { isHead, isSub } from "../herdrmodel.ts";
import { type Level, LEVELS } from "./config.ts";
import type { RosterState } from "./roster.ts";
import { inside, towersFor, type NetView } from "./routing.ts";

import { SERVED_TOWER, OPEN_BACKOFF_MS, WAKE_GRACE_MS, WAKE_BACKOFF_MS, WAKE_CAP_MS, WAKES_PER_SENDER, type WakeReason, WAKE_WHY, type WakeState, SERVED_RUN, type Waiting, REPLY_OFFER_MS, REPLY_ABSENT_MS, REPLY_HOLD_MS, STUCK_MS, INBOX_MAX_AGE_MS } from "./holdertypes.ts";
import type { HolderDialogs } from "./holddialogs.ts";

export class TowerInbox {
	private readonly c: HolderCore;
	private readonly dialogs: HolderDialogs;
	constructor(c: HolderCore, dialogs: HolderDialogs) { this.c = c; this.dialogs = dialogs; }

	waitingFor(): ReadonlyMap<string, Waiting> { return this.waiting; }

	private offered = new Map<string, { tower: string; at: number; /** When the first offer of this reply went to this main. */ first?: number }>();
	private draining: Promise<void> | undefined;
	/** Since when every reading missed the main a reply is for, by message. */
	private absent = new Map<string, number>();
	private again = false;
	/** Inbox messages no tower has taken yet: no tower open, or offered and not taken. For the GUI's notices. */
	/** The main whose reply fell back to an ally run, per inbox id: a `taken` of that main that arrives afterwards (it read the item before the rewrite) does not remove the item an ally run is to get. */
	private replyFellBack = new Map<string, string>();
	/** Projects a tower is being opened for, and when an open of a project last ended, whether it worked or not (it is not tried again for `OPEN_BACKOFF_MS`: a tower that is slow to show in the net must not be opened again in a loop). */
	private opening = new Map<string, Promise<void>>();
	private openEnded = new Map<string, number>();
	/** The wakes of an attended device, by project and the id of the workspace asked for (`wakeKey`); who started each one in flight. */
	private wakes = new Map<string, WakeState>();
	private wakingFor = new Map<string, string>();
	private waiting = new Map<string, Waiting>();
	/** C4 (docs/specs/2026-11-21-box-mac-waits.md §4): the inbox messages an ally run took (no longer stuck), and the stuck notices told, once per message and reason. */
	private deliveredIds = new Set<string>();
	private stuckTold = new Set<string>();
	/** An ally run took the inbox message `id` into its session: one `link.log` line names the run, the sender, the team and the ask, never the text (docs/specs/2026-11-05-link-shared-box.md, Audit). */
	delivered(id: string, run: string): void {
		this.deliveredIds.add(id);
		const item = this.c.o.store.readInbox(id);
		if (item) this.c.o.store.log({ event: "tower-run", run, team: item.team, from: item.from, id, ...(item.awaitsReply !== undefined ? { ask: item.awaitsReply } : {}) });
	}

	// ---- The inbox and the towers ----------------------------------------------------------------------------------------------------

	/** Offers each waiting message to the tower that may take it; one pass at a time. */
	drain(): Promise<void> {
		if (this.draining) {
			this.again = true;
			return this.draining;
		}
		this.draining = (async () => {
			do {
				this.again = false;
				await this.drainOnce().catch((error: Error) => this.c.o.store.log({ event: "drain-failed", error: error.message }));
			} while (this.again && this.c.running());
		})().finally(() => (this.draining = undefined));
		return this.draining;
	}
	private async drainOnce(): Promise<void> {
		const { store } = this.c.o;
		if (!this.c.running()) return;
		await store.withLock(() => void (store.purgeInbox(INBOX_MAX_AGE_MS, this.c.now()), this.c.admin.purgeInvites(), this.purgeThreads()));
		const ids = store.inboxIds();
		for (const id of this.waiting.keys()) if (!ids.includes(id)) this.waiting.delete(id);
		for (const id of this.absent.keys()) if (!ids.includes(id)) this.absent.delete(id);
		const wanted = new Set([...this.waiting.values()].map((w) => w.wakeKey));
		for (const key of this.wakes.keys()) if (!wanted.has(key) && !this.opening.has(key)) this.wakes.delete(key);
		// The pi notice for ghost names is told again once no ghost message of the team waits.
		const ghostTeams = new Set([...this.waiting.values()].filter((w) => w.target === "?").map((w) => w.team));
		for (const key of [...this.c.told]) { const m = /^inbox\/(.+)\/ghost$/.exec(key); if (m && !ghostTeams.has(m[1]!)) this.c.told.delete(key); }
		if (ids.length === 0) return;
		const config = this.c.o.config(), net = await this.c.o.net(), servedNow = new Set<string>(), runsOn = this.c.o.runsOn();
		for (const id of ids) {
			const item = store.readInbox(id);
			if (!item) {
				// A file that cannot be read as a message (damaged by hand or by a full disk) is dropped, not kept for seven days.
				store.log({ event: "inbox-dropped", id, reason: "damaged" });
				await store.withLock(() => store.removeInbox(id));
				continue;
			}
			const policy = config.teams.get(item.team), run = this.c.runs().get(item.team);
			if (!policy || !run || run.dead) continue;
			this.waiting.set(id, this.waiting.get(id) ?? { team: item.team, from: item.fromLabel, fromId: item.from, since: item.received, toWorkspace: item.toWorkspace, offered: false });
			// The sender's membership is checked again at the moment a tower would get the message.
			let roster: RosterState;
			try {
				roster = this.c.loadTeam(item.team).state;
			} catch {
				continue;
			}
			if (!roster.members.has(item.from)) {
				store.log({ event: "inbox-dropped", id, reason: "sender-left", from: item.from });
				await store.withLock(() => store.removeInbox(id));
				continue;
			}
			const pickedWs = () => towersFor(net, policy.project, item.toWorkspace)[0]?.workspace.workspace_id;
			if (item.wait && this.c.o.waits) {
				// A link wait, or a state of one: the router takes it (docs/specs/2026-11-21-box-mac-waits.md §2.2); no ally run ever gets it. One it holds waits here for the next pass. One no tower here routes goes on below as a tower
				// message that found no tower (woken, opened, or told to the boss), or to a tower the server does not run, never to an ally run (BMWR-F002).
				const took = await this.c.o.waits.take(item, pickedWs()).catch((error: Error) => (store.log({ event: "wait-take-failed", id, error: error.message }), "held" as const));
				if (took === "held-notified") await store.withLock(() => {
					const current = store.readInbox(id);
					if (current) store.putInbox({ ...current, heldNotified: true });
				});
				if (took === true) {
					this.waiting.delete(id);
					await store.withLock(() => {
						// The open may still be held here, without a ledger row to cancel. Match its authenticated sender and team too.
						if (item.wait?.state === "cancelled" || item.wait?.state === "expired") for (const other of store.inboxIds()) {
							const pending = store.readInbox(other);
							if (pending?.wait?.state === "open" && pending.from === item.from && pending.team === item.team && pending.wait.id === item.wait.id) {
								store.removeInbox(other);
								this.waiting.delete(other);
							}
						}
						store.removeInbox(id);
					});
				}
				if (took !== false) continue;
			}
			if (item.reply) {
				// An answer to an ask a local tower made for a main goes to that main, as peer data. A main that is gone (for a minute no reading showed it as a live main; one that shows nobody says nothing) hands it to the wait router, which looks again and
				// tells it, a standing main, or the tower (C2, docs/specs/2026-11-21-box-mac-waits.md §4); only a build with no router hands it to an ally run, which is told who asked. A live main keeps the offer, again every 30 s, until the ask's 24 hours end.
				const main = net.sessions.find((s) => s.id === item.reply!.main), mainPane = main && net.panes.find((p) => p.pane_id === main.herdrLocation?.paneId);
				const live = !!main && mainPane?.tokens?.sb_role === "main", was = this.offered.get(id), first = live && was?.tower === main.id ? (was.first ?? was.at) : this.c.now();
				const over = live && !this.c.o.waits && this.c.now() - first >= REPLY_OFFER_MS, expired = this.c.now() - item.received >= REPLY_HOLD_MS;
				const entry = this.waiting.get(id)!;
				delete entry.absent;
				if (live) this.absent.delete(id);
				else if (!expired && this.c.o.waits) {
					entry.absent = true;
					if (!net.sessions.length || !net.panes.length) continue;
					const since = this.absent.get(id) ?? this.c.now();
					this.absent.set(id, since);
					if (this.c.now() - since < REPLY_ABSENT_MS) continue; // it stays here whole, and goes to that main in any workspace once it is seen
					delete entry.absent;
				}
				if (!live || over || expired) {
					const { reply, ...plain } = item, why = !main ? "gone" : !live ? "not-main" : expired ? "expired" : "not-taken";
					this.offered.delete(id);
					const routed = this.c.o.waits?.orphan ? await this.c.o.waits.orphan(item, reply!.mainName, pickedWs()).catch((error: Error) => (store.log({ event: "wait-take-failed", id, error: error.message }), false)) : false;
					if (routed === "held") continue;
					if (routed) {
						store.log({ event: "reply-routed", id, why });
						this.waiting.delete(id);
						await store.withLock(() => store.removeInbox(id));
						continue;
					}
					await store.withLock(() => store.putInbox({ ...plain, askedBy: reply!.mainName }));
					if (main) this.noteReplyFallback(id, main.id);
					store.log({ event: "reply-fallback", id, why });
					this.again = true;
					continue;
				}
				if (was && was.tower === main.id && this.c.now() - was.at < (this.c.o.offerAgainMs ?? 30_000)) continue;
				this.offered.set(id, { tower: main.id, at: this.c.now(), first });
				this.waiting.get(id)!.offered = true;
				await this.c.o.offer(main, id);
				continue;
			}
			const picks = towersFor(net, policy.project, item.toWorkspace), first = picks[0];
			if (!first) {
				// The notice names the workspace the sender asked for when it is a workspace of this computer that a tower could be woken in (not the head, not a sub workspace), else the project: an id of a workspace that is gone is no word for the boss.
				const byId = !!item.toWorkspace && net.workspaces.some((w) => w.workspace_id === item.toWorkspace);
				const asked = item.toWorkspace ? net.workspaces.find((w) => !isSub(w) && !isHead(w) && (byId ? w.workspace_id === item.toWorkspace : w.label === item.toWorkspace) && net.panes.some((p) => p.workspace_id === w.workspace_id && p.cwd !== undefined && inside(p.cwd, policy.project))) : undefined;
				const where = asked ? restrictLabel(asked.label) : undefined, project = basename(policy.project) || policy.project, ghost = !!item.toWorkspace && !asked;
				const level = config.trust.get(item.from) ?? "reply", mode = this.towerMode(level);
				if (mode === "open") this.openFor(policy.project, item.from, item.toWorkspace || undefined);
				const ref = mode === "wake" ? this.wakeFor(policy.project, item.from, asked?.workspace_id, ghost, runsOn, net) : undefined;
				const target = ghost ? "?" : (asked?.workspace_id ?? "");
				Object.assign(this.waiting.get(id)!, { offered: false, workspace: where, project, target, wakeKey: ref?.key, local: ref?.local });
				// On an attended device the wake comes first: the boss hears of the message only when it did not work.
				const wake = this.wakeOf(this.waiting.get(id)!);
				if (wake && this.wakeHides(wake, this.c.now())) continue;
				const why = wake?.state === "none" ? "; no workspace is open for it on this computer (open the project's workspace and it goes through)" : wake?.state === "off" ? "; tower runs are switched off on this computer, so nothing can wake it (switch them on and it goes through)" : wake?.state === "failed" ? `; waking its tower did not work (${WAKE_WHY[wake.reason ?? "other"]}); it is tried again later` : "";
				// Messages for names that are no workspace here make one notice, not one each.
				this.c.tellOnce(ghost ? `inbox/${item.team}/ghost` : `inbox/${id}`, `Straw Link: a message from ${item.fromLabel} is not delivered yet; it waits for the tower of ${where ? `workspace ${where}` : `project ${project}`}${why}`, "info");
				continue;
			}
			if (SERVED_TOWER.test(first.session.id) || (this.c.o.runsOn() && SERVED_RUN.test(first.session.name ?? ""))) {
				// A wait the router did not take with a tower the server runs (one stopping): it waits for the router's next pass, never for an ally run.
				if (item.wait && this.c.o.waits) continue;
				// The sb server stands in for this tower: the message stays in the inbox until an ally run has it, and the server is told one waits (`servedFor`).
				Object.assign(this.waiting.get(id)!, { offered: false, served: true, identity: first.session.id });
				servedNow.add(first.session.id);
				continue;
			}
			// An offer is sticky: the tower that has it keeps it while it is still a tower of the project, so a tower that opens nearer the root,
			// or a changed workspace order, never gives the same message to a second one while the first still holds it.
			const was = this.offered.get(id), pick = (was && picks.find((p) => p.session.id === was.tower)) || first;
			if (was && was.tower === pick.session.id && this.c.now() - was.at < (this.c.o.offerAgainMs ?? 30_000)) continue;
			this.offered.set(id, { tower: pick.session.id, at: this.c.now() });
			this.waiting.get(id)!.offered = true;
			await this.c.o.offer(pick.session, id);
		}
		for (const identity of servedNow) {
			try {
				this.c.o.served?.(identity);
			} catch (error) {
				store.log({ event: "served-failed", error: String(error) });
			}
		}
		await this.tellStuck();
	}

	/**
	 * C4 (b), (c) (docs/specs/2026-11-21-box-mac-waits.md §4; boss decision D6): an unattended box tells the asker of a message that carries an ask and has waited 10 minutes with no run started, or whose tower would not open, why, in a
	 * `notice` whose `ref` names the ask (a build that takes no ref gets the notice without it). Once per message and reason; it does not close the ask.
	 */
	private async tellStuck(refused?: string): Promise<void> {
		if (this.c.o.attended?.() ?? true) return;
		for (const key of [...this.stuckTold]) if (!this.waiting.has(key.split("\n")[0]!)) this.stuckTold.delete(key);
		for (const id of [...this.deliveredIds]) if (!this.waiting.has(id)) this.deliveredIds.delete(id);
		for (const [id, w] of this.waiting) {
			if (this.deliveredIds.has(id) || (!refused && this.c.now() - w.since < STUCK_MS) || (refused && w.project !== basename(refused))) continue;
			const item = this.c.o.store.readInbox(id);
			if (!item?.awaitsReply || item.reply || item.wait) continue;
			const reason = refused ? "a tower could not be opened for it here" : w.served ? "it waits for an ally run of the tower here, whose runs are busy, held, or at their limit" : w.offered ? "the tower here was offered it and has not taken it yet" : w.local === "off" ? "tower runs are switched off here" : `no tower here takes messages for project ${w.project ?? "?"} yet`;
			if (this.stuckTold.has(`${id}\n${reason}`)) continue;
			this.stuckTold.add(`${id}\n${reason}`);
			const minutes = Math.max(1, Math.round((this.c.now() - w.since) / 60_000));
			await this.dialogs.sendDialog(item.team, item.from, "notice", { kind: refused ? "inbox-refused" : "inbox-stuck", unit: w.workspace ?? w.project ?? "", text: `Your message has waited ${minutes} min here and no run took it yet: ${reason}.`, ref: item.awaitsReply })
				.then(() => this.c.o.store.log({ event: "stuck-notice", id, to: item.from }), (error: Error) => this.c.o.store.log({ event: "stuck-notice-failed", id, error: error.message }));
		}
	}

	/** What a message that found no tower may do: an attended device wakes (a teammate at `reply` or higher, every member the roster holds), an unattended one opens (a `dispatch` sender); with no seam, nothing. */
	private towerMode(level: string): "wake" | "open" | undefined {
		if (!this.c.o.openTower) return undefined;
		return (this.c.o.attended?.() ?? true) ? (LEVELS.includes(level as Level) ? "wake" : undefined) : level === "dispatch" ? "open" : undefined;
	}

	/**
	 * A message found no tower. On an unattended device a controller at `dispatch` gets one opened for the project (docs/specs/2026-10-26-sb-backend.md, Unattended devices): a workspace of the project, or a new one. One at a time per
	 * project, and not again for 60 s after one ended; the drain runs again when it is done, and the message then finds the tower the server runs.
	 */
	private openFor(project: string, from: string, toWorkspace: string | undefined): void {
		const { openTower, store } = this.c.o;
		if (!openTower || this.opening.has(project)) return;
		const ended = this.openEnded.get(project);
		if (ended !== undefined && this.c.now() - ended < OPEN_BACKOFF_MS) return;
		store.log({ event: "tower-open", project, from });
		const attempt = (async () => {
			try {
				await openTower(project, toWorkspace, from, "open");
				store.log({ event: "tower-opened", project });
			} catch (error) {
				store.log({ event: "tower-open-failed", project, error: (error as Error).message });
				await this.tellStuck(project).catch(() => undefined);
			}
		})().finally(() => {
			this.openEnded.set(project, this.c.now());
			this.opening.delete(project);
			if (this.c.running()) void this.drain();
		});
		this.opening.set(project, attempt);
	}

	/** How long after it ended a wake is not tried again. */
	private wakeBackoff(w: WakeState): number {
		const cap = w.state === "none" || w.state === "woke" || w.state === "failed" ? WAKE_CAP_MS[w.state] : 0;
		return Math.min(cap, WAKE_BACKOFF_MS * 2 ** Math.min(w.streak, 16));
	}

	/** Whether the notice waits for this wake: it is queued or in flight, or it worked less than two minutes ago (counted from the first of the wakes that worked in a row); a tower that has not taken the message by then is the boss's to hear of. */
	wakeHides(w: WakeState, now: number): boolean {
		return w.state === "queued" || w.state === "waking" || (w.state === "woke" && now - w.first < WAKE_GRACE_MS);
	}

	/** How the wake a message waits on stands: kept under its key, or (for a name that is no workspace here, and for tower runs switched off) read afresh at each drain, as no wake is made. */
	wakeOf(w: { wakeKey?: string; local?: "none" | "off" }): WakeState | undefined {
		return w.local !== undefined ? { at: 0, first: 0, state: w.local, streak: 0 } : w.wakeKey === undefined ? undefined : this.wakes.get(w.wakeKey);
	}

	/**
	 * A message found no tower on an attended device. The tower of a workspace this device already has is woken, and nothing else is made: no workspace and no base, only (by `ensure-tower`) the tower's tab in that existing workspace, with no
	 * focus and nothing typed into another pane (the boss's rulings of 2026-11-07, No tower service for the team's project). A name that is no workspace here, and tower runs switched off, are answered without a call. One wake at a time per
	 * project and workspace asked for (by id, so no name a sender makes up makes another), at most `WAKES_PER_SENDER` in flight for one sender, and again only after a back-off by outcome (`wakeBackoff`; a `none` also when the workspaces of
	 * the project changed). Returns the key the wake is kept under for the notice, or the answer that needed none; `undefined` when nothing is woken.
	 */
	private wakeFor(project: string, from: string, asked: string | undefined, ghost: boolean, runsOn: boolean, net: NetView): { key?: string; local?: "none" | "off" } {
		if (!runsOn) return { local: "off" };
		if (ghost) return { local: "none" };
		const { openTower, store } = this.c.o, key = `${project}\n${asked ?? ""}`, now = this.c.now(), before = this.wakes.get(key), prior = before?.state === "queued" ? undefined : before;
		if (this.opening.has(key)) return { key };
		// The workspaces of the project that could take a tower: when they change, a wake that found none has something new to look at.
		const sig = () => net.workspaces.filter((w) => !isSub(w) && !isHead(w) && (asked === undefined || w.workspace_id === asked) && net.panes.some((p) => p.workspace_id === w.workspace_id && p.cwd !== undefined && inside(p.cwd, project))).map((w) => w.workspace_id).sort().join(",");
		if (prior && now - prior.at < this.wakeBackoff(prior) && !(prior.state === "none" && prior.sig !== sig())) return { key };
		if ([...this.wakingFor.values()].filter((f) => f === from).length >= WAKES_PER_SENDER) {
			if (!before) this.wakes.set(key, { at: now, first: now, state: "queued", streak: 0 });
			return { key };
		}
		// A wake that failed stays on the notice while it is tried again, and one that worked stays as it was (its grace is not restarted); only a first wake shows as in flight. The log has a line when the state changes, not at each try.
		if (!prior) {
			store.log({ event: "tower-wake", project, from, ...(asked ? { workspace: asked } : {}) });
			this.wakes.set(key, { at: now, first: now, state: "waking", streak: 0 });
		}
		const settle = (state: "woke" | "failed" | "none", reason?: WakeReason, error?: string) => {
			const same = prior?.state === state && prior.reason === reason;
			this.wakes.set(key, { at: this.c.now(), first: state === "woke" && prior?.state === "woke" ? prior.first : this.c.now(), state, streak: same ? prior!.streak + 1 : 0, ...(reason ? { reason } : {}), ...(state === "none" ? { sig: sig() } : {}) });
			if (!same) store.log(state === "woke" ? { event: "tower-woke", project } : state === "none" ? { event: "tower-wake-none", project } : { event: "tower-wake-failed", project, error });
		};
		const attempt = (async () => {
			try {
				settle((await openTower!(project, asked, from, "wake")) === "no-workspace" ? "none" : "woke");
			} catch (error) {
				const code = (error as { code?: unknown }).code;
				settle("failed", code === "service" || code === "project" ? code : "other", restrictLabel((error as Error).message).slice(0, 200));
			}
		})().finally(() => {
			this.wakingFor.delete(key);
			this.opening.delete(key);
			if (this.c.running()) void this.drain();
		});
		this.opening.set(key, attempt);
		this.wakingFor.set(key, from);
		return { key };
	}

	/** Threads older than 7 days go, and so does the thread of a device that is no member of any team this computer still has a file for (it left, was removed, or this computer left the team). Under the lock. */
	private purgeThreads(): void {
		const { store } = this.c.o;
		store.purgeThreads(this.c.now());
		const members = new Set<string>();
		for (const team of store.teamIds()) {
			try {
				for (const id of this.c.loadTeam(team).state.members.keys()) members.add(id);
			} catch {
				return; // a team file that cannot be read says nothing about who left
			}
		}
		for (const device of store.threadDevices()) if (!members.has(device)) store.removeThread(device);
	}

	private noteReplyFallback(id: string, main: string): void {
		this.replyFellBack.set(id, main);
		for (const old of this.replyFellBack.keys()) if (this.replyFellBack.size > 200) this.replyFellBack.delete(old); else break;
	}

	/** The tower that was offered a message has put it into its session: it leaves the inbox. */
	async taken(id: string, tower: string): Promise<void> {
		const was = this.offered.get(id);
		if (was && was.tower !== tower) return;
		if (!was && this.replyFellBack.get(id) === tower) return;
		this.replyFellBack.delete(id);
		this.offered.delete(id);
		this.waiting.delete(id);
		await this.c.o.store.withLock(() => this.c.o.store.removeInbox(id));
	}
}
