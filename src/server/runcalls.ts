import { type Active, type ClaimRequest, type Peer, type ClaimReply } from "./runtypes.ts";
import { iso, phrase } from "./phrase.ts";
import { randomBytes } from "node:crypto";
import { noteEvent } from "./headasks.ts";
import { addNote, listRuns, writeRun } from "./towerrunstore.ts";
import { dropParked, readQueue, updateEvent } from "./towerstore.ts";
import { DIALOG_MS } from "./runkids.ts";
import { BOOK_KEY } from "./logbook.ts";
import { type RunCore } from "./runcore.ts";
import { modelErrorOf, providerId } from "./modelerror.ts";

export function createRunCalls(c: RunCore) {
	const { itemsOf, threadOf, waitingOf, now, slot, byToken, releaseRecovery, log, headRun, byRun, services, restored, error, of, unknown, allyEvents, ledger, standingOf, liveById, heldRuns, t } = c;

	// --- claims -----------------------------------------------------------------------------------------------------------------------------------------------------

	const ownsRun = (a: Active) => !a.ended && byRun.get(a.rec.id) === a && services.get(a.rec.workspace) === a.svc &&
		(a.rec.kind === "ally" ? a.svc.allies.get(a.rec.device ?? "") : a.svc.run) === a;

	/** `--sb-run`: the pi the server started claims its run. */
	async function claim(req: ClaimRequest): Promise<ClaimReply> {
		const runId = phrase(req.runId, 64), pane = phrase(req.pane, 64), pid = req.pid, started = typeof req.started === "string" ? req.started : undefined;
		const a = byRun.get(runId), gone = "this run is not one the server has live (it ended, or it never started)";
		const refuse = (error: string): ClaimReply => { log.line("claim-refused", { run: a?.rec.id ?? "unknown", reason: error }); return { ok: false, error }; };
		if (!runId || typeof pid !== "number" || !Number.isInteger(pid) || (!a?.headless && !pane)) return refuse("a claim needs the run id, the pane, and the PID");
		if (!a) return c.n.pendingTakeovers > 0 ? heldReply() : refuse(gone);
		const { svc } = a, ref = svc.ref, ally = a.rec.kind === "ally", split = req.liveBrief === true;
		// The brief waits on Herdr and the broker. Check the same run and its slot before the read and again before committing anything, including the claimant's split preference.
		const blocked = (): string | undefined => {
			if (!ownsRun(a) || a.terminating !== undefined) return gone;
			if (a.headless) {
				// A headless child survives a Herdr takeover; its PID and nonce, not a pane, identify it.
				if (!c.o.kids!.claimed(runId, pid, req.nonce)) return "the PID or the nonce are not the ones the server started this run with";
				if (c.o.kids!.gone(runId)) return gone;
			} else {
				if (c.n.pendingTakeovers > 0) return "wait";
				if (a.rec.pid === undefined) return a.rec.claimed ? "this run cannot be matched" : "wait";
				if (a.rec.pane !== pane || a.rec.pid !== pid || (a.rec.started !== undefined && started !== undefined && started !== a.rec.started)) return "the pane, PID, or start time are not the ones the server recorded for this run";
			}
			if (a.token) return "this run was claimed already";
			// A restarting server or a tower whose identity is not registered yet: ask again (B5R-F002).
			if (c.n.stopped || svc.ref !== ref || !ref.live()) return "wait";
			if (a.recovering && (a.closing !== undefined || c.lease.expired(a))) return gone;
		};
		// A claimant can echo the saved start even when the PID was recycled. Check the process itself across the brief.
		const replaced = () => {
			if (!a.recovering) return false;
			if (!c.alive(pid)) return true;
			const current = a.rec.started === undefined ? undefined : c.startOf(pid);
			return current !== undefined && current !== a.rec.started;
		};
		const reply = (reason: string) => reason === "wait" ? heldReply() : refuse(reason);
		const before = blocked();
		if (before) return reply(before);
		if (replaced()) return refuse(gone);
		// The ally brief calls back after its last wait. Even reading the inbox can settle a returned message whose sender lost trust.
		const built: { text: string; live?: string; digestKeys: string[]; expired?: string[] } = ally
			? { ...(await ref.allyBrief({ run: a.rec, items: () => blocked() ? [] : itemsOf(a, true), thread: () => blocked() ? [] : threadOf(a), woken: a.started })), digestKeys: [] }
			: await ref.brief({ events: waitingOf(svc), woken: a.started, run: a.rec, split });
		if (replaced()) return refuse(gone);
		const after = blocked();
		if (after) return reply(after);
		// Publish a token only after the claim is durable. A failed rename leaves the prior deadline and a retryable claim.
		const at = now(), lease = a.headless ? undefined : { ...c.lease.stamp(a), at };
		writeRun(slot, { ...a.rec, claimed: true, left: undefined, lease });
		a.rec.claimed = true;
		a.rec.lease = lease;
		a.split = split;
		a.digestKeys = built.digestKeys;
		a.expired = built.expired?.length ? built.expired : undefined;
		a.briefV = ally ? undefined : svc.ref.briefVersion?.(a.split);
		a.token = randomBytes(24).toString("hex");
		a.lastPoll = at;
		a.recovering = undefined;
		// A pi a stop left that reclaims its run is a live run again.
		if (a.left) {
			a.left = undefined;
			a.pending = undefined;
			delete a.rec.left;
		}
		byToken.set(a.token, a);
		// A run that claims ends the notices of a start that failed before: they would offer Retry over a pane that works.
		if (!ally) {
			svc.state = "running";
			svc.paneUnproven = undefined;
			releaseRecovery(svc);
			svc.notices = svc.notices.filter(n => n.id !== "start" && n.id !== "loop");
		}
		if (!ally && (a.rec.conversation || c.hub.bossWake(svc))) {
			a.boss = now();
			a.bossSince ??= a.boss;
		}
		if (!ally) svc.bossAt = undefined;
		log.line("run-claim", { workspace: a.rec.workspace, run: a.rec.id });
		const r = svc.ref.record();
		const peer: Peer | undefined = ally && a.rec.device && a.rec.team ? { device: a.rec.device, label: a.rec.deviceLabel ?? a.rec.device.slice(0, 6), short: a.rec.deviceShort ?? a.rec.device.slice(0, 6), team: a.rec.team, teamName: a.rec.teamName ?? a.rec.team.slice(0, 6) } : undefined;
		return { ok: true, token: a.token, kind: headRun(a) ? "head" : a.rec.kind, ...(a.rec.level ? { level: a.rec.level } : {}), ...(peer ? { peer } : {}), run: a.rec.id, workspace: a.rec.workspace, identity: r.id, label: r.label, brief: built.text, ...(built.live !== undefined ? { live: built.live } : {}), ...(a.headless ? { headless: true as const } : {}) };
	}
	const heldReply = (): ClaimReply => ({ ok: true, wait: true });

	/**
	 * pi's project-trust question in a headless run, before its claim (trust/runtrust.ts): RPC mode has no prompt of its own, so the run's extension asks here with the PID and nonce its claim will carry, and the
	 * server shows it as the run's dialog, which only the boss answers (a viewer's typed key, this computer's page). True on his yes; the claim window does not count while it waits (`launchKid`).
	 */
	async function trust(req: Record<string, unknown>): Promise<{ ok: boolean; error?: string; trusted?: boolean; claimUntil?: number }> {
		const runId = phrase(req.runId, 64), a = byRun.get(runId), cwd = typeof req.cwd === "string" ? req.cwd.slice(0, 4096) : "";
		if (!a || a.ended || !a.headless || a.token || !c.o.kids?.claimed(runId, req.pid, req.nonce)) return { ok: false, error: "only a headless run's own pi asks this, with its PID and nonce, before its claim" };
		const trusted = await c.o.kids.confirm({ run: runId, workspace: a.rec.workspace, id: "trust", title: `Trust the project folder of ${a.svc.ref.record().label} for this tower run?`, message: `${cwd}\n\nIts .pi settings, extensions, skills, and prompts load only if you trust it. Yes trusts it for this run only; no leaves them unloaded.`, ms: DIALOG_MS });
		log.line("run-trust", { run: runId, workspace: a.rec.workspace, trusted });
		return { ok: true, trusted, claimUntil: c.hub.claimUntil(a) };
	}

	/** A pi without the flag in a pane the server lists as a standing pane (or an ally pane): quit or stay a normal session. */
	async function paneRole(req: Record<string, unknown>): Promise<{ ok: true; role: "none" | "quit" | "wait"; standing?: true; reason?: string }> {
		const pane = phrase(req.pane, 64), pid = req.pid;
		// A pi is quit only when its own session file is the one an ally run recorded (Herdr resumed that session after a restart). The pane id proves nothing: after a restart it may be the boss's own pi, which is never answered `quit` and never sent keys.
		const file = typeof req.file === "string" && req.file.length > 0 && req.file.length <= 4096 ? req.file : undefined;
		// The pi also reports that its own session carries the ally marker (runmode.ts, ALLY_ENTRY), which outlives the run records (KEEP_RUNS). The word of a client is safe here for it can only make its own pi quit: no claim, no side effect, no pane touched.
		if (req.ally === true) return { ok: true, role: "quit", reason: "this session was an ally run's; only the sb server starts such a run" };
		if (file && [...byRun.values(), ...[...services.values()].flatMap((s) => listRuns(slot, s.ref.workspace).map((rec) => ({ rec })))].some((a) => a.rec.kind === "ally" && a.rec.file === file)) return { ok: true, role: "quit", reason: "this session was an ally run's; only the sb server starts such a run" };
		const svc = [...services.values()].find((s) => s.ref.record().pane === pane);
		if (!svc || typeof pid !== "number") return { ok: true, role: "none" };
		if (c.n.pendingTakeovers > 0) return { ok: true, role: "wait" };
		// The pane is being replaced: a pi typed into it now would be admitted and then lose its pane.
		if (svc.ref.renewing?.()) return { ok: true, role: "quit", reason: "the standing pane is being replaced; try again in the new one" };
		if ((restored.get(pane) ?? 0) > now()) return { ok: true, role: "quit", reason: "Herdr restored this pane after a restart and resumed the old run's pi; the server starts its runs itself" };
		if (svc.run && !svc.run.ended) return { ok: true, role: "quit", reason: "a run of the tower service holds this pane" };
		return { ok: true, role: "none", ...(req.residentEnv === true ? { standing: true as const } : {}) };
	}
	/** The newest brief for a live local run whose brief version moved since it had one, else undefined. A brief that cannot be built is tried again at the next change. */
	const refreshed = async (a: Active): Promise<{ text: string; live?: string } | undefined> => {
		const version = a.rec.kind === "local" ? a.svc.ref.briefVersion?.(a.split) : undefined;
		if (version === undefined || version === a.briefV || a.refreshing) return undefined;
		a.refreshing = true;
		try {
			const built = await a.svc.ref.brief({ events: [], woken: a.started, run: a.rec, refresh: true, split: a.split });
			if (a.ended) return undefined;
			a.briefV = version;
			// The run reads a refreshed brief only at its next turn, which may not come before tower_done: the logbook's read mark stays where the brief it surely read left it (quiet-F005).
			a.digestKeys = [...built.digestKeys.filter((k) => !k.startsWith(BOOK_KEY)), ...a.digestKeys.filter((k) => k.startsWith(BOOK_KEY))];
			if (built.expired?.length) a.expired = built.expired;
			return { text: built.text, ...(built.live !== undefined ? { live: built.live } : {}) };
		} catch (cause) {
			a.briefV = version;
			error("run-brief", `${a.rec.id}: ${(cause as Error).message}`);
			return undefined;
		} finally {
			a.refreshing = false;
		}
	};
	/** Commit a fast failure after a headless idle poll, or after a pane run accepts its offer. */
	function endModelFailure(a: Active) {
		const kind = c.routes.lastCall(a).error?.kind ?? "other";
		try { addNote(slot, a.rec.workspace, { kind: "local", run: a.rec.id, at: iso(now()), note: `(ended at once: its first model call failed: ${kind})` }); } catch (cause) { error("run-note", (cause as Error).message); }
		log.line("run-model-failed", { workspace: a.rec.workspace, run: a.rec.id, kind });
		a.idleEnded = true;
		c.hub.terminate(a, "quit");
		if (a.headless) {
			// No editor to protect. An idle RPC Pi may never act on ctx.shutdown() without another stdin line; EOF starts shutdown.
			a.escalated = now();
			c.o.kids!.close(a.rec.id);
		}
	}
	/** The run's poll: its heartbeat, and at idle the next event; or a command (steer, quit). */
	async function poll(req: Record<string, unknown>) {
		const a = of(req.token, true);
		if (!a || a.ended) return unknown;
		if (a.lostAtLoad !== undefined) return { ok: true as const, command: { type: "quit" as const } };
		a.lastPoll = now();
		if (a.terminating === undefined && a.closing === undefined) c.lease.checkpoint(a);
		a.polled = true;
		a.fastQuitOffer = undefined;
		a.modelFailed = typeof req.modelFailed === "boolean" ? req.modelFailed : undefined;
		a.modelError = modelErrorOf(req.modelError, now());
		a.modelProvider = providerId(req.modelProvider);
		// A poll that speaks of the model is the newest word on it, until the headless child's stream says more (`lastCall`).
		if (a.modelFailed !== undefined) c.o.kids?.modelPolled(a.rec.id);
		const { failed, provider } = c.routes.lastCall(a);
		c.routes.heard(a, provider);
		if (!a.localToolUsed && (req.localToolUsed === true || (a.headless && c.o.kids?.localToolUsed(a.rec.id)))) {
			a.localToolUsed = true;
			c.routes.reached(a);
		}
		c.hub.settlePointer(a);
		// The run is up and asking: what its brief showed as expired is shown (a run that never gets here shows it again to the next).
		// Marking them shown moves the memory, which is the brief's own doing: the run has that brief already.
		if (a.expired) (a.svc.ref.shown?.(a.expired), (a.expired = undefined), (a.briefV = a.svc.ref.briefVersion?.(a.split) ?? a.briefV));
		const command = a.commands.shift();
		if (command) return { ok: true as const, command };
		if (a.terminating !== undefined || a.closing !== undefined) return { ok: true as const };
		if (c.routes.fastFail(a, req.idle === true, failed)) {
			if (a.headless) {
				endModelFailure(a);
				return { ok: true as const, command: a.commands.shift() };
			}
			// Older pane extensions do not understand offers; the server never escalates one without a receipt.
			if (req.canFastQuit === true) {
				const offer = (a.fastQuitOffer = a.fastQuitSeq = (a.fastQuitSeq ?? 0) + 1);
				return { ok: true as const, command: { type: "fast-quit" as const, offer } };
			}
		}
		// A long-lived run (a conversation may last an hour) is given a new brief when what it is made of moved: it reads the newest at its next turn (runmode.ts `before_agent_start`).
		const fresh = await refreshed(a);
		if (a.ended || of(req.token) !== a) return unknown;
		if (a.terminating !== undefined || a.closing !== undefined) return { ok: true as const };
		if (fresh) return { ok: true as const, brief: fresh.text, ...(fresh.live !== undefined ? { live: fresh.live } : {}) };
		if (req.idle !== true) return (a.idleSince = undefined, { ok: true as const });
		// A draining server (a restart) offers nothing more: what is not taken waits for the next server.
		if (c.n.stopped) return (a.idleSince ??= now(), { ok: true as const });
		// An event offered and not yet taken is offered again (the run did not confirm it); then the next one waiting. An ally run's are read again through the gate (`itemsOf`): one its sender fell below since is not offered again.
		const gated = a.rec.kind === "ally" ? allyEvents(a) : undefined;
		if (gated) for (const id of [...a.offered.keys()]) if (!gated.some((e) => e.id === id)) a.offered.delete(id);
		const again = gated ? gated.find((e) => a.offered.has(e.id)) : [...a.offered.values()][0], next = again ?? (gated ? gated.find((e) => !a.offered.has(e.id)) : waitingOf(a.svc, new Set(a.offered.keys()))[0]);
		if (!next) return (a.idleSince ??= now(), { ok: true as const });
		a.idleSince = undefined;
		a.steeredIdle = false;
		a.offered.set(next.id, next);
		// `door` and `press`: where the boss's words came from, and that an event is his button, not words (`boss_wait_ask` draws a card only while his last words in the run came from this pane; runmode.ts).
		const text = next.kind === "notice" && next.repeats?.length ? `${next.text}\n[${1 + next.repeats.length} identical readings; last at ${next.repeats.at(-1)!.at}]` : next.text;
		return { ok: true as const, event: { id: next.id, kind: next.kind, text: (next.note ?? next.routeNotice) ? `${next.note ?? next.routeNotice}\n\n${text}` : text, from: next.from, at: next.at, ...(next.flag ? { flag: next.flag } : {}), ...(next.door ? { door: next.door } : {}), ...(next.press ? { press: true as const } : {}) } };
	}
	/** The run says an event is in its session. */
	function taken(req: Record<string, unknown>) {
		const a = of(req.token);
		if (!a || a.ended) return unknown;
		const event = typeof req.id === "string" ? a.offered.get(req.id) : undefined;
		if (!event) return { ok: false as const, error: "that event was not offered to this run" };
		if (a.rec.kind === "local") (updateEvent(slot, a.rec.workspace, { ...event, taken: { run: a.rec.id, at: iso(now()) } }), noteEvent(slot, now(), a.rec.workspace, event, "read"));
		a.offered.delete(event.id);
		a.rec.events.push(event.id);
		// An ally run's message: its ledger row says which run has it and the team and level it was handed over under, before the run is told (the trust gate reads them for every later delivery).
		if (a.rec.kind === "ally") ledger.offered(a.rec.workspace, event.id, { run: a.rec.id, ...(a.rec.device ? { device: a.rec.device } : {}), team: a.rec.team ?? "", level: standingOf(a)?.level ?? "reply" });
		writeRun(slot, a.rec);
		if (a.rec.kind === "ally") c.o.ally?.delivered?.(event.id, a.rec.id);
		if (event.kind === "boss") c.hub.bossTurn(a);
		return { ok: true as const };
	}
	/**
	 * What a tool call of the run said it settled (runtools.ts `ToolResult.settles`), kept on its record by the run's id: its end hands none of it to another run, and a later server knows it too. Only an event the run took counts.
	 * A call that answers after its run ended (a /new, a quit) still counts: the run is held for it (`callEnded`), and what it settled after `callGrace` parked it leaves the parked list.
	 */
	function acted(run: string, ids: readonly string[]) {
		if (c.n.retired) return;
		const a = liveById(run) ?? heldRuns.get(run), fresh = a ? [...new Set(ids)].filter((id) => a.rec.events.includes(id) && !a.rec.acted?.includes(id)) : [];
		if (!a || !fresh.length) return;
		a.rec.acted = [...(a.rec.acted ?? []), ...fresh];
		try { writeRun(slot, a.rec); } catch (cause) { error("run-record", (cause as Error).message); }
		if (a.graced && a.rec.kind === "local") for (const e of readQueue(slot, a.rec.workspace, true)) if (e.taken?.run === run && fresh.includes(e.id)) try { dropParked(slot, a.rec.workspace, e); } catch (cause) { error("run-events", (cause as Error).message); }
	}
	/** `tower_done`: refused while events are outstanding; otherwise the note is kept, the digest lines it showed are cleared, and the run is told to leave. */
	async function done(req: Record<string, unknown>) {
		const a = of(req.token, req.left === true);
		if (!a || a.ended) return unknown;
		if (a.lostAtLoad !== undefined) return { ok: true as const };
		// pi's word that it left (runmode.ts, at every quit, the server's own included) is no call of the run's work (runinfra.ts).
		if (req.left !== true) (a.reached = (a.reached ?? 0) + 1), c.routes.reached(a);
		if (a.closing !== undefined) return { ok: true as const };
		if (req.left === true) {
			if (a.fastQuitOffer !== undefined && req.fastQuit === a.fastQuitOffer && c.routes.fastFail(a, true, true)) {
				a.fastQuitOffer = undefined;
				endModelFailure(a);
			}
			return bossLeft(a);
		}
		// The boss is in this run: it is not the model's to end. It answers them, and the run ends when they quit it or are silent for `bossAway` (the idle wrap-up then asks for the note).
		if (a.boss !== undefined && a.terminating === undefined) return { ok: true as const, stay: true as const, text: `The boss is in this session: they spoke here, or woke you from the tower prompt. The run stays open. What you wrote has reached them: do not answer again or repeat yourself now; write only when their next message comes. It ends when they quit it, or when they have been silent for ${Math.round(t.bossAway / 60_000)} minutes and you are asked to wrap up. Then call tower_done with your handoff note.` };
		const note = typeof req.note === "string" ? req.note.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/g, "").split("\n").map((l) => l.trim()).filter(Boolean).join("\n") : "";
		if (!note || note.length > 1200) return { ok: false as const, error: "the handoff note is 1 to 1,200 characters, one item per line" };
		if (req.wakeAfter !== undefined && a.rec.kind !== "local") return { ok: false as const, error: "an ally run schedules no wake" };
		const wake = req.wakeAfter;
		if (wake !== undefined && (typeof wake !== "number" || !Number.isInteger(wake) || wake < 5 || wake > 240)) return { ok: false as const, error: "wakeAfter is 5 to 240 minutes" };
		const outstanding = a.rec.kind === "ally" ? allyEvents(a).length : a.offered.size + waitingOf(a.svc, new Set(a.offered.keys())).length;
		if (outstanding) return { ok: false as const, error: `${outstanding} event${outstanding > 1 ? "s" : ""} still for you: they come to you at your next idle moment; handle them, then call tower_done again` };
		const waits = a.rec.kind === "local" ? await c.o.unforwarded?.(a.rec.id, a.rec.workspace) : undefined;
		if (of(req.token) !== a) return unknown;
		if (waits) return { ok: false as const, error: `Event ${waits.id} (call_tower from ${waits.from.name ?? waits.from.id}) waits on device ${waits.short}: forward it with tower_send {device: "${waits.short}", message, waitsOn: {event: "${waits.id}"}}, or answer its raiser with tower_reply, then call tower_done again` };
		const slip = a.rec.kind === "local" ? await c.o.unforwardedSlip?.(a.rec.id, a.rec.workspace) : undefined;
		if (slip) return { ok: false as const, error: slip };
		// A concurrent call can have committed the handoff during either asynchronous check.
		if (of(req.token) !== a) return unknown;
		if (a.closing !== undefined) return { ok: true as const };
		// The note and what it covers are one row, written before the call is answered (MIDRUN-F006): a note that could not be written covers nothing, and the run's end hands its events on as it would without it. The record
		// keeps a copy, and a restart that finds the copy missing reads the row (`withCovers`), so it ends the run as done and hands none of them on.
		const covers = [...a.rec.events];
		try { addNote(slot, a.rec.workspace, { kind: a.rec.kind, ...(a.rec.device ? { device: a.rec.device } : {}), run: a.rec.id, at: iso(now()), note, covers }); } catch (cause) { return { ok: false as const, error: `the sb server could not keep the handoff note (${(cause as Error).message}): call tower_done again` }; }
		a.rec.covered = covers;
		try { writeRun(slot, a.rec); } catch (cause) { error("run-record", (cause as Error).message); }
		if (wake !== undefined) c.hub.schedule(a.svc, now() + wake * 60_000, iso(now()));
		a.closing = now();
		if (a.rec.kind === "local") a.svc.state = "closing";
		a.commands.length = 0;
		if (a.rec.kind === "local") await a.svc.ref.clearDigest(a.digestKeys).catch(() => {});
		return { ok: true as const };
	}
	/** The boss quit a run they were in: it ends as done, with a note of its own; the events it did not take wait for the next run. A quit of any other run, or of one the server is already ending, changes nothing. */
	async function bossLeft(a: Active) {
		// A conversation is the boss's even when they have been quiet past `bossAway`: their quit is theirs, not a crash.
		if ((a.boss === undefined && !a.rec.conversation) || a.rec.kind !== "local" || a.terminating !== undefined || a.pending !== undefined) return { ok: true as const };
		await closeBossRun(a, a.rec.conversation ? "(boss quit)" : "(the boss left the run)");
		return { ok: true as const };
	}
	/** The boss's leave, from their own pi (`/quit`) or from a command: the run ends as done with a note of the server's. */
	async function closeBossRun(a: Active, note: string) {
		addNote(slot, a.rec.workspace, { kind: "local", run: a.rec.id, at: iso(now()), note });
		a.boss = undefined;
		a.closing = now();
		a.svc.state = "closing";
		a.commands.length = 0;
		await a.svc.ref.clearDigest(a.digestKeys).catch(() => {});
	}
	/** The boss spoke in the run's session (its extension saw input from the keyboard): they are in the run. */
	function present(req: Record<string, unknown>) {
		const a = of(req.token);
		if (!a || a.ended) return unknown;
		if (a.rec.kind !== "local") return { ok: false as const, error: "an ally run has no boss in it" };
		c.hub.settlePointer(a);
		if (bossOver(a)) return { ok: true as const };
		a.boss = now();
		a.bossSince ??= a.boss;
		a.graceUntil = undefined;
		c.hub.markBossIn(a);
		c.hub.bossTurn(a);
		return { ok: true as const, idleMs: t.bossAway, capAt: a.bossSince + t.bossMax };
	}
	/** The server is ending the run, or the boss's `bossMax` since their first word is spent: a sign of them changes nothing. */
	function bossOver(a: Active) {
		return a.terminating !== undefined || (a.bossSince !== undefined && now() - a.bossSince >= t.bossMax);
	}
	/** `/new`, `/resume`, or `/fork` in a run end its claim: the next event wakes a fresh run. */
	async function releaseRun(req: Record<string, unknown>) {
		const a = of(req.token);
		if (!a || a.ended) return unknown;
		// `/new` in a conversation's pi starts the boss over: the next conversation is a new session.
		// A file pi has not written yet is not the pointer's: the earlier boss session is marked too, and the new one when it is kept.
		if ((a.rec.conversation || headRun(a)) && req.reason === "new") a.rec.file && !a.pendingFile ? c.hub.markFresh(a.rec.workspace) : (c.hub.holdFresh(a), c.hub.markFresh(a.rec.workspace));
		a.pending = "quit";
		await c.hub.finish(a, "quit", phrase(req.reason, 60) || "the session was replaced");
		return { ok: true as const };
	}
	return { claim, trust, paneRole, poll, taken, acted, done, present, releaseRun, bossOver, closeBossRun };
}
