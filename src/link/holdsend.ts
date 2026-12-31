import type { HolderCore } from "./holdertypes.ts";
import { Buffer } from "node:buffer";
import { allyLabel } from "../boardauto.ts";
import { restrictLabel } from "./text.ts";
import { shortId } from "./device.ts";
import { buildEnvelope } from "./envelope.ts";
import { RelayError } from "./errors.ts";
import { askIdOk, encodePlaintext, LIMITS } from "./kinds.ts";
import { nearestTeams, oneTeamEach, resolveDevice, towerAt, type MemberRef } from "./routing.ts";
import type { InboxItem } from "./store.ts";

import { type SendRequest, type SendResult, REPORT_CAP, HOLDER_NOTE_CAP, CAPS_STALE_MS, capsList, CAPS_REFRESH_MS, CAPS_MIN_MS, CAPS_OFF_MS, REPLY_OFF_MS, FALLBACK_LOG_MS, POST_WAIT_MS, refusal, type TeamRun } from "./holdertypes.ts";

export class HolderSend {
	private readonly c: HolderCore;
	constructor(c: HolderCore) { this.c = c; }

	private get device() { return this.c.device(); }

	/** When a `tower-reply` last fell back to a plain `tower`, by device, so the log tells it once an hour. */
	private fellBack = new Map<string, number>();

	// ---- Sending -----------------------------------------------------------------------------------------------------------------------

	/** The last text a tower of workspace id `workspace` sent to `device`, for the unit report an unattended device gives that controller. In memory only. */
	private lastSent = new Map<string, { text: string; at: number }>();
	lastSentTo(workspace: string, device: string): { text: string; at: number } | undefined {
		return this.lastSent.get(`${workspace}\n${device}`);
	}
	async send(req: SendRequest): Promise<SendResult> {
		const { store } = this.c.o;
		if (!this.c.running() || !this.device) return { ok: false, code: "no_holder", error: "This computer's link holder is not running" };
		const bytes = Buffer.byteLength(req.text, "utf8");
		if (bytes > LIMITS.towerText) return { ok: false, error: `The message is ${bytes} bytes; a message over Straw Link may hold at most ${LIMITS.towerText}` };
		const net = await this.c.o.net();
		const at = towerAt(net, req.fromSession, req.served === true), cwd = at?.cwd, pane = at && { workspace_id: at.workspace };
		if (!cwd || !pane) return { ok: false, code: "no_tower", error: "Only the tower of a workspace bound to a team can send over Straw Link" };
		const config = this.c.o.config();
		const teams = nearestTeams(cwd, [...this.c.runs().values()].filter((run) => !run.dead && config.teams.has(run.team)).map((run) => ({ run, project: config.teams.get(run.team)!.project }))).map((x) => x.run);
		if (teams.length === 0) return { ok: false, code:'not_sent', error: `This tower's folder (${cwd}) is not inside the project of any team this device belongs to` };
		const members: MemberRef[] = oneTeamEach(teams.flatMap((run) => {
			try {
				return [...this.c.loadTeam(run.team).state.members].map(([id, m]) => ({ team: run.team, id, ...(m.label !== undefined ? { label: m.label } : {}) }));
			} catch {
				return [];
			}
		}));
		const target = resolveDevice(req.device, members, this.device.keys.id);
		if (!target.ok) return { ok: false, code:'not_sent', error: target.error };
		if (req.team !== undefined && req.team !== target.team) return { ok: false, error: "The wait belongs to another team: not sent" };
		const run = teams.find((r) => r.team === target.team)!;
		if (run.outbox.haltedBy) return { ok: false, code:'not_sent', error: `The relay is refusing this device (${restrictLabel(run.outbox.haltedBy.code)}), so nothing is sent to team ${run.team.slice(0, 6)} right now; it is tried again every ${Math.round((this.c.o.haltRetryMs ?? 60_000) / 1000)} s` };
		const workspace = net.workspaces.find((w) => w.workspace_id === pane.workspace_id);
		// A field or a kind this peer's build may not take goes to it only against its last `caps`; otherwise the message is the plain `tower` an older build reads (Replies for a main).
		const peer = this.capsOf(run, target.id, req.report && req.wait?.state === 'open');
		if ((req.awaitsReply !== undefined && !askIdOk(req.awaitsReply)) || (req.inReplyTo !== undefined && !askIdOk(req.inReplyTo))) return { ok: false, error: "An ask id is 32 lowercase hex digits" };
		// A wait for the standing main (`kind`, D13) goes as one only to a build that routes it there; to any other it is the plain `tower` it was before 0.81.3, with no lead line.
		// An approval (D14) and its `escalated` go only to a build that lists `tower.approval`: there is no plain form of a card for another device's boss.
		const approval = req.wait?.kind === "approval" || req.wait?.state === "escalated";
		const withAsk = req.awaitsReply !== undefined && peer.includes("tower.awaitsReply"), withWait = req.wait !== undefined && peer.includes("tower.wait") && (req.wait.kind === undefined || peer.includes(approval ? "tower.approval" : "tower.standing")) && (!approval || peer.includes("tower.approval"));
		if (req.wait?.toHolder && (!withWait || !peer.includes("tower.note") || !peer.includes(HOLDER_NOTE_CAP))) return { ok: false, code: "not_sent", error: "That device cannot receive a note from the sender. Open a new wait instead." };
		if (req.wait?.state === "held" && !peer.includes("tower.held")) return { ok: false, error: "That device does not list tower.held" };
		if (approval && !withWait) return { ok: false, code:'not_sent', error: "That device's build takes no approvals (tower.approval), so nothing was sent" };
		// A note's wait (`re`, 0.93.0) goes only to a build that lists tower.note; to any other the notice goes without it, to its standing main.
		// `carded` goes only to a build that lists tower.carded; any other reads it as `told`, as before (an older decoder refuses a state it does not know).
		const noted = req.wait?.re !== undefined && !peer.includes("tower.note") ? (({ re: _re, ...rest }) => rest)(req.wait) : req.wait, wire = noted?.state === "carded" && !peer.includes("tower.carded") ? { ...noted, state: "told" as const, owner: "" } : noted;
		if (req.wait !== undefined && !withWait && req.wait.state !== "open") return { ok: false, error: "That device's build takes no link waits, so the state of one is not sent" };
		// An open wait to a build that takes none goes as text whose first line says so: its ally run is told to escalate such a message (docs/specs/2026-11-21-box-mac-waits.md §3).
		const text = req.wait !== undefined && !withWait && req.wait.kind === undefined ? `[waits on you: ${req.wait.what}]\n${req.text}` : req.text;
		let kind: "tower" | "tower-reply" = req.inReplyTo !== undefined && peer.includes("tower-reply") && this.c.now() >= run.replyOffUntil ? "tower-reply" : "tower";
		// What this Mac sends an unattended machine is on record before it leaves (server/sentrecord.ts), under the envelope's id, which the machine names as its sender. The state of a wait is no message of anyone's.
		const record = this.c.o.remote && (this.c.o.attended?.() ?? true) && this.c.loadTeam(run.team).state.members.get(target.id)?.attended === false && (req.wait === undefined || req.wait.state === "open") ? this.c.o.remote : undefined;
		// A wait goes to a main that is there and not to an ally run, so no work begins by it at once; the machine names what a main then does about it by the wait's own id.
		const quiet = req.inReplyTo !== undefined || req.wait?.kind === "notice" || withWait;
		let first: string | undefined;
		const submit = async (as: "tower" | "tower-reply") => {
			let noted: string | undefined;
			try {
				return await run.outbox.submit((seq) => {
					const { state } = this.c.loadTeam(run.team), key = state.keys.get(state.epoch);
					if (!key) throw new Error(`This device holds no key for epoch ${state.epoch}`);
					const envelope = buildEnvelope({
						team: run.teamId, epoch: state.epoch, teamKey: key, head: state.head, from: this.device!.keys, seq, ts: this.c.now(), kind: as, to: [target.id],
						plaintext: as === "tower-reply"
							? encodePlaintext("tower-reply", { inReplyTo: req.inReplyTo!, text: req.text })
							: encodePlaintext("tower", { fromWorkspace: allyLabel(workspace?.label), toWorkspace: req.workspace ?? "", replyExpected: req.reply, text, ...(withAsk ? { awaitsReply: req.awaitsReply! } : {}), ...(withWait ? { wait: wire! } : {}) }),
					});
					const id = envelope.header.id.toString("hex");
					record?.sending({ id, ...(first ? { first } : {}), ...(withWait ? { wait: wire!.id } : {}), team: run.team, device: target.id, text: req.text, ...(req.tab ? { tab: req.tab } : {}), ...(quiet ? { quiet } : {}), at: this.c.now() });
					noted = id;
					first ??= id;
					return envelope;
				});
			} catch (error) {
				if (noted) record?.unsent(noted); // the envelope could not be kept, so nothing goes
				throw error;
			}
		};
		const post = async (as: "tower" | "tower-reply") => {
			const queued = await submit(as), id = queued.id.toString("hex");
			await new Promise<void>((resolve) => {
				if (run.settled.has(id)) return resolve();
				const timer = setTimeout(resolve, this.c.o.postWaitMs ?? POST_WAIT_MS);
				timer.unref();
				run.waiters.set(id, () => (clearTimeout(timer), resolve()));
			});
			run.waiters.delete(id);
			const outcome = run.settled.get(id);
			run.settled.delete(id);
			return { queued, id, outcome };
		};
		const sent = await post(kind).catch((error: Error) => error);
		if (sent instanceof Error) return { ok: false, code: "not_sent", error: `The message was not sent: ${sent.message}` };
		let { queued, id, outcome } = sent;
		if (kind === "tower-reply" && outcome instanceof RelayError && outcome.code === "unknown-kind") {
			// The relay does not know the kind yet: for an hour replies go as the plain `tower` they fall back to, and this one goes again now.
			run.replyOffUntil = this.c.now() + REPLY_OFF_MS;
			this.logFallback(target.id, "the relay refused the kind");
			kind = "tower";
			({ queued, id, outcome } = await post("tower"));
		} else if (kind === "tower-reply" && outcome === undefined) {
			this.c.onLateReply(id, () => {
				run.replyOffUntil = this.c.now() + REPLY_OFF_MS;
				this.logFallback(target.id, "the relay refused the kind");
				void submit("tower").catch((error: Error) => this.c.o.store.log({ event: "fallback-failed", team: run.team, error: error.message }));
			});
		}
		if (outcome === undefined || outcome === "posted") await store.withLock(() => this.c.thread(target.id, { dir: "out", at: this.c.now(), id, kind, ...(withAsk ? { awaitsReply: req.awaitsReply! } : {}), ...(kind === "tower-reply" ? { inReplyTo: req.inReplyTo! } : {}), text: req.text })).catch(() => undefined);
		const who = members.find((m) => m.team === target.team && m.id === target.id);
		const name = `${who?.label ?? "device"} (${shortId(target.id)})`;
		if (outcome === undefined || outcome === "halted") run.gone.set(id, `the message to ${name}`);
		this.lastSent.set(`${pane.workspace_id}\n${target.id}`, { text: req.text, at: this.c.now() });
		while (this.lastSent.size > 64) this.lastSent.delete(this.lastSent.keys().next().value!);
		store.log({ event: "send", team: run.team, to: target.id, id, outcome: outcome === undefined ? "queued" : outcome === "posted" ? "posted" : String(outcome) });
		const details = { team: run.team, device: target.id, id, seq: queued.seq, as: kind, ...(req.awaitsReply !== undefined ? { asked: withAsk } : {}), ...(req.wait !== undefined ? { waited: withWait } : {}) };
		const how = req.awaitsReply !== undefined ? (withAsk ? " It carries your ask id, so its answer comes back to the main that asked." : " That device\'s build does not take ask ids, so it went as a plain message and the answer will reach a fresh ally run here, not the main.") : req.inReplyTo !== undefined ? (kind === "tower-reply" ? " Sent as a reply to the ask." : " Sent as a plain message: that device\'s build takes no replies to an ask.") : "";
		if (outcome === "posted") return { ok: true, text: `Sent to the tower of ${name}${req.workspace ? ` (workspace ${req.workspace})` : ""} through the relay. ${req.reply ? "It replies through tower_send." : "It is told no reply is expected."}${how}`, details: { ...details, status: "posted" } };
		if (outcome === "halted") return { ok: true, text: `The relay refused this device just now; the message to ${name} is saved on this computer and tried again within ${Math.round((this.c.o.haltRetryMs ?? 60_000) / 1000)} s.`, details: { ...details, status: "queued" } };
		if (outcome === undefined) return { ok: true, text: `The relay did not take the message to ${name} yet; it is saved on this computer and sent again until the relay takes it.${how}`, details: { ...details, status: "queued" } };
		return { ok: false, error: `The message to ${name} was not sent: ${refusal(outcome)}` };
	}

	/** The features a peer's last `caps` listed; none when it sent none or the last one is older than 2 hours (the relay keeps a `caps` after its sender downgrades). */
	capsOf(run: TeamRun, device: string, report = false): string[] {
		const seen = run.caps.get(device);
		if (!seen) {
			const saved = report && this.c.o.store.readTeam(run.team).reportCaps?.[device];
			return Array.isArray(saved) ? saved.filter(f => typeof f === 'string' && (f === REPORT_CAP || f.startsWith('tower.'))) : [];
		}
		if (this.c.now() - seen.at <= CAPS_STALE_MS) return seen.features;
		// A sleeping delegate still takes questions. Never infer stale powers for other operations.
		return report ? seen.features.filter(f => f === REPORT_CAP || f.startsWith('tower.')) : [];
	}
	/** What `device` takes, as its last fresh `caps` said (for the sb server's ask: it says in its answer whether the ask id was written). */
	capsFor(team: string, device: string, report = false): string[] {
		const run = this.c.runs().get(team);
		return run ? this.capsOf(run, device, report) : [];
	}
	/** The fallback of a `tower-reply` to a plain `tower` is logged once per device and hour. */
	private logFallback(device: string, why: string): void {
		const last = this.fellBack.get(device);
		if (last !== undefined && this.c.now() - last < FALLBACK_LOG_MS) return;
		this.fellBack.set(device, this.c.now());
		this.c.o.store.log({ event: "tower-reply-fallback", device, why });
	}

	// ---- Caps (Replies for a main) ------------------------------------------------------------------------------------------------------

	/** `caps` goes to each team at a stream start, then once an hour and when they are due (a peer said `hello`, a peer came back after a gap, the operate listing changed), never twice within 15 s; a relay that refuses the kind is left alone for an hour, as the board is. */
	async sendCaps(): Promise<void> {
		if (!this.c.running() || !this.device) return;
		const now = this.c.now(), min = this.c.o.capsMinMs ?? CAPS_MIN_MS, every = this.c.o.capsMs ?? CAPS_REFRESH_MS, listed = this.c.operateListed();
		for (const run of [...this.c.runs().values()]) {
			const sent = run.capsSent;
			if (run.dead || now < sent.offUntil || (sent.at !== 0 && !sent.due && now - sent.at < every) || now - sent.at < min) continue;
			try {
				const { state } = this.c.loadTeam(run.team), key = state.keys.get(state.epoch);
				if (!key) continue;
				const ts = Math.max(now, sent.ts + 1);
				sent.at = now; // a failed post is tried again after the spacing (`due` is set again by the catch), not at every tick
				sent.due = false;
				const hello = sent.hello;
				const envelope = buildEnvelope({ team: run.teamId, epoch: state.epoch, teamKey: key, head: state.head, from: this.device.keys, seq: 0, ts, kind: "caps", to: [], plaintext: encodePlaintext("caps", { features: capsList({ hello, unitStop: !!this.c.o.unitStop, operate: listed, waits: !!this.c.o.waits, pool: !!this.c.o.pool, capAdjust: !!this.c.o.capAdjust, jobs: !!this.c.o.jobs, evidence: this.servesEvidence(), owner: !!this.c.o.owner }) }) });
				await run.client.postEnvelope(run.teamId, envelope);
				sent.ts = ts;
				if (hello) sent.hello = false; // the word goes once: a post that failed carries it in the next
			} catch (error) {
				if (error instanceof RelayError && error.code === "unknown-kind") {
					sent.offUntil = now + CAPS_OFF_MS;
					this.c.o.store.log({ event: "caps-unsupported", team: run.team });
				} else (sent.due = true, this.c.o.store.log({ event: "caps-failed", team: run.team, error: String(error) }));
			}
		}
	}

	/** Whether this device's job sink declares evidence targets now (`serves:evidence`); a policy that cannot be read says no. A change goes out with the next hourly caps. */
	private servesEvidence(): boolean {
		try { return (this.c.o.jobs?.policy().evidence?.targets.length ?? 0) > 0; } catch { return false; }
	}

	/** Messages that wait for the tower identity `identity` the sb server runs, oldest received first (an ally run takes them). */
	servedFor(identity: string): InboxItem[] {
		const items: InboxItem[] = [];
		for (const [id, w] of this.c.waiting()) {
			if (!w.served || w.identity !== identity) continue;
			const item = this.c.o.store.readInbox(id);
			if (item && !item.reply && !item.wait) items.push(item);
		}
		return items.sort((a, b) => a.received - b.received || (a.id < b.id ? -1 : 1));
	}
	/** Whether this holder can tell who is in `team` right now: it runs, the team runs and has not died, and its roster reads. A device is taken as gone only while this is true (the revocation of a controller's mains). */
	rosterKnown(team: string): boolean {
		const run = this.c.runs().get(team);
		if (!this.c.running() || !run || run.dead) return false;
		try {
			this.c.loadTeam(team);
			return true;
		} catch {
			return false;
		}
	}
	/** Whether `device` is a member of `team` on this computer's roster (a run whose sender left is ended). */
	isMember(team: string, device: string): boolean {
		try {
			return this.c.loadTeam(team).state.members.has(device);
		} catch {
			return false;
		}
	}
}
