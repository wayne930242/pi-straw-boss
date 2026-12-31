import { attentionChanged } from "../attention/change.ts";
import type { HolderCore } from "./holdertypes.ts";
import { Buffer } from "node:buffer";
import { allyLabel } from "../boardauto.ts";
import { endHolds } from "./holds.ts";
import { restrictLabel, restrictOwner } from "./text.ts";
import { createHash, randomBytes } from "node:crypto";
import type { Share } from "./config.ts";
import { shortId } from "./device.ts";
import { buildEnvelope, type Header } from "./envelope.ts";
import { ProtocolError, RelayError } from "./errors.ts";
import { type ConfirmAnswer, type ConfirmRequest, type DialogAnswer, type DialogClose, type DialogOpen, encodePlaintext, handleOk, LIMITS, mainsForCaps, type MainStatus, type Notice, type OperateMessage, operateDirectionOk, type UnitStatus, type UnitStop } from "./kinds.ts";
import type { Role, RosterState } from "./roster.ts";
import { inside, towerAt } from "./routing.ts";
import { DialogViews, newAnswerId } from "./dialogs-out.ts";
import { POOL_CAP, type PoolWire } from "./pool.ts";
import { WORK_CAP, type WorkList } from "./workwire.ts";

import { OperateSendError, STOP_MODES, STOP_MAX_AGE_MS, type UnitStopResult, type ConfirmRequestInput, type ConfirmView, CONFIRM_MAX_MS, CONFIRM_MAX, UNITS_MAX, NOTICES_KEPT, NOTICE_KEEP_MS, LIVE_POST_MS, CAPS_OFF_MS, POST_WAIT_MS, PRESENCE_ONLINE_MS, refusal, type TeamRun } from "./holdertypes.ts";
import type { HolderSend } from "./holdsend.ts";

export class HolderDialogs {
	private readonly c: HolderCore;
	private readonly sender: HolderSend;
	constructor(c: HolderCore, sender: HolderSend) { this.c = c; this.sender = sender; }

	private get device() { return this.c.device(); }

	activeNotices(now: number) {
		this.notices = this.notices.filter((n) => now - n.at < NOTICE_KEEP_MS);
		return this.notices;
	}

	/** Dialogs this device's towers put to other devices at `forward`, by dialog id: who may answer, and what the answer has to carry. */
	private asked = new Map<string, { team: string; device: string; digest: string; tower: string; at: number }>();
	/** Confirm requests other devices put to this one. */
	private confirms = new Map<string, ConfirmView>();
	/** Dialogs unattended devices forwarded to this one (src/link/dialogs-out.ts). */
	private dialogViews = new DialogViews();

	// ---- Confirms across devices (Remote turns, `forward`) ------------------------------------------------------------------------------

	/** A tower of this device asks `device` to confirm a tool call of a remote turn. Only a tower of a bound workspace may, and only of a team's own member. */
	async requestConfirm(req: ConfirmRequestInput): Promise<{ ok: true } | { ok: false; error: string }> {
		if (!this.c.running() || !this.device) return { ok: false, error: "This computer's link holder is not running" };
		const run = this.c.runs().get(req.team);
		if (!run || run.dead) return { ok: false, error: "That team is not running on this device" };
		const policy = this.c.o.config().teams.get(req.team);
		const net = await this.c.o.net();
		const cwd = towerAt(net, req.fromSession, req.served === true)?.cwd;
		if (!policy || !cwd || !inside(cwd, policy.project)) return { ok: false, error: "Only the tower of a workspace bound to the team can ask a device to confirm" };
		if (!this.c.loadTeam(run.team).state.members.has(req.device)) return { ok: false, error: "That device is not in the team" };
		// Written down before the request goes out: an answer can come back before submit returns.
		const now = this.c.now();
		for (const [id, a] of this.asked) if (now - a.at > CONFIRM_MAX_MS) this.asked.delete(id);
		this.asked.set(req.dialogId, { team: req.team, device: req.device, digest: req.digest, tower: req.fromSession, at: now });
		try {
			await run.outbox.submit((seq) => {
				const { state } = this.c.loadTeam(run.team), key = state.keys.get(state.epoch);
				if (!key) throw new Error(`This device holds no key for epoch ${state.epoch}`);
				return buildEnvelope({
					team: run.teamId, epoch: state.epoch, teamKey: key, head: state.head, from: this.device!.keys, seq, ts: this.c.now(), kind: "confirm-request", to: [req.device],
					plaintext: encodePlaintext("confirm-request", { dialogId: req.dialogId, digest: req.digest, tool: req.tool, args: req.args, tower: allyLabel(req.tower) }),
				});
			});
		} catch (error) {
			this.asked.delete(req.dialogId);
			return { ok: false, error: (error as Error).message };
		}
		return { ok: true };
	}
	/** The tower no longer waits (the dialog ended another way): a late answer is dropped. */
	forgetConfirm(dialogId: string): void {
		this.asked.delete(dialogId);
	}
	takeConfirmRequest(run: TeamRun, roster: RosterState, header: Header, p: ConfirmRequest): void {
		const from = header.from, sender = roster.members.get(from), now = this.c.now();
		for (const [id, c] of this.confirms) if (now - c.at > CONFIRM_MAX_MS) this.confirms.delete(id);
		// answerConfirm takes the dialog id alone, so one id held for another device must not be replaced (its answer would go to the wrong requester).
		const held = this.confirms.get(p.dialogId);
		if (held && held.from !== from) return void this.c.o.store.log({ event: "drop", team: run.team, reason: "confirm-request-id-taken", from, kind: "confirm-request" });
		while (this.confirms.size >= CONFIRM_MAX) this.confirms.delete(this.confirms.keys().next().value!);
		this.confirms.set(p.dialogId, { dialogId: p.dialogId, team: run.team, from, fromLabel: sender?.label ?? shortId(from), fromShort: shortId(from), digest: p.digest, tool: p.tool, args: p.args, tower: p.tower, at: now });
		attentionChanged(this.c.o.stateDir);
		this.c.o.notify(`Straw Link: ${sender?.label ?? shortId(from)} asks you to confirm a ${restrictLabel(p.tool)} call from its tower`, "warning");
	}
	takeConfirmAnswer(run: TeamRun, roster: RosterState, header: Header, p: ConfirmAnswer): void {
		const ask = this.asked.get(p.dialogId);
		// Only the device the request went to (and still a member of the roster), with the dialog's digest, and only once; anything else is dropped without using the dialog up.
		if (!ask || !roster.members.has(header.from) || ask.team !== run.team || ask.device !== header.from || ask.digest !== p.digest) return void this.c.o.store.log({ event: "drop", team: run.team, reason: "confirm-answer-unexpected", from: header.from, kind: "confirm-answer" });
		this.asked.delete(p.dialogId);
		try {
			this.c.o.confirmed?.(ask.tower, p.dialogId, p.allow);
		} catch (error) {
			this.c.o.store.log({ event: "confirmed-failed", error: String(error) });
		}
	}
	/** The confirm requests waiting for this device's boss, newest last (for the GUI). */
	confirmRequests(): ConfirmView[] {
		const now = this.c.now();
		return [...this.confirms.values()].filter((c) => now - c.at <= CONFIRM_MAX_MS);
	}
	/** This device's boss answers a confirm request: allow or deny goes back to the requesting device, and the request is used up. */
	async answerConfirm(dialogId: string, allow: boolean, digest?: string): Promise<{ ok: true } | { ok: false; error: string }> {
		const c = this.confirms.get(dialogId);
		if (!c || this.c.now() - c.at > CONFIRM_MAX_MS) return { ok: false, error: "That request is gone or has timed out" };
		// A page that names the digest of the request it showed is refused when the held request carries another digest (a request replaced under the same id since stays open and is shown again). The digest is the one the sender sent, so this catches a changed digest, not changed arguments under the same one.
		if (digest !== undefined && digest !== c.digest) return { ok: false, error: "That request changed; look at it again" };
		const run = this.c.runs().get(c.team);
		if (!run || run.dead || !this.c.running() || !this.device) return { ok: false, error: "That team is not running on this device" };
		this.confirms.delete(dialogId);
		attentionChanged(this.c.o.stateDir);
		await run.outbox.submit((seq) => {
			const { state } = this.c.loadTeam(run.team), key = state.keys.get(state.epoch);
			if (!key) throw new Error(`This device holds no key for epoch ${state.epoch}`);
			return buildEnvelope({
				team: run.teamId, epoch: state.epoch, teamKey: key, head: state.head, from: this.device!.keys, seq, ts: this.c.now(), kind: "confirm-answer", to: [c.from],
				plaintext: encodePlaintext("confirm-answer", { dialogId, digest: c.digest, allow, answerId: randomBytes(16).toString("hex") }),
			});
		});
		return { ok: true };
	}

	// ---- Dialogs across devices (Unattended devices, Asking back) ------------------------------------------------------------------------

	/** The project and share of a team in the policy now, or nothing for a team the policy does not name (what the unit status of the sb server is scoped by). */
	policyOf(team: string): { project: string; share: Share } | undefined {
		const policy = this.c.o.config().teams.get(team);
		return policy && { project: policy.project, share: policy.share };
	}
	/** The attended members of a running team that this unattended device trusts at `dispatch` now: where its dialogs go. Nothing on an attended device. */
	dialogControllers(): { team: string; device: string }[] {
		return this.controllerRead().list;
	}
	/** Whether `device` is an admin of `team`'s roster now (an admin is told every question and notice of the box). False for a team that is not running or a roster that cannot be read. */
	isAdmin(team: string, device: string): boolean {
		try {
			return this.c.loadTeam(team).state.members.get(device)?.role === "admin";
		} catch {
			return false;
		}
	}
	/**
	 * `device`'s place on `team`'s roster now: its role and whether it is attended; nothing for a device that is not a member, for a team this holder does not run (or has stopped: its roster is no longer trusted), and for a roster
	 * that cannot be read. The operate check asks this on every request (docs/specs/2026-11-07-link-operate.md §3.2).
	 */
	member(team: string, device: string): { role: Role; attended: boolean } | undefined {
		const run = this.c.runs().get(team);
		if (!run || run.dead) return undefined;
		try {
			const m = this.c.loadTeam(team).state.members.get(device);
			return m && { role: m.role, attended: m.attended };
		} catch {
			return undefined;
		}
	}
	/** False while the controller list cannot be trusted to be complete (the holder is not running, or a team's roster could not be read): a caller does not withdraw anything then. */
	controllersKnown(): boolean {
		return this.controllerRead().known;
	}
	/** Whether `device` of `team` has sent a presence recently (the same test the device list uses). */
	deviceOnline(team: string, device: string): boolean {
		const seen = this.c.runs().get(team)?.presences.get(device);
		return seen !== undefined && this.c.now() - seen.at <= PRESENCE_ONLINE_MS;
	}
	private controllerRead(): { list: { team: string; device: string }[]; known: boolean } {
		if (!this.c.running() || !this.device) return { list: [], known: false };
		if (this.c.o.attended?.() ?? true) return { list: [], known: true };
		const trust = this.c.o.config().trust, list: { team: string; device: string }[] = [];
		let known = true;
		for (const run of this.c.runs().values()) {
			if (run.dead) continue;
			try {
				for (const [id, m] of this.c.loadTeam(run.team).state.members) if (id !== this.device.keys.id && m.attended && trust.get(id) === "dispatch") list.push({ team: run.team, device: id });
			} catch {
				known = false;
			}
		}
		return { list, known };
	}
	/** A `dialog-open`, `dialog-close`, or `notice` to one device of a team (the forwarder's and the unit reporter's way out). */
	async sendDialog(team: string, device: string, kind: "dialog-open" | "dialog-close" | "notice", payload: DialogOpen | DialogClose | Notice): Promise<void> {
		const run = this.c.runs().get(team);
		if (!run || run.dead || !this.c.running() || !this.device) throw new Error("That team is not running on this device");
		if (!this.c.loadTeam(team).state.members.has(device)) throw new Error("That device is not in the team");
		await run.outbox.submit((seq) => {
			const { state } = this.c.loadTeam(team), key = state.keys.get(state.epoch);
			if (!key) throw new Error(`This device holds no key for epoch ${state.epoch}`);
			// A notice's ref goes only to a device whose caps list it (C4); an older build reads the three fields it knows.
			const body = kind === "notice" && (payload as Notice).ref !== undefined && !this.sender.capsOf(run, device).includes("notice.ref") ? (({ ref: _ref, ...rest }) => rest)(payload as Notice) : payload;
			return buildEnvelope({ team: run.teamId, epoch: state.epoch, teamKey: key, head: state.head, from: this.device!.keys, seq, ts: this.c.now(), kind, to: [device], plaintext: encodePlaintext(kind, body as never) });
		});
	}
	/**
	 * A work pool message (docs/specs/2026-12-02-todo-pool.md §8, Phase C) to one device of a team, as the seventh field of a queued `tower` (no relay change). Only while every other member's fresh caps list `pool.v1`: an older
	 * build refuses a tower of seven fields, and the box's board names the items it holds to the whole team.
	 */
	async sendPool(team: string, device: string, message: PoolWire): Promise<void> {
		const run = this.c.runs().get(team);
		if (!run || run.dead || !this.c.running() || !this.device) throw new Error("That team is not running on this device");
		const { state } = this.c.loadTeam(team), self = this.device.keys.id;
		if (!state.members.has(device) || device === self) throw new Error("That device is not a teammate");
		const lacking = [...state.members].filter(([id]) => id !== self && !this.sender.capsOf(run, id).includes(POOL_CAP)).map(([id, m]) => `${m.label ?? shortId(id)} (${shortId(id)})`);
		const report='round' in message;
		if(('round' in message || (message.op==='push'&&message.push.give)) && !this.sender.capsOf(run,device,report).includes('report.v1'))throw Error('that box needs a newer sb');
		if(message.op==='pull' && !this.sender.capsOf(run,device).includes('pool.list'))throw new Error('peer does not support pool.list');
		if (!report && message.op!=='pull' && lacking.length) throw new Error(`Not every device of the team takes pool items: ${lacking.join(", ")} list${lacking.length === 1 ? "s" : ""} no ${POOL_CAP} in fresh caps (an older pi-straw-boss, or not heard from for 2 hours)`);
		await run.outbox.submit((seq) => {
			const { state: now } = this.c.loadTeam(team), key = now.keys.get(now.epoch);
			if (!now.members.has(device) || !key) throw new Error('device is no longer a member of this epoch');
			if (message.op==='push' && message.approvedPull && this.c.o.config().trust.get(device)!=='dispatch')throw new Error('dispatch trust revoked before sending');
			return buildEnvelope({ team: run.teamId, epoch: now.epoch, teamKey: key, head: now.head, from: this.device!.keys, seq, ts: this.c.now(), kind: "tower", to: [device], plaintext: encodePlaintext("tower", { fromWorkspace: "", toWorkspace: "", replyExpected: false, text: "", pool: message }) });
		});
	}
	/** A `unit-status` to one device of a team (ephemeral: no queue, no acknowledgement; the receiver keeps the latest). A relay that does not know the kind refuses it, and the reporter's next pass tries again. */
	async sendUnitStatus(team: string, device: string, units: UnitStatus[], mains?: MainStatus[], reports?:import('./reports.ts').Reports, work?: WorkList): Promise<void> {
		const run = this.c.runs().get(team);
		if (!run || run.dead || !this.c.running() || !this.device) throw new Error("That team is not running on this device");
		const { state } = this.c.loadTeam(team), key = state.keys.get(state.epoch);
		if (!state.members.has(device)) throw new Error("That device is not in the team");
		if (!key) throw new Error(`This device holds no key for epoch ${state.epoch}`);
		// `ts` rises by at least 1 per status, so a receiver's per-sender guard never drops one for an equal clock reading.
		const ts = (run.unitTs = Math.max(this.c.now(), run.unitTs + 1));
		const visible = mainsForCaps(mains, this.sender.capsOf(run, device));
		await run.client.postEnvelope(run.teamId, buildEnvelope({ team: run.teamId, epoch: state.epoch, teamKey: key, head: state.head, from: this.device.keys, seq: 0, ts, kind: "unit-status", to: [device], plaintext: encodePlaintext("unit-status", { units, ...(visible ? { mains: visible } : {}), ...(reports && this.c.o.config().delegate?.device===device && this.sender.capsOf(run,device).includes('report.v1') && {reports}), ...(work && this.sender.capsOf(run, device).includes(WORK_CAP) ? { work } : {}) }) }));
	}
	/**
	 * An `operate` message to one device of a team, as a live envelope (spec §5.1): not queued, not stored, answered with how many streams took it. Sends are serial per team and `ts` rises by
	 * at least 1 ms. Refused up front when this end may not send that type, when the peer's fresh `caps` lack `operate/1`, or while a relay that did not know the kind is left alone.
	 */
	sendLive(team: string, device: string, message: OperateMessage): Promise<{ delivered: number }> {
		const run = this.c.runs().get(team);
		if (!run || run.dead || !this.c.running() || !this.device) return Promise.reject(new Error("That team is not running on this device"));
		const task = async (): Promise<{ delivered: number }> => {
			if (run.dead || !this.device) throw new Error("That team is not running on this device");
			if (!operateDirectionOk(message.type, this.c.o.attended?.() ?? true)) throw new OperateSendError("direction", `This device does not send an operate ${message.type} (wrong direction)`);
			const { state } = this.c.loadTeam(team), key = state.keys.get(state.epoch);
			if (!state.members.has(device)) throw new Error("That device is not in the team");
			if (!key) throw new Error(`This device holds no key for epoch ${state.epoch}`);
			if (!this.sender.capsOf(run, device).includes("operate/1")) throw new OperateSendError("peer", "That device does not take operate yet: it needs a pi-straw-boss that lists operate/1 in its caps");
			const now = this.c.now();
			if (now < run.liveOffUntil) throw new OperateSendError("relay", "The relay does not take operate yet");
			const ts = (run.liveTs = Math.max(now, run.liveTs + 1));
			const envelope = buildEnvelope({ team: run.teamId, epoch: state.epoch, teamKey: key, head: state.head, from: this.device.keys, seq: 0, ts, kind: "operate", to: [device], plaintext: encodePlaintext("operate", message) });
			try {
				return { delivered: (await run.client.postLive(run.teamId, envelope, AbortSignal.timeout(LIVE_POST_MS))).delivered };
			} catch (error) {
				// A relay that answers without `delivered` stored the envelope as a plain ephemeral kind: fail closed on the first answer, and say so once.
				if (error instanceof ProtocolError) {
					run.liveOffUntil = now + CAPS_OFF_MS;
					this.c.o.store.log({ event: "operate-relay-not-live", team });
					throw new OperateSendError("relay", "The relay does not take operate as a live kind yet");
				}
				if (error instanceof RelayError && error.code === "unknown-kind") {
					run.liveOffUntil = now + CAPS_OFF_MS;
					this.c.o.store.log({ event: "operate-unsupported", team });
					throw new OperateSendError("relay", "The relay does not take operate yet");
				}
				throw error;
			}
		};
		const next = run.liveChain.then(task, task);
		run.liveChain = next.catch(() => undefined);
		return next;
	}
	takeUnitStatus(run: TeamRun, roster: RosterState, header: Header, p: { units: UnitStatus[]; mains?: MainStatus[]; reports?:import('./reports.ts').Reports; work?: WorkList }): void {
		const sender = roster.members.get(header.from);
		// Only an attended device shows an unattended one's units; the envelope check enforces the kind's sender rule, this keeps the receiver honest on its own.
		if (!(this.c.o.attended?.() ?? true) || !sender || sender.attended) return void this.c.o.store.log({ event: "drop", team: run.team, reason: "unit-status-unexpected", from: header.from, kind: "unit-status" });
		run.units.set(header.from, { at: this.c.now(), units: p.units.slice(0, UNITS_MAX), ...(p.reports && {reports:p.reports}), ...(p.mains ? { mains: p.mains } : {}) });
		try { this.c.o.remote?.told({ team: run.team, device: header.from, at: this.c.now(), ...(p.work ? { work: p.work } : {}) }); } catch (error) { this.c.o.store.log({ event: "work-list-dropped", team: run.team, error: (error as Error).message.slice(0, 160) }); }
	}
	/** A notice from an unattended device, kept in memory (the last `NOTICES_KEPT`, a day each) until the boss clears it on this page; clearing is local. */
	private notices: { id: string; team: string; device: string; at: number; kind: string; unit: string; text: string }[] = [];
	takeNotice(run: TeamRun, roster: RosterState, header: Header, p: Notice): void {
		const sender = roster.members.get(header.from);
		if (!(this.c.o.attended?.() ?? true) || !sender || sender.attended) return void this.c.o.store.log({ event: "drop", team: run.team, reason: "notice-unexpected", from: header.from, kind: "notice" });
		const id = createHash("sha256").update(`${header.from}\n${Buffer.from(header.id).toString("hex")}`).digest("hex").slice(0, 16);
		if (this.notices.some((n) => n.id === id)) return;
		this.notices.push({ id, team: run.team, device: header.from, at: this.c.now(), kind: p.kind, unit: p.unit, text: p.text });
		// The box's boss ended a hold of this device's there (holdops.ts `endHeld`): it ends here too, and the capacity watch tells its main.
		if (p.kind === "hold-ended") try { endHolds(this.c.o.store.dir, this.c.now(), (h) => h.team === run.team && h.device === header.from, "ended-there"); } catch (error) { this.c.o.store.log({ event: "hold-end-failed", error: (error as Error)?.name ?? "Error" }); }
		while (this.notices.length > NOTICES_KEPT) this.notices.shift();
		// A notice about an ask this computer made goes to the main that asked too (C4), in a line the server writes.
		if (p.ref) try { this.c.o.waits?.notice?.({ team: run.team, device: header.from, label: sender.label ?? shortId(header.from), kind: p.kind, text: p.text, ref: p.ref }); } catch (error) { this.c.o.store.log({ event: "notice-ref-failed", error: (error as Error)?.name ?? "Error" }); }
	}
	/** A roster member's label in `team`, or its short id when the roster cannot be read or names no such device. */
	memberLabel(team: string, device: string): string {
		try {
			return this.c.loadTeam(team).state.members.get(device)?.label ?? shortId(device);
		} catch {
			return shortId(device);
		}
	}
	takeDialogOpen(run: TeamRun, roster: RosterState, header: Header, p: DialogOpen): void {
		const sender = roster.members.get(header.from);
		// Only an attended device shows a question; only an unattended member of the team asks one (the envelope check enforces the kind's sender rule, this keeps the receiver honest on its own).
		if (!(this.c.o.attended?.() ?? true) || !sender || sender.attended) return void this.c.o.store.log({ event: "drop", team: run.team, reason: "dialog-open-unexpected", from: header.from, kind: "dialog-open" });
		const fresh = this.dialogViews.put({ team: run.team, device: header.from, dialogId: p.dialogId, digest: p.digest, owner: p.owner, dialog: p.dialog, at: this.c.now() });
		this.c.o.store.log({ event: "dialog-in", team: run.team, from: header.from, dialog: p.dialogId, fresh });
		attentionChanged(this.c.o.stateDir);
		if (fresh) this.c.o.notify(`Straw Link: ${sender.label} asks a question (${restrictOwner(p.owner)})`, "warning");
	}
	takeDialogClose(run: TeamRun, header: Header, p: DialogClose): void {
		// Only the team that holds the card may close it: a withdrawal sent on one team can arrive after the open on another.
		if (this.dialogViews.get(header.from, p.dialogId)?.team !== run.team) return;
		this.dialogViews.close(header.from, p.dialogId, p.by, this.c.now());
		attentionChanged(this.c.o.stateDir);
	}
	takeDialogAnswer(run: TeamRun, roster: RosterState, header: Header, p: DialogAnswer): void {
		const drop = (reason: string) => this.c.o.store.log({ event: "drop", team: run.team, reason, from: header.from, kind: "dialog-answer", dialog: p.dialogId });
		const sender = roster.members.get(header.from), sink = this.c.o.dialogAnswer;
		if (this.c.o.attended?.() ?? true) return drop("dialog-answer-attended-device");
		if (!sender || !sender.attended) return drop("dialog-answer-sender");
		if (this.c.o.config().trust.get(header.from) !== "dispatch") return drop("dialog-answer-level");
		if (!sink) return drop("dialog-answer-unhandled");
		void Promise.resolve().then(() => sink({ team: run.team, from: header.from, dialogId: p.dialogId, digest: p.digest, answer: p.answer, answerId: p.answerId })).catch((error: Error) => this.c.o.store.log({ event: "dialog-answer-failed", error: error.message }));
	}
	/**
	 * A `unit-stop` (docs/specs/2026-11-07-link-remote-stop.md §4, the holder's part): this device is unattended, the sender an attended member at `dispatch` now, the request no older than 15 minutes at this device,
	 * and the mode one this build takes. A refusal logs `drop` with `unit-stop-*` and tells an attended sender `unit-stop-refused` with its reason word, never the reason text; an acceptance goes to `o.unitStop`,
	 * where the server decides which main and whose. Every request that gets past the envelope's checks logs `unit-stop-in` with its verdict, and never the reason text.
	 */
	takeUnitStop(run: TeamRun, roster: RosterState, header: Header, p: UnitStop): void {
		const sender = roster.members.get(header.from), sink = this.c.o.unitStop, at = header.ts;
		const refuse = (verdict: string, tell?: string) => {
			this.c.o.store.log({ event: "drop", team: run.team, reason: `unit-stop-${verdict}`, from: header.from, kind: "unit-stop", stop: p.stopId });
			this.c.o.store.log({ event: "unit-stop-in", team: run.team, from: header.from, stopId: p.stopId, handle: p.handle, verdict });
			if (tell) void this.sendDialog(run.team, header.from, "notice", { kind: "unit-stop-refused", unit: "", text: `Stop ${p.stopId.slice(0, 6)} was refused: ${tell}.` }).catch((error: Error) => this.c.o.store.log({ event: "unit-stop-notice-failed", error: error.message }));
		};
		if (this.c.o.attended?.() ?? true) return refuse("attended-device");
		if (!sender || !sender.attended) return refuse("sender");
		if (this.c.o.config().trust.get(header.from) !== "dispatch") return refuse("level", "level");
		if (this.c.now() - at > STOP_MAX_AGE_MS) return refuse("stale", "stale");
		if (!(STOP_MODES as readonly string[]).includes(p.mode)) return refuse("mode", "mode");
		if (!sink) return refuse("unhandled");
		this.c.o.store.log({ event: "unit-stop-in", team: run.team, from: header.from, stopId: p.stopId, handle: p.handle, verdict: "accepted" });
		void Promise.resolve().then(() => sink({ team: run.team, from: header.from, stopId: p.stopId, handle: p.handle, mode: p.mode, reason: p.reason, at })).catch((error: Error) => this.c.o.store.log({ event: "unit-stop-failed", error: error.message }));
	}
	/**
	 * Asks an unattended box of a team to stop one main (the controller's side; the box decides). Only an attended device asks, only of an unattended member of the team whose fresh `caps` list `unit-stop` (an older
	 * build would drop the kind as unknown without telling anyone). Waits as `send` does for the relay's answer: `sent` once it holds the request, `queued` when it has not answered yet, and a refusal of the relay's as an error.
	 */
	async requestUnitStop(team: string, device: string, req: { handle: string; mode: string; reason?: string }): Promise<UnitStopResult> {
		const run = this.c.runs().get(team);
		if (!run || run.dead || !this.c.running() || !this.device) return { ok: false, error: "That team is not running on this device" };
		if (!(this.c.o.attended?.() ?? true)) return { ok: false, error: "An unattended device does not ask another to stop a main" };
		if (!handleOk(req.handle)) return { ok: false, error: "A main's handle is 16 lowercase hex digits" };
		if (!(STOP_MODES as readonly string[]).includes(req.mode)) return { ok: false, error: `mode is ${STOP_MODES.join(" or ")}` };
		let target;
		try {
			target = this.c.loadTeam(team).state.members.get(device);
		} catch {
			return { ok: false, error: "That team's roster cannot be read" };
		}
		if (!target || device === this.device.keys.id) return { ok: false, error: "That device is not another member of the team" };
		if (target.attended) return { ok: false, error: "Only an unattended box takes a stop request" };
		if (!this.sender.capsOf(run, device).includes("unit-stop")) return { ok: false, error: "That box's build does not take stop requests yet: it needs a pi-straw-boss that lists unit-stop in its caps" };
		if (run.outbox.haltedBy) return { ok: false, error: `The relay is refusing this device (${restrictLabel(run.outbox.haltedBy.code)}), so nothing is sent to team ${run.team.slice(0, 6)} right now` };
		const stopId = randomBytes(16).toString("hex"), reason = req.reason ?? "";
		const queued = await run.outbox.submit((seq) => {
			const { state } = this.c.loadTeam(team), key = state.keys.get(state.epoch);
			if (!key) throw new Error(`This device holds no key for epoch ${state.epoch}`);
			return buildEnvelope({ team: run.teamId, epoch: state.epoch, teamKey: key, head: state.head, from: this.device!.keys, seq, ts: this.c.now(), kind: "unit-stop", to: [device], plaintext: encodePlaintext("unit-stop", { stopId, handle: req.handle, mode: req.mode, reason }) });
		}), id = queued.id.toString("hex");
		await new Promise<void>((resolve) => {
			if (run.settled.has(id)) return resolve();
			const timer = setTimeout(resolve, this.c.o.postWaitMs ?? POST_WAIT_MS);
			timer.unref();
			run.waiters.set(id, () => (clearTimeout(timer), resolve()));
		});
		run.waiters.delete(id);
		const outcome = run.settled.get(id);
		run.settled.delete(id);
		if (outcome === undefined || outcome === "halted") run.gone.set(id, `the stop request to ${this.memberLabel(team, device)}`);
		this.c.o.store.log({ event: "unit-stop-out", team, to: device, stopId, handle: req.handle, outcome: outcome === undefined ? "queued" : outcome === "posted" ? "posted" : String(outcome) });
		if (outcome instanceof Error) return { ok: false, error: outcome instanceof RelayError && outcome.code === "unknown-kind" ? "The relay does not take stop requests yet" : `The stop request was not sent: ${refusal(outcome)}` };
		return { ok: true, status: outcome === "posted" ? "sent" : "queued", stopId, id };
	}
	/** Read the holder's local inbox. Unlike the page list this must distinguish an unreadable roster from no members. */
	attention(): boolean | undefined {
		if (!this.c.running() || !this.device) return undefined;
		const cfg = this.c.o.config(), confirms = this.confirmRequests(), now = this.c.now();
		let complete = !cfg.problems.length;
		for (const team of cfg.teams.keys()) {
			try {
				const store = this.c.o.store, stamp = store.teamStamp(team);
				if (stamp === "missing" || stamp === (this.c.stopped.get(team) ?? store.readStopped(team)?.stamp)) continue;
				const r = this.c.runs().get(team);
				if (!r || r.dead || r.upSince === undefined || r.downSince !== undefined) { complete = false; continue; }
				const members = this.c.loadTeam(team).state.members;
				if (this.dialogViews.waiting(team, members, now) || confirms.some(c => c.team === team && members.has(c.from))) return true;
			} catch { complete = false; }
		}
		return complete ? false : undefined;
	}
	/** The forwarded dialogs of devices still in their team: those waiting for this device's boss, and with `ended` the ones that closed in the last two minutes (the card says how). */
	dialogRequests(ended = false) {
		const all = this.dialogViews.list((v) => {
			try {
				return this.c.loadTeam(v.team).state.members.has(v.device);
			} catch {
				return false;
			}
		}, this.c.now());
		return ended ? all : all.filter((v) => !v.closed);
	}
	/** This device's boss (or a paired phone, through the GUI) answers a forwarded dialog: the answer goes to the device that asked, once per dialog. `answer` is JSON (dialogs-out.ts `RemoteAnswer`). */
	async answerDialog(device: string, dialogId: string, digest: string, answer: string): Promise<{ ok: true } | { ok: false; error: string }> {
		const v = this.dialogViews.get(device, dialogId);
		if (!v || v.closed) return { ok: false, error: "That question is gone" };
		if (v.digest !== digest) return { ok: false, error: "The question changed; look at it again" };
		if (v.answered) return { ok: false, error: "This device already answered that question" };
		if (!(this.c.o.attended?.() ?? true)) return { ok: false, error: "An unattended device does not answer for others" };
		if (Buffer.byteLength(answer) > LIMITS.dialog) return { ok: false, error: "The answer is too long" };
		const run = this.c.runs().get(v.team);
		if (!run || run.dead || !this.c.running() || !this.device) return { ok: false, error: "That team is not running on this device" };
		v.answered = true;
		attentionChanged(this.c.o.stateDir);
		try {
			await run.outbox.submit((seq) => {
				const { state } = this.c.loadTeam(run.team), key = state.keys.get(state.epoch);
				if (!key) throw new Error(`This device holds no key for epoch ${state.epoch}`);
				return buildEnvelope({
					team: run.teamId, epoch: state.epoch, teamKey: key, head: state.head, from: this.device!.keys, seq, ts: this.c.now(), kind: "dialog-answer", to: [device],
					plaintext: encodePlaintext("dialog-answer", { dialogId, digest, answer, answerId: newAnswerId() }),
				});
			});
		} catch (error) {
			v.answered = false;
			return { ok: false, error: (error as Error).message };
		}
		return { ok: true };
	}
}
