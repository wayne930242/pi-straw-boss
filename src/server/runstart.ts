import { launchPlacement, missingRunSeat } from "../coordination/domain/run-placement.ts";
import { type AllyItem, type Active, type Svc } from "./runtypes.ts";
import { iso, phrase } from "./phrase.ts";
import { fieldsOf } from "../header.ts";
import { panes, report, StartUnproven } from "../herdr.ts";
import { herdrOperations } from "../terminal/herdr.ts";
import type { SplitPane } from "../terminal/operations.ts";
import { allyKids } from "../order.ts";
import { waitPastTrust } from "../trust/wait.ts";
import { herdrCode } from "./herdrcode.ts";
import { allyPaneGate, proofGate } from "./typegate.ts";
import { nestedShells, programName, programProcs } from "./standing.ts";
import { retryGate, tableGate } from "./typegate.ts";
import { clearTimer, type RunRecord, writeRun, writeTimer } from "./towerrunstore.ts";
import { type QueuedEvent, QueueFull } from "./towerstore.ts";
import { HEAD_RUN_TOOLS, LOCAL_RUN_TOOLS } from "../runallow.ts";
import { underLoad } from "./load.ts";
import { towerContextArgs } from "./runcontext.ts";
import { eventArgs } from "./eventsession.ts";
import type { ChildExit } from "./runchild.ts";
import { type RunCore, LOOP_MAX, NAMED_MAX, ALLY_BATCH } from "./runcore.ts";

export function createRunStart(c: RunCore, splitPane: SplitPane = herdrOperations(c.o).splitPane) {
	const { isHeadSvc, t, now, waitingOf, error, blocked, headlessOn, newId, agentName, slot, settings, noticeOf, log, byRun, scanBelow, win, start, procOf, resolve, paneInfo, reap, startFailure, foreground, load, headRun, ledger, append } = c;
	const context = towerContextArgs();

	// --- wake -------------------------------------------------------------------------------------------------------------------------------------------------------

	/** A milestone that expects no reply: a main's notice that something landed, which can wait for others (D19). The header is the code's, read at the very start of the text only. */
	const holdable = (svc: Svc) => (e: QueuedEvent) => {
		if (e.kind !== "intercom") return false;
		const fields = fieldsOf(e.text);
		// A tower's answer to one of the head's asks waits for the others like a milestone (the head writes the boss one line for a burst of them).
		return (fields?.why === "milestone" && fields.reply === "none") || (isHeadSvc(svc) && fields?.["in-reply-to"] !== undefined);
	};
	/**
	 * Until when the boss's answering at the tower prompt holds the wake (0: nothing is held): `answer` after the last poll that said so, and never past `answerMax` after the first of the stretch. The prompt renews it every
	 * poll; one that died stops, and the hold lapses by itself.
	 */
	const heldUntil = (svc: Svc) => (svc.answer ? Math.min(svc.answer.last + t.answer, svc.answer.since + t.answerMax) : 0);
	/**
	 * The wake comes `wake` after an event that cannot wait, and for events that can (`holdable`) `hold` after the first of them, so mains that finish together land in one run. A burst of milestones does not
	 * extend the hold, and an event that arrives during it ends it at `wake`: the run takes every event that waits. While the boss answers wait cards at the tower prompt no wake comes at all, whatever waits (`heldUntil`):
	 * a run would take the pane from under the next card. `wakeAt` is never before the end of that hold, so `startsWithin` says a run starts soon only when one does.
	 */
	const poke = (svc: Svc) => {
		pokeAlly(svc);
		if (c.n.stopped || svc.run || svc.state === "held" || !c.o.enabled()) return;
		if (svc.refusedAt !== undefined && now() - svc.refusedAt < t.refuse) return;
		const waiting = waitingOf(svc);
		// A queue that holds only parked notices wakes nothing: the next run woken by any other event takes them.
		if (!waiting.some((e) => !e.quiet)) return;
		const holds = holdable(svc), at = now(), first = Math.min(...waiting.filter(holds).map((e) => Date.parse(e.at)).filter(Number.isFinite), at);
		// A provider the model breaker holds keeps the wake until its hold ends (runroutes.ts); a login or a config edit since may have ended it, or moved the service off it, already.
		if (svc.modelHold) c.routes.refresh(svc);
		// After runs that failed outside their work the wake waits out the backoff (runinfra.ts), whatever waits: a boss message that came after it began has lifted it (`boss`).
		const held = heldUntil(svc), due = Math.max(waiting.some((e) => !holds(e)) ? at + t.wake : Math.max(at + t.wake, first + t.hold), held, svc.backoff?.until ?? 0, svc.modelHold?.until ?? 0);
		// A wake that is due no later is kept, unless the boss's answering now holds it past its time, or it was set under a model hold and its time has passed: its timer stood still while the computer slept.
		if (svc.wake && svc.wakeAt! <= due && svc.wakeAt! >= held && !(svc.modelWake && svc.wakeAt! <= at)) return;
		clearTimeout(svc.wake);
		svc.wakeAt = due;
		svc.modelWake = svc.modelHold !== undefined;
		// A held wake is looked at again at the watcher's pace, and the hold is read off the clock then: no run begins while it stands, however late or early the timer fires, and none before the wake's own time (`due`) once it lapsed.
		// A wake longer than the short wait (a milestone's hold) is read off the clock too when its timer fires: one that fires early is set again, so the hold is the clock's (a test's own), not the timer's.
		// Under a model hold, which may last hours, the timer waits a minute at most and looks again: it notices a sleep of the computer, and a new login.
		svc.wake = setTimeout(() => ((svc.wake = undefined), now() < heldUntil(svc) || (due - at > t.wake && now() < due) ? poke(svc) : ((svc.watched = false), void begin(svc).catch((cause: Error) => error("run-begin", cause.message)))), ((svc.watched ||= held > at) && (held > at || due - at > t.wake)) ? Math.min(due - at, t.watch) : Math.min(due - at, svc.modelHold ? Math.max(t.wake, Math.min(60_000, t.modelHold)) : Infinity));
		svc.wake.unref();
	};
	const release = () => {
		for (const svc of [...blocked]) (blocked.delete(svc), poke(svc));
	};
	// A present seat needs neither a settings read nor a viewer check. Later stages read the setting anew.
	const missingSeat = (svc: Svc) => missingRunSeat({
		hasPane: Boolean(svc.ref.record().pane),
		get headless() { return headlessOn(); },
		get reopenViewer() { return svc.ref.viewer?.(); },
	});
	const begin = async (svc: Svc) => {
		if (c.n.stopped || svc.run || svc.state !== "standing" || !c.o.enabled() || !waitingOf(svc).some((e) => !e.quiet)) return;
		if (!svc.ref.live()) return; // the identity registers first: runs reply under it. The service pokes again when it is live.
		if (missingSeat(svc)) return void svc.ref.seat?.("run");
		if (c.n.slots >= c.o.max()) return void blocked.add(svc);
		const id = newId(), woken = now(), head = isHeadSvc(svc);
		const rec: RunRecord = { id, workspace: svc.ref.workspace, kind: "local", pane: svc.ref.record().pane, agent: agentName(slot, svc.ref.workspace, id, head ? "head" : "tower"), startedAt: iso(woken), events: [], acted: [] };
		const active: Active = { rec, svc, commands: [], lastPoll: woken, started: woken, digestKeys: [], offered: new Map(), reached: 0 };
		// Hold the slot before the settings check: a Pi the boss starts while it waits is refused, not overwritten.
		c.n.slots++;
		svc.run = active;
		try {
			if (!c.routes.take(active)) return; // the pending events wait on the provider hold
			svc.state = "waking";
			svc.paneBusy = undefined;
			svc.paneUnproven = undefined;
			try { await settings([await svc.ref.cwd()]); } catch (cause) {
				if (active.ended) return;
				svc.refusedAt = now();
				const text = `A run could not start: ${(cause as Error).message}`;
				noticeOf(svc, { id: "settings", level: "error", kind: "settings", text });
				c.o.signal?.({ kind: "refused", workspace: svc.ref.workspace, label: svc.ref.record().label, ally: false, text });
				log.line("run-refused", { workspace: svc.ref.workspace, why: "settings" });
				return;
			}
			if (active.ended || c.n.stopped) return;
			svc.refusedAt = undefined;
			svc.notices = svc.notices.filter((n) => n.id !== "settings");
			// Prove the current seat, not just the flag the last Herdr left (F10). A look pokes again when the seat is proven.
			if (!headlessOn() && !(await svc.ref.proven())) {
				if (!active.ended) log.line("run-refused", { workspace: svc.ref.workspace, why: "seat" });
				return;
			}
			if (active.ended || c.n.stopped) return;
			// Only a head run that the boss woke is a boss conversation, even though every head run resumes the same chapter.
			const resume = head ? await c.hub.headConversationOf(svc, c.hub.bossWake(svc), rec) : c.hub.bossWake(svc) ? await c.hub.conversationOf(svc) : undefined;
			if (active.ended || c.n.stopped) return;
			if (resume?.info) (rec.conversation = resume.info, active.turns = resume.info.turns);
			else if (head) active.turns = rec.chapter?.turns ?? 0;
			let extra = resume?.file ? ["--session", resume.file] : [];
			if (!head && !resume && !waitingOf(svc).some(e => e.kind === "boss")) {
				try { extra = eventArgs(slot, rec); } catch (cause) {
					active.unstarted = true;
					error("run-session", (cause as Error).message);
					return await c.hub.finish(active, "crashed", "could not reserve a private session folder");
				}
			}
			byRun.set(id, active);
			log.line("run-start", { workspace: svc.ref.workspace, run: id, kind: "local", ...(resume ? { conversation: resume.file ? "resumed" : "new" } : {}) });
			c.hub.ensureWatcher();
			const name = head ? (rec.conversation ? "head · boss" : `head run · ${id.slice(0, 8)}`) : resume ? `tower · boss · ${svc.ref.record().label}` : `tower run · ${svc.ref.record().label} · ${id.slice(0, 8)}`;
			await launch(active, name, extra);
		} catch (cause) {
			if (active.ended || c.n.retired) return;
			const detail = startFailure(cause);
			error("run-begin", detail);
			if (active.mayHaveSpawned) {
				await reap(active).catch(() => {});
				await c.hub.finish(active, "crashed", detail);
			} else {
				svc.refusedAt = now();
				noticeOf(svc, { id: "start", level: "warning", kind: "start", text: `A run could not start: ${detail}` });
			}
		} finally {
			// One owner for failures that never entered the run's end path (including a failed first writeRun).
			if (!active.ended && !active.mayHaveSpawned && svc.run === active) {
				active.ended = true;
				byRun.delete(id);
				svc.run = undefined;
				svc.state = "standing";
				c.n.slots--;
				try { c.routes.drop(active); } finally { release(); }
				if (svc.modelHold) poke(svc);
			}
		}
	};
	/** The start notice for a pane Herdr calls busy with no program to name (the GUI translates this exact text, gui/towermodel.ts). */
	const NOT_AT_SHELL = "The standing pane is not at its own shell: a nested shell or a program runs there. Leave it, then press Retry";
	const busyText = (busy: string[]) => `the standing pane is busy with ${busy.slice(0, NAMED_MAX).join(", ")}${busy.length > NAMED_MAX ? ` and ${busy.length - NAMED_MAX} more` : ""}; the tower starts again when it has ended, or on Retry`;
	/**
	 * Windows, after a start that never started pi: the foreground list shows the shell alone whatever runs under it, so the prompt command is typed again only on a fresh read of the process table that succeeds and
	 * finds no program of the boss's below the pane's shell (the tower prompt excepted). A read that fails or finds a program types nothing: a program found holds the service again (the look's own proof, the shell
	 * alone at two looks with the program gone, applies), a read that failed says so, and Retry asks again (F10: never type into a pane that runs a program; RV12-F001).
	 */
	const proveEmpty = async (svc: Svc) => {
		if (svc.proving) return;
		svc.proving = true;
		// The pane is not marked fresh before the read: the unstarted run left it unmarked, the look's proof sets no mark (RV13-F002), and a give-back here would clear what is known of a prompt that polls (RV14-F001).
		try {
			const scan = await scanBelow(svc.ref.record().pane, newId()).catch(() => undefined), found = scan?.programs;
			if (c.n.stopped || retryGate({ win, run: Boolean(svc.run), queued: waitingOf(svc).length > 0, wasBusy: false }) !== "prove") return; // a run is about to take the pane: its start decides (the gate's rule, asked again after the read)
			const proof = tableGate(found, scan?.prompt === true);
			if (proof === "unreadable") {
				svc.paneUnproven = "unreadable";
				return void noticeOf(svc, { id: "start", level: "warning", kind: "start", text: "The tower could not check the standing pane for a program of yours, so it types nothing there; press Retry when it is free" });
			}
			const busy = [...new Set((found ?? []).map(programName))];
			if (proof === "program") {
				svc.paneBusy = busy;
				svc.busyPids = (found ?? []).flatMap((p) => (typeof p.pid === "number" ? [p.pid] : []));
				svc.state = "held";
				return void noticeOf(svc, { id: "start", level: "warning", kind: "start", text: `The tower types nothing in the standing pane: ${busyText(busy)}` });
			}
			svc.paneUnproven = undefined;
			if (proof === "prompt") return;
			svc.ref.freed({ keepParked: true });
		} finally {
			svc.proving = false;
		}
	};
	/** Starts pi in the run's pane, finds its process, and waits for its claim; a start that fails ends the run as crashed. */
	const launch = async (active: Active, name: string, extra: string[] = []) => {
		const { rec, svc } = active, id = rec.id;
		if (launchPlacement({ activeHeadless: active.headless, get configuredHeadless() { return headlessOn(); } }) === "server-child") return launchKid(active, [...runArgs(active, name), ...extra]);
		writeRun(slot, rec);
		for (let attempt = 1; ; attempt++) {
			let started = false;
			const earlierSpawn = active.mayHaveSpawned;
			try {
				// The standing pane shows the tower prompt between runs; Herdr starts an agent only in an available shell, so the prompt leaves first. An ally run has a pane of its own.
				if (rec.kind === "local") await svc.ref.yieldPane().catch((cause: Error) => error("run-yield", `${rec.id}: ${cause.message}`));
				// The wait above (the prompt leaving, up to seconds) may have outlasted the seat: pi starts in the pane only while it is proven now. A run that ends here never started pi, so the pane is not marked fresh.
				if (!(await svc.ref.proven())) {
					if (active.ended) return;
					log.line("run-refused", { workspace: svc.ref.workspace, why: "seat", run: id });
					active.unstarted = true;
					return void (await c.hub.finish(active, "herdr-restart", "the standing pane is no longer proven to be the tower's"));
				}
				if (active.ended || c.n.stopped) return;
				// A local run (the boss conversation included, whose resumed session may still have had a shell) names its tools: the tower tools and read-only files, no shell or edit (runallow.ts). An ally run keeps its sender's gate.
				const args = [...runArgs(active, name), ...extra];
				active.mayHaveSpawned = true;
				await start(c.o.run, c.o.sleep, rec.agent, rec.pane, args, () => (rec.kind === "ally" ? allyPaneHeld(active) : svc.ref.proven()));
				started = true;
				const found = await procOf(rec.pane, id);
				if (typeof found !== "number") throw new Error("pi's process was not found in the pane");
				// A claim is held until the record has pi's own PID: Herdr may list the wrapper that started it.
				const identity = await resolve(found, id);
				if (active.ended || c.n.retired) return;
				Object.assign(rec, identity);
				writeRun(slot, rec);
				const claimed = await waitPastTrust(c.o.sleep, () => active.token || active.ended || c.n.retired, t.claim, 200, c.o.trustDir ? { dir: c.o.trustDir, pane: rec.pane } : undefined);
				if (!claimed) throw new Error(`pi did not claim the run within ${t.claim / 1000} s`);
				return;
			} catch (cause) {
				if (active.ended || c.n.retired) return;
				// The spawn boundary is ambiguous on a timeout; a proven busy/seat refusal is not. Keep any uncertainty from an earlier attempt.
				if (!started && (cause instanceof StartUnproven || herdrCode(cause) === "agent_pane_busy")) active.mayHaveSpawned = earlierSpawn;
				// The seat was lost while the start waited for the pane: pi started in none, and the run ends as one whose seat was lost before it.
				if (cause instanceof StartUnproven) {
					log.line("run-refused", { workspace: svc.ref.workspace, why: "seat", run: id });
					active.unstarted = true;
					return void (await c.hub.finish(active, "herdr-restart", "the standing pane is no longer proven to be the tower's"));
				}
				// A start that failed with a program of the boss's in the pane's foreground (not a shell, not the tower prompt) is the pane's doing (RV2-F001: nothing of theirs is closed, and a start that is not Herdr's timeout code is no reason for a new pane): the notice names the program and the service starts again when the pane is free.
				const info = started || rec.kind !== "local" ? undefined : await paneInfo(rec.pane);
				let programs: { pid?: number; argv0?: string; name?: string }[] = programProcs(info);
				// A nested shell is seen only as a shell besides the pane's own in the foreground, or (Windows) below it in the process table: what Herdr calls busy may also be the tower's own prompt or its stand-in label (RV16-F004).
				let nestedSeen = nestedShells(info).length > 0;
				// Windows lists the shell alone in the foreground: when Herdr says the pane is busy, the program is looked for below the shell.
				if (!programs.length && win && !started && rec.kind === "local" && herdrCode(cause) === "agent_pane_busy") {
					const below = await scanBelow(rec.pane, id).catch(() => undefined);
					programs = below?.programs ?? [];
					nestedSeen ||= (below?.shells.length ?? 0) > 0;
				}
				// The same name once (an `npm run dev` is several node.exe), and three of them at most in the notice.
				const busy = [...new Set(programs.map(programName))];
				// Windows, the standing pane: a start that timed out is taken for the pane's doing (a console a killed pi left in a mode that mangles what Herdr types), so the run is tried once more in a fresh pane and the
				// first timeout is not counted. A second timeout is the run's own failure.
				if (attempt === 1 && win && rec.kind === "local" && !started && herdrCode(cause) === "timeout") {
					log.line("run-start-retry", { run: id, why: phrase((cause as Error).message, 120) });
					await reap(active).catch(() => {});
					const pane = await svc.ref.renewPane?.(id).catch(() => undefined);
					if (pane && !active.ended && !c.n.retired) {
						active.forced = false; // the pane it was signalled in is the one just replaced
						rec.pane = pane;
						writeRun(slot, rec);
						continue;
					}
				}
				if (!started && rec.kind === "local") {
					active.unstarted = true;
					if (win) svc.paneUnproven = true;
				}
				svc.paneBusy = busy.length ? busy : undefined;
				svc.busyPids = busy.length ? programs.flatMap((p) => (typeof p.pid === "number" ? [p.pid] : [])) : undefined;
				// A busy refusal launched nothing. Leave a foreground pi alone; the standing pane's free check retries the queued event.
				if (active.unstarted && herdrCode(cause) === "agent_pane_busy" && programs.some(p => /^pi(?:\.exe)?$/i.test(programName(p)) || /^pi(?:\.exe)?$/i.test(p.name ?? ""))) {
					svc.state = "held";
					noticeOf(svc, { id: "start", level: "warning", kind: "start", text: busyText(busy) });
					return void (await c.hub.finish(active, "quit", "standing pane occupied by pi", true));
				}
				error("run-start", `${rec.id}: ${startFailure(cause)}`);
				// Herdr refused the start as busy, no program of the boss's is named, and a nested shell (cmd, git-bash) is seen in the pane: it is no program to name, and the notice says so, not Herdr's raw error.
				const nested = !started && rec.kind === "local" && !busy.length && nestedSeen && herdrCode(cause) === "agent_pane_busy";
				active.paneBlocked = busy.length > 0 || (!started && herdrCode(cause) === "agent_pane_busy");
				noticeOf(svc, { id: "start", level: "warning", kind: "start", text: nested ? NOT_AT_SHELL : `A run could not start: ${busy.length ? busyText(busy) : (cause as Error).message}` });
				c.hub.terminate(active, "crashed");
				// The tick does not type /quit into a pane whose pi never claimed: what the pane holds of this run is ended below.
				active.escalated ??= now();
				active.signalled = true;
				// Herdr may have given up on a pi that is running: it is ended with its wrapper, or it stays in the pane for the next run to meet. What the pane held is logged, for the next start that times out.
				log.line("run-start-pane", { run: rec.id, foreground: ((await foreground(rec.pane)) ?? []).map((p) => `${p.name ?? p.argv0 ?? "?"} ${p.pid ?? "?"}`).join(", ") });
				await reap(active).catch(() => {});
				await c.hub.finish(active, "crashed", startFailure(cause));
				return;
			}
		}
	};

	/**
	 * What a run's pi is started with: its name, the run id, a local run's tools (the tower tools and read-only files, no shell or edit; runallow.ts; an ally run keeps its sender's gate), the model, and,
	 * for every run, no skills and no AGENTS.md of the user's agent folder, the project's kept (runcontext.ts).
	 */
	const runArgs = (active: Active, name: string) => {
		// A local run starts with the model its route chose (runroutes.ts: its own, or the fallback while its own provider is held); an ally run with the tower model.
		const head = isHeadSvc(active.svc), model = active.route ? active.route.model : head && c.o.headModel ? c.o.headModel() : c.o.model();
		return ["--name", name, "--sb-run", active.rec.id, ...(active.rec.kind === "local" ? ["--tools", (head ? HEAD_RUN_TOOLS : LOCAL_RUN_TOOLS).join(",")] : []), ...(active.route?.pin ? ["--provider", active.route.pin] : []), ...(model ? ["--model", model] : []), ...context];
	};
	/** Starts a headless run's pi as the server's child (runkids.ts) and waits for its claim; a start that fails ends the run as crashed. Nothing here touches a pane. */
	const claimUntil = (a: Active) => now() + (a.claimMs ?? t.claim) - (a.claimWaited ?? 0) - Math.min(5000, Math.ceil(t.claim / 10));
	const launchKid = async (active: Active, args: string[]) => {
		const { rec, svc } = active, kids = c.o.kids!, claimMs = (active.claimMs = underLoad(t.claim, load()));
		// The first record must identify a child even if the server stops while finding its cwd.
		active.headless = rec.headless = true;
		writeRun(slot, rec);
		try {
			const cwd = await svc.ref.cwd();
			if (active.ended || c.n.stopped) return;
			const got = kids.start({ run: rec.id, workspace: rec.workspace, kind: headRun(active) ? "head" : rec.kind, args, cwd, claimUntil: claimUntil(active), onExit: (exit) => kidExit(active, exit) });
			active.mayHaveSpawned = true;
			rec.pid = got.pid;
			writeRun(slot, rec);
			// The claim window does not count while the run's pi waits on a dialog before its claim (pi's project-trust question, runtrust.ts): the boss has its minute to answer.
			active.claimWaited = 0;
			while (!active.token && !active.ended && active.claimWaited <= claimMs) {
				await c.o.sleep(200);
				if (!kids.dialogs().some((d) => d.run === rec.id)) active.claimWaited += 200;
			}
			const claimed = active.token || active.ended;
			if (!claimed) throw new Error(`pi did not claim the run within ${claimMs / 1000} s`);
		} catch (cause) {
			if (active.ended) return;
			if (kids.has(rec.id)) active.mayHaveSpawned = true;
			error("run-start", `${rec.id}: ${(cause as Error).message}`);
			noticeOf(svc, { id: rec.kind === "ally" ? `start-${rec.id}` : "start", level: "warning", kind: "start", text: `A run could not start: ${(cause as Error).message}` });
			kids.kill(rec.id);
			await c.hub.finish(active, "crashed", (cause as Error).message);
		}
	};
	/** A headless run's pi exited: the watch sees it at once instead of at its next tick. */
	const kidExit = (active: Active, exit: ChildExit) => {
		if (!active.ended && (exit.code !== 0 || exit.signal)) active.why ??= `pi exited with ${exit.signal ?? `code ${exit.code}`}`;
		void c.hub.tick().catch((cause: Error) => error("run-watch", cause.message));
	};

	// --- ally runs --------------------------------------------------------------------------------------------------------------------------------------------------

	/** A message a teammate's device sent waits for an ally run: one run per device, started in a pane split off the tower's tab, with the messages that wait when it starts (5 at most, oldest first). */
	const pokeAlly = (svc: Svc) => {
		if (c.n.stopped || !c.o.ally || !c.o.enabled() || (svc.allyWake && svc.allyWakeAt! <= now() + t.wake)) return;
		const waiting = devicesWaiting(svc);
		if (!waiting.length) return;
		// A device whose runs failed outside their work waits out its own backoff (runinfra.ts): the local tower's and the other devices' do not hold it. The one wake of the devices is set for the
		// soonest of them, and moved sooner when a device that may run before it is waiting (re-review F002).
		const at = Math.max(now() + t.wake, Math.min(...waiting.map((w) => allyDue(svc, w.device))));
		if (svc.allyWake && svc.allyWakeAt! <= at) return;
		clearTimeout(svc.allyWake);
		svc.allyWakeAt = at;
		svc.allyWake = setTimeout(() => ((svc.allyWake = svc.allyWakeAt = undefined), void beginAllies(svc).catch((cause: Error) => error("ally-begin", cause.message))), at - now());
		svc.allyWake.unref();
	};
	const allyDue = (svc: Svc, device: string) => svc.allyBackoffs.get(`backoff-${device}`)?.until ?? 0;
	const heldDevice = (svc: Svc, device: string) => (svc.allyCrashes.get(device) ?? []).filter((x) => x > now() - t.loop).length >= LOOP_MAX;
	/**
	 * The devices with messages waiting that have no ally run and are not held by a crash loop, oldest message first. The look sweeps the delivery ledger first (allyledger.ts): what a run settled is told to the holder again where it
	 * still lists it, and a message that came back is offered only through the trust gate, so a downgrade after a run's end drops it here (docs/specs/2026-11-29-tower-delivery.md, (c)).
	 */
	const devicesWaiting = (svc: Svc): { device: string; items: AllyItem[] }[] => {
		const groups = new Map<string, AllyItem[]>(), ws = svc.ref.workspace, identity = svc.ref.record().id;
		ledger.sweep(ws, identity);
		for (const item of ledger.items(ws, identity, () => true)) groups.set(item.device, [...(groups.get(item.device) ?? []), item]);
		return [...groups].filter(([device]) => !svc.allies.has(device) && !heldDevice(svc, device)).map(([device, items]) => ({ device, items }));
	};
	/** A message no ally run is given: settled and still listed, or offered to a run (one that ended holds it for a call under way). */
	const kept = (svc: Svc, id: string) => ledger.kept(svc.ref.workspace, id);
	/** The message leaves the inbox; `dropped` when no run settled it (a downgrade, a sender that left, two returns). */
	const handBack = (svc: Svc, id: string, dropped = false) => ledger.handBack(svc.ref.workspace, svc.ref.record().id, id, {}, dropped);
	const beginAllies = async (svc: Svc) => {
		let later = false;
		for (const { device, items } of devicesWaiting(svc)) {
			if (allyDue(svc, device) > now()) {
				later = true;
				continue;
			}
			if (c.n.stopped || !c.o.enabled() || svc.refusedAt !== undefined && now() - svc.refusedAt < t.refuse) return;
			if (!svc.ref.live()) return; // the identity registers first; the service pokes again when it is live
			if (missingSeat(svc)) return void svc.ref.seat?.("ally");
			if (c.n.slots >= c.o.max()) return void blocked.add(svc);
			await beginAlly(svc, device, items).catch((cause: Error) => error("ally-begin", cause.message));
		}
		if (later) pokeAlly(svc);
	};
	const beginAlly = async (svc: Svc, device: string, waiting: AllyItem[]) => {
		const identity = svc.ref.record().id, first = waiting[0]!;
		const standing = c.o.ally!.standing(device, first.team);
		if (!standing) {
			// The sender left the roster (or the team): its messages are dropped, as a tower of the previous build drops them.
			for (const item of waiting) await handBack(svc, item.id, true).catch(() => {});
			log.line("ally-dropped", { workspace: svc.ref.workspace, device, why: "not a member", n: waiting.length });
			return;
		}
		// A stale snapshot of `beginAllies` may name a device whose run another pass has just begun, or one held since (RVAE-F001).
		if (svc.allies.has(device) || heldDevice(svc, device)) return;
		const items = waiting.slice(0, ALLY_BATCH), id = newId(), woken = now();
		c.n.slots++;
		const rec: RunRecord = { id, workspace: svc.ref.workspace, kind: "ally", device, deviceLabel: first.label, deviceShort: first.short, team: first.team, teamName: first.teamName, level: standing.level, pane: "", agent: agentName(slot, svc.ref.workspace, id, "ally"), startedAt: iso(woken), events: [], acted: [], admitted: items.map((x) => x.id) };
		const active: Active = { rec, svc, commands: [], lastPoll: woken, started: woken, digestKeys: [], offered: new Map(), reached: 0 };
		svc.allies.set(device, active);
		try {
			await settings([await svc.ref.cwd()]);
		} catch (cause) {
			if (active.ended) return;
			c.n.slots--;
			svc.allies.delete(device);
			release();
			svc.refusedAt = now();
			noticeOf(svc, { id: "settings", level: "error", kind: "settings", text: `A run could not start: ${(cause as Error).message}` });
			c.o.signal?.({ kind: "refused", workspace: svc.ref.workspace, label: svc.ref.record().label, ally: true, text: `A run could not start: ${(cause as Error).message}`, device, team: first.team });
			log.line("run-refused", { workspace: svc.ref.workspace, why: "settings", kind: "ally" });
			return;
		}
		if (active.ended) return;
		svc.refusedAt = undefined;
		svc.notices = svc.notices.filter((n) => n.id !== "settings");
		// The ally pane is split off the standing pane: not while the seat is unproven (the tab may be a stranger's). A headless ally run has no pane.
		if (!headlessOn() && !(await svc.ref.proven())) {
			if (active.ended) return;
			c.n.slots--;
			svc.allies.delete(device);
			release();
			log.line("run-refused", { workspace: svc.ref.workspace, why: "seat", kind: "ally" });
			return;
		}
		if (active.ended) return;
		// The messages the run was admitted for are read again: one that another run took, or the holder dropped, while the checks above ran is not given out, and a run left with none starts no pane.
		const left = new Set(ledger.listed(identity).filter((x) => !kept(svc, x)));
		rec.admitted = items.filter((x) => left.has(x.id)).map((x) => x.id);
		if (!rec.admitted.length) {
			c.n.slots--;
			svc.allies.delete(device);
			release();
			log.line("ally-gone", { workspace: svc.ref.workspace, device, run: id, n: items.length });
			return;
		}
		if (headlessOn()) active.headless = true;
		else try {
			const lead = svc.ref.record().pane, dir = await svc.ref.cwd();
			rec.pane = await splitPane(lead, dir);
			// A listing that fails is read again: a run whose terminal is not known stays without a terminal, and where Herdr lists terminal ids `proofGate` then says `bind`: the pane is neither marked nor closed.
			for (let read = 0; read < 3 && active.terminal === undefined; read++) active.terminal = (await panes(c.o.run, svc.ref.workspace).catch(() => [])).find((p) => p.pane_id === rec.pane)?.terminal_id;
			rec.terminal = active.terminal;
			await markAllies(svc);
		} catch (cause) {
			if (active.ended) return;
			error("run-start", `${rec.id}: the pane could not be split: ${(cause as Error).message}`);
			noticeOf(svc, { id: `start-${rec.id}`, level: "warning", kind: "start", text: `An ally run could not start: ${(cause as Error).message}` });
			await c.hub.finish(active, "crashed", (cause as Error).message);
			return;
		}
		if (active.ended || c.n.stopped) return;
		byRun.set(id, active);
		log.line("run-start", { workspace: svc.ref.workspace, run: id, kind: "ally", device });
		c.hub.ensureWatcher();
		// The claim is waited for in the background: the next device's run starts meanwhile.
		void launch(active, `ally run · ${first.label} · ${id.slice(0, 8)}`).catch((cause: Error) => error("run-start", `${id}: ${cause.message}`));
	};
	/**
	 * Writes the tokens of the panes the service's ally runs live in (order.ts `allyKids`): `sb_role`, and the row's place, mark, branch and name in the net view. The tokens last 10 minutes and a run may last 20, so the
	 * tower's publish writes them again (`markAllies`); a pane that cannot be placed (Herdr does not know the tower) keeps its role alone. A failed write waits for the next one.
	 */
	const markAllies = async (svc: Svc, towerKey?: string | null) => {
		const live = [...svc.allies.values()].filter((a) => a.rec.pane && !a.ended);
		if (!live.length) return;
		const key = towerKey === undefined ? await svc.ref.towerKey().catch(() => undefined) : towerKey ?? undefined;
		const kids = key ? allyKids(key, live.map((a) => ({ pane: a.rec.pane, label: a.rec.deviceLabel ?? a.rec.device ?? "?" }))) : [];
		// Only a pane still in the terminal its run's split made is marked: after a Herdr restart an id may name a pane of the boss's own (F10).
		const listed = await panes(c.o.run, svc.ref.workspace).catch(() => undefined);
		for (const a of live) {
			if (!listed || !allyPaneGate(proofGate({ terminal: a.terminal, pane: listed.find((p) => p.pane_id === a.rec.pane) }))) continue;
			const kid = kids.find((k) => k.pane === a.rec.pane);
			await report(c.o.run, "pane", a.rec.pane, { sb_role: "ally", sb_order: kid?.order ?? null, sb_mark: kid?.mark ?? null, sb_indent: kid?.indent ?? null, sb_name: kid?.name ?? null }).catch(() => {});
		}
	};
	/** Whether an ally run's pane is ours to close now: only a pane still in the terminal its split made (typegate.ts `allyPaneGate`). After a Herdr restart (or for a run whose pane no terminal proves) it is never ours: the boss closes what is left. */
	const allyOurs = async (svc: Svc, a: Active, restart: boolean): Promise<boolean> => {
		if (restart) return false;
		try {
			const listed = (await panes(c.o.run, svc.ref.workspace)).find((p) => p.pane_id === a.rec.pane);
			return allyPaneGate(proofGate({ terminal: a.terminal, pane: listed }));
		} catch {
			return false;
		}
	};
	/** Whether an ally run's start may go on: the run lives, the tower's seat is proven, and the pane is still listed in the terminal its split made (a pane under that id in another terminal is a stranger's; RVSEAT5-F003). */
	const allyPaneHeld = async (a: Active): Promise<boolean> => {
		if (a.ended || a.unbound || !(await a.svc.ref.proven()) || a.ended) return false;
		const listed = await panes(c.o.run, a.svc.ref.workspace).catch(() => undefined);
		return !a.ended && !!listed && proofGate({ terminal: a.terminal, pane: listed.find((p) => p.pane_id === a.rec.pane) }) === "holds";
	};

	// --- timers (`wakeAfter`) -----------------------------------------------------------------------------------------------------------------------------------------

	/** One pending timer per workspace: a later one replaces it. */
	function schedule(svc: Svc, at: number, asked: string) {
		clearTimeout(svc.timer);
		writeTimer(slot, svc.ref.workspace, { at, asked });
		svc.timer = setTimeout(() => fire(svc), Math.max(0, at - now()));
		svc.timer.unref();
	}
	const fire = (svc: Svc) => {
		svc.timer = undefined;
		try {
			append(slot, svc.ref.record(), { kind: "timer", text: "The follow-up you asked for with wakeAfter is due.", at: iso(now()) });
			clearTimer(slot, svc.ref.workspace);
		} catch (cause) {
			// A full queue admitted nothing. Keep the original due time across a restart;
			// another wakeAfter or a detach cancels this retry as it does a regular timer.
			if (cause instanceof QueueFull) svc.timer = setTimeout(() => fire(svc), 60_000).unref();
			return error("timer", (cause as Error).message);
		}
		poke(svc);
	};
	return { allyPaneHeld, release, poke, allyOurs, markAllies, handBack, claimUntil, schedule, heldUntil, pokeAlly, proveEmpty };
}
