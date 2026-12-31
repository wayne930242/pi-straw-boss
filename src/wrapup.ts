import { wrapFlow, type WrapDelivery, type WrapRequest } from "./pool/wrapflow.ts";
import type { WrapMode } from "./pool/backlog.ts";
import type { Here } from "./heremark.ts";
import { mainName } from "./closeoutrule.ts";
import type { NormalEnd } from "./closing.ts";
import { Type } from "typebox";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { armWake, idleClock as clockOf, idleWake, idleWakes, type Wake } from "./idlewake.ts";
import { engaged, watchEngaged } from "./engaged.ts";
import { heldHere } from "./hold.ts";
import { leadWrap } from "./leadwrap.ts";
import { AWAY_NUDGE, HELD_NUDGE, NUDGE_TEXT, STOPPED_NUDGE, WORKER_NUDGE, WRAP_DESCRIPTION } from "./moments.ts";
import { standing, STOP_MS } from "./rest.ts";
import { tasksOf } from "./restfacts.ts";
import { bossInput } from "./waitparking.ts";
import { capTasksOf } from "./capacity.ts";
import { tidy } from "./tidy.ts";
import { snapshotOfBranch } from "./todo.ts";
import { ledgerOfBranch } from './todo/replay.ts';
import { ridingLinks } from './todo/handed.ts';
import { waitsInQueue } from './queued.ts';
import { todoDeadlines } from "./todoledger.ts";
import type { Reach } from "./reach.ts";
import { noteLedger } from "./server/ledger.ts";
import type { Control } from "./closemain.ts";
import { dropWrapped, recordWrapped } from "./roles.ts";
import { bossWrote, type Kit } from "./state.ts";
import { createProbe, type ProbeDeps } from "./stillruns.ts";
import { parkMain, RETRY_MS } from './parkmain.ts';
import { localTime } from './parkboard.ts';
import { finishedWaiting } from './selfwrap.ts';

// Idle wrap-up (docs/specs/2026-11-25-idle-wrap-up.md): a nudge is not permission to wrap. Only boss_wrap reports and closes.

export const CLOSE_WRAPPED = "boss_close_wrapped", CLOSE_WRAPPED_DESCRIPTION = "Close an idle main of this device only after its boss_wrap milestone. With request: true instead, the project lead asks a coordinator to wrap itself; this closes nothing.";
export const IDLE_MS = 30 * 60_000, WORKER_IDLE_MS = 15 * 60_000, SUMMARY_MAX = 800, WRAP_MESSAGE = "straw-boss-wrap";

export const idleClock = (now: () => number, idleMs = IDLE_MS) => clockOf(now, idleMs);

// The next minute look still has a full minute for delivery before ADE shows the stop.
const EARLY_MS = STOP_MS - 2 * 60_000;
/** The nudge's own message keeps the free ids across a reload. A status edit or another agent's reply alone is no new work. */
function sameStop(branch: readonly unknown[], free: string) {
	for (let i = branch.length - 1; i >= 0; i--) {
		const e = branch[i] as { type?: string; customType?: string; details?: { stopped?: string } } | undefined;
		if (bossInput(e)) return false;
		if (e?.type === "custom_message" && e.customType === WRAP_MESSAGE && e.details?.stopped) return e.details.stopped === free;
	}
	return false;
}

export interface WrapDeps extends ProbeDeps {
	past?(at: number, summary: string): void;
	here: Here;
	parked?(): boolean;
	reach: Pick<Reach, "callTower" | "read">;
	flushMoves(cwd: string): string;
	questions?(): Promise<string[]>;
	sentHere?(): string[];
	closeSelf(keepPane: boolean, normal?: NormalEnd, beforeQuit?: () => boolean): string | undefined;
	duty(): string;
	reportTo?():string|undefined;
	stopReport?(device:string,main:string,request?:boolean):Promise<string>;
	remote(): boolean;
	/** Whether a person sits at this device (link/runtime.ts `attended`); an unattended device has no boss to ask, so boss_wrap approves without a dialog (boss 2026-12-02). */
	attended?(): boolean;
	/** The close-main channel (closemain.ts): `register` so this main's tower or the device's standing main may close it after its milestone, and `closeMain` for boss_close_wrapped. */
	control?: Pick<Control, "register" | "closeMain">;
	factory?: import("./factorychannel.ts").FactoryChannel;
	/** Looked at first each minute (rotclose.ts): true when this session is an old main that handed over, which gets no nudge. */
	first?(ctx: ExtensionContext): Promise<boolean>;
}

export function createWrapUp(kit: Kit, d: WrapDeps) {
	const { pi, cfg, s, me, role, guiDir } = kit, name = () => mainName([pi.getSessionName(), s.ownName, s.info.tab], me()), held = () => heldHere(guiDir, cfg.now()) !== undefined; // a held box words the nudge and the wake apart (docs/specs/2026-11-26-device-hold.md)
	const note = (why: string) => noteLedger(guiDir, { kind: "wrap", id: me(), session: me(), workspace: s.at?.workspaceId, why }, cfg.now(), (text) => kit.tell(text, "warning"));
	const noted = <T extends { details: unknown }>(how: Promise<T>) => how.then((r) => { const o = r.details as { wrapped?: boolean; auto?: boolean; pending?: boolean }; if (!o.pending) note(o.wrapped ? (o.auto ? "auto-wrapped" : "wrapped") : "refused"); return r; }, (error: unknown) => { note("refused"); throw error; });
	const probe = createProbe({ cfg, s, me }, d); // what still runs for this session (stillruns.ts)
	const refusals = new Set<string>();
	pi.on('session_start', () => refusals.clear());
	pi.on('agent_start', () => refusals.clear());
	const refused = (error: unknown) => {
		const reason = String(error instanceof Error ? error.message : error).slice(0, 300);
		// The event ledger stores the category only. The reason belongs in this tab.
		if (!refusals.has(reason)) { refusals.add(reason); note('refused'); kit.tell(`Not closed: ${reason}`, 'warning'); }
		return false;
	};
	const lead = leadWrap(kit, d, probe), parking = parkMain(kit, d, probe, name, refused);
	let parkHint: string | undefined;
	const ready = async (ctx: ExtensionContext): Promise<boolean> => {
		if (drafting()) return false;
		const read = () => { const snapshot = snapshotOfBranch(s.branch()), deadlines = todoDeadlines(snapshot), open = capTasksOf(snapshot).filter(t => t.status !== "completed"); return { open, due: open.some(t => (deadlines.get(t.id) ?? 0) <= cfg.now()) }; };
		if (!read().due && parking.stillTold(held() ? 'held' : 'alone') || (await probe.nudge(parking.eligible())).length) return false;
		const { open, due } = read();
		if (!due && parking.holdsHint()) return false; // only work that is due outweighs a question
		const onHold = held(), hint = await parking.hint(ctx, onHold ? 'held' : 'alone');
		if (drafting() || onHold !== held()) return false;
		parkHint = hint ? onHold || due ? `${ordinary()} ${hint}` : hint : undefined;
		if (parkHint) return true;
		if (hint === false) return false; // sb parks this tab by itself
		return due || lead.nudge(open.length > 0, nudge.clock.dueAt());
	};
	const ordinary = () => held() ? HELD_NUDGE : s.autoOn() || !s.hasUI || !d.attended?.() || s.remoteOrigin || d.remote() ? AWAY_NUDGE : NUDGE_TEXT;
	const text = () => { if (parkHint) parking.hinted(); return parkHint ?? ordinary(); };
	let settled = false;
	pi.on("agent_settled", () => void (settled = true));
	const early = async (ctx: ExtensionContext) => {
		const local = () => s.hasUI && d.attended?.() && !s.remoteOrigin && !d.remote() && !s.isTower && !s.isTrain && !s.stopped && !s.saved.successor && !s.saved.wrapped && !held();
		if (!d.ask || !local()) return;
		const branch = s.branch(), free = standing(tasksOf(snapshotOfBranch(branch)) ?? [], cfg.now()).free.map(t => t.id).sort((a, b) => a - b).join(",");
		if (!free) return;
		if (sameStop(branch, free)) return false as const;
		// Left to the half-hour wake: a stop from before this start, or every tab of a restart would wake in one minute; and a turn that failed on his message, which only that wake takes up again.
		if (!settled || parking.barrier(false) === "unanswered") return;
		const busy = () => wrapping || parking.requested() || d.parked?.() || drafting() || parking.barrier(false);
		if (busy()) return false as const;
		const session = me(), epoch = parking.generation();
		const reply = await d.ask({ cmd: "asks-rows", session, idle: true }, { start: "never" }).catch(() => undefined);
		if (!reply?.ok || typeof reply.stopped !== "number" || cfg.now() - reply.stopped < EARLY_MS) return;
		if ((await probe.nudge()).length || waitsInQueue(guiDir, session, s.file, cfg.now())) return parking.eligible() ? undefined : false as const;
		const help = await parking.hint(ctx, 'early');
		if (!local() || busy() || epoch !== parking.generation() || session !== me()) return false as const;
		return { content: help ? `${STOPPED_NUDGE} ${help}` : STOPPED_NUDGE, details: { stopped: free } };
	};
	const nudge = idleWake(cfg.now, { idleMs: IDLE_MS, canPark: parking.eligible, eligible: () => (d.duty() === "coordinator" || d.duty() === "integrator") && engaged(kit), early: { after: EARLY_MS, check: early }, ready, customType: WRAP_MESSAGE, text, underAuto: true });
	pi.on("message_start", ({ message }) => {
		if (bossInput(message.role === "custom" ? { ...message, type: "custom_message" } : { type: "message", message })) nudge.clock.spoke();
	});
	const worker = idleWake(cfg.now, { idleMs: WORKER_IDLE_MS, eligible: () => d.duty() === "worker", ready: async () => !(await probe.strict()).length, customType: WRAP_MESSAGE, text: WORKER_NUDGE, underAuto: true, forLink: true });
	watchEngaged(kit); // the nudge waits for the session to enter sb's workflow (engaged.ts; boss 2026-12-05)
	// Todos to settle go first, also beside a monitor or a loop (tidy.ts). Without one the wake's own rule decides.
	const chores = tidy(kit), tidied = (w: Wake): Wake => ({ ...w, ready: async (ctx) => await chores.found() || w.ready(ctx), text: () => chores.take() ?? (typeof w.text === "function" ? w.text() : w.text) });
	const wakes = [tidied(nudge), tidied(armWake(cfg.now, d.duty, probe, held)), worker];
	const look = idleWakes(kit, wakes, async c => parking.leaving() || await d.first?.(c) || parking.again() || await afterReceipt(c) || await finished(c) || !wrapping && !held() && await parking.byItself(c));

	const refusal = (text: string, command = false): string | undefined => {
		if (s.isTower || role() === "tower") return "A tower does not wrap up: it ends with its runs";
		if (role() === "train") return "A train does not wrap up: it ends with its milestone report and the tower closes it";
		if (role() !== "main") return "Only a tab's main agent wraps up; a chatter's work ends with its main's";
		if (s.remoteOrigin || d.remote()) return "A teammate's turn cannot wrap up this main";
		if (s.command?.held()) return "Hand over the command center or give it up with boss_duty command: false before wrapping up";
		if (d.duty() === "standing") return "A standing main has no end: only the boss closes it (/boss close)";
		if (d.duty() === "worker") return "A worker ends with its one call_tower why: milestone, its final report: the tower closes it then";
		if (s.openedBy?.startsWith("link:")&&s.openedBy!==`link:${d.reportTo?.()}`) return `A main opened for a teammate's device (${s.openedBy.slice(0, 40)}) is closed by that device's stop or the tower, not by ${command ? "/boss wrap" : "boss_wrap"}`;
		if (s.closing) return "This session is already closing";
		if (!text || text.length > SUMMARY_MAX) return `summary is required: one paragraph of 1 to ${SUMMARY_MAX} characters`;
	};
	const ridingLinksHere = () => ledgerOfBranch(s.branch())?.tasks.flatMap(ridingLinks).filter(l => l.startsWith('car:')) ?? [];
	const receiptsOf = async (session: string) => {
		const reply = await d.ask?.({ cmd: 'cars-rows', session, handoffs: true, sent: d.sentHere?.() }, { start: 'never' });
		if (reply?.ok && Array.isArray(reply.receipts)) return reply.receipts as { id: string; app: string; head: string; ticket: string; landed: boolean }[];
	};
	const finish = async (text: string, auto: boolean, unattended: boolean | "tower" = false, cleanup?: string, delivery?: WrapDelivery) => {
		const epoch = parking.generation();
		const current = () => { if (epoch !== parking.generation()) throw new Error('The session changed or received new input'); };
		const { saved, command, own } = delivery ?? {}, alone = !!(delivery?.cars || own); // nobody asked for it in this tab
		await parking.checkBoss({ automatic: alone });
		// A normal wrap can beat the first idle look. Retain the same receipts for a possible return.
		const cars = delivery?.cars ?? (await receiptsOf(me()).catch(() => undefined))?.filter(r => !r.landed).map(r => r.id);
		current();
		parking.requireReply(alone);
		const line = `${name()} (session ${me()}) wrapped up, ${own ? `sb closed it by itself at ${localTime(cfg.now())}: ${own.why}` : delivery?.cars ? 'its cars handed over' : delivery?.lead ? "the project lead requesting a clean wrap" : unattended === "tower" ? "its work done" : unattended ? "the unattended device approving" : auto ? "auto mode approving" : "the boss agreeing"}: ${text}`;
		try { await d.reach.callTower(line, undefined, false, "milestone", { wrapped: true }); } catch (error) {
			const retry = saved ? `${saved} Retry ${command ? "/boss wrap save with the same summary" : "the same request"}.` : `Try ${command ? "/boss wrap" : "boss_wrap"} again later.`;
			return reply(`The tower did not take the wrap-up milestone (${(error as Error).message}): nothing closed. ${retry}`, { wrapped: false });
		}
		const sent = (reason: string) => reply(`Milestone sent to the tower, but the session did not close: ${reason}. ${saved ?? ""} Resolve the blocker and use /boss close; do not send the milestone again.`, { wrapped: false });
		try {
			current();
			if (unattended === "tower" && !towers()) throw new Error("the boss is writing in this pane");
			delivery?.accepted();
			if (delivery) await delivery.verify();
			current();
			// Only a main whose milestone was accepted may be closed by the tower or standing main.
			const at = cfg.now();
			recordWrapped(kit, at);
			d.past?.(at, text);
			try { d.control?.register(); } catch { /* no pi-intercom channel: the close is asked and goes unanswered, and says so */ }
			parking.requireReply(alone);
			const refused = d.closeSelf(false, 'wrap', parking.beforeQuit(alone)); // a normal end: no close-out (closing.ts)
			if (refused) throw new Error(refused);
			if (s.closing && cars?.length) s.closing.handedCars = cars;
			if (s.closing && own) s.closing.own = { at: cfg.now(), ...own };
			const closing = command ? ". This pane is closing." : ": your board line goes with this session, which quits when this turn ends and its pane closes: end your turn now.";
			return reply(`Wrapped up: the tower has your summary${closing}${cleanup ? `\n${cleanup}` : ""}`, { wrapped: true, ...(auto && { auto }) });
		} catch (error) {
			if (s.saved.wrapped) dropWrapped({ pi, s, guiDir });
			return sent((error as Error).message);
		}
	};

	/** Text he typed and has not sent: closing now would lose it. */
	const drafting = () => { try { return s.hasUI && !!s.ui?.getEditorText().trim(); } catch { return false; } };
	const towers = () => !!s.openedBy && !s.openedBy.startsWith("link:") && !bossWrote(s) && !drafting();
	const flow = wrapFlow(kit, { ...d, probe, name, refusal, finish, towers, waits: parking.waitsAtWrap, approval: lead.approval, hold: (refused) => { nudge.clock.hold(); if (refused) lead.hold(); } });
	let closer = false, wrapping = false;
	const wrap = async (c: ExtensionContext, request: WrapRequest, signal?: AbortSignal) => {
		if (wrapping) throw new Error("A wrap is already in progress");
		wrapping = true;
		try {
			const pending = parking.requested();
			if (pending === 'wrap') return reply(parking.standing(), { pending: true });
			if (pending) throw new Error(`Cancel the pending ${pending} with park:false before wrapping`);
			await parking.checkBoss();
			const later = parking.afterAnswer(c);
			if (!later && request.backlog !== 'preview') parking.requireReply();
			const result = flow(c, request, signal, undefined, later && { check: later.check, accept: (run, recheck) => later.accept(() => noted(run()), async () => {
				await recheck();
				return (await receiptsOf(me()).catch(() => undefined))?.filter(r => !r.landed).map(r => r.id); // a car sent in the turn after the milestone closes with the tab too
			}) });
			return await (request.backlog === "preview" && request.mode === undefined ? result : noted(result));
		} finally { wrapping = false; }
	};
	/** Only the server's receipts for this ledger authorize a silent wrap. Check again on both sides of the milestone. */
	async function afterReceipt(c: ExtensionContext) {
		if (!d.ask || !s.file || s.closing || s.saved.wrapped || wrapping || parking.requested() || role() !== 'main' || d.duty() !== 'coordinator' || !c.isIdle() || c.hasPendingMessages() || refusal('receipt') || held() || drafting()) return false;
		const riding = ridingLinksHere();
		if (!riding.length && !d.sentHere?.().length) return false;
		const session = me();
		const receipts = await receiptsOf(session).catch(error => { refused(error); return undefined; });
		if (!receipts?.length || !riding.every(link => receipts.some(r => `car:${r.head}`.startsWith(link)))) return false;
		const approval = lead.approval(c, session, receipts);
		const barrier = parking.barrier(true);
		if (!approval || barrier === 'idle' || barrier === 'recent' || barrier === 'command') return false;
		if (wrapping || s.closing || session !== me() || !c.isIdle() || c.hasPendingMessages()) return false;
		wrapping = true;
		try {
			parking.requireReply(true);
			const action = await parking.afterReceipt(c);
			if (action !== 'done') return action === 'parking';
			const verify = async () => {
				await parking.checkBoss({ strict: true, automatic: true });
				if (JSON.stringify(await receiptsOf(session)) !== JSON.stringify(receipts) || held() || drafting() || waitsInQueue(guiDir, session, s.file, cfg.now())) throw new Error('Handoff or queue changed');
				await approval(); parking.requireReply(true);
			};
			const summary = receipts.map(r => `Handed over ${r.ticket} at ${r.head}`).join('; ').slice(0, SUMMARY_MAX);
			const result = await flow(c, { summary }, undefined, { cars: receipts.filter(r => !r.landed).map(r => r.id), verify });
			if (!(result.details as { wrapped?: boolean }).wrapped) throw new Error(result.content[0]?.text ?? 'wrap refused');
			note('wrapped'); return true;
		} catch (error) { return refused(error); }
		finally { wrapping = false; }
	}
	let nextTry = -Infinity;
	pi.on("agent_start", () => { nextTry = -Infinity; });
	/** The waits ended and every todo is closed: wrap without a dialog (selfwrap.ts). Each condition of an ordinary wrap still holds; one that refuses says nothing here, and the idle nudge follows as before. */
	async function finished(c: ExtensionContext) {
		if (cfg.now() < nextTry || !s.file || s.closing || s.saved.wrapped || wrapping || parking.requested() || !parking.eligible() || !c.isIdle() || c.hasPendingMessages() || held() || drafting() || parking.barrier(true)) return false;
		if (ridingLinksHere().length || d.sentHere?.().length) return false; // its cars close it (afterReceipt)
		const done = finishedWaiting(s.branch());
		if (!done) return false;
		nextTry = cfg.now() + RETRY_MS;
		const session = me(), approval = lead.approval(c, session, []);
		if (!approval) return false;
		wrapping = true;
		try {
			const verify = async () => {
				await parking.checkBoss({ strict: true, automatic: true });
				if (held() || drafting() || waitsInQueue(guiDir, session, s.file, cfg.now())) throw new Error('A draft, a hold or a queue place came up');
				await parking.vouched([]);
				await approval(); parking.requireReply(true);
			};
			const summary = `Done: ${done.join('; ')}`.slice(0, SUMMARY_MAX);
			const result = await flow(c, { summary }, undefined, { own: { why: 'its waits ended and every todo is closed', done }, verify });
			if ((result.details as { wrapped?: boolean }).wrapped) { note('auto-wrapped'); return true; }
			nextTry = Infinity; // the tower may have the milestone: only a new turn tries again
			return refused(new Error(result.content[0]?.text ?? 'wrap refused'));
		} catch { return false; }
		finally { wrapping = false; }
	}
	// RV-F001: a turn after the wrap's is new work: the main is no longer done, and the mark goes.
	pi.on("agent_start", () => { if (!s.closing?.quitRequested) dropWrapped({ pi, s, guiDir }); });
	// boss_close_wrapped is registered with the net tools and active only for a standing main (as sb_ward follows its role, wardtool.ts).
	pi.on("before_agent_start", () => {
		if (!closer) return;
		const active = pi.getActiveTools(), want = role() === "main" && !s.isTower && d.duty() === "standing" ? [...new Set([...active, CLOSE_WRAPPED])] : active.filter((n) => n !== CLOSE_WRAPPED);
		if (want.length !== active.length) pi.setActiveTools(want);
	});
	return {
		look, refusal, onlyWaits: parking.allWait, commandStarted: parking.command, wrappedGuard: parking.beforeQuit(false), ownWake: () => wakes.forEach(w => w.clock.ownTurn()),
		async command(c: ExtensionContext, mode: WrapMode, summary?: string) {
			const result = await wrap(c, { command: true, mode, summary }, c.signal);
			kit.tell(result.content[0]!.text);
		},
		/** What still runs for this session: a dialog, monitor, loop, watch, or subagent, or a pane Herdr shows blocked; a read that fails counts as running. */
		running: probe.strict,
		/** The same reads split for boss_rotate: the awaits, then a verdict with no await (stillruns.ts). */
		probe,
		/** `boss_wrap`, with the net tools of a joined session that is no tower. */
		addTool() {
			pi.registerTool({
				name: "boss_wrap", label: "boss_wrap", description: WRAP_DESCRIPTION,
				executionMode: "sequential",
				parameters: Type.Object({ park: Type.Optional(Type.Unknown()), summary: Type.Optional(Type.String()), mode: Type.Optional(Type.Unsafe<WrapMode>(Type.String({ enum: ["save", "leave"] }))), backlog: Type.Optional(Type.String()) }),
				execute: async (_id, { park, summary, mode, backlog }, signal, _update, c) => {
					const one = park === undefined, plain = mode === undefined && backlog === undefined;
					if (one && !(plain && !wrapping && parking.waitsOnly())) return wrap(c, { summary: summary ?? '', mode, backlog }, signal);
					if (!plain || wrapping || s.remoteOrigin || d.remote()) throw new Error('Use park in a local turn, without mode or backlog');
					return reply(await parking.request(c, one ? {} : park, { summary, ...(one && { one }) }), { parked: park !== false });
				},
			});
			if (closer || !d.control) return;
			closer = true;
			const control = d.control;
			pi.registerTool({
				name: CLOSE_WRAPPED, label: CLOSE_WRAPPED, description: CLOSE_WRAPPED_DESCRIPTION, defaultActive: false,
				parameters: Type.Object({ device:Type.Optional(Type.String()),main: Type.String({ description: "The main's intercom name or session id." }), request: Type.Optional(Type.Boolean()) }),
				execute: async (_id, { main, request,device }) => {
					if (s.isTower || role() !== "main" || d.duty() !== "standing") throw new Error("Only the device's standing main closes a wrapped main; a tower uses boss_close_main");
					if (s.remoteOrigin || d.remote()) throw new Error("A teammate's turn cannot close a main of this device");
					if(device!==undefined){if(!d.stopReport)throw Error('link is not running');return reply(await d.stopReport(device,main,request),{device,main,closed:false});}
					if (request) {
						const id = await lead.request(main.trim());
						return reply(`Wrap requested from ${id}. Its main checks for a clean wrap within 30 minutes. Nothing closed.`, { main: id, requested: true, closed: false });
					}
					control.register();
					const closed = await control.closeMain(main.trim(), { wrapped: true });
					return reply(closed.text, closed);
				},
			});
		},
	};
}
const reply = (text: string, details: unknown) => ({ content: [{ type: "text" as const, text }], details });
export type WrapUp = ReturnType<typeof createWrapUp>;
