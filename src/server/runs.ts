import { recordedPlacement, rememberRunPane, restartPlan } from "../coordination/domain/run-placement.ts";
import { RUNS_SHOWN, type LocalRunRow, type ServiceState, type ServiceStatus, type ServiceRef, type Active, type Svc, type RunsOptions } from "./runtypes.ts";
import { iso, phrase } from "./phrase.ts";
import type { Requester } from "../autostate.ts";
import { randomBytes } from "node:crypto";
import { basename } from "node:path";
import type { TowerView } from "../net.ts";
import type { TerminalOperations } from "../terminal/operations.ts";
import { readPointer, sessionsRoot } from "./bossconv.ts";
import { reportSession } from "./eventsession.ts";
import { eventReader as bindEvent } from "./eventreader.ts";
import { deliveryId } from "./towerseen.ts";
import { retryGate } from "./typegate.ts";
import { listRuns, readNotes, readTimer, type Outcome, type RunRecord, settledOf, withCovers, writeRun } from "./towerrunstore.ts";
import { dropParked, HEAD_KEY, type QueuedEvent, QueueFull, readQueue, readTold, removeEvent, towerDir, unparkEvent, updateEvent } from "./towerstore.ts";
import { NoticeHeld, planNotice } from "./queueadmission.ts";
import type { RunWho } from "./rungate.ts";
import { readRecovery, retryText } from "./crashretry.ts";
import { poolRetry } from './poolretry.ts';
import { blockQueue, recoverQueue, showQuarantine, verifiedHistory } from "./crashhold.ts";
import { validRun } from "./queuehold.ts";
import { type RunHub, createRunCore, onDisk, mayAppear } from "./runcore.ts";
import { createRunConv } from "./runconv.ts";
import { createRunEnd } from "./runend.ts";
import { createRunStart } from "./runstart.ts";
import { createRunCalls } from "./runcalls.ts";
import { answerNote } from "./towermemory.ts";

// The runs of the tower service (docs/specs/2026-10-26-sb-backend.md, The wake protocol, Crash and timeout, Queueing and concurrency). An event wakes a run: a new pi started in the tower tab's standing pane
// with `--sb-run <run id>`. The run claims itself over the control socket (a run token, kept in memory only), gets the brief, takes its events one at a time when it is idle, and ends with `tower_done`
// and a handoff note. The server watches it: too long, idle without a note, crashed, or gone with a Herdr restart. One local run per workspace; at most `towerRuns.max` runs on the machine.
// This file holds no pi dependency: it runs in the server's bundle.

export function createRuns(o: RunsOptions, terminal?: Pick<TerminalOperations, "closePane" | "splitPane">) {
	const c = createRunCore(o);
	const { services, slot, noticeOf, now, error, byRun, withoutTaken, ledger, blocked, t, waitingOf, of, confirms, confirmCalls, liveById, heldRuns, standingOf, itemsOf, headRun, restored, append, releaseRecovery, liftBackoff, liveRun, isHeadSvc, log, win, newId, byToken, reap, headlessOn } = c;
	const runconv = createRunConv(c);
	const { markBossIn, markFresh, holdFresh, conversationStatus, keepPointer } = runconv;
	const runend = createRunEnd(c, terminal?.closePane.bind(terminal));
	const { ensureWatcher, terminate, finish, callStarted, callEnded, gone, tick } = runend;
	const runstart = createRunStart(c, terminal?.splitPane.bind(terminal));
	const { schedule, poke, heldUntil, pokeAlly, markAllies, proveEmpty } = runstart;
	const runcalls = createRunCalls(c);
	const { claim, trust, paneRole, poll, taken, acted, done, present, releaseRun, bossOver, closeBossRun } = runcalls;

	// --- services ---------------------------------------------------------------------------------------------------------------------------------------------------

	/** A service with a tower of its own: reads what the last server left (live runs to take back, events a dead run held, the pending timer). */
	function attach(ref: ServiceRef): Svc {
		const prior = services.get(ref.workspace);
		if (prior) return (prior.ref = ref, prior);
		let recovery, invalid = false;
		try { recovery = readRecovery(slot, ref.workspace); } catch { invalid = true; }
		const due = recovery?.due;
		const svc: Svc = { ref, recovery, holdReported: !!recovery, state: due === undefined ? "standing" : "held", crashes: [], notices: [], allies: new Map(), allyCrashes: new Map(), allyBackoffs: new Map() };
		if (due !== undefined) noticeOf(svc, { id: "loop", level: "error", kind: "loop", text: retryText(due), retryAt: due });
		services.set(ref.workspace, svc);
		showQuarantine(c, svc);
		const ws = ref.workspace, live = new Set<string>(), records = withCovers(slot, ws, listRuns(slot, ws));
		if (invalid || !verifiedHistory(c, svc, records)) blockQueue(c, svc);
		for (const rec of records.filter((r) => !r.outcome)) {
			// A damaged local queue does not own the ally inbox or its reconnects.
			if (svc.queueBlocked && (rec.kind !== "ally" || !rec.device || !validRun(rec, ws))) continue;
			const placement = recordedPlacement({
				headless: rec.headless,
				get hasPane() { return Boolean(rec.pane); },
				get pid() { return rec.pid; },
				get claimed() { return rec.claimed; },
			});
			// The last server's children drained or died with it. Their events follow the crash flag rule below.
			if (placement !== "pane") {
				try { writeRun(slot, { ...rec, outcome: "quit", endedAt: iso(now()), detail: "the sb server that started it went away" }); } catch (cause) { error("run-record", (cause as Error).message); }
				continue;
			}
			// Attach reserves the seat, not another reconnect window. A conversation keeps its original awake-time cap.
			const lease = c.lease.restore(rec), start = Date.parse(rec.startedAt), started = Number.isFinite(start) ? start : now();
			const a: Active = { rec, svc, commands: [], ...lease, started, digestKeys: [], offered: new Map(), polled: true, ...(rec.left ? { left: true, pending: "quit" as Outcome } : {}), ...(rec.conversation ? { boss: now(), bossSince: started + (lease.slept ?? 0), turns: ((p) => (p?.run === rec.id ? p.turns : rec.turns ?? rec.conversation!.turns))(readPointer(slot, ws)), ...(rec.fresh ? { fresh: true } : {}), ...(rec.deferred && rec.file && readPointer(slot, ws)?.run !== rec.id ? { pendingFile: rec.file } : {}) } : {}) };
			if (rec.kind === "ally") rec.terminal ? (a.terminal = rec.terminal) : (a.unbound = true);
			// Its tower_done was accepted before the last server went (`covered`): it is closing, and its pi's exit ends it as done (MIDRUN-F006).
			if (rec.covered) a.closing = now();
			if (rec.kind === "ally" && rec.device) svc.allies.set(rec.device, a);
			else {
				svc.run = svc.run ?? a;
				svc.state = rec.covered ? "closing" : "running";
			}
			byRun.set(rec.id, a);
			c.n.slots++;
			live.add(rec.id);
		}
		if (live.size || due !== undefined) ensureWatcher();
		const verified = recoverQueue(c, svc, "attach", records);
		// Events a dead run held (the server was down when it ended): handled as a crash, but for those its record says it settled, which go, as its end would have sent them (`localEnd`): no run is handed one twice.
		if (verified) for (const e of readQueue(slot, ws)) if (e.taken && !live.has(e.taken.run)) {
			const rec = records.find((r) => r.id === e.taken!.run), settled = rec && (settledOf(rec).has(e.id) || rec.covered?.includes(e.id) === true);
			if (!settled && !e.drop && due !== undefined && !isHeadSvc(svc)) continue; // keep the original for recovery
			try { settled || e.drop ? removeEvent(slot, ws, e) : updateEvent(slot, ws, { ...withoutTaken(e), crashes: (e.crashes ?? 0) + 1, flag: "crash" }); } catch (cause) { error("run-events", (cause as Error).message); }
		}
		// A late call can commit its settlement just before the server dies while removing its own grace park.
		if (verified) for (const e of readQueue(slot, ws, true)) if (e.taken) {
			const owner = records.find(r => r.id === e.taken!.run);
			if (owner && settledOf(owner).has(e.id)) try { dropParked(slot, ws, e); } catch (cause) { error("run-events", (cause as Error).message); }
		}
		// The link inbox's messages the last server's ally runs held: a row offered to a run that is not live now is settled if its record says so, and handed back before any ally run starts, else returned (allyledger.ts `recover`).
		ledger.recover(ws, ref.record().id, live, (run, id) => {
			const rec = records.find(r => r.id === run && r.kind === "ally");
			return !!rec && validRun(rec, ws) && settledOf(rec).has(id);
		});
		const timer = readTimer(slot, ws);
		if (timer && verified) schedule(svc, timer.at, timer.asked);
		poke(svc);
		return svc;
	}
	/** The service is gone (the boss closed the tower, its workspace is gone or a stranger's, the flag went off; a lost tab ends none): its runs end. */
	async function detach(workspace: string, why = "the tower service ended") {
		const svc = services.get(workspace);
		if (!svc) return;
		services.delete(workspace);
		clearTimeout(svc.wake);
		clearTimeout(svc.allyWake);
		clearTimeout(svc.timer);
		blocked.delete(svc);
		for (const a of [svc.run, ...svc.allies.values()]) {
			if (a && !a.ended) {
				terminate(a, "quit");
				await finish(a, "quit", why);
			}
		}
	}
	const find = (workspace: string) => services.get(workspace);
	/** The last local runs with the first line of the note each left. */
	const localRunRows = (workspace: string): LocalRunRow[] => {
		const notes = new Map(readNotes(slot, workspace).filter((n) => n.kind === "local").map((n) => [n.run, n.note.split("\n")[0]!]));
		return listRuns(slot, workspace).filter((r) => r.kind === "local").slice(-RUNS_SHOWN).map((r): LocalRunRow => ({
			id: r.id, kind: r.conversation ? "conversation" : "event", ...(r.conversation ? { resumed: r.conversation.resumed, ...(r.conversation.why ? { why: r.conversation.why } : {}) } : {}),
			startedAt: r.startedAt, ...(r.endedAt ? { endedAt: r.endedAt } : {}), ...(r.outcome ? { outcome: r.outcome } : {}), ...(notes.has(r.id) ? { note: phrase(notes.get(r.id), 200) } : {}),
		}));
	};

	// Keep the source record through selection. A pointer never borrows a run's authority, even if both report the same path.
	function comms(workspace: string, records?: RunRecord[]) {
		const svc = find(workspace), run = svc?.run;
		if (run?.rec.file && !run.ended && run.rec.kind === "local" && (run.rec.conversation || run.rec.bossIn !== undefined || run.boss !== undefined || (svc && isHeadSvc(svc)))) return run.rec;
		const pointer = readPointer(slot, workspace);
		return pointer ? { file: pointer.file } : run?.rec.file ? run.rec : (records ?? listRuns(slot, workspace)).findLast(r => r.kind === "local" && r.file);
	}

	const retire = () => {
		c.n.retired = true;
		for (const a of byRun.values()) c.lease.flush(a, true);
	};
	const api = {
		attach, detach, poke: (workspace: string) => { const s = services.get(workspace); if (s) poke(s); },
		/** Whether a run of this workspace starts within `ms`: its wake is due by then (the standing pane types no prompt that run would have to wait for, B6 VM F6). */
		startsWithin: (workspace: string, ms: number) => { const s = services.get(workspace); return Boolean(s && !s.run && s.wake && s.wakeAt !== undefined && s.wakeAt - now() <= ms); },
		/** Whether a run of this workspace handles something now (the stand-in's `working`, standin.ts): its local run waking, or live and not idle at its last poll (a boss conversation between his turns is idle), or an ally run live and not idle, as it handles a teammate's message. Worker mains have Herdr rows of their own and do not count. */
		working: (workspace: string) => { const svc = services.get(workspace), a = svc?.run; return Boolean((a && !a.ended && a.rec.kind === "local" && a.idleSince === undefined) || [...(svc?.allies.values() ?? [])].some((x) => !x.ended && x.idleSince === undefined)); },
		/**
		 * The tower prompt's poll says whether the boss is answering wait cards in the standing pane. While they are, the service's wake is held (`heldUntil`); a poll that says they are done ends the hold at once, and the
		 * events that waited wake one run. A stretch of answering is the polls that follow each other within `answer`. Returns whether a wake is held now: events wait, and no run begins for them yet.
		 */
		answering(workspace: string, on: boolean): boolean {
			const svc = services.get(workspace);
			if (!svc || (!on && !svc.answer)) return false;
			const at = now();
			svc.answer = on ? { since: svc.answer && at - svc.answer.last <= t.answer ? svc.answer.since : at, last: at } : undefined;
			poke(svc);
			return at < heldUntil(svc) && !svc.run && svc.state === "standing" && waitingOf(svc).length > 0;
		},
		/** An ally run asked its sender's device to confirm a call at `forward`: the answer is handed to it at its next poll. */
		watchConfirm(token: unknown, dialogId: string, call?: { toolCallId: string; tool: string; args: unknown }) {
			const a = of(token);
			if (a && !a.ended) (confirms.set(dialogId, a.rec.id), call && a.headless ? confirmCalls.set(dialogId, call) : confirmCalls.delete(dialogId));
		},
		/** The run forgets a confirm it asked for (the dialog ended another way, or the holder refused the request): false when this run did not ask for it. */
		forgetConfirm(token: unknown, dialogId: string): boolean {
			const a = of(token);
			if (!a || a.ended || confirms.get(dialogId) !== a.rec.id) return false;
			(confirms.delete(dialogId), confirmCalls.delete(dialogId));
			return true;
		},
		/**
		 * The sender's device answered a `forward` confirm: true when an ally run was waiting for it. A headless run has no bridge to tell the hub, so the device's yes is its Allow (`allow`, allows.ts `noteRun`) for the
		 * call it was asked for, before the run hears it.
		 */
		confirmed(dialogId: string, allow: boolean, noteAllow?: (n: { run: string; toolCallId: string; tool: string; args: unknown }) => void): boolean {
			const run = confirms.get(dialogId), a = run ? byRun.get(run) : undefined, call = confirmCalls.get(dialogId);
			(confirms.delete(dialogId), confirmCalls.delete(dialogId));
			if (!a || a.ended) return false;
			if (allow && call && a.headless) noteAllow?.({ run: a.rec.id, ...call });
			a.commands.push({ type: "confirmed", dialogId, allow });
			return true;
		},
		/** Messages wait in the link inbox for the tower identity: the service of that identity starts ally runs for them. */
		pokeAllies: (identity: string) => { for (const s of services.values()) if (s.ref.record().id === identity) pokeAlly(s); },
		claim, trust, paneRole, poll, taken, acted, callStarted, callEnded, done, present, release: releaseRun,
		/**
		 * The delivery id of one send that settles `ids` (docs/specs/2026-11-29-tower-delivery.md, (b)): the first of them the run took, with what the send is (`send`: its tool, its target, its text), so two sends of one event with
		 * other text each have an id of their own (MIDRUN4-F010) and every try of the same send, by this run or the next, after a park or a restart, carries the same id. A send that settles nothing the run took carries none.
		 */
		deliveryOf(run: string, ids: readonly string[], send: string): string | undefined {
			const a = liveById(run) ?? heldRuns.get(run), id = a && ids.find((x) => a.rec.events.includes(x));
			return id === undefined ? undefined : deliveryId(id, send);
		},
		/** The ids of the events (an ally run's messages) a run took: a live one, or one held for a call under way (`callEnded`). */
		takenIds: (run: string): readonly string[] => (liveById(run) ?? heldRuns.get(run))?.rec.events ?? [],
		/** Whether the run has ended with a call of it under way. */ calling: (run: string): boolean => heldRuns.has(run),
		/** Writes the tokens of the service's ally panes again (the tower's publish, with its own `sb_order` as the key). */
		markAllies: (workspace: string, towerKey?: string | null) => { const s = services.get(workspace); return s ? markAllies(s, towerKey) : Promise.resolve(); },
		/** The run behind a token, or undefined. */
		runOf: (token: unknown, exiting = false): RunWho | undefined => {
			const a = of(token, exiting);
			if (a?.lostAtLoad !== undefined) return { id: a.rec.id, workspace: a.rec.workspace, kind: headRun(a) ? "head" : a.rec.kind, pane: a.rec.pane };
			if (a && !a.ended && a.rec.kind === "ally") {
				// A sender that left the roster ends the run now, not at the next tick; the level is the lower of the claimed one and the device's now.
				const standing = standingOf(a);
				if (!standing) (a.why ??= "the sender left the team", (a.revoked = true), terminate(a, "quit"));
				return { id: a.rec.id, workspace: a.rec.workspace, kind: "ally", ...(standing ? { level: standing.level } : { gone: true as const }), ...(a.rec.device ? { device: a.rec.device } : {}), ...(a.rec.deviceLabel ? { deviceLabel: a.rec.deviceLabel } : {}), ...(a.rec.deviceShort ? { deviceShort: a.rec.deviceShort } : {}), ...(a.rec.team ? { team: a.rec.team } : {}), ...(a.rec.teamName ? { teamName: a.rec.teamName } : {}), pane: a.rec.pane, ...(a.headless ? { headless: true as const } : {}), asks: itemsOf(a, true).flatMap((i) => (i.awaitsReply ? [i.awaitsReply] : [])) };
			}
			return a && !a.ended ? { id: a.rec.id, workspace: a.rec.workspace, kind: headRun(a) ? "head" : a.rec.kind, ...(a.rec.level ? { level: a.rec.level } : {}), ...(a.rec.device ? { device: a.rec.device } : {}), ...(a.rec.deviceLabel ? { deviceLabel: a.rec.deviceLabel } : {}), ...(a.rec.team ? { team: a.rec.team } : {}), pane: a.rec.pane, ...(a.headless ? { headless: true as const } : {}), asks: itemsOf(a, true).flatMap((i) => (i.awaitsReply ? [i.awaitsReply] : [])) } : undefined;
		},
		/** The Herdr the server watched stopped (its socket closed): a pi that dies from now on died with it, and the takeover that follows ends its run. */
		herdrLost() {
			c.n.herdrLostAt = now();
		},
		/** A new Herdr server took over: pane claims wait until takeover ends, and pane runs end with outcome `herdr-restart`. */
		takeoverBegin() {
			c.n.pendingTakeovers++;
			for (const a of [...byRun.values()]) {
				// An old ally pane is never marked restored: its run ends with the restart, and a pi Herdr resumed there is answered "none" (no run of its own, no keys from the server); the boss closes the pane.
				if (rememberRunPane({ kind: a.rec.kind, get headless() { return a.headless; } })) restored.set(a.rec.pane, now() + t.restored);
			}
		},
		async takeoverEnd() {
			const runs = [...byRun.values()];
			// A headless run is the server's child, not Herdr's: it goes on (docs/specs/2026-11-23-lite-b2-d-e-f.md §4.4, A Herdr restart).
			for (const a of runs) if (restartPlan(a.headless).terminal === "finish") await finish(a, "herdr-restart");
			c.n.pendingTakeovers = Math.max(0, c.n.pendingTakeovers - 1);
			if (!c.n.pendingTakeovers) c.n.herdrLostAt = undefined;
		},
		/** The boss writes to the tower (the GUI's composer, `/boss tower <prompt>`, the tower prompt): an event ahead of the rest; a held service wakes again. */
		boss(workspace: string, text: string, from = "the boss", opts: { present?: boolean; press?: true; door?: "pane" | "viewer" | "page"; requester?: Requester; /** The wait his words answer, and whose memory holds it. */ answers?: { key: string; id: string } } = {}): QueuedEvent {
			const svc = services.get(workspace);
			if (!svc) throw new Error(`The sb server stands in for no tower of workspace ${workspace}`);
			if (!recoverQueue(c, svc, "release")) throw new Error("This tower's queue cannot be released yet");
			const written = append(slot, svc.ref.record(), { kind: "boss", from: { id: "boss", name: from }, ...(opts.answers ? { note: answerNote(slot, opts.answers.key, opts.answers.id, now()) } : {}), text, at: iso(now()), ...(opts.press ? { press: true as const } : {}), ...(opts.door ? { door: opts.door } : {}), ...(opts.requester ? { requester: opts.requester } : {}) });
			releaseRecovery(svc);
			if (svc.state === "held") (svc.state = svc.run ? "running" : "standing", (svc.crashes = []), (svc.paneBusy = undefined), (svc.notices = svc.notices.filter((n) => n.id !== "loop" && n.id !== "start")));
			// A new message of the boss's lifts the backoff under way, once (runinfra.ts); the failures in a row still count, and one already queued lifts none.
			liftBackoff(svc);
			// At the tower prompt the boss is at the pane: the run this wakes is one they are in, from its claim (or from now, when a run is live already).
			if (opts.present) {
				svc.bossAt = now();
				if (svc.run?.token && !svc.run.ended && svc.run.rec.kind === "local" && svc.run.closing === undefined && !bossOver(svc.run)) (svc.run.boss = now(), (svc.run.bossSince ??= svc.run.boss), markBossIn(svc.run));
			}
			poke(svc);
			return written;
		},
		/** A late outcome of something a run sent after the run ended, or a notice the server raises (the stall watch): a notice event for the next run. False when the server stands in for no tower there. */
		notice(workspace: string, text: string, key: string): boolean {
			const svc = services.get(workspace);
			if (c.n.stopped || !svc) return false; // a server that is stopping queues nothing (RV5-F002)
			const retry = poolRetry(towerDir(slot, workspace), key, text, now());
			if (retry?.delayed) return false;
			const event = { kind: "notice" as const, text, at: iso(now()), messageId: key };
			try {
				const plan = planNotice(towerDir(slot, workspace), event, svc.queueBlocked ? undefined : { seq: svc.ref.record().seq, offered: svc.run?.offered });
				if (plan.kind === "append") append(slot, svc.ref.record(), event);
				else {
					if (plan.kind === "coalesced") updateEvent(slot, workspace, plan.row);
					log.line("queue-notice", { workspace, outcome: plan.kind, seq: plan.row.seq, count: 1 + (plan.row.repeats?.length ?? 0) });
				}
			} catch (cause) {
				if (!(cause instanceof QueueFull || cause instanceof NoticeHeld)) throw cause;
				log.line("queue-notice", { workspace, outcome: cause instanceof QueueFull ? "full" : "held" });
				if (cause instanceof NoticeHeld) retry?.hold();
				error("queue", `${workspace}: ${cause.message}`);
				return false;
			}
			poke(svc);
			return true;
		},
		/**
		 * Whether a notice whose key starts with `prefix` waits in the queue: not taken yet, or held by a run that has not ended; a stale one (`drop`) does not count. The auto watch sends no second one over it, even when
		 * its own mark of the last notice is lost with its period file (AW-D21, W2).
		 */
		noticeWaits(workspace: string, prefix: string): boolean {
			if (!services.get(workspace)) return false;
			return readQueue(slot, workspace).some((e) => e.kind === "notice" && !e.drop && Boolean(e.messageId?.startsWith(prefix)) && (!e.taken || liveRun(e.taken.run)));
		},
		/**
		 * Where the head's notice of key `key` is: held by a head run that has not ended (`taken`), in the queue otherwise (waiting, offered, or held by a run that is gone), parked after two runs crashed with it, `told` (a
		 * head run that took it ended well: the head's ledger has it), or `gone` (it left the queue with no run that ended well: a run that was quit, a purge, a drop). Read in the head's own folder, not through its
		 * workspace's binding: the head that closes unbinds it, and its untaken notice must not read as gone (RV3-F001; AW-D20).
		 */
		noticeState(key: string): "queued" | "taken" | "parked" | "told" | "gone" {
			const ours = (e: QueuedEvent) => e.kind === "notice" && e.messageId === key;
			const e = readQueue(slot, HEAD_KEY).find(ours);
			if (e) return e.taken && liveRun(e.taken.run) ? "taken" : "queued";
			if (readQueue(slot, HEAD_KEY, true).some(ours)) return "parked";
			return readTold(slot).includes(key) ? "told" : "gone";
		},
		/**
		 * Auto mode ended: the notices whose key starts with `prefix` are stale. Read in the head's own folder whether or not a head is open (RV4-F003): the ones queued or parked go; one a live head run holds (taken or
		 * offered) is marked `drop`, so that run may finish it but it goes when the run ends and no other run is offered it (AW-D21). Returns how many went at once.
		 */
		dropNotices(prefix: string): number {
			const ours = (e: QueuedEvent) => e.kind === "notice" && Boolean(e.messageId?.startsWith(prefix));
			const live = [...byRun.values()].filter((a) => !a.ended && a.rec.kind === "local" && isHeadSvc(a.svc));
			let gone = 0;
			for (const e of readQueue(slot, HEAD_KEY).filter(ours)) {
				const holder = live.find((a) => e.taken?.run === a.rec.id || a.offered.has(e.id));
				if (!holder) (removeEvent(slot, HEAD_KEY, e), gone++);
				else if (!e.drop) {
					const marked: QueuedEvent = { ...e, drop: true };
					updateEvent(slot, HEAD_KEY, marked);
					if (holder.offered.has(e.id)) holder.offered.set(e.id, { ...holder.offered.get(e.id)!, drop: true });
				}
			}
			for (const e of readQueue(slot, HEAD_KEY, true).filter(ours)) (dropParked(slot, HEAD_KEY, e), gone++);
			return gone;
		},
		/** The service is held because the standing pane runs a program of the boss's: it is Retried by itself once the pane is free (standing.ts). */
		paneBusy(workspace: string) {
			const svc = services.get(workspace);
			return svc?.state === "held" && svc.paneBusy !== undefined;
		},
		busyPids: (workspace: string): number[] => services.get(workspace)?.busyPids ?? [],
		/** Retry on the crash-loop notice. */
		retry(workspace: string, who?: { by: "auto" } | { by: "main"; session: string; turn: string }) {
			const svc = services.get(workspace);
			if (!svc) throw new Error(`The sb server stands in for no tower of workspace ${workspace}`);
			if (who && (svc.state !== "held" || svc.recovery?.due === undefined)) throw new Error("This tower is not held by a crash loop");
			if (!recoverQueue(c, svc, "release")) {
				if (who?.by === "auto") return;
				throw new Error("This tower's queue cannot be released yet");
			}
			if (svc.recovery?.due !== undefined) {
				log.line("run-loop-retry", { workspace, by: who?.by ?? "boss", ...(who?.by === "main" ? { session: who.session, turn: who.turn } : {}) });
				releaseRecovery(svc);
			}
			const wasBusy = svc.paneBusy !== undefined;
			svc.crashes = [];
			liftBackoff(svc); // a Retry does not wait out the backoff; the failures in a row still count
			svc.paneBusy = undefined;
			svc.notices = svc.notices.filter((n) => n.id !== "loop" && n.id !== "start");
			if (svc.state === "held") svc.state = "standing";
			// What Retry may do to the pane is the gate's to say (typegate.ts `retryGate`); the give-back keeps the boss's Ctrl+D park.
			const plan = retryGate({ win, run: Boolean(svc.run), queued: waitingOf(svc).length > 0, wasBusy });
			if (plan === "prove") void proveEmpty(svc).catch((cause: Error) => error("run-prove", cause.message));
			else if (plan === "give-back") svc.ref.freed({ keepParked: true });
			poke(svc);
		},
		/**
		 * The boss leaves the conversation (`/boss tower leave`, the GUI's Leave, the tower prompt's `/quit`): it ends as done with the note `(boss quit)`; what it did not take waits for the next run. Refused when no
		 * conversation is live, or it has not claimed yet. A pi's own `/quit` reaches the same end through `run-done left`.
		 */
		async leave(workspace: string) {
			const svc = services.get(workspace);
			if (!svc) throw new Error(`The sb server stands in for no tower of workspace ${workspace}`);
			const a = svc.run;
			if (!a || a.ended || !a.rec.conversation) throw new Error("No boss conversation is live in this tower.");
			if (a.closing !== undefined || a.terminating !== undefined) return { left: true as const, already: true as const };
			if (!a.token) throw new Error("The boss conversation has not started yet; try again in a moment.");
			await closeBossRun(a, "(boss quit)");
			a.commands.push({ type: "quit" });
			log.line("run-boss-left", { workspace, run: a.rec.id, by: "command" });
			return { left: true as const };
		},
		/** The boss starts over (`/boss tower new`, the GUI's New, the tower prompt's `/new`): the next conversation is a new session, and a live one ends as `leave` ends it. */
		async fresh(workspace: string) {
			const svc = services.get(workspace);
			if (!svc) throw new Error(`The sb server stands in for no tower of workspace ${workspace}`);
			const a = svc.run, live = a && !a.ended && a.rec.conversation ? a : undefined;
			markFresh(workspace);
			if (live && (!live.rec.file || live.pendingFile !== undefined)) holdFresh(live);
			const left = Boolean(live?.token && live.closing === undefined && live.terminating === undefined);
			if (left) await api.leave(workspace);
			return { fresh: true as const, left };
		},
		deliverAgain(workspace: string, id: string) {
			const svc = services.get(workspace), e = readQueue(slot, workspace, true).find((x) => x.id === id);
			if (!svc || !e) throw new Error("No such parked event");
			// Open whatever an old call of the run that took it may still do: every send that settles the event carries its delivery id, and the receiver keeps one copy (docs/specs/2026-11-29-tower-delivery.md, I4).
			unparkEvent(slot, workspace, e);
			svc.notices = svc.notices.filter((n) => n.id !== `parked-${id}`);
			poke(svc);
		},
		dropParked(workspace: string, id: string) {
			const svc = services.get(workspace), e = readQueue(slot, workspace, true).find((x) => x.id === id);
			if (!svc || !e) throw new Error("No such parked event");
			dropParked(slot, workspace, e);
			svc.notices = svc.notices.filter((n) => n.id !== `parked-${id}`);
		},
		status(workspace: string): ServiceStatus | undefined {
			const svc = find(workspace);
			if (!svc) return undefined;
			const run = svc.run, recent = svc.crashes.filter((x) => x > now() - t.loop).length;
			return {
				state: svc.state,
				...(svc.state === "standing" && svc.paneUnproven === "unreadable" ? { paneRetry: true as const } : {}),
				queued: waitingOf(svc, new Set(run?.offered.keys() ?? [])).length,
				...(run ? { run: { id: run.rec.id, kind: run.rec.kind, startedAt: run.rec.startedAt } } : {}),
				...(run && !run.ended && run.rec.conversation ? { conversation: conversationStatus(run) } : {}),
				...(run && !run.ended && run.rec.kind === "local" && !run.rec.conversation && run.rec.bossIn ? { bossIn: { id: run.rec.id, since: run.rec.bossIn } } : {}),
				...(localRunRows(workspace).length ? { localRuns: localRunRows(workspace) } : {}),
				allyRuns: [...svc.allies.values()].filter((a) => !a.ended).map((a) => ({ id: a.rec.id, device: a.rec.device ?? "?", label: a.rec.deviceLabel ?? a.rec.deviceShort ?? (a.rec.device ?? "?").slice(0, 6), startedAt: a.rec.startedAt })),
				...(svc.lastRun ? { lastRun: svc.lastRun } : {}),
				...(recent ? { crashes: recent } : {}),
				notices: svc.quarantine ? [...svc.notices, svc.quarantine] : svc.notices,
				parked: svc.queueBlocked ? [] : readQueue(slot, workspace, true).map((e) => ({ id: e.id, kind: e.kind, ...(e.from?.name ?? e.from?.id ? { from: e.from?.name ?? e.from?.id } : {}), first: phrase(e.text.split("\n").find((l) => l.trim()) ?? "", 120) })),
			};
		},
		/** The panes of the live ally runs, with the device each serves and its team: the units a controller dispatched (a question asked in one is that controller's). */
		allyPanes: (): { pane: string; device: string; team?: string }[] => [...services.values()].flatMap((svc) => [...svc.allies.values()].filter((a) => !a.ended && a.rec.pane && a.rec.device).map((a) => ({ pane: a.rec.pane, device: a.rec.device!, ...(a.rec.team ? { team: a.rec.team } : {}) }))),
		/** The waiting events of a workspace for the GUI's queue rows. */
		queue: (workspace: string) => { const s = find(workspace); return s ? waitingOf(s, new Set(s.run?.offered.keys() ?? [])) : []; },
		/**
		 * The session file the tower unit's comms show: the live conversation's, or the event run the boss is in (they spoke to it while it ran), else the boss session's (bossconv.ts), which an event run does not move, so the log stays one line of talk with the boss. With no boss
		 * session yet it is the live run's, else the last local run's, as before.
		 */
		file: (workspace: string): string | undefined => comms(workspace)?.file,
		/** Whether `id` is a boss event this run took: the head's relay is stamped only for a turn one of them started (towers.ts), and a starter the run names that is not one is nothing. */
		bossTaken(token: unknown, id: unknown): boolean {
			const a = of(token);
			return Boolean(a && !a.ended && a.rec.kind === "local" && typeof id === "string" && readQueue(slot, a.rec.workspace).some((e) => e.id === id && e.kind === "boss" && e.taken?.run === a.rec.id));
		},
		/** A head-only server notice this run has confirmed taking, not text a peer or the model supplied. */
		headNotice(token: unknown, id: unknown, prefix: string): string | undefined {
			const a = of(token);
			if (!a || a.ended || !headRun(a) || typeof id !== "string") return undefined;
			return readQueue(slot, a.rec.workspace).find((e) => e.kind === "notice" && !e.drop && e.id === id && e.taken?.run === a.rec.id && e.messageId?.startsWith(prefix))?.messageId;
		},
		/** The boss messages a local run took, oldest first: the ones a memory proposal may cite (towermemory.ts). A message offered and not confirmed is not one. */
		bossEvents(token: unknown): { id: string; text: string; at: string; press?: true }[] {
			const a = of(token);
			if (!a || a.ended || a.rec.kind !== "local") return [];
			return readQueue(slot, a.rec.workspace).filter((e) => e.kind === "boss" && e.taken?.run === a.rec.id).map((e) => ({ id: e.id, text: e.text, at: e.at, ...(e.press ? { press: true as const } : {}) }));
		},
		/** The intercom events a local run took, oldest first: the senders (by the broker's id) a wait for the boss may name as the session that raised it (towermemory.ts). */
		intercomEvents(token: unknown): { id: string; from: { id: string; name?: string } }[] {
			const a = of(token);
			if (!a || a.ended || a.rec.kind !== "local") return [];
			return readQueue(slot, a.rec.workspace).flatMap((e) => (e.kind === "intercom" && e.from && e.taken?.run === a.rec.id ? [{ id: e.id, from: e.from }] : []));
		},
		/**
		 * What local sessions said to the tower that an ally run took (allyroute.ts: the answers of the sessions the device's runs wrote to or opened), oldest first, each with the session the broker named and its own text.
		 * They stay in the inbox until the run ends well, so the server reads them there and not from what the run says. A message from the device itself is not one.
		 */
		allyAnswers(token: unknown): { id: string; from: { id: string; name: string }; text: string }[] {
			const a = of(token);
			if (!a || a.ended || a.rec.kind !== "ally") return [];
			const took = new Set(a.rec.events);
			return itemsOf(a, true).flatMap((i) => (i.local && took.has(i.id) ? [{ id: i.id, from: i.local, text: i.text }] : []));
		},
		/** The device's own messages an ally run took, oldest first, with the ask each carries and whether it expects a reply: `ally_escalate` (docs/specs/2026-11-21-box-mac-waits.md §3) keeps the text for `board_read`, the one ask it answers, and tells a notice from a wait (D12). */
		/** The messages an ally run took that carry the ask `ask` (its device's, or a local session's answer to it): a send with that `inReplyTo` settles them (runtools.ts `towerSendDevice`). */
		askedIn(token: unknown, ask: string): string[] {
			const a = of(token);
			if (!a || a.ended || a.rec.kind !== "ally") return [];
			const took = new Set(a.rec.events);
			return itemsOf(a, true).flatMap((i) => (took.has(i.id) && i.awaitsReply === ask ? [i.id] : []));
		},
		allyMessages(token: unknown): { id: string; text: string; ask?: string; expects?: boolean; fallbackReply?: true }[] {
			const a = of(token);
			if (!a || a.ended || a.rec.kind !== "ally") return [];
			const took = new Set(a.rec.events);
			return itemsOf(a, true).flatMap((i) => (!i.local && took.has(i.id) ? [{ id: i.id, text: i.text, ...(i.awaitsReply ? { ask: i.awaitsReply } : {}), ...(i.replyExpected ? { expects: true } : {}), ...(i.askedBy !== undefined ? { fallbackReply: true as const } : {}) }] : []));
		},
		/**
		 * The pi session file the run's pane reports, kept in the record. An ally run's file is kept only when it is named for the pi session the run reports (`<time>_<session id>.jsonl`, as pi names it), so a run cannot
		 * hand the GUI another session's file; the same-user residual (the run reports both) is in docs/how-it-works.md.
		 */
		setFile(token: unknown, file: unknown, session?: unknown) {
			const a = of(token);
			if (!a || typeof file !== "string" || file.length > 4096) return;
			if (a.rec.kind === "ally" && !(typeof session === "string" && /^[\w-]{1,128}$/.test(session) && basename(file).endsWith(`_${session}.jsonl`))) return;
			reportSession(a.rec, file, session);
			if ((a.rec.conversation || headRun(a)) && a.rec.kind === "local") {
				a.pendingFile = onDisk(file) || !mayAppear(file, c.o.sessions ?? sessionsRoot()) ? undefined : file;
				a.rec.deferred = a.pendingFile === undefined ? undefined : true;
				if (a.pendingFile === undefined) keepPointer(a, file);
			}
			writeRun(slot, a.rec);
		},
		/**
		 * A run token for a run the server did not start through pi: B6 issues an ally run's token this way once it has started its pane, and the tests use it to hold an ally token to its kind. It has no pane
		 * or PID, so the watcher leaves it alone (`release` ends it).
		 */
		mint(workspace: string, who: { kind: "local" | "ally"; device?: string; level?: string; team?: string }): string {
			const svc = services.get(workspace);
			if (!svc) throw new Error(`The sb server stands in for no tower of workspace ${workspace}`);
			const rec: RunRecord = { id: newId(), workspace, kind: who.kind, ...(who.device ? { device: who.device } : {}), ...(who.level ? { level: who.level } : {}), ...(who.team ? { team: who.team } : {}), pane: svc.ref.record().pane, agent: "minted", startedAt: iso(now()), events: [], acted: [] };
			const a: Active = { rec, svc, commands: [], lastPoll: now(), started: now(), digestKeys: [], offered: new Map(), token: randomBytes(24).toString("hex") };
			byToken.set(a.token!, a);
			return a.token!;
		},
		/** The server leaves: timers stop. With `quitRuns` (a stop, not a restart) every live run is told to quit and given a moment, then ended by its PID if it stays, and recorded `quit` (B5R / R-F003). */
		async stop({ quitRuns = false }: { quitRuns?: boolean } = {}) {
			if (c.n.retired) return;
			c.n.stopped = true;
			clearInterval(c.n.watcher);
			c.n.watcher = undefined;
			for (const svc of services.values()) (clearTimeout(svc.wake), clearTimeout(svc.allyWake), clearTimeout(svc.timer));
			if (!quitRuns) return retire();
			const live = [...byRun.values()].filter((a) => !a.ended && a.rec.pid !== undefined);
			for (const a of live) terminate(a, "quit");
			for (let waited = 0; waited < t.stopGrace && live.some((a) => !gone(a)); waited += 200) await c.o.sleep(200);
			for (const a of live) {
				if (!gone(a)) {
					// Windows: a pi that stays is not ended by force (it breaks the pane for the next pi). A run that has handed in its note is recorded done and its pi leaves by itself; any other is left unfinished, as a restart leaves it: its pi
					// reclaims it from the next server, or ends itself when the server stays away.
					if (a.headless) c.o.kids!.kill(a.rec.id);
					else if (win && a.closing === undefined) {
						log.line("run-left", { run: a.rec.id });
						a.rec.left = true;
						writeRun(slot, a.rec);
						continue;
					}
					else if (!win) await reap(a);
				}
				// A run cut off mid-turn may have handled what it took: the events come back flagged, as after a Herdr restart (B5R3-F002).
				// A run that already handed in its tower_done handled what it took: the events are removed.
				if (a.closing !== undefined) await finish(a, "done");
				else await finish(a, "quit", "the sb server stopped", true);
			}
			retire();
		},
		/**
		 * A server restart with headless runs (decision F-5): no run starts from now on; each live one gets up to `ms` to reach an idle moment, then its stdin closes, and one that has not gone after `stopGrace`
		 * more is killed. Events not taken stay queued and taken ones follow the crash flag rule; a boss conversation resumes the same session file at the boss's next word. A pane run is left as before (it reclaims).
		 */
		async drain(ms: number) {
			c.n.stopped = true;
			const live = [...byRun.values()].filter((a) => !a.ended && restartPlan(a.headless).server === "drain");
			for (const a of live) if (a.rec.conversation) c.o.kids!.ring(a.rec.workspace).add("· the sb server restarts; your next word resumes this session");
			for (let waited = 0; waited < ms && live.some((a) => !gone(a) && a.idleSince === undefined && a.closing === undefined); waited += 200) await c.o.sleep(200);
			// A run cut off mid-turn may have handled what it took: those events come back flagged (`left` keeps them), as after a stop.
			for (const a of live) (a.pending ??= a.closing !== undefined ? "done" : "quit", (a.why ??= "the sb server restarted"), (a.left = a.closing === undefined || undefined), c.o.kids!.close(a.rec.id));
			for (let waited = 0; waited < Math.max(t.stopGrace, 8000) && live.some((a) => !gone(a)); waited += 200) await c.o.sleep(200);
			for (const a of live) await finish(a, a.closing !== undefined ? "done" : "quit", "the sb server restarted", a.closing === undefined);
			return live.length;
		},
		/** The boss's `/stop` (or Esc on an empty line) at a viewer: the live local run of the workspace ends its turn. Only a headless run takes it; false when none is live. */
		abort(workspace: string): boolean {
			const a = services.get(workspace)?.run;
			if (!a || a.ended || !a.headless || !a.token) return false;
			log.line("run-abort", { workspace, run: a.rec.id });
			return c.o.kids!.abort(workspace, a.rec.id);
		},
		/** Whether a live run is a headless one (the server's child). */
		isHeadless: (runId: string) => Boolean(byRun.get(runId)?.headless && !byRun.get(runId)?.ended),
		/** Whether runs start headless now (`towerRuns.headless`). */
		headless: () => headlessOn(),
		/** The headless children: rings, dialogs, and their answers (runkids.ts). */
		kids: () => c.o.kids,
		/** The notes of a service, for the brief. */
		notes: (workspace: string) => readNotes(slot, workspace),
		running: () => c.n.slots,
		tick,
		/** What the GUI shows of a tower the server runs: the service's state, its waiting events as queued rows (kind, sender, first line), the session file of its comms, and the files of its live ally runs (by run id; the net turns each into a read-only unit and keeps the path off the page). */
		view(workspace: string): TowerView | undefined {
			/** `start` only while a start is under way (waking, or standing with a wake armed); a tower that will not wake says why its messages wait. */
			const waitOf = (ws: string, state: ServiceState): { as: "start" | "followUp"; why?: "off" | "refused" | "full" | "offline" | "unproven" } => {
				const svc = find(ws);
				if (state === "waking") return { as: "start" };
				if (state !== "standing" || !svc) return { as: "followUp" };
				if (!c.o.enabled()) return { as: "followUp", why: "off" };
				if (svc.refusedAt !== undefined && now() - svc.refusedAt < t.refuse) return { as: "followUp", why: "refused" };
				if (svc.wake) return { as: "start" };
				if (blocked.has(svc) || c.n.slots >= c.o.max()) return { as: "followUp", why: "full" };
				if (!svc.ref.live()) return { as: "followUp", why: "offline" };
				return { as: "followUp", why: "unproven" };
			};
			const status = api.status(workspace);
			if (!status) return undefined;
			const rows = api.queue(workspace).map((e) => ({ text: phrase(`${e.kind}${e.from?.name ?? e.from?.id ? ` · ${e.from?.name ?? e.from?.id}` : ""}: ${e.text.split("\n").find((l) => l.trim()) ?? ""}`, 240), ...waitOf(workspace, status.state) }));
			const records = listRuns(slot, workspace), source = comms(workspace, records), file = source?.file, allyFiles = Object.fromEntries([...(find(workspace)?.allies.values() ?? [])].filter((a) => !a.ended).flatMap((a) => (a.rec.file ? [[a.rec.id, a.rec.file]] : [])));
			// The event runs among the last local runs are read-only units of their own; the conversation's file is the tower unit's.
			const events = records.filter((r) => r.kind === "local" && !r.conversation && r.file).slice(-RUNS_SHOWN);
			const eventFiles = Object.fromEntries(events.map(r => [r.id, r.file!]));
			// Only server-issued sessions have a private reader. The net applies its ordinary pi root check to all other files.
			const eventReader = (ws: string, id?: string) => {
				const r = id === undefined ? source : events.find(row => row.id === id);
				if (!r || !("eventSession" in r)) return;
				return bindEvent(slot, { workspace, run: r.id, session: r.eventSession?.id ?? "" }, ws === workspace && r.workspace === workspace ? r.file : undefined);
			};
			const memory = find(workspace)?.ref.memory?.();
			// Headless runs: the tower has a terminal only while a viewer pane runs (the service record names it); the page says so in its place.
			const headless = headlessOn() ? { headless: true as const, ...(find(workspace)?.ref.record().pane ? { viewer: true as const } : {}) } : {};
			return { ...status, ...headless, ...(memory ? { memory } : {}), queue: rows, eventReader, ...(file ? { file } : {}), ...(Object.keys(allyFiles).length ? { allyFiles } : {}), ...(Object.keys(eventFiles).length ? { eventFiles } : {}) };
		},
	};
	Object.assign(c.hub, { ...runconv, ...runend, ...runstart, ...runcalls, api } satisfies RunHub);
	return api;
}
export type Runs = ReturnType<typeof createRuns>;
