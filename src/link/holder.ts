import { HolderSend } from "./holdsend.ts";
import { HolderDialogs } from "./holddialogs.ts";
import { HolderAdjust } from "./holdadjust.ts";
import { HolderJob } from "./holdjob.ts";
import { HolderOwner } from "./holdowner.ts";
import type { OwnerScope, OwnerWire } from "./ownerwire.ts";
import type { JobWire } from "./jobwire.ts";
import type { AdjustWire } from "./capwire.ts";
import { TowerInbox } from "./holdinbox.ts";
import { HolderBoard, linkUpOf, streamState } from "./holdboard.ts";
import { HolderView } from "./holdview.ts";
import type { HolderCore } from "./holdertypes.ts";
import { Buffer } from "node:buffer";
import { createHoldOps, type HoldOps } from "./holdops.ts";
import type { LinkConfig, Share } from "./config.ts";
import { shortId, type DeviceKeys } from "./device.ts";
import { openEnvelope, parseEnvelope, recordTaken, type Header, type ReceiveState } from "./envelope.ts";
import { RelayError, UnauthorizedError } from "./errors.ts";
import { type Board, type Caps, type ConfirmAnswer, type ConfirmRequest, type DialogAnswer, type DialogClose, type DialogOpen, KINDS, kindOk, type MainStatus, type Notice, type OperateMessage, operateDirectionOk, type Presence, type TowerMessage, type TowerReply, type UnitStatus, type UnitStop } from "./kinds.ts";
import { TeamAdmin } from "./admin.ts";
import type { PoolWire } from "./pool.ts";
import { Outbox, type QueuedEnvelope } from "./outbox.ts";
import { Requests } from "./request.ts";
import { encodeEntry, replayEncoded, type Role, type RosterEntry, type RosterState } from "./roster.ts";
import { oneTeamEach, resolveDevice, type MemberRef } from "./routing.ts";
import type { Disposition, EnvelopeEvent, LiveEvent, RelayEvent, RosterEvent } from "./sse.ts";
import { TeamFileError, type InboxItem, type TeamFile, type ThreadRow } from "./store.ts";

import { type HolderOptions, type UnitStopResult, type ConfirmRequestInput, type ConfirmView, type SendRequest, type SendResult, type DeviceUnits, type LinkSummary, type LinkView, type AllyTeam, type AllyBoard, LIVE_FRESH_MS, HELLO, PRESENCE_ONLINE_MS, refusal, b64, type TeamRun } from "./holdertypes.ts";
// The link holder's work (docs/specs/2026-10-25-straw-link.md, Link holder). Only the session the election names runs this: it reads the device
// keys, holds the relay stream of each team, and writes the team files; every write is under link/holder.lock. A message the relay delivers is
// checked and decrypted, then written to the inbox (a durable, private staging area), and only then acknowledged, so a crash or a takeover
// delivers it again rather than losing it, and the receive checks drop the second copy. A tower takes it from the inbox when it is idle.

export class LinkHolder {
	private readonly sender: HolderSend;
	private readonly dialogs: HolderDialogs;
	private readonly adjust: HolderAdjust;
	private readonly job: HolderJob;
	private readonly owners: HolderOwner;
	private readonly inbox: TowerInbox;
	private readonly board: HolderBoard;
	private readonly views: HolderView;
	private readonly core: HolderCore;
	private readonly o: HolderOptions;
	private readonly now: () => number;
	private runs = new Map<string, TeamRun>();
	private readonly bornAt: number;
	private device: { keys: DeviceKeys; label: string } | undefined;
	private timer: ReturnType<typeof setInterval> | undefined;
	private running = false;
	private told = new Set<string>();
	/** Teams stopped for good (a roster fork, a removed device, a lost team file), with the team file's stamp at that moment. The mark is also on disk, for the next holder. */
	private stopped = new Map<string, string>();
	private heard = new Map<string,number>();
	lastHeard(team:string,device:string){return this.heard.get(`${team}:${device}`);}
	poolCaughtUp(){return [...this.runs.values()].every(r=>r.dead||!r.stream?.events?.applying);}
	/** What `operateOn` read at the last tick (nothing before the first). */
	private operateRead: boolean | undefined;
	/** `tower-reply`s that stopped waiting for the relay (they answered "queued"), by envelope id: what to send instead when the relay refuses the kind. */
	private lateReplies = new Map<string, () => void>();
	/** What the GUI does to teams (admin.ts). */
	readonly admin: TeamAdmin;
	/** The link actions agents ask for, waiting for the boss (request.ts). */
	readonly requests: Requests;
	/** Device holds (holdops.ts, docs/specs/2026-11-26-device-hold.md). */
	readonly holds: HoldOps;

	constructor(o: HolderOptions) {
		this.o = o;
		this.now = o.now ?? Date.now;
		this.bornAt = this.now();
		const stateDir = o.stateDir ?? "", me = this;
		this.admin = new TeamAdmin({
			store: o.store, stateDir, home: o.home ?? "", agentDir: o.agentDir ?? "", now: () => this.now(),
			device: () => this.device!, config: o.config, unattended: () => (o.attended ? !o.attended() : false), relayFor: (url, keys) => o.relay(url, keys),
			runs: () => [...this.runs.values()], load: (team) => this.loadTeam(team),
			takeEntries: (run, entries) => this.takeEntries(run as TeamRun, entries), syncRoster: (run) => this.syncRoster(run as TeamRun),
			refresh: () => this.refresh(), stopTeam: async (team) => {
				const run = me.runs.get(team);
				me.runs.delete(team);
				if (run) await me.stopRun(run);
				me.rosterChanged(team);
			},
			notify: (text, level) => o.notify(text, level), log: (entry) => o.store.log(entry),
		});
		this.holds = createHoldOps({
			teams: () => this.admin.teamViews(), caps: (team, device) => this.capsFor(team, device), now: () => this.now(), attended: o.attended ?? (() => true), linkDir: o.store.dir, ...(o.boardDir ? { boardDir: o.boardDir } : {}),
			net: () => o.net(), allies: () => this.allySeen(), notice: (team, device, n) => this.sendDialog(team, device, "notice", n),
		});
		this.requests = new Requests({ admin: this.admin, teams: () => this.admin.teamViews(), now: () => this.now(), attended: o.attended ?? (() => true), home: o.home ?? "", agentDir: o.agentDir ?? "", holds: this.holds });
		this.core = {
			o, now: this.now, bornAt: this.bornAt, admin: this.admin, stopped: this.stopped, told: this.told,
			runs: () => this.runs, device: () => this.device, running: () => this.running, waiting: () => this.inbox.waitingFor(),
			loadTeam: (team) => this.loadTeam(team), tellOnce: (key, text, level) => this.tellOnce(key, text, level),
			thread: (device, row) => this.thread(device, row), operateListed: () => this.operateListed(),
			onLateReply: (id, reply) => { this.lateReplies.set(id, reply); }, resolveTeammate: (device) => this.resolveTeammate(device),
		};
		this.sender = new HolderSend(this.core);
		this.dialogs = new HolderDialogs(this.core, this.sender);
		this.adjust = new HolderAdjust(this.core, this.sender);
		this.job = new HolderJob(this.core, this.sender);
		this.owners = new HolderOwner(this.core, this.sender);
		this.inbox = new TowerInbox(this.core, this.dialogs);
		this.board = new HolderBoard(this.core, this.sender);
		this.views = new HolderView(this.core, this.sender, this.dialogs, this.inbox, this.board);
	}

	get active(): boolean {
		return this.running;
	}

	// ---- Start and stop ----------------------------------------------------------------------------------------------------------------

	async start(): Promise<void> {
		if (this.running) return;
		this.running = true;
		const { store } = this.o;
		try {
			this.device = await store.withLock(() => store.ensureDevice());
			await this.refresh();
			this.takeJoinFile();
		} catch (error) {
			// `running` stays false after a failed start, so the module sees there is no holder and nothing answers "queued" to a send.
			await this.stop();
			throw error;
		}
		this.timer = setInterval(() => void this.tick().catch((error: Error) => store.log({ event: "tick-failed", error: error.message })), this.o.drainMs ?? 5000);
		this.timer.unref();
	}

	/** Ends every stream and timer; safe to call again, and after a displacement. */
	async stop(): Promise<void> {
		this.running = false;
		clearInterval(this.timer);
		const runs = [...this.runs.values()];
		this.runs.clear();
		for (const run of runs) this.rosterChanged(run.team);
		await Promise.all(runs.map((run) => this.stopRun(run)));
	}
	private async stopRun(run: TeamRun): Promise<void> {
		clearInterval(run.presenceTimer);
		clearTimeout(run.haltTimer);
		// Envelopes the relay has not taken yet get a moment: a holder that steps down should not drop a message the boss just sent.
		let grace: ReturnType<typeof setTimeout> | undefined;
		await Promise.race([run.outbox.idle(), new Promise<void>((resolve) => (grace = setTimeout(resolve, 2000)))]);
		clearTimeout(grace);
		await run.outbox.stop();
		await run.stream?.stop().catch(() => undefined);
	}

	/** Once per notice key: a repeated notice would fill the screen. */
	private tellOnce(key: string, text: string, level: "info" | "warning" | "error" = "warning"): void {
		if (this.told.has(key)) return;
		this.told.add(key);
		this.o.store.log({ event: "notice", key, text });
		this.o.notify(text, level);
	}

	/** An unattended device's `link/join.txt` (admin.ts `joinFileTick`); the relay call it makes does not hold up the tick. */
	private takeJoinFile(): void {
		void this.admin.joinFileTick().catch((error: Error) => this.o.store.log({ event: "join-file-failed", error: error.message }));
	}

	private async tick(): Promise<void> {
		if (!this.running) return;
		await this.refresh();
		this.takeJoinFile();
		await this.drain();
		await this.sendBoards();
		this.watchOperate();
		await this.sendCaps();
	}

	/** Whether this holder lists `operate/1`: it has a sink, and (an unattended device) its policy grants someone operate now. */
	private operateListed(): boolean {
		if (!this.o.operate) return false;
		if (!this.o.operateOn) return true;
		try {
			return this.o.operateOn();
		} catch {
			return false;
		}
	}
	/** A policy that gained or lost `operate` changes the caps at once (the peers stop or start offering this box), and the operate side is told. */
	private watchOperate(): void {
		if (!this.o.operateOn) return;
		const on = this.operateListed(), first = this.operateRead === undefined;
		if (on === this.operateRead) return;
		this.operateRead = on;
		if (!first) for (const run of this.runs.values()) run.capsSent.due = true;
		try {
			this.o.operateChanged?.(on);
		} catch (error) {
			this.o.store.log({ event: "operate-changed-failed", error: (error as Error)?.name ?? "Error" });
		}
	}

	/** Starts the teams that have a team file and a config entry, stops the ones that lost either, and tells about the rest once. */
	async refresh(): Promise<void> {
		const { store } = this.o, config = this.o.config();
		for (const problem of config.problems) this.tellOnce(`config/${problem}`, `Straw Link: ${problem}`);
		for (const [team, run] of this.runs) {
			if (!config.teams.has(team) || run.dead) {
				this.runs.delete(team);
				void this.stopRun(run);
				if (!run.dead) this.rosterChanged(team);
			}
		}
		for (const team of store.teamIds()) {
			if (this.runs.has(team) || !this.running) continue;
			if (config.teams.has(team) && (await this.stillStopped(team))) continue;
			if (!config.teams.has(team)) {
				if (this.admin.joiningTeam() === team) continue; // a join waiting for its project folder
				this.tellOnce(`noconfig/${team}`, `Straw Link: team ${team.slice(0, 6)} has no entry under link.teams in config.json (or in the policy file on an unattended device), so it takes no messages`, "info");
				continue;
			}
			try {
				await this.startTeam(team);
			} catch (error) {
				this.tellOnce(`start/${team}`, `Straw Link: team ${team.slice(0, 6)} cannot be used: ${(error as Error).message}`);
			}
		}
		for (const policy of config.teams.keys()) {
			if (!store.teamIds().includes(policy)) this.tellOnce(`nofile/${policy}`, `Straw Link: team ${policy.slice(0, 6)} is in the team list (config.json, or the policy file on an unattended device) but this device has no team file for it; join the team again`);
		}
	}

	/** Whether the team was stopped and its team file is still the one it was stopped with; a file that was replaced (a join again) lifts the mark. */
	private async stillStopped(team: string): Promise<boolean> {
		const { store } = this.o, known = this.stopped.get(team) ?? store.readStopped(team)?.stamp;
		if (known === undefined) return false;
		if (known === store.teamStamp(team)) return true;
		this.stopped.delete(team);
		await store.withLock(() => store.clearStopped(team));
		return false;
	}

	private loadTeam(team: string): { tf: TeamFile; state: RosterState } {
		const tf = this.o.store.readTeam(team), self = this.device!.keys;
		const keys = new Map(Object.entries(tf.keys).map(([epoch, hex]) => [Number(epoch), Buffer.from(hex, "hex")]));
		const replay = replayEncoded(Buffer.from(team, "hex"), tf.entries.map((e) => Buffer.from(e, "base64url")), { self, keys });
		if (!replay.ok) throw new RosterFork(`entry ${replay.seq} is invalid (${replay.reason})`);
		if (!replay.value.members.has(self.id) || replay.value.selfRemoved) throw new RosterFork("this device is not in the roster");
		return { tf, state: replay.value };
	}

	private async startTeam(team: string): Promise<void> {
		const { store } = this.o, device = this.device!;
		const { tf } = this.loadTeam(team);
		const teamId = Buffer.from(team, "hex"), client = this.o.relay(tf.relay, device.keys);
		const gone = new Map<string, string>(), settled = new Map<string, "posted" | "halted" | Error>(), waiters = new Map<string, () => void>();
		const settle = (id: Buffer, outcome: "posted" | "halted" | Error) => {
			const key = id.toString("hex");
			const who = gone.get(key);
			if (who !== undefined) {
				if (outcome === "halted") return;
				gone.delete(key);
				// A `tower-reply` the relay refused after the send stopped waiting goes again as the plain `tower` it falls back to.
				const again = this.lateReplies.get(key);
				this.lateReplies.delete(key);
				if (again && outcome instanceof RelayError && outcome.code === "unknown-kind") return void again();
				if (outcome instanceof Error) this.o.notify(`Straw Link: the relay refused ${who}: ${refusal(outcome)}`, "warning");
				return;
			}
			settled.set(key, outcome);
			waiters.get(key)?.();
		};
		// The envelope leaves the disk once the relay holds it or refused it for good; a crash before this reposts it, and the relay dedupes on the id.
		const forget = (item: QueuedEnvelope) => void store.withLock(() => store.removeOutbox(team, item)).catch((error: Error) => store.log({ event: "outbox-remove-failed", team, error: error.message }));
		const outbox = new Outbox({
			post: (bytes, signal) => client.postEnvelope(teamId, bytes, signal),
			// Reserve the seq, build the envelope, and write it to disk under one lock: another holder that takes over never sees a number without its file.
			reserveSeq: () => store.reserveSeq(),
			atomically: (step) => store.withLock(step),
			save: (item) => store.putOutbox(team, item),
			backoff: this.o.backoff, sleep: this.o.sleep,
			onPosted: (item) => {
				forget(item);
				settle(item.id, "posted");
			},
			onRejected: (item, error) => {
				store.log({ event: "send-rejected", team, error: String(error) });
				forget(item);
				this.o.remote?.unsent(item.id.toString("hex"));
				settle(item.id, error instanceof Error ? error : new Error(String(error)));
			},
			onHalt: (item, error) => {
				this.tellOnce(`halt/${team}`, `Straw Link: the relay refused this device (${error.code}); it is no longer a member of team ${team.slice(0, 6)}, or its clock is off`, "error");
				settle(item.id, "halted");
				// A 401 can be a clock that was off: the refused envelope is tried again after a while, and a send meanwhile is refused up front.
				run.haltTimer = setTimeout(() => this.runs.get(team) === run && !run.dead && run.outbox.resume(), this.o.haltRetryMs ?? 60_000);
				run.haltTimer.unref();
			},
			onRetry: (_item, error) => store.log({ event: "send-retry", team, error: String(error) }),
		});
		const run: TeamRun = { team, teamId, client, outbox, stream: undefined, presences: new Map(), boards: new Map(), boardSent: { hash: undefined, looked: 0, at: 0, ts: 0, epoch: 0, offUntil: 0, wasEmpty: false }, lastEphemeral: new Map(), caps: new Map(), units: new Map(), unitTs: 0, liveTs: 0, liveChain: Promise.resolve(), liveOffUntil: 0, capsSent: { at: 0, ts: 0, offUntil: 0, due: false, hello: true }, replyOffUntil: 0, presenceTimer: undefined, dead: undefined, settled, haltTimer: undefined, gone, waiters, downSince: undefined, headDiff: new Map() };
		this.runs.set(team, run);
		// What an earlier holder (or this one before a restart) built and did not see land goes first, in order, before anything new is accepted.
		for (const item of store.outboxPending(team)) {
			const sealed = parseEnvelope(item.bytes);
			if (!sealed || sealed.header.seq !== item.seq || !Buffer.from(sealed.header.id).equals(item.id) || sealed.header.from !== device.keys.id) {
				store.log({ event: "outbox-skipped", team, seq: item.seq, id: item.id.toString("hex") });
				continue;
			}
			gone.set(item.id.toString("hex"), `a message queued earlier (seq ${item.seq})`);
			outbox.enqueue(item);
		}
		run.stream = client.stream(teamId, {
			onEvent: (event) => this.onEvent(run, event),
			lastEventId: tf.lastEventId || undefined,
			backoff: this.o.backoff, sleep: this.o.sleep,
			onAckError: (error) => store.log({ event: "ack-failed", team, error: String(error) }),
			onState: (st) => {
				streamState(run, st.state, this.now()); // downSince for the outage notice, upSince for the capacity watch (B3)
				// A stream that (re)starts is a reason to send the board once more (the 15 second spacing still holds).
				if (st.state === "open") (Object.assign(run.boardSent, { hash: undefined, looked: 0 }), (run.capsSent.at = 0), (run.liveOffUntil = 0));
			},
		});
		void run.stream.start();
		void run.stream.done.then((end) => {
			if (end.reason === "refused") this.kill(run, `the relay refused the stream (${end.error.status} ${end.error.code}): this device is no longer a member`, end.error instanceof UnauthorizedError ? "error" : "warning");
			else if (end.reason === "failed") this.kill(run, `the stream failed: ${String(end.error)}`);
		});
		const share = this.o.config().teams.get(team)?.share;
		if (share) {
			run.presenceTimer = setInterval(() => void this.sendPresence(run).catch((error: Error) => store.log({ event: "presence-failed", team, error: error.message })), this.o.presenceMs ?? 30_000);
			run.presenceTimer.unref();
			void this.sendPresence(run).catch((error: Error) => store.log({ event: "presence-failed", team, error: error.message }));
		}
	}

	/** The team can no longer be used; nothing more is taken from it until it is started again by a new holder, or by joining again. */
	private kill(run: TeamRun, why: string, level: "info" | "warning" | "error" = "warning"): void {
		if (run.dead) return;
		run.dead = why;
		const { store } = this.o, stamp = store.teamStamp(run.team);
		this.stopped.set(run.team, stamp);
		// Queued behind whatever holds the lock now (kill is called inside locked sections too); the in-memory mark above covers the gap.
		void store.withLock(() => store.markStopped(run.team, why, stamp)).catch((error: Error) => store.log({ event: "stop-mark-failed", team: run.team, error: error.message }));
		this.o.store.log({ event: "team-stopped", team: run.team, why });
		this.tellOnce(`dead/${run.team}`, `Straw Link: team ${run.team.slice(0, 6)} stopped: ${why}`, level);
		clearInterval(run.presenceTimer);
		clearTimeout(run.haltTimer);
		void run.stream?.stop();
		this.rosterChanged(run.team);
	}

	// ---- Receiving ---------------------------------------------------------------------------------------------------------------------

	private async onEvent(run: TeamRun, event: RelayEvent): Promise<Disposition | void> {
		if (!this.running || run.dead) return "keep";
		try {
			switch (event.type) {
				case "envelope": return event.ephemeral ? await this.ephemeral(run, event) : await this.receive(run, event, false);
				case "roster": return await this.onRoster(run, event);
				case "live": return this.live(run, event);
				case "malformed":
					this.o.store.log({ event: "malformed", team: run.team, name: event.name, reason: event.reason });
					return "ack";
				case "join":
					await this.admin.onJoin(run, event);
					return;
				default: return;
			}
		} catch (error) {
			// A handler that throws ends the stream for good; a failure here is told and kept for the next stream instead.
			this.o.store.log({ event: "handler-failed", team: run.team, type: event.type, error: String(error) });
			if (error instanceof TeamFileError || error instanceof RosterFork) this.kill(run, error.message, "error");
			return "keep";
		}
	}

	private state(run: TeamRun, tf: TeamFile, roster: RosterState): ReceiveState {
		return { team: run.teamId, self: this.device!.keys.id, roster, keys: roster.keys, lastSeq: new Map(Object.entries(tf.lastSeq)), lastEphemeral: run.lastEphemeral, now: this.now() };
	}

	/** Presence and the other ephemeral kinds: checked and kept in memory, never queued, never acknowledged. */
	private async ephemeral(run: TeamRun, event: EnvelopeEvent): Promise<Disposition> {
		// A live kind never comes as a stored one: a relay that does that keeps what the client sends it, so the envelope is dropped unopened and the drop is the signal.
		if (kindOk(event.envelope.header.kind) && KINDS[event.envelope.header.kind].live) return (this.o.store.log({ event: "drop", team: run.team, reason: "live-on-stored-path", from: event.from, kind: event.envelope.header.kind }), "ack");
		const { tf, state: roster } = this.loadTeam(run.team);
		const opened = openEnvelope(event.envelope, this.state(run, tf, roster));
		if (!opened.ok) {
			this.o.store.log({ event: "drop", team: run.team, reason: opened.reason, from: event.from, kind: event.envelope.header.kind });
			return "ack";
		}
		run.lastEphemeral = recordTaken(this.state(run, tf, roster), opened.header).lastEphemeral;
		this.heard.set(`${run.team}:${opened.header.from}`,this.now());
		if (opened.header.kind === "board") run.boards.set(opened.header.from, { at: this.now(), ts: opened.header.ts, board: opened.message as Board });
		if (opened.header.kind === "unit-status") this.takeUnitStatus(run, roster, opened.header, opened.message as { units: UnitStatus[]; mains?: MainStatus[] });
		if (opened.header.kind === "caps") {
			// The word is the sender's own start, not a feature of it: a peer that just started has missed ours (the relay replays a `caps` only past the cursor it resumes from, and a queued envelope moves that past ours), so ours goes once.
			// The answer has no word, so two devices never answer each other more than once, and it keeps the minimum spacing.
			const features = (opened.message as Caps).features;
			const from = opened.header.from;
			if (this.o.attended && from !== this.device?.keys.id) {
				const store = this.o.store, saved = features.filter(f => f === 'report.v1' || f.startsWith('tower.'));
				await store.withLock(() => {
					const file = store.readTeam(run.team);
					if (JSON.stringify(file.reportCaps?.[from]) === JSON.stringify(saved)) return;
					store.writeTeam({...file,reportCaps:{...file.reportCaps,[from]:saved}});
				});
			}
			run.caps.set(from, { at: this.now(), features: features.filter((f) => f !== HELLO) });
			if (features.includes(HELLO) && opened.header.from !== this.device?.keys.id) run.capsSent.due = true;
		}
		if (opened.header.kind === "presence") {
			const presence = opened.message as Presence;
			// A device that was not here a moment ago (it was away over `PRESENCE_ONLINE_MS`: a stream that was down) may have missed this device's `caps`: they are sent again, once, at the next tick the minimum spacing allows. A device that keeps
			// sending presence does not cause it again. (A device that restarts says `hello`, above.)
			const prior = run.presences.get(opened.header.from);
			if (prior && this.now() - prior.at > PRESENCE_ONLINE_MS) run.capsSent.due = true;
			run.presences.set(opened.header.from, { at: this.now(), presence });
			this.compareHead(run, opened.header.from, presence, roster);
		}
		return "ack";
	}

	/** An `operate` envelope off the live stream: the receive checks of an ephemeral kind, the sender's direction, then the sink. Never acknowledged, never stored. */
	private live(run: TeamRun, event: LiveEvent): Disposition {
		const { tf, state: roster } = this.loadTeam(run.team), header = event.envelope.header;
		if (header.kind !== "operate") return (this.o.store.log({ event: "drop", team: run.team, reason: "live-kind", from: event.from, kind: header.kind }), "ack");
		const sink = this.o.operate;
		if (!sink) return (this.o.store.log({ event: "drop", team: run.team, reason: "operate-unsupported", from: event.from, kind: "operate" }), "ack");
		// One addressee, and delivered now: a live envelope older than a minute is a replay, whatever the 7-day window of the other kinds says.
		if (header.to.length !== 1) return (this.o.store.log({ event: "drop", team: run.team, reason: "operate-addressees", from: event.from, kind: "operate" }), "ack");
		if (header.ts < this.now() - LIVE_FRESH_MS) return (this.o.store.log({ event: "drop", team: run.team, reason: "stale-live", from: event.from, kind: "operate" }), "ack");
		const opened = openEnvelope(event.envelope, this.state(run, tf, roster));
		if (!opened.ok) return (this.o.store.log({ event: "drop", team: run.team, reason: opened.reason, from: event.from, kind: "operate" }), "ack");
		run.lastEphemeral = recordTaken(this.state(run, tf, roster), opened.header).lastEphemeral;
		this.heard.set(`${run.team}:${opened.header.from}`,this.now());
		const message = opened.message as OperateMessage, attended = roster.members.get(header.from)?.attended === true;
		if (!operateDirectionOk(message.type, attended)) return (this.o.store.log({ event: "drop", team: run.team, reason: "operate-direction", from: header.from, kind: "operate", type: message.type }), "ack");
		// The receiving end's role: an `open` is for the unattended box, an `accept` or `refuse` for the attended controller.
		const self = this.o.attended?.() ?? true;
		if ((message.type === "open" && self) || ((message.type === "accept" || message.type === "refuse") && !self)) return (this.o.store.log({ event: "drop", team: run.team, reason: "operate-role", from: header.from, kind: "operate", type: message.type }), "ack");
		try {
			sink({ team: run.team, from: header.from, fromAttended: attended, message, ts: header.ts, dropped: event.dropped });
		} catch (error) {
			this.o.store.log({ event: "operate-sink-failed", team: run.team, error: (error as Error)?.name ?? "Error" }); // the name only: what a sink threw may carry text of a session
		}
		return "ack";
	}

	private async receive(run: TeamRun, event: EnvelopeEvent, retried: boolean): Promise<Disposition> {
		const { store } = this.o, replies: PoolWire[] = [], adjusts: AdjustWire[] = [], jobs: JobWire[] = [];
		let point: OwnerWire | undefined;
		const outcome = await store.withLock((): { d: Disposition } | { ahead: true } => {
			// A displaced holder must not act: the record is read again under the lock.
			if (!this.o.isHolder()) return (this.displaced(), { d: "keep" });
			const { tf, state: roster } = this.loadTeam(run.team);
			const state = this.state(run, tf, roster), opened = openEnvelope(event.envelope, state), header = event.envelope.header;
			if (!opened.ok) {
				if (opened.reason === "roster-ahead" && !retried) return { ahead: true };
				store.log({ event: "drop", team: run.team, reason: opened.reason, from: header.from, kind: header.kind, seq: header.seq });
				if (opened.reason === "roster-ahead" || opened.reason === "roster-mismatch") this.tellOnce(`mismatch/${run.team}/${header.from}`, `Straw Link: a message from ${shortId(header.from)} names a roster this device cannot match (${opened.reason}); the relay may be showing different rosters`);
				return { d: "ack" };
			}
			this.heard.set(`${run.team}:${header.from}`,this.now());
			const pool = header.kind === "tower" ? (opened.message as TowerMessage).pool : undefined, adjust = header.kind === "tower" ? (opened.message as TowerMessage).adjust : undefined, job = header.kind === "tower" ? (opened.message as TowerMessage).job : undefined;
			point = header.kind === "tower" ? (opened.message as TowerMessage).owner : undefined;
			if (point) { /* handled below, never staged as a tower message */ }
			else if (job) jobs.push(...this.job.take(run, roster, header, job)); // a link job message (jobwire.ts) never enters the inbox
			else if (adjust) adjusts.push(...this.adjust.take(run, roster, header, adjust)); // a capacity adjustment (capwire.ts) never enters the inbox either
			else if (pool) replies.push(...this.takePool(run, roster, header, pool)); // a work pool message (Phase C) never enters the inbox
			else if ((header.kind === "tower" || header.kind === "tower-reply") && this.inboxFull(run.team, header.from)) {
				this.tellOnce(`full/${run.team}/${header.from}`, `Straw Link: the inbox holds too many messages from ${shortId(header.from)}; the relay keeps the rest until some are taken`);
				return { d: "keep" };
			}
			else if (header.kind === "tower") this.stage(run, roster, header, opened.message as TowerMessage);
			else if (header.kind === "tower-reply") this.takeReply(run, roster, header, opened.message as TowerReply);
			else if (header.kind === "confirm-request") this.takeConfirmRequest(run, roster, header, opened.message as ConfirmRequest);
			else if (header.kind === "confirm-answer") this.takeConfirmAnswer(run, roster, header, opened.message as ConfirmAnswer);
			else if (header.kind === "dialog-open") this.takeDialogOpen(run, roster, header, opened.message as DialogOpen);
			else if (header.kind === "dialog-close") this.takeDialogClose(run, header, opened.message as DialogClose);
			else if (header.kind === "dialog-answer") this.takeDialogAnswer(run, roster, header, opened.message as DialogAnswer);
			else if (header.kind === "unit-stop") this.takeUnitStop(run, roster, header, opened.message as UnitStop);
			else if (header.kind === "notice") this.takeNotice(run, roster, header, opened.message as Notice);
			else store.log({ event: "unhandled-kind", team: run.team, kind: header.kind, from: header.from });
			// The sequence guard moves only after the message is in the inbox (or known not to need it), in the same locked write (R-F021).
			const next = recordTaken(state, header);
			tf.lastSeq = Object.fromEntries(next.lastSeq);
			tf.lastEventId = Math.max(tf.lastEventId, event.eid);
			store.writeTeam(tf);
			return { d: "ack" };
		});
		if ("ahead" in outcome) {
			await this.syncRoster(run);
			return this.receive(run, event, true);
		}
		if (point) void this.owners.take(run, event.envelope.header, point).catch(() => undefined);
		else if (outcome.d === "ack") void this.drain();
		for (const reply of replies) void this.sendPool(run.team, event.envelope.header.from, reply).catch((error: Error) => store.log({ event: "pool-reply-failed", team: run.team, op: reply.op, error: error.message.slice(0, 200) }));
		for (const reply of jobs) void this.sendJob(run.team, event.envelope.header.from, reply).catch((error: Error) => store.log({ event: "job-reply-failed", team: run.team, op: reply.op, error: error.message.slice(0, 200) }));
		for (const reply of adjusts) void this.sendAdjust(run.team, event.envelope.header.from, reply).catch((error: Error) => store.log({ event: "cap-adjust-reply-failed", team: run.team, op: reply.op, error: error.message.slice(0, 200) }));
		return outcome.d;
	}
	/** A pool message (docs/specs/2026-12-02-todo-pool.md §8, Phase C) to the sink, under the lock: what it answers goes back to the sender once the lock is let go. A build with no sink drops it. */
	private takePool(run: TeamRun, roster: RosterState, header: Header, message: PoolWire): PoolWire[] {
		if (!this.o.pool) return (this.o.store.log({ event: "drop", team: run.team, reason: "pool-unsupported", from: header.from }), []);
		const sender = roster.members.get(header.from);
		this.o.store.log({ event: "pool-in", team: run.team, from: header.from, op: message.op, item: message.item });
		try {
			return this.o.pool.take({ team: run.team, from: header.from, fromLabel: sender?.label ?? shortId(header.from), fromAttended: sender?.attended === true, level: this.o.config().trust.get(header.from) ?? "none", message });
		} catch (error) {
			this.o.store.log({ event: "pool-sink-failed", team: run.team, error: (error as Error).message.slice(0, 200) });
			return [];
		}
	}

	/** Whether the inbox has no room for another message from `from`: the files are counted, and opened only when there are enough to matter. */
	private inboxFull(team: string, from: string): boolean {
		const { store } = this.o, each = this.o.inboxPerSender ?? 100, all = this.o.inboxMax ?? 500, held = store.inboxIds().length;
		return held >= all || (held >= each && store.inboxFrom(team, from) >= each);
	}
	/** The message into the inbox, under the lock. */
	private stage(run: TeamRun, roster: RosterState, header: Header, message: TowerMessage): void {
		const sender = roster.members.get(header.from);
		const item: InboxItem = {
			v: 1, id: header.id.toString("hex"), team: run.team, from: header.from, fromLabel: sender?.label ?? shortId(header.from), fromShort: shortId(header.from),
			seq: header.seq, sentAt: header.ts, received: this.now(), fromWorkspace: message.fromWorkspace, toWorkspace: message.toWorkspace, replyExpected: message.replyExpected, text: message.text,
			...(message.awaitsReply !== undefined ? { awaitsReply: message.awaitsReply } : {}), ...(message.wait !== undefined ? { wait: message.wait } : {}),
		};
		this.o.store.putInbox(item);
		this.o.store.log({ event: "tower-in", kind: "tower", team: run.team, from: header.from, id: item.id, ...(message.awaitsReply !== undefined ? { ask: message.awaitsReply } : {}), ...(message.wait !== undefined ? { wait: message.wait.id.slice(0, 8), state: message.wait.state } : {}) });
		this.thread(header.from, { dir: "in", at: item.received, id: item.id, kind: "tower", ...(message.awaitsReply !== undefined ? { awaitsReply: message.awaitsReply } : {}), text: message.text });
	}
	delivered(id: string, run: string): void { return this.inbox.delivered(id, run); }
	/** A row of a device's thread, under the lock; a store that cannot write it does not lose the message. */
	private thread(device: string, row: ThreadRow): void {
		try {
			this.o.store.appendThread(device, row);
		} catch (error) {
			this.o.store.log({ event: "thread-failed", error: String(error) });
		}
	}
	/**
	 * A `tower-reply` is the reply to an ask a local tower made for a main only when its `inReplyTo` names an open ask, the envelope comes from the device asked, and the ask was not used:
	 * the text then waits in the inbox as a reply for that main. Anything else (no ask, another device, used, expired) is handled as the plain `tower` it falls back to.
	 */
	private takeReply(run: TeamRun, roster: RosterState, header: Header, message: TowerReply): void {
		const taken = this.o.asks?.take({ team: run.team, device: header.from, ask: message.inReplyTo });
		if (taken?.envelope) this.o.remote?.answered(taken.envelope, message.text);
		const sender = roster.members.get(header.from);
		const item: InboxItem = {
			v: 1, id: header.id.toString("hex"), team: run.team, from: header.from, fromLabel: sender?.label ?? shortId(header.from), fromShort: shortId(header.from),
			seq: header.seq, sentAt: header.ts, received: this.now(), fromWorkspace: "", toWorkspace: taken?.workspace ?? "", replyExpected: false, text: message.text,
			...(taken ? { reply: { ask: message.inReplyTo, main: taken.main, mainName: taken.mainName, tower: taken.tower, ...(taken.wait ? { wait: taken.wait } : {}) } } : {}),
		};
		this.o.store.putInbox(item);
		this.o.store.log({ event: "tower-in", kind: "tower-reply", team: run.team, from: header.from, id: item.id, ask: message.inReplyTo });
		this.thread(header.from, { dir: "in", at: item.received, id: item.id, kind: "tower-reply", inReplyTo: message.inReplyTo, text: message.text });
	}

	/** The election's record no longer names this session: nothing is acted on from here, and every stream ends. */
	private displaced(): void {
		void this.stop();
		this.o.onDisplaced?.();
	}

	// ---- The roster --------------------------------------------------------------------------------------------------------------------

	private async onRoster(run: TeamRun, event: RosterEvent): Promise<Disposition> {
		const head = this.loadTeam(run.team).state.head.seq;
		if (event.seq <= head) return "ack";
		if (event.seq > head + 1) await this.syncRoster(run);
		else await this.takeEntries(run, [event.entry]);
		return "ack";
	}
	/** Fetches the entries after this device's head from the relay and applies them. */
	private async syncRoster(run: TeamRun): Promise<void> {
		const head = this.loadTeam(run.team).state.head.seq;
		const { entries } = await run.client.getRoster(run.teamId, head);
		await this.takeEntries(run, entries.map((row) => row.entry));
	}
	/** Appends roster entries under the lock; an entry the rules refuse is a roster fork (the relay is dishonest), and the team stops. */
	private async takeEntries(run: TeamRun, entries: RosterEntry[]): Promise<void> {
		const { store } = this.o;
		const self = this.device!.keys;
		let applied = false;
		await store.withLock(() => {
			if (!this.o.isHolder()) return void this.displaced();
			const tf = store.readTeam(run.team);
			let head = this.loadTeam(run.team).state.head.seq;
			const fresh = entries.filter((e) => e.seq > head);
			if (fresh.length === 0) return;
			const merged = [...tf.entries, ...fresh.map((e) => b64(encodeEntry(e)))];
			const keys = new Map(Object.entries(tf.keys).map(([epoch, hex]) => [Number(epoch), Buffer.from(hex, "hex")]));
			const replay = replayEncoded(run.teamId, merged.map((e) => Buffer.from(e, "base64url")), { self, keys });
			if (!replay.ok) throw new RosterFork(`entry ${replay.seq} is invalid (${replay.reason}); this is a roster fork`);
			head = replay.value.head.seq;
			if (replay.value.selfRemoved) {
				this.kill(run, "this device was removed from the team", "error");
				return;
			}
			tf.entries = merged;
			tf.keys = Object.fromEntries([...replay.value.keys].map(([epoch, key]) => [String(epoch), key.toString("hex")]));
			store.writeTeam(tf);
			applied = true;
		});
		if (applied) this.rosterChanged(run.team);
	}
	/** Tells `o.onRoster` that `team`'s roster changed or the team stopped. A throw is logged by its name only: what a hook threw may carry text of a session. */
	private rosterChanged(team: string): void {
		try {
			this.o.onRoster?.(team);
		} catch (error) {
			this.o.store.log({ event: "operate-roster-hook-failed", team, error: (error as Error)?.name ?? "Error" });
		}
	}
	drain(): Promise<void> { return this.inbox.drain(); }
	taken(id: string, tower: string): Promise<void> { return this.inbox.taken(id, tower); }
	lastSentTo(workspace: string, device: string): { text: string; at: number } | undefined { return this.sender.lastSentTo(workspace, device); }
	send(req: SendRequest): Promise<SendResult> { return this.sender.send(req); }
	capsFor(team: string, device: string, report = false): string[] { return this.sender.capsFor(team, device, report); }
	private sendCaps(): Promise<void> { return this.sender.sendCaps(); }
	servedFor(identity: string): InboxItem[] { return this.sender.servedFor(identity); }
	rosterKnown(team: string): boolean { return this.sender.rosterKnown(team); }
	isMember(team: string, device: string): boolean { return this.sender.isMember(team, device); }
	requestConfirm(req: ConfirmRequestInput): Promise<{ ok: true } | { ok: false; error: string }> { return this.dialogs.requestConfirm(req); }
	forgetConfirm(dialogId: string): void { return this.dialogs.forgetConfirm(dialogId); }
	private takeConfirmRequest(run: TeamRun, roster: RosterState, header: Header, p: ConfirmRequest): void { return this.dialogs.takeConfirmRequest(run, roster, header, p); }
	private takeConfirmAnswer(run: TeamRun, roster: RosterState, header: Header, p: ConfirmAnswer): void { return this.dialogs.takeConfirmAnswer(run, roster, header, p); }
	confirmRequests(): ConfirmView[] { return this.dialogs.confirmRequests(); }
	answerConfirm(dialogId: string, allow: boolean, digest?: string): Promise<{ ok: true } | { ok: false; error: string }> { return this.dialogs.answerConfirm(dialogId, allow, digest); }
	ownerPoint(ticket: string, scope: OwnerScope) { return this.owners.lookup(ticket, scope); }
	boxRoster(team:string){
		return [...this.loadTeam(team).state.members].flatMap(([id,m])=>id!==this.device?.keys.id&&m.attended===false?[id]:[]);
	}
	boxPeers(team:string){
		return this.boxRoster(team).filter(id=>this.dispatchPeer(id)&&this.capsFor(team,id,true).includes('report.v1'));
	}
	dispatchPeer(id:string) { return this.o.config().trust.get(id)==='dispatch'; }
	policyOf(team: string): { project: string; share: Share } | undefined { return this.dialogs.policyOf(team); }
	dialogControllers(): { team: string; device: string }[] { return this.dialogs.dialogControllers(); }
	isAdmin(team: string, device: string): boolean { return this.dialogs.isAdmin(team, device); }
	member(team: string, device: string): { role: Role; attended: boolean } | undefined { return this.dialogs.member(team, device); }
	controllersKnown(): boolean { return this.dialogs.controllersKnown(); }
	deviceOnline(team: string, device: string): boolean { return this.dialogs.deviceOnline(team, device); }
	sendDialog(team: string, device: string, kind: "dialog-open" | "dialog-close" | "notice", payload: DialogOpen | DialogClose | Notice): Promise<void> { return this.dialogs.sendDialog(team, device, kind, payload); }
	sendPool(team: string, device: string, message: PoolWire): Promise<void> { return this.dialogs.sendPool(team, device, message); }
	/** A capacity adjustment message to a teammate (holdadjust.ts): a `set` only to a device that lists `cap.adjust`. */
	sendAdjust(team: string, device: string, message: AdjustWire): Promise<void> { return this.adjust.send(team, device, message); }
	/** A link job message to a teammate (holdjob.ts): a request only to a device that lists `job.v1`. */
	sendJob(team: string, device: string, message: JobWire): Promise<void> { return this.job.send(team, device, message); }
	sendUnitStatus(team: string, device: string, units: UnitStatus[], mains?: MainStatus[],reports?:import('./reports.ts').Reports, work?: import("./workwire.ts").WorkList): Promise<void> { return this.dialogs.sendUnitStatus(team, device, units, mains,reports, work); }
	/** Kept out of deviceUnits and the GUI summary. */
	reportDelegate(team:string,device:string){return this.o.config().delegate?.device===device&&this.o.config().trust.get(device)==='dispatch'&&this.attendedOf(team,device)===true&&this.o.attended?.()===false;}
	boxReports() {
		return [...this.runs.values()].flatMap(run=>run.dead?[]:[...run.units].flatMap(([device,u])=>u.reports && this.attendedOf(run.team,device)===false ? [{device,team:run.team,label:this.dialogs.memberLabel(run.team,device),at:u.at,reports:u.reports}] : []));
	}
	sendLive(team: string, device: string, message: OperateMessage): Promise<{ delivered: number }> { return this.dialogs.sendLive(team, device, message); }
	private takeUnitStatus(run: TeamRun, roster: RosterState, header: Header, p: { units: UnitStatus[]; mains?: MainStatus[] }): void { return this.dialogs.takeUnitStatus(run, roster, header, p); }
	private takeNotice(run: TeamRun, roster: RosterState, header: Header, p: Notice): void { return this.dialogs.takeNotice(run, roster, header, p); }
	memberLabel(team: string, device: string): string { return this.dialogs.memberLabel(team, device); }
	private takeDialogOpen(run: TeamRun, roster: RosterState, header: Header, p: DialogOpen): void { return this.dialogs.takeDialogOpen(run, roster, header, p); }
	private takeDialogClose(run: TeamRun, header: Header, p: DialogClose): void { return this.dialogs.takeDialogClose(run, header, p); }
	private takeDialogAnswer(run: TeamRun, roster: RosterState, header: Header, p: DialogAnswer): void { return this.dialogs.takeDialogAnswer(run, roster, header, p); }
	private takeUnitStop(run: TeamRun, roster: RosterState, header: Header, p: UnitStop): void { return this.dialogs.takeUnitStop(run, roster, header, p); }
	requestUnitStop(team: string, device: string, req: { handle: string; mode: string; reason?: string }): Promise<UnitStopResult> { return this.dialogs.requestUnitStop(team, device, req); }
	/** Since when this computer has had the relay on `team`; null while it has not. */
	linkUp(team: string): number | null { const run = this.runs.get(team); return run && !run.dead ? linkUpOf(run) : null; }
	attention() { return this.dialogs.attention(); }
	dialogRequests(ended = false) { return this.dialogs.dialogRequests(ended); }
	answerDialog(device: string, dialogId: string, digest: string, answer: string): Promise<{ ok: true } | { ok: false; error: string }> { return this.dialogs.answerDialog(device, dialogId, digest, answer); }
	private sendPresence(run: TeamRun): Promise<void> { return this.board.sendPresence(run); }
	list(only?: readonly string[]): AllyTeam[] { return this.board.list(only); }
	private sendBoards(): Promise<void> { return this.board.sendBoards(); }
	allySeen() { return this.board.allySeen(); }
	lastPresence(team: string, device: string): number | undefined { return this.runs.get(team)?.presences.get(device)?.at; }
	poolTargets() { return this.board.poolTargets(); }
	/** The pool items a teammate's last board names (the items it received, Phase C). */
	poolBoard(team: string, device: string) { return this.runs.get(team)?.boards.get(device)?.board.pool; }
	boards(o: { only?: readonly string[]; device?: string } = {}): { ok: true; boards: AllyBoard[] } | { ok: false; error: string } { return this.board.boards(o); }
	private compareHead(run: TeamRun, from: string, presence: Presence, roster: RosterState): void { return this.board.compareHead(run, from, presence, roster); }
	unitsSeen(): (DeviceUnits & { label: string })[] { return this.views.unitsSeen(); }
	summary(): LinkSummary { return this.views.reading().summary; }
	guiSummary(config: LinkConfig, unreadable: () => void) { return this.views.reading(config, unreadable); }
	view(config?: LinkConfig, unreadable?: () => void): LinkView { return this.views.view(config, unreadable); }

	/** This device's id, once the holder runs. */
	get deviceId(): string | undefined {
		return this.device?.keys.id;
	}
	/** This device's own label. */
	get deviceLabel(): string | undefined {
		return this.device?.label;
	}
	/** A teammate device named by a label, a short id, or an id, among every team this holder runs (a main's `waitsOn`, docs/specs/2026-11-21-box-mac-waits.md §2.1): one that fits two, or this device, is refused with the candidates. */
	resolveTeammate(device: string, only?: readonly string[]): { ok: true; id: string; short: string; label: string; team: string } | { ok: false; error: string } {
		if (!this.running || !this.device) return { ok: false, error: "This computer's link holder is not running" };
		const members: MemberRef[] = oneTeamEach([...this.runs.values()].filter((run) => !run.dead && (!only || only.includes(run.team))).flatMap((run) => {
			try {
				return [...this.loadTeam(run.team).state.members].map(([id, m]) => ({ team: run.team, id, ...(m.label !== undefined ? { label: m.label } : {}) }));
			} catch {
				return [];
			}
		}));
		const target = resolveDevice(device, members, this.device.keys.id);
		if (!target.ok) return { ok: false, error: target.error };
		return { ok: true, id: target.id, short: shortId(target.id), label: members.find((m) => m.id === target.id)?.label ?? shortId(target.id), team: target.team };
	}
	/** Whether a teammate is attended, as its team's roster says; undefined when the roster cannot be read or names no such device. */
	attendedOf(team: string, device: string): boolean | undefined {
		try {
			return this.loadTeam(team).state.members.get(device)?.attended;
		} catch {
			return undefined;
		}
	}
	/** The label, short id, and team name a header names the sender of an inbox item by. */
	senderOf(item: InboxItem): { label: string; short: string; team: string } {
		return { label: item.fromLabel, short: item.fromShort, team: this.o.config().teams.get(item.team)?.name ?? item.team.slice(0, 6) };
	}
}

/** The roster the relay showed, or the one in the team file, breaks the roster's rules or no longer has this device. */
class RosterFork extends Error {}
