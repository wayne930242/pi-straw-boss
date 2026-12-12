import { type Active } from "./runtypes.ts";
import { iso, phrase } from "./phrase.ts";
import { panes } from "../herdr.ts";
import { clearOrder } from "../order.ts";
import { runEndGate } from "./typegate.ts";
import { addNote, pruneRuns, type Outcome, settledOf, writeRun } from "./towerrunstore.ts";
import { addTold, parkEvent, type QueuedEvent, readQueue, removeEvent, updateEvent } from "./towerstore.ts";
import { RUN_CAP_MINUTES } from "./towerbrief.ts";
import { WATCH_KEY } from "./autowatch.ts";
import { checkLoadAgain, nextHold, retryText } from "./crashretry.ts";
import { infraCause, nextBackoff } from "./runinfra.ts";
import { underLoad } from "./load.ts";
import { type RunCore, LOOP_MAX } from "./runcore.ts";

export function createRunEnd(c: RunCore) {
	const { now, t, log, reap, error, alive, startOf, slot, byToken, byRun, bossWasIn, loadLimit, scopeOf, backoffOf, heldRuns, confirms, itemsOf, setBackoff, reportHealth, recoveryOf, noticeOf, win, isHeadSvc, withoutTaken, lowered, ledger, liveById, procOf, resolve, standingOf, load, services } = c;

	// --- the end of a run ---------------------------------------------------------------------------------------------------------------------------------------------

	/** Asks a run to leave (a command at its next poll), and falls back to Herdr's keys and then a signal if pi has not exited. */
	function terminate(a: Active, outcome?: Outcome) {
		if (a.ended) return;
		if (outcome && !a.pending) a.pending = outcome;
		a.terminating ??= now();
		if (!a.commands.some((c) => c.type === "quit")) a.commands.push({ type: "quit" });
	}
	const escalate = async (a: Active) => {
		const pane = a.rec.pane;
		// A headless run: its stdin closes (pi shuts down once it settles), then after `signal` its process group is killed. No keys, no pane.
		if (a.headless) {
			if (a.escalated === undefined) return void ((a.escalated = now()), c.o.kids!.close(a.rec.id));
			if (!a.signalled && now() - a.escalated >= t.signal) (a.signalled = true, c.o.kids!.kill(a.rec.id));
			return;
		}
		if (a.escalated === undefined) {
			a.escalated = now();
			log.line("run-quit-keys", { run: a.rec.id });
			// pi has not exited: Escape and /quit through Herdr, into a pane proven to be the run's: an ally's own terminal, a local run's tower seat. After a lost session the id may name a pane of the boss's own (RVSEAT6-F004); the signal below ends the run.
			const held = a.rec.kind === "ally" ? await c.hub.allyPaneHeld(a) : await a.svc.ref.proven().catch(() => false);
			if (!held) return void log.line("run-quit-keys-skipped", { run: a.rec.id, pane });
			for (const args of [["pane", "send-keys", pane, "esc"], ["pane", "send-text", pane, "/quit"], ["pane", "send-keys", pane, "enter"]]) await c.o.run(args).catch(() => {});
			return;
		}
		if (!a.signalled && now() - a.escalated >= t.signal) {
			a.signalled = true;
			// In the background: a process table read (a PowerShell on Windows) must not hold the watcher's tick, which every run's watch waits on.
			void reap(a).catch((cause: Error) => error("run-reap", `${a.rec.id}: ${cause.message}`));
		}
	};
	const gone = (a: Active) => {
		if (a.headless) return a.ended === true || c.o.kids!.gone(a.rec.id);
		const pid = a.rec.pid;
		if (pid === undefined) return false;
		if (!alive(pid)) return true;
		// A PID taken by another process after pi died shows by its start time; asking costs a `ps` call, so it is asked once and then every `lost`, not at every tick (B5R-F006).
		if (a.rec.started === undefined || (a.startChecked !== undefined && now() - a.startChecked < t.lost)) return false;
		a.startChecked = now();
		const current = startOf(pid);
		return current !== undefined && current !== a.rec.started;
	};

	/**
	 * Whether a pi that is gone died with Herdr, so the takeover ends its run (`herdr-restart`) and no crash is counted. A pi lives in a pane of Herdr, and a Herdr that stops (or is killed) takes its panes' processes with it: the watch's
	 * socket closing says so (`herdrLost`), and a takeover under way ends every live run when its look is done. A pi seen gone with neither word is a crash, but only when the next tick sees it gone too: Herdr's socket may close a moment
	 * after its panes' processes do (a clean stop), and a verdict at the first sight would be taken before it says so. A Herdr that was lost and does not come back has `lost` to do so; then the pi's death is a crash as before (A3).
	 */
	const diedWithHerdr = (a: Active) => {
		if (a.headless) return false; // the server's child is no process of Herdr's
		if (c.n.pendingTakeovers > 0 || (c.n.herdrLostAt !== undefined && now() - c.n.herdrLostAt < t.lost)) return true;
		if (a.goneSeen) return false;
		return (a.goneSeen = true);
	};

	/** Ends a run in the records: its events, its note, the crash rules, and the service goes back to standing (the next wake comes 1 s later). */
	async function finish(a: Active, outcome: Outcome, detail?: string, keepTaken = false) {
		if (a.ended) return;
		c.hub.settlePointer(a);
		a.ended = true;
		const svc = a.svc, ws = svc.ref.workspace;
		a.rec.outcome = outcome;
		a.rec.endedAt = iso(now());
		if (detail) a.rec.detail = phrase(detail, 200);
		if (outcome === "crashed" || outcome === "timeout" || outcome === "quit") c.o.signal?.({ kind: "ended", run: a.rec.id, workspace: ws, label: svc.ref.record().label, ally: a.rec.kind === "ally", outcome, ...(detail ? { detail: phrase(detail, 200) } : {}), ...(a.rec.kind === "ally" && a.rec.device ? { device: a.rec.device, ...(a.rec.team ? { team: a.rec.team } : {}) } : {}) });
		try { writeRun(slot, a.rec); pruneRuns(slot, ws); } catch (cause) { error("run-record", (cause as Error).message); }
		if (a.token) byToken.delete(a.token);
		byRun.delete(a.rec.id);
		// A failure outside the run's work (runinfra.ts) returns its events as a Herdr restart does, flagged and not counted, and the service backs off instead of counting a crash. A start in a pane that
		// never claimed keeps the pane's own rules (a program of the boss's there holds the service: typegate.ts). A run the server ended for idleness is asked too (its model may have failed and left it
		// idle), unless the boss was in it: a quit of theirs, or the end after they left, is never such a failure.
		const idleEnd = outcome === "quit" && a.idleEnded === true && !bossWasIn(a);
		const cause = ((outcome === "crashed" || outcome === "timeout") && (a.headless || a.rec.claimed)) || idleEnd ? infraCause({ unclaimed: Boolean(a.headless && !a.rec.claimed), ...(a.reached === undefined ? {} : { reached: a.reached }), modelFailed: a.modelFailed === true || (a.headless === true && c.o.kids!.modelFailed(a.rec.id)), ...(a.lostAtLoad === undefined ? {} : { lostAtLoad: a.lostAtLoad }), loadLimit: loadLimit() }) : undefined;
		const scope = scopeOf(a), backoff = cause && nextBackoff(now(), cause, t.backoff, backoffOf(svc, scope));
		if (backoff) keepTaken = true;
		// A call under way keeps the run findable by its id from here, before the first wait (an ally run's pane close): what it settles then is kept (`acted`), not lost between the token and `hold` (MIDRUN-F009).
		if (a.calls) heldRuns.set(a.rec.id, a);
		if (a.headless) (c.o.kids!.kill(a.rec.id), c.o.kids!.forget(a.rec.id));
		for (const [dialogId, run] of confirms) if (run === a.rec.id) confirms.delete(dialogId);
		c.n.slots = Math.max(0, c.n.slots - 1);
		if (svc.run === a) svc.run = undefined;
		const ally = a.rec.kind === "ally";
		if (ally && a.rec.device && (outcome === "done" || outcome === "crashed" || outcome === "timeout" || outcome === "quit")) try { c.o.allyEnded?.({ run: a.rec.id, workspace: ws, device: a.rec.device, ...(a.rec.team ? { team: a.rec.team } : {}), outcome, asks: itemsOf(a, true).flatMap((i) => (!i.local && i.awaitsReply ? [i.awaitsReply] : [])) }); } catch (cause) { error("run-receipt", (cause as Error).message); }
		// A failure outside the run's work past the free ones in a row is a crash, an idle end too: a quit would clear the count and start it over (re-review F001).
		const failed = outcome === "crashed" || outcome === "timeout" || (cause !== undefined && !backoff);
		// What the run took goes back, or not, once no call of it is under way: a call that answers after the end may still settle an event, which then goes to no other run (MIDRUN-F002). Until then a local run's events stay
		// marked as taken by it and an ally run's messages are held from its device's next run, so no run is offered them; `callGrace` later they are parked (`graceOut`). The device keeps its run until its messages are
		// handed back or held: a run begun meanwhile would take them again (A6).
		const settle = () => (ally ? allyEnd(a, outcome, failed, keepTaken) : localEnd(a, outcome, failed, keepTaken));
		const hold = () => {
			(a.heldAt = now()), (a.settle = settle), heldRuns.set(a.rec.id, a), ensureWatcher(); // the watch parks what waits too long (`graceOut`)
			log.line("run-held", { workspace: ws, run: a.rec.id, calls: a.calls ?? 0 });
		};
		if (ally) await closeAllyPane(a, outcome).then(() => (a.calls ? hold() : settle())).finally(() => void (a.rec.device && svc.allies.get(a.rec.device) === a && svc.allies.delete(a.rec.device)));
		else if (a.calls) hold();
		else await settle();
		if (failed) {
			try { addNote(slot, ws, { kind: a.rec.kind, ...(a.rec.device ? { device: a.rec.device } : {}), run: a.rec.id, at: iso(now()), note: `(${outcome === "timeout" ? "timed out" : "crashed"}: ${detail ?? (outcome === "quit" ? "ended idle after a failed model call" : outcome)})` }); } catch (cause) { error("run-note", (cause as Error).message); }
		}
		if (!failed && !backoff && backoffOf(svc, scope)) setBackoff(svc, scope);
		if (!ally) {
			if (outcome === "done") reportHealth(svc, a.rec.id, "recovered");
			if (outcome === "done" && svc.recovery) { recoveryOf(svc); svc.crashes = []; }
			svc.lastRun = { endedAt: a.rec.endedAt, outcome };
			svc.state = svc.state === "held" ? "held" : "standing";
			if (!a.headless) svc.ref.freed(runEndGate(Boolean(a.unstarted)));
		}
		log.line("run-end", { workspace: ws, run: a.rec.id, kind: a.rec.kind, outcome, ...(detail ? { detail: phrase(detail, 120) } : {}) });
		if (backoff) {
			setBackoff(svc, scope, backoff);
			log.line("run-backoff", { workspace: ws, run: a.rec.id, cause, n: backoff.n, retryAt: backoff.until });
		} else if (failed && ally) {
			const device = a.rec.device ?? "?", cutoff = now() - t.loop, list = [...(svc.allyCrashes.get(device) ?? []).filter((x) => x > cutoff), now()];
			svc.allyCrashes.set(device, list);
			if (list.length >= LOOP_MAX) {
				noticeOf(svc, { id: `ally-loop-${device}`, level: "error", kind: "loop", text: `${LOOP_MAX} ally runs for one device crashed or timed out in ${Math.round(t.loop / 60_000)} minutes, so that device's messages wait. They wake again when the window has passed.` });
				log.line("run-loop", { workspace: ws, device, kind: "ally" });
			}
		} else if (failed) {
			const cutoff = now() - t.loop;
			svc.crashes = [...svc.crashes.filter((x) => x > cutoff), now()];
			if (svc.crashes.length >= LOOP_MAX || svc.recovery) {
				svc.state = "held";
				recoveryOf(svc, a.paneBlocked ? undefined : nextHold(now(), svc.recovery));
				reportHealth(svc, a.rec.id, "held");
				const retryAt = svc.recovery?.due;
				if (retryAt !== undefined) ensureWatcher();
				noticeOf(svc, { id: "loop", level: "error", kind: "loop", text: retryAt !== undefined ? retryText(retryAt) : "The tower is held after repeated start failures; check the standing pane.", ...(retryAt !== undefined ? { retryAt } : {}) });
				const notice = svc.notices.at(-1)!; // update only this notice if a Retry races the pane read
				log.line("run-loop", { workspace: ws, ...(retryAt !== undefined ? { retryAt } : {}) });
				if (!a.headless) notice.detail = await c.o.run(["pane", "read", a.rec.pane, "--lines", "20"]).then(x => x.trim().split("\n").slice(-20).join("\n") || undefined, () => undefined);
			}
		}
		// Windows: a pane whose pi was ended by force is not used again. The service is told before it can wake a run (the pane renews at once, and the wake finds the identity not live until the new pane has registered).
		if (a.forced && win && !ally) void svc.ref.renewPane?.(a.rec.id).catch((cause: Error) => error("run-renew", cause.message));
		c.hub.release();
		c.hub.poke(svc);
	}
	/**
	 * The end of a local run's events. An intercom event it took goes back for the next run unless the run settled it (the lost slip of 2026-11-29, docs/how-it-works.md, Limits): a call of it said it settled it (`acted`) or its
	 * accepted tower_done covers it (`covered`), whatever the end; or the boss was in the run and so was told it there (a car slip or a waits-on call excepted: only what names it settles one). Any other event goes back only after
	 * a failed run, as before, unless the note covers it. With `grace`, a call of the ended run is still under way after `callGrace`: what would go back is parked, with a notice, and a late answer drops what it settled (`acted`).
	 */
	async function localEnd(a: Active, outcome: Outcome, failed: boolean, keepTaken: boolean, grace = false) {
		const svc = a.svc, ws = svc.ref.workspace, mine = readQueue(slot, ws), taken = mine.filter((e) => e.taken?.run === a.rec.id), settled = settledOf(a.rec), covered = new Set(a.rec.covered ?? []);
		// What the run settled never goes back, whatever its kind and its end (a call that made its todo would make it twice: review F004); the rest keeps its id, its place and its counts.
		const back = (e: QueuedEvent) => !settled.has(e.id) && !covered.has(e.id) && (e.kind === "intercom" ? failed || outcome === "herdr-restart" || keepTaken || !bossWasIn(a) || c.o.namedOnly?.(e) === true : failed || outcome === "herdr-restart" || keepTaken);
		const minutes = Math.round(t.callGrace / 60_000);
		for (const e of taken) {
			try {
				// The head's ledger (the watch's keys alone, RV5-F001): a notice a head run took to a good end is told; one it was quit, crashed or stopped with is not (AW-D20).
				if (outcome === "done" && !keepTaken && e.kind === "notice" && e.messageId && e.messageId.startsWith(WATCH_KEY) && isHeadSvc(svc)) addTold(slot, e.messageId);
				// A stale event goes with the run that held it, whatever its end (AW-D21).
				const flag = failed ? "crash" : "returned";
				if (e.drop || !back(e)) removeEvent(slot, ws, e);
				else if (grace) (parkEvent(slot, ws, { ...withoutTaken(e), crashes: (e.crashes ?? 0) + 1, flag }), noticeOf(svc, { id: `parked-${e.id}`, level: "warning", kind: "late", text: `An event was parked: a tool call of the run that took it had not finished after ${minutes} minute${minutes === 1 ? "" : "s"}: ${e.kind} ${e.from?.name ?? e.from?.id ?? ""}`.trim() }));
				else if (outcome === "herdr-restart" || keepTaken) updateEvent(slot, ws, { ...withoutTaken(e), flag: "crash" });
				else if ((e.crashes ?? 0) + 1 >= 2) (parkEvent(slot, ws, { ...withoutTaken(e), crashes: (e.crashes ?? 0) + 1, flag }), noticeOf(svc, { id: `parked-${e.id}`, level: "warning", kind: "late", text: `An event was parked after two runs ${failed ? "crashed with it" : "ended without acting on it"}: ${e.kind} ${e.from?.name ?? e.from?.id ?? ""}`.trim() }));
				else updateEvent(slot, ws, { ...withoutTaken(e), crashes: (e.crashes ?? 0) + 1, flag });
			} catch (cause) { error("run-events", (cause as Error).message); }
		}
		// A stale event offered to this run and never taken goes with it too.
		for (const e of mine.filter((x) => x.drop && !x.taken && a.offered.has(x.id))) {
			try { removeEvent(slot, ws, e); } catch (cause) { error("run-events", (cause as Error).message); }
		}
	}
	/** The pane of an ally run is closed once pi has exited: a pane that pi leaves returns to its shell and would stay (a started pi that is still there goes with it). */
	async function closeAllyPane(a: Active, outcome: Outcome) {
		const svc = a.svc;
		// After a new Herdr came back the id may name a pane of the boss's own: the pane is closed and unmarked only when it is listed in the terminal the ally run's pane ran in (typegate.ts `proofGate`).
		const ours = a.rec.pane ? await c.hub.allyOurs(svc, a, outcome === "herdr-restart") : false;
		if (!ours) return;
		await clearOrder(c.o.run, [a.rec.pane]);
		await c.o.run(["pane", "close", a.rec.pane]).catch(() => {});
		// The panes of the device's siblings move up in the order, and the branch of the last one is drawn.
		await c.hub.markAllies(svc);
	}
	/**
	 * The end of an ally run's messages, written to the delivery ledger (allyledger.ts). One the run settled (a call said so, or its accepted tower_done covers it) leaves the inbox whatever the end, and so do the messages of a sender whose
	 * run was ended for leaving the team or losing `dispatch`. One the run ended without settling (a quit) is returned for the next run, as after a crash, only while its sender stands in the team at the level it was handed over
	 * under (the trust gate, which the next delivery applies again); one whose sender left or fell below that level goes, as every quit's did before. Two ends that returned it drop it, a restart included. With `grace`, a call
	 * was still under way after `callGrace`: every message goes.
	 */
	async function allyEnd(a: Active, outcome: Outcome, failed: boolean, keepTaken: boolean, grace = false) {
		const svc = a.svc, ws = svc.ref.workspace, settled = settledOf(a.rec), minutes = Math.round(t.callGrace / 60_000);
		for (const id of a.rec.events) {
			try {
				if (settled.has(id) || a.revoked || (!failed && outcome !== "herdr-restart" && !keepTaken && lowered(a, id))) await c.hub.handBack(svc, id, !settled.has(id));
				else if (grace) {
					await c.hub.handBack(svc, id, true);
					noticeOf(svc, { id: `parked-${id}`, level: "warning", kind: "late", text: `A message from ${a.rec.device ?? "a device"} was dropped: a tool call of the ally run that took it had not finished after ${minutes} minute${minutes === 1 ? "" : "s"}` });
				} else if (outcome === "herdr-restart" || keepTaken) ledger.returned(ws, id, false);
				else if (ledger.returned(ws, id, true) >= 2) {
					await c.hub.handBack(svc, id, true);
					noticeOf(svc, { id: `parked-${id}`, level: "warning", kind: "late", text: `A message from ${a.rec.device ?? "a device"} was dropped after two ally runs ${failed ? "crashed with it" : "ended without acting on it"}` });
				}
			} catch (cause) { error("run-events", (cause as Error).message); }
		}
	}
	/** A call of a run that ended is still under way after `callGrace`: what it may settle is parked (a local run's) or dropped (an ally run's), and a late answer still keeps what it settled on the run's record. */
	const graceOut = (a: Active) => {
		a.graced = true;
		a.settle = undefined;
		log.line("run-held-parked", { workspace: a.rec.workspace, run: a.rec.id, calls: a.calls ?? 0 });
		const outcome = a.rec.outcome ?? "quit", failed = outcome === "crashed" || outcome === "timeout";
		void (a.rec.kind === "ally" ? allyEnd(a, outcome, failed, false, true) : localEnd(a, outcome, failed, false, true)).catch((cause: Error) => error("run-events", cause.message)).finally(() => c.hub.poke(a.svc));
	};
	/** A tool call of a run begins (towerruntool.ts `runToolFor`): the run is the call's until it answers. */
	const callStarted = (run: string): Active | undefined => {
		const a = liveById(run);
		if (!a || a.ended) return undefined;
		a.calls = (a.calls ?? 0) + 1;
		a.reached = (a.reached ?? 0) + 1;
		return a;
	};
	/** A tool call answered (it has kept what it settled, `acted`): a run that ended while it was under way ends its events now, when it was the last. */
	const callEnded = (a: Active | undefined) => {
		if (!a) return;
		a.calls = Math.max(0, (a.calls ?? 1) - 1);
		if (a.calls || !heldRuns.has(a.rec.id)) return;
		heldRuns.delete(a.rec.id);
		const settle = a.settle;
		a.settle = undefined;
		if (settle) void settle().catch((cause: Error) => error("run-events", cause.message)).finally(() => c.hub.poke(a.svc));
	};

	// --- watching ---------------------------------------------------------------------------------------------------------------------------------------------------

	const ensureWatcher = () => {
		if (c.n.watcher || c.n.stopped) return;
		c.n.watcher = setInterval(() => void tick().catch((cause: Error) => error("run-watch", cause.message)), t.watch);
		c.n.watcher.unref();
	};
	/**
	 * The computer slept, or the server stood still as long, for `ms` of the run's life: the time goes back to the run. Its age (the cap), its idle and the boss's silence, its wrap-up grace, and the waits after a quit all count
	 * awake time only, so a lid closed over a live run neither times it out nor charges its events a crash (a wakeAfter timer that fired in a dark wake was parked after two such runs). No Node clock does this: on macOS
	 * `process.hrtime` and `performance.now` run on through a sleep (measured 2026-11-27: both equal the wall time since boot), so the gap between ticks is the measure.
	 */
	const giveBack = (a: Active, ms: number) => {
		a.slept = (a.slept ?? 0) + ms;
		for (const k of ["idleSince", "closing", "terminating", "escalated", "recovering", "boss", "bossSince", "graceUntil"] as const) if (a[k] !== undefined) a[k] = a[k]! + ms;
	};
	let ticking = false, lastTick: number | undefined;
	const tick = async () => {
		if (ticking) return;
		ticking = true;
		try {
			// The computer slept (or the server stood still as long): a gap between the end of one tick and the start of the next of more than `lost` is time in which no run could poll, so no run was silent for it. Each run gets its
			// silence counted from now, and the poll that follows is what shows it alive; a run that is really gone is still found, one `lost` later. The gap is measured from the end of the last tick: a tick that was slow
			// (Herdr hanging, calls of 5 s one after another) is no sleep, and slow ticks in a row must not keep a hung pi from ever being lost (RV8-F002).
			const at = now();
			if (lastTick !== undefined && at - lastTick > Math.max(t.lost, 10 * t.watch)) {
				for (const a of byRun.values()) {
					if (a.ended) continue;
					if (a.lastPoll < at) a.lastPoll = at;
					// Of the gap, a run begun in it lived only its own part; one watch interval of it was awake.
					const ms = at - Math.max(lastTick, a.started) - t.watch;
					if (ms > 0) giveBack(a, ms);
				}
				log.line("run-slept", { ms: at - lastTick, runs: byRun.size });
			}
			for (const a of [...heldRuns.values()]) if (!a.graced && a.heldAt !== undefined && now() - a.heldAt >= t.callGrace) graceOut(a);
			for (const a of [...byRun.values()]) {
				if (a.ended) continue;
				const age = now() - a.started - (a.slept ?? 0);
				const exited = gone(a) || (a.rec.pid === undefined && a.token !== undefined && (await panes(c.o.run, a.rec.workspace).catch(() => undefined))?.every((p) => p.pane_id !== a.rec.pane) === true);
				if (!exited) a.goneSeen = false; // a sighting counts only with the next tick's (RVAE-F002)
				if (exited) {
					// In records from before 0.164, a hand run whose pi left before it ever polled was an orphan claim (the pi quit while the pane-role answer was late, and nothing released it): the boss left, nothing crashed.
					const orphan = a.rec.hand === true && !a.polled && a.pending === undefined && a.closing === undefined;
					const outcome = a.pending ?? (a.closing !== undefined ? "done" : orphan ? "quit" : "crashed");
					if (outcome === "crashed" && diedWithHerdr(a)) continue;
					const crash = a.headless && !a.rec.claimed ? `exited before claiming: ${c.o.kids?.claimFailure(a.rec.workspace, a.rec.id) ?? a.why ?? "pi exited without reporting a reason"}` : "pi exited without tower_done";
					await finish(a, outcome, outcome === "crashed" ? crash : orphan ? "the pi left before its first poll" : a.why, a.left === true);
					continue;
				}
				if (a.recovering !== undefined) {
					if (a.rec.pid === undefined) {
						// The server went away while pi was starting, before the record had its PID: the process is looked for by the run id, and a run that shows no process within `lost` is over (B5R-F003).
						const found = await procOf(a.rec.pane, a.rec.id);
						if (found !== undefined) {
							// The table reads (3 at most, a PowerShell each on Windows) run beside the tick, one at a time per run.
							a.resolving ??= resolve(found, a.rec.id).then((got) => { if (!a.ended) (Object.assign(a.rec, got), writeRun(slot, a.rec)); }).catch((cause: Error) => error("run-resolve", `${a.rec.id}: ${cause.message}`)).finally(() => { a.resolving = undefined; });
						} else if (now() - a.recovering > t.lost) await finish(a, "crashed", "pi was not running after the server restarted");
						continue;
					}
					if (now() - a.recovering > t.lost) (terminate(a, "crashed"), void escalate(a));
					continue;
				}
				if (a.terminating !== undefined) {
					if (now() - a.terminating >= t.quitGrace) await escalate(a);
					continue;
				}
				if (a.closing !== undefined) {
					if (now() - a.closing >= t.quitGrace) await escalate(a);
					continue;
				}
				if (!a.token) continue;
				if (a.rec.kind === "ally" && !standingOf(a)) {
					log.line("ally-ended", { workspace: a.rec.workspace, run: a.rec.id, why: "the sender left the roster" });
					(a.why = "the sender left the team"), (a.revoked = true);
					terminate(a, "quit");
					continue;
				}
				// A run claimed at `dispatch` whose device has fallen below it is ended (docs/specs/2026-11-05-link-shared-box.md): its hooks already hold it to the lower level, and the controller who dispatched it is no longer one.
				// It takes a second tick to see it, and never while the holder cannot tell who is in the team, so a bad read of the policy or the roster ends nothing.
				const low = a.rec.kind === "ally" && a.rec.level === "dispatch" && c.o.ally?.known?.(a.rec.team ?? "") !== false && standingOf(a)?.level !== "dispatch";
				if (low && a.lowSeen) {
					log.line("ally-ended", { workspace: a.rec.workspace, run: a.rec.id, why: "the sender lost dispatch" });
					(a.why = "the sender lost dispatch"), (a.revoked = true);
					terminate(a, "quit");
					continue;
				}
				a.lowSeen = low;
				// A poll that comes late under load is waited for longer (load.ts): the run may only be waiting on a server that answers late.
				const perCore = load();
				if (now() - a.lastPoll > underLoad(t.lost, perCore)) {
					a.lostAtLoad = perCore;
					log.line("run-lost", { run: a.rec.id, load: Math.round(perCore * 100) / 100 });
					terminate(a, "crashed");
					// A headless pi that stopped polling hangs: it is killed now (its group, or taskkill /T /F on Windows), and its exit ends the run.
					if (a.headless) (a.escalated = a.terminating, (a.signalled = true), c.o.kids!.kill(a.rec.id));
					continue;
				}
				// The boss is in the run (docs/how-it-works.md, The boss in a run): the cap and the idle wrap-up wait for them. Their silence for `bossAway` while the run is idle, or `bossMax` in all, ends it.
				if (a.boss !== undefined && (now() - (a.bossSince ?? a.boss) >= t.bossMax || (a.idleSince !== undefined && now() - Math.max(a.boss, a.idleSince) >= t.bossAway))) {
					const away = now() - (a.bossSince ?? a.boss) < t.bossMax;
					a.boss = undefined;
					// A conversation that reaches its hard cap is wrapped up like one the boss left: a timeout would count against the loop rule, and the boss did nothing wrong.
					if (!away && a.rec.conversation) a.capped = true;
					if (away || a.rec.conversation) {
						// The boss left without quitting: the run gets the normal wrap-up (an idle steer, then the end with a note), and the cap does not cut it short meanwhile.
						a.idleSince = now();
						a.steeredIdle = false;
						a.graceUntil = now() + t.idleSteer + t.idleEnd + t.quitGrace;
						log.line(away ? "run-boss-away" : "run-boss-cap", { workspace: a.rec.workspace, run: a.rec.id });
					}
				}
				const bossHere = a.boss !== undefined, grace = a.graceUntil !== undefined && now() < a.graceUntil;
				if (age >= t.quitAt && !bossHere && !grace) {
					a.pending = "timeout";
					terminate(a, "timeout");
				} else if (age >= t.steerAt && !a.steeredLong && !bossHere && !grace) {
					a.steeredLong = true;
					a.commands.push({ type: "steer", text: `You have run for ${Math.round(age / 60_000)} minutes and the cap is ${RUN_CAP_MINUTES}. Wrap up now and call tower_done with your handoff note.` });
				}
				if (a.idleSince !== undefined && !bossHere) {
					const idle = now() - a.idleSince;
					if (idle >= t.idleSteer + t.idleEnd) {
						try { addNote(slot, a.rec.workspace, { kind: a.rec.kind, ...(a.rec.device ? { device: a.rec.device } : {}), run: a.rec.id, at: iso(now()), note: a.rec.conversation ? (a.capped ? "(ended at the 4 h cap)" : "(ended idle)") : "(ended without a note)" }); } catch (cause) { error("run-note", (cause as Error).message); }
						a.idleEnded = true;
						terminate(a, "quit");
					} else if (idle >= t.idleSteer && !a.steeredIdle) {
						a.steeredIdle = true;
						a.commands.push({ type: "steer", text: a.rec.conversation ? "The boss has left: call tower_done with your handoff note." : "You are idle with nothing pending. Call tower_done with your handoff note." });
					}
				}
			}
			let held = false;
			for (const svc of services.values()) {
				const recovery = svc.recovery;
				if (c.n.stopped || svc.run || svc.state !== "held" || recovery?.due === undefined) continue;
				held = true;
				if (now() < recovery.due) continue;
				if (c.o.enabled() && load() <= loadLimit()) c.hub.api.retry(svc.ref.workspace, { by: "auto" });
				else {
					const due = checkLoadAgain(now());
					recoveryOf(svc, { delay: recovery.delay, due });
					const notice = svc.notices.find(n => n.id === "loop");
					if (notice) Object.assign(notice, { retryAt: due, text: retryText(due) }); // same incident; keep its timestamp and diagnostics
				}
			}
			if (!byRun.size && !held && !heldRuns.size) (clearInterval(c.n.watcher), (c.n.watcher = undefined));
		} finally {
			// A watcher that stops forgets its last tick: the next one starts with a run that was not live in the time between.
			lastTick = c.n.watcher ? now() : undefined;
			ticking = false;
		}
	};
	return { ensureWatcher, finish, terminate, tick, callStarted, callEnded, gone };
}
