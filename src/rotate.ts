import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { briefText, prepareBrief, rotationParameters, writeBrief } from './transfer/brief.ts';
import { clean } from "./board.ts";
import { writeCarry } from "./carry.ts";
import { CLAIMS, claimHistory, type Mark, recordOf } from "./claims.ts";
import type { MainKind } from "./duty.ts";
import type { Fork } from "./fork.ts";
import { forkTaken } from "./forktext.ts";
import { handoverSnapshot, owesList, writeHandoverTodos } from "./handovertodo.ts";
import type { SessionManager } from '@earendil-works/pi-coding-agent';
import { eligibility } from './transfer/eligibility.ts';
import { moveHolds } from "./link/holds.ts";
import { liveSource, survey } from './transfer/source.ts';
import { recovery, ROTATE_COMMAND, saveRotation } from './transfer/rotation.ts';
import { rotationPrompt } from './transfer/text.ts';
import { manualWaits } from './transfer/waits.ts';
export { rotationPrompt, ROTATE_COMMAND };
import { FORK_OWED_ENTRY, owedOf } from "./owed.ts";
import { markHandedOver } from "./roles.ts";
import { ROTATE_MESSAGE } from "./rotatestart.ts";
import { noteLedger } from "./server/ledger.ts";
import { bossWrote, ENTRY, type Kit, type Rotation } from "./state.ts";
import { boundTickets, ticketsLine } from "./teamwork.ts";
import { snapshotOfBranch } from "./todo.ts";
import { type Topic, topicsDir, writeTopic } from "./topic.ts";
import { steerKept } from "./host/result-delivery.ts";

// boss_rotate (docs/specs/2026-11-30-boss-rotate.md): a main rotates its session in its own pane. The tool checks and schedules; it hands pi the line `/sb-rotate <token>`, which pi runs as an extension command
// (never a prompt, never the editor), and the command waits for the turn's end, checks again, and calls pi's own `ctx.newSession`. Its `setup` writes the new session's state; rotatestart.ts is the new session's side.

export const BOSS_ROTATE_DESCRIPTION =
	"Main: prefer a fresh session in this pane at a major task change before auto-compaction. Call with reason alone, then add brief or an existing handoff path.";

export interface RotateDeps {
	/** What still runs for this session (stillruns.ts): `gather` does the awaits (the watch list, Herdr's panes); `verdict` reads the dialogs, monitors and loops then, with no await; a read that failed counts. */
	probe: { gather(): Promise<unknown>; verdict(facts: never, transferring?: boolean, verified?: ReadonlySet<string>): string[] };
	parkingBusy?(): boolean;
	reportTo?():string|undefined;
	remote(): boolean;
	topics: { current(): Topic | undefined };
	forks: { ready(ctx?: unknown): Promise<{ forks: Fork[]; kept: string[] }>; pass(forks: readonly Fork[], to: string): { went: Fork[]; kept: string[] } };
	/** The main steps down at once, before newSession (membership.ts `resign`), and claims the tab again as any session does when the rotation stops before pi's teardown. */
	membership: { resign(): void; reclaim(): Promise<{ promoted: boolean; text: string }> };
}
interface Scheduled { token: string; handoff: string; note?: string; reason: string; forks: Fork[]; kept: string[]; /** The list is owed to the new session: written, or its export failed (G2). */ carry?: boolean }
type Ctx = { isIdle?(): boolean; hasPendingMessages?(): boolean; cwd?: string; ui?: { notify?(text: string, level?: string): void } };
type CommandCtx = Ctx & { waitForIdle?(): Promise<void>; newSession?(o: { parentSession?: string; setup?: (sm: SessionManager) => Promise<void> }): Promise<{ cancelled: boolean }> };
export function createRotate(k: Kit, d: RotateDeps) {
	const { pi, cfg, s, me, guiDir } = k, { callerRefusal, blockers, canAdvise, canAdviseHandover } = eligibility(k, d);
	let scheduled: Scheduled | undefined, underWay = false, torn = false, registered = false;
	const shown = new Set<string>(); // the tickets whose team_work reminder this session showed
	pi.on("session_shutdown", () => void (torn = true));
	const tickets = () => boundTickets(pi, handoverSnapshot(snapshotOfBranch(s.branch())).data?.tasks);
	const regular = (path: string) => { try { return lstatSync(path).isFile(); } catch { return false; } };
	const check = (ctx: Ctx | undefined, handoff: string | undefined, facts: unknown, held?: ReturnType<typeof survey>, reservation?: string) => {
		const caller = callerRefusal(reservation);
		if (caller) return caller;
		let plan: ReturnType<typeof survey>;
		try { plan = held ?? survey(k); } catch (e) { return `Not rotated: ${String(e)}`; }
		if (plan.active && !s.file) return 'Not rotated: unresolved monitor custody without a persisted session file';
		const blocking = blockers(ctx, facts, plan.active, plan.verified);
		if (s.saved.successor?.main) return `Not rotated: this main handed over to session ${s.saved.successor.main} already, and its work is that session's`;
		if (s.saved.handoverFrom) return `Not rotated: you took over from session ${s.saved.handoverFrom} and have not told it yet: tell it with call_peer (to: caller) first`;
		if (handoff !== undefined && !regular(handoff)) return `Not rotated: the handoff file ${handoff} does not exist (or is no regular file): write it first`;
		if (blocking.length) return `Not rotated: ${blocking.join("; ")}. Wait for it to finish before calling boss_rotate again`;
		const bound = tickets(), unseen = bound.filter((t) => !shown.has(t));
		if (unseen.length) return (unseen.forEach((t) => shown.add(t)), `Not rotated yet: check that the handoff names the tickets.${ticketsLine(bound)} Then call boss_rotate again with the same handoff.`);
		return plan;
	};
	/** The old session stays: its model hears why at once, in a message that starts a turn. `back`: its claim of the tab again, when it had stepped down; a session that took the tab meanwhile keeps it. */
	const stay = (why: string, back?: { promoted: boolean; text: string }) => {
		const role = !back || back.promoted ? "This session stays the tab's main and" : `This session stepped down for the rotation and could not take the tab back (${clean(back.text, 200)}); it`;
		try { steerKept(pi, { customType: ROTATE_MESSAGE, content: `sb: the rotation did not happen: ${why}. ${role} still owns everything it had (its topic, forks, owed replies, held devices and wait cards). Call boss_rotate again once that is settled.`, display: true }, { triggerTurn: true }); } catch { /* the session is gone already */ }
	};
	const back = async (why: string) => {
		stay(why, await d.membership.reclaim().catch((error) => ((s.rotating = false), { promoted: false, text: (error as Error).message })));
	};

	/** `setup` of pi's newSession: the old session is torn down, so only the plain data gathered before is used; every write is its own, and one that fails is named in the first message. */
	function handOn(sm: SessionManager, p: Scheduled & { restored?: true; todosPath?: string; transferId?: string; waits: string; through: number; claims: ReturnType<typeof recordOf> }, o: { from: string; file?: string; name: string; pane: string; tab: string; workspace: string; duty?: MainKind; lead?: string; openedBy?: string; bossWrote?: true; topic?: Topic; owed: ReturnType<typeof owedOf>; now: number }) {
		const to = sm.getSessionId(), problems: string[] = [];
		const step = (what: string, write: () => unknown) => { try { write(); } catch (error) { problems.push(`${what} (${clean((error as Error).message, 160)})`); } };
		if (o.topic) step("your topic", () => writeTopic(topicsDir(guiDir), { ...o.topic!, session: to }));
		const forks = d.forks.pass(p.forks, to);
		if (!p.transferId) step("the devices you held", () => moveHolds(join(guiDir, "link"), o.now, o.from, to));
		if (!p.transferId && o.file) step("the old session's role record", () => markHandedOver(guiDir, o.file!, { at: o.now, to, tab: o.tab, pane: o.pane, rotated: true }));
		if (p.carry && !p.restored) step("the todo carry", () => writeCarry(guiDir, to, { from: o.from, ...(o.file ? { fromFile: o.file } : {}), ...(p.todosPath ? { todosPath: p.todosPath } : {}), at: o.now })); // the guard sb-carry holds new todos until the import (carry.ts)
		if (!p.transferId) noteLedger(guiDir, { kind: "handover", id: to, session: o.from, workspace: o.workspace, why: "rotate" }, o.now, () => {});
		const forkText = [...(forks.went.length ? [forkTaken({ name: o.name, id: o.from }, forks.went)] : []), ...p.kept, ...forks.kept].join(" ");
		const prompt = rotationPrompt({ restored: p.restored, ...(p.note && { note: p.note }), waits: p.waits, name: o.name, from: o.from, reason: p.reason, handoff: p.handoff, ...(p.todosPath ? { todosPath: p.todosPath } : {}), ...(o.file ? { fromFile: o.file } : {}), carry: Boolean(p.carry), ...(o.duty ? { duty: o.duty } : {}), forks: forkText, problems });
		const rotation: Rotation = { ...(p.restored && { live: true }), ...(p.transferId && { transferId: p.transferId, to }), from: o.from, name: o.name, ...(o.file ? { file: o.file } : {}), pane: o.pane, tab: o.tab, at: o.now, prompt };
		try {
			if (o.name) sm.appendSessionInfo?.(o.name);
			sm.appendCustomEntry(ENTRY, { rotation, ...(p.through && { manualThrough: p.through }), ...(o.duty ? { duty: o.duty, dutyFrom: null, dutyWhy: `rotated from session ${o.from}`, dutyAt: o.now, ...(o.lead ? { lead: { project: o.lead, at: o.now } } : {}) } : {}), ...(o.openedBy ? { openedBy: o.openedBy, openedPane: o.pane } : {}), ...(o.bossWrote && { bossWrote: true }) });
			sm.appendCustomEntry(CLAIMS, { carried: { from: o.from, ...p.claims } } satisfies Mark);
			if (o.owed.length) sm.appendCustomEntry(FORK_OWED_ENTRY, { owes: o.owed.map(({ id, from, at, text, tower }) => ({ id, from, at, text, tower })) });
		} catch (error) {
			if (p.restored) throw error;
			process.stderr.write(`straw-boss: the new session of ${o.from} did not take sb's entries: ${(error as Error).message} ${p.transferId ? recovery(o.from, p.transferId, to) : ''}\n`);
		}
		return rotation;
	}

	async function run(p: Scheduled, c: CommandCtx) {
		if (typeof c.newSession !== "function" || typeof c.waitForIdle !== "function") return stay("this pi cannot replace its session from an extension command (ctx.newSession)");
		await c.waitForIdle();
		const checked = check(c, p.handoff, await d.probe.gather());
		if (typeof checked === 'string' || c.isIdle?.() === false) return stay(typeof checked === 'string' ? checked.replace(/^Not rotated: /, '') : 'a new turn started');
		const snapshot = snapshotOfBranch(s.branch()), manual = manualWaits(snapshot); // export again at the turn's end (F003)
		let todosPath: string | undefined, carry = true; // a failed export still owes the list: the first message names the session file's import (G2)
		try { const t = writeHandoverTodos(p.handoff, snapshot); [todosPath, carry] = [t.path ?? undefined, owesList(t)]; } catch { /* no file: the first message says so */ }
		const now = cfg.now(), claims = recordOf(claimHistory()(s.branch(), now)), from = me(), o = { from, ...(s.file ? { file: s.file } : {}), name: pi.getSessionName() || s.ownName || from.slice(0, 8), pane: s.at.paneId, tab: s.at.tabId, workspace: s.at.workspaceId, ...(s.duty ? { duty: s.duty } : {}), ...(s.lead ? { lead: s.lead } : {}), ...(s.openedBy ? { openedBy: s.openedBy } : {}), ...(bossWrote(s) && { bossWrote: true as const }), owed: owedOf(s.branch(), from, now), now };
		const topic = d.topics.current();
		let transferId: string | undefined, asked = false, resigned = false;
		let boxes: ReturnType<NonNullable<typeof s.boxes>['rotation']>;
		let command: ReturnType<NonNullable<typeof s.command>["rotation"]>;
		const live = checked.inventory && liveSource(k, checked.inventory, checked.monitor, checked.active, p.handoff);
		const rollback = async (why: string): Promise<void> => {
			delete s.fence?.switching;
			try {
				if (live) await live.abort();
				else if (transferId) {
					const failure = checked.monitor.abort(transferId);
					if (failure) throw new Error(failure);
					saveRotation(pi, s, null); s.fence = undefined;
				}
			} catch (e) {
				const fence = s.fence ??= { reason: `Rotation recovery only: ${String(e)}` };
				fence.retry = () => rollback(why);
				return k.tell(`${fence.reason} ${String(e)} Use /sb-rotate retry to verify withdrawal.`, 'error');
			}
			return resigned ? back(why) : stay(why);
		};
		try {
			if (live) {
				transferId = await live.prepare();
				const final = check(c, p.handoff, await d.probe.gather(), checked, transferId);
				if (typeof final === 'string' || c.isIdle?.() === false) return rollback(typeof final === 'string' ? final : 'a new turn started');
				live.check();
			} else if (checked.active) {
				transferId = checked.monitor.prepare();
				s.fence = { id: transferId, reason: recovery(from, transferId) };
				saveRotation(pi, s, { from, file: o.file!, transferId });
			}
			if (s.fence) s.fence.switching = true;
			boxes = s.boxes?.rotation();
			command = s.command?.rotation();
			resigned = true;
			d.membership.resign(); // inside the try (rotate review round 4, F009): a throw here is a stop before the teardown, rolled back as one; nothing awaits between it and newSession
			asked = true;
			const out = await c.newSession({ ...(o.file ? { parentSession: o.file } : {}), setup: async sm => {
				const write = () => handOn(sm, { ...p, claims, carry, ...manual, ...(live && { restored: true }), ...(transferId && { transferId }), ...(todosPath ? { todosPath } : {}) }, { ...o, ...(topic ? { topic } : {}) });
				if (live) live.bind(sm, write); else write();
				boxes?.pass(sm.getSessionId());
				command?.pass(sm.getSessionId());
			} });
			if (out?.cancelled && !torn) return rollback("pi cancelled the new session (an extension's session_before_switch refused it)");
		} catch (error) {
			if (!torn) return rollback(`${asked ? "pi could not start the new session" : resigned ? "this main could not step down" : "rotation preparation failed"}: ${clean((error as Error).message, 200)}`);
			process.stderr.write(`straw-boss: the rotation of session ${from} failed after pi ended it: ${(error as Error).message} ${live ? 'Do not reclaim or replay commands. Verify the same transfer with the tower.' : transferId ? recovery(from, transferId) : ''}\n`);
		} finally { boxes?.finish(torn); command?.finish(torn); }
	}

	pi.registerCommand(ROTATE_COMMAND, {
		description: "sb's own step of boss_rotate; retry verifies a pending transfer in this runtime",
		handler: async (args, ctx) => {
			if (args.startsWith('retry ')) return s.fence?.receiving && args === `retry ${s.fence.id}` ? s.fence.retry?.() : undefined;
			if (args.trim() === 'retry' && s.fence) return s.fence.retry ? s.fence.retry() : k.tell(s.fence.reason, 'error');
			const p = scheduled;
			if (!p || args.trim() !== p.token) return void (ctx as Ctx).ui?.notify?.("sb: no rotation of this session is scheduled here; a main schedules one with boss_rotate.", "info");
			[scheduled, underWay] = [undefined, true];
			try { await run(p, ctx as CommandCtx); } finally { underWay = false; }
		},
	});
	const available = () => !torn && !underWay && !scheduled;
	return {
		pending: () => Boolean(scheduled || underWay),
		canAdvise: () => available() && canAdvise(),
		canAdviseHandover: () => available() && canAdviseHandover(),
		addTool() {
			if (registered) return;
			registered = true;
			pi.registerTool({
				name: "boss_rotate", label: "boss_rotate", exposure: 'deferred', description: BOSS_ROTATE_DESCRIPTION, parameters: rotationParameters(),
				execute: async (_id, { handoff, reason, brief }, _signal, _update, ctx) => {
					const caller = callerRefusal();
					if (caller) throw new Error(caller);
					const why = reason.replace(/\s+/g, " ").trim(), bound = tickets();
					if (!why || why.length > 200) throw new Error("reason is required: one line of 1 to 200 characters");
					const note = briefText(brief, handoff);
					if (handoff === undefined && !note) {
						bound.forEach((t) => shown.add(t));
						return { content: [{ type: "text" as const, text: `No rotation yet.${ticketsLine(bound)} ${prepareBrief}` }], details: { prepared: true } };
					}
					const existing = handoff === undefined || isAbsolute(handoff) ? handoff : resolve((ctx as Ctx)?.cwd ?? process.cwd(), handoff);
					if (underWay) throw new Error("A rotation of this session is under way: wait for it");
					const no = check(ctx as Ctx, existing, await d.probe.gather());
					if (typeof no === 'string') throw new Error(no);
					if (typeof pi.sendUserMessage !== "function") throw new Error("This pi cannot run a command for a tool (pi.sendUserMessage), which boss_rotate needs");
					const path = existing ?? writeBrief(guiDir, note!);
					let todos: ReturnType<typeof writeHandoverTodos>;
					try { todos = writeHandoverTodos(path, snapshotOfBranch(s.branch())); } catch (error) { todos = { written: false, path: null, count: 0, reason: String(error) }; }
					const made = await d.forks.ready(ctx);
					// A schedule that pi never ran (the line went nowhere) is replaced: the newest call is the one that counts.
					const p: Scheduled = (scheduled = { token: randomUUID(), handoff: path, ...(note && { note }), reason: why, forks: made.forks, kept: made.kept });
					pi.sendUserMessage(`/${ROTATE_COMMAND} ${p.token}`, { expandPromptTemplates: true });
					const what = todos.written ? `Wrote ${todos.count} tasks to ${todos.path}; sb exports the final snapshot when the turn ends.` : `No todos file written (0 tasks exported): ${todos.reason}.`;
					return { content: [{ type: "text" as const, text: `sb rotates this session once this turn ends, so end your turn now and start nothing more (sb checks custody and refuses a watch or unverified subagent): pi starts a fresh session in this pane under your name and kind, with your topic, forks and owed replies, and its first message names ${path}. ${what}${made.kept.length ? ` ${made.kept.join(" ")}` : ""}` }], details: { scheduled: true, handoff: path, todos } };
				},
			});
		},
	};
}
export type Rotate = ReturnType<typeof createRotate>;
