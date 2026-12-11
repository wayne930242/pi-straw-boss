import { asBoss } from "./autoscope.ts";
import { poolAtWrap } from "./pool/wrap.ts";
import { mainName } from "./closeoutrule.ts";
import type { NormalEnd } from "./closing.ts";
import { Type } from "typebox";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { armWake, idleClock as clockOf, idleWake, idleWakes } from "./idlewake.ts";
import {timeBlocked,untilOf} from './pool/timeblock.ts';
import { engaged, watchEngaged } from "./engaged.ts";
import { todosOf } from "./items.ts";
import { heldHere } from "./hold.ts";
import { HELD_NUDGE, NUDGE_TEXT, WORKER_NUDGE, WRAP_DESCRIPTION } from "./moments.ts";
import type { Reach } from "./reach.ts";
import { noteLedger } from "./server/ledger.ts";
import type { Control } from "./closemain.ts";
import { dropWrapped, markWrapped } from "./roles.ts";
import { ENTRY } from "./state.ts";
import type { Kit } from "./state.ts";
import { createProbe, type ProbeDeps } from "./stillruns.ts";
import { snapshotOfBranch } from "./todo.ts";
import { cleanupReport, openTodoReport } from "./wrapledger.ts";

// Idle wrap-up (docs/specs/2026-11-25-idle-wrap-up.md, part 1; boss 2026-11-25): a coordinator or integrator main that entered sb's workflow (engaged.ts; boss 2026-12-05) idle 30 minutes is asked once whether its work is done (the nudge, an idle wake of idlewake.ts),
// and `boss_wrap` asks the boss in this pane before it reports and closes the session as /boss close does. Auto mode and unattended devices approve without a dialog unless the main posted pool work nobody has taken.
// A standing main has no end, so no nudge and no boss_wrap: its own wake (idlewake.ts `armWake`) tells it to re-arm what it minds. Each call is a `wrap` event of the ledger (server/ledger.ts).

export const CLOSE_WRAPPED = "boss_close_wrapped", CLOSE_WRAPPED_DESCRIPTION = "Close a main of this device, of any workspace, that sent its wrap milestone (boss_wrap) but is still open: asks it to quit as /boss close would. Refused for a main that sent none, and while it has a running turn, a queued message, an open dialog, a monitor, or a subagent.";
export const IDLE_MS = 30 * 60_000, WORKER_IDLE_MS = 15 * 60_000, SUMMARY_MAX = 800, WRAP_MESSAGE = "straw-boss-wrap";

/** The nudge's idle clock (idlewake.ts). */
export const idleClock = (now: () => number, idleMs = IDLE_MS) => clockOf(now, idleMs);

export interface WrapDeps extends ProbeDeps {
	reach: Pick<Reach, "callTower" | "send">;
	flushMoves(cwd: string): void;
	closeSelf(keepPane: boolean, normal?: NormalEnd): string | undefined;
	duty(): string;
	remote(): boolean;
	/** Whether a person sits at this device (link/runtime.ts `attended`); an unattended device has no boss to ask, so boss_wrap approves without a dialog (boss 2026-12-02). */
	attended?(): boolean;
	/** The close-main channel (closemain.ts): `register` so this main's tower or the device's standing main may close it after its milestone, and `closeMain` for boss_close_wrapped. */
	control?: Pick<Control, "register" | "closeMain">;
	/** Looked at first each minute (rotclose.ts): true when this session is an old main that handed over, which gets no nudge. */
	first?(ctx: ExtensionContext): Promise<boolean>;
}

export function createWrapUp(kit: Kit, d: WrapDeps) {
	const { pi, cfg, s, me, role, guiDir } = kit, name = () => mainName([pi.getSessionName(), s.ownName, s.info.tab], me()), held = () => heldHere(guiDir, cfg.now()) !== undefined; // a held box words the nudge and the wake apart (docs/specs/2026-11-26-device-hold.md)
	const note = (why: string) => noteLedger(guiDir, { kind: "wrap", id: me(), session: me(), workspace: s.at?.workspaceId, why }, cfg.now(), (text) => kit.tell(text, "warning"));
	const noted = <T extends { details: unknown }>(how: Promise<T>) => how.then((r) => { const o = r.details as { wrapped?: boolean; auto?: boolean }; note(o.wrapped ? (o.auto ? "auto-wrapped" : "wrapped") : "refused"); return r; }, (error: unknown) => { note("refused"); throw error; });
	const probe = createProbe({ cfg, s, me }, d); // what still runs for this session (stillruns.ts)
	const nudge = idleWake(cfg.now, { idleMs: IDLE_MS, eligible: () => (d.duty() === "coordinator" || d.duty() === "integrator") && engaged(kit), ready: async () => !(await probe.nudge()).length, customType: WRAP_MESSAGE, text: () => (held() ? HELD_NUDGE : NUDGE_TEXT), underAuto: true });
	const worker = idleWake(cfg.now, { idleMs: WORKER_IDLE_MS, eligible: () => d.duty() === "worker", ready: async () => !(await probe.strict()).length, customType: WRAP_MESSAGE, text: WORKER_NUDGE, underAuto: true, forLink: true });
	watchEngaged(kit); // the nudge waits for the session to enter sb's workflow (engaged.ts; boss 2026-12-05)
	const look = idleWakes(kit, [nudge, armWake(cfg.now, d.duty, probe, held), worker], d.first);

	type Ctx = Pick<ExtensionContext, "hasUI" | "hasPendingMessages"> & { sessionManager?: { getSessionId(): string } };
	const sessionOf = (c: Ctx) => { try { return c.sessionManager?.getSessionId() ?? me(); } catch { return me(); } };
	/** Why this call may not wrap up at all, in the order the checks run; `text` is the summary as one line. */
	const refusal = (text: string): string | undefined => {
		if (s.isTower || role() === "tower") return "A tower does not wrap up: it ends with its runs";
		if (role() === "train") return "A train does not wrap up: it ends with its milestone report and the tower closes it";
		if (role() !== "main") return "Only a tab's main agent wraps up; a chatter's work ends with its main's";
		if (s.remoteOrigin || d.remote()) return "A teammate's turn cannot wrap up this main";
		if (d.duty() === "standing") return "A standing main has no end: only the boss closes it (/boss close)";
		if (d.duty() === "worker") return "A worker ends with its one call_tower why: milestone, its final report: the tower closes it then";
		if (s.openedBy?.startsWith("link:")) return `A main opened for a teammate's device (${s.openedBy.slice(0, 40)}) is closed by that device's stop or the tower, not by boss_wrap`;
		if (!text || text.length > SUMMARY_MAX) return `summary is required: one paragraph of 1 to ${SUMMARY_MAX} characters`;
	};
	/** What would be lost by closing: asked before the boss is, and again after his yes, since the dialog may stand for hours (a message queued, a monitor a parallel call started; RV-F001). */
	const notReady = async (c: Ctx) => {
		const open = (todosOf(snapshotOfBranch(s.branch())) ?? []).filter((t) => t.status !== "completed"), ledger = open.length ? await openTodoReport(pi.events, sessionOf(c), open) : undefined; // per todo, what its completion lacks (wrapledger.ts)
		return [...(open.length ? [`open todos ${open.map((t) => `#${t.id}${timeBlocked(untilOf(t.until),cfg.now())?` (blocked until ${t.until})`:''}`).join(", ")}: complete or delete each (a task you reported blocked to its owner: delete it)${ledger ? `; ${ledger}` : ""}`] : []), ...(c.hasPendingMessages() ? ["messages wait in your queue: read them first"] : []), ...(await probe.wrap())];
	};
	/** Approved and nothing runs: the milestone, the opener, the board, the close. */
	const finish = async (text: string, auto: boolean, unattended = false, cleanup?: string) => {
		const line = `${name()} (session ${me()}) wrapped up, ${unattended ? "the unattended device approving" : auto ? "auto mode approving" : "the boss agreeing"}: ${text}`;
		try { await d.reach.callTower(line, undefined, false, "milestone"); } catch (error) {
			return reply(`The tower did not take the wrap-up milestone (${(error as Error).message}): nothing closed. Try boss_wrap again later.`, { wrapped: false });
		}
		// The milestone is sent: from now on the workspace's tower or the device's standing main may close this main, whoever opened it, should its own close not end it (closemain.ts; boss 2026-12-02).
		pi.appendEntry(ENTRY, { wrapped: (s.saved.wrapped = cfg.now()) });
		if (s.file) try { markWrapped(guiDir, s.file, s.saved.wrapped); } catch { /* the entry above keeps it for the next record this session writes */ }
		try { d.control?.register(); } catch { /* no pi-intercom channel: the close is asked and goes unanswered, and says so */ }
		const opener = s.openedBy && !s.openedBy.includes(":") ? s.openedBy : undefined;
		const told = opener ? (await d.reach.send(opener, line).catch(() => ({ status: "failed" }))).status === "sent" : undefined;
		const refused = d.closeSelf(false, "wrap"); // a normal end: no close-out (closing.ts)
		if (refused) return (dropWrapped({ pi, s, guiDir }), reply(`Told the tower, but the session did not close: ${refused}`, { wrapped: false })); // RV-F001: it works on, so nobody else closes it
		return reply(`Wrapped up: the tower has your summary${opener ? (told ? ", and so does the session that asked for this main" : `; the session that asked for this main (${opener}) did not take it`) : ""}: your board line goes with this session, which quits when this turn ends and its pane closes: end your turn now.${cleanup ? `\n${cleanup}` : ""}`, { wrapped: true, ...(auto && { auto }) });
	};

	let closer = false, askingPool: Promise<void> | undefined;
	// RV-F001: a turn after the wrap's is new work: the main is no longer done, and the mark goes.
	pi.on("agent_start", () => dropWrapped({ pi, s, guiDir }));
	// boss_close_wrapped is registered with the net tools and active only for a standing main (as sb_ward follows its role, wardtool.ts).
	pi.on("before_agent_start", () => {
		if (!closer) return;
		const active = pi.getActiveTools(), want = role() === "main" && !s.isTower && d.duty() === "standing" ? [...new Set([...active, CLOSE_WRAPPED])] : active.filter((n) => n !== CLOSE_WRAPPED);
		if (want.length !== active.length) pi.setActiveTools(want);
	});
	return {
		look,
		/** What still runs for this session: a dialog, monitor, loop, watch, or subagent, or a pane Herdr shows blocked; a read that fails counts as running. */
		running: probe.strict,
		/** The same reads split for boss_rotate: the awaits, then a verdict with no await (stillruns.ts). */
		probe,
		/** `boss_wrap`, with the net tools of a joined session that is no tower. */
		addTool() {
			pi.registerTool({
				name: "boss_wrap", label: "boss_wrap", description: WRAP_DESCRIPTION,
				parameters: Type.Object({ summary: Type.String({ description: `What this session finished: one paragraph, at most ${SUMMARY_MAX} characters.` }) }),
				execute: (_id, { summary }, _signal, _update, c) => noted((async () => {
					const text = summary.replace(/\s+/g, " ").trim(), refused = refusal(text);
					if (refused) throw new Error(refused);
					const why = await notReady(c), cleanup = await cleanupReport(pi.events, sessionOf(c)); // listed, never run (wrapledger.ts)
					if (why.length) throw new Error(`Not ready to wrap up: ${why.join("; ")}.${cleanup ? `\n${cleanup}` : ""}`);
					const pending = () => (d.flushMoves(c.cwd ?? cfg.cwd()), poolAtWrap(guiDir, me(), s.file, s.branch()));
					const pool = pending(), title = `Wrap up ${name()}?`, question = `${text}\n\n${pool}`;
					if (!pool && s.autoOn()) return finish(text, true, false, cleanup);
					if (!pool && d.attended?.() === false) return finish(text, true, true, cleanup);
					if (!c.hasUI) {
						if (!pool) throw new Error("This session has no terminal to ask the boss in");
						nudge.clock.hold();
						if (s.saved.poolWrapAsked !== me()) await (askingPool ??= d.reach.callTower(`For the boss: ${title}\n${question}`, undefined, true, "blocked").then(() => { pi.appendEntry(ENTRY, { poolWrapAsked: (s.saved.poolWrapAsked = me()) }); }).finally(() => { askingPool = undefined; }));
						return reply("The tower has your wrap question. The boss's answer arrives as a message. Claim, drop or reassign the posts as directed, then call boss_wrap again. Nothing closed.", { wrapped: false });
					}
					const yes = pool ? await asBoss(() => c.ui.confirm(title, question)) : await c.ui.confirm(title, text), auto = !pool && s.autoOn();
					if (!yes && !auto) return (nudge.clock.hold(), reply("The boss said not now: nothing closed. Keep this session open and do nothing more about wrapping up; sb does not ask again until you have worked again.", { wrapped: false }));
					const since = await notReady(c), latest = pending();
					if (latest && latest !== pool) since.push("unclaimed pool work or its worktrees changed");
					if (since.length) return reply(`${auto ? "Auto mode approved" : "The boss said yes"}, but while he was asked: ${since.join("; ")}. Nothing closed and nothing was sent: handle them, then call boss_wrap again.`, { wrapped: false });
					return finish(text, auto, false, cleanup);
				})()),
			});
			if (closer || !d.control) return;
			closer = true;
			const control = d.control;
			pi.registerTool({
				name: CLOSE_WRAPPED, label: CLOSE_WRAPPED, description: CLOSE_WRAPPED_DESCRIPTION, defaultActive: false,
				parameters: Type.Object({ main: Type.String({ description: "The main's intercom name or session id." }) }),
				execute: async (_id, { main }) => {
					if (s.isTower || role() !== "main" || d.duty() !== "standing") throw new Error("Only the device's standing main closes a wrapped main; a tower uses boss_close_main");
					if (s.remoteOrigin || d.remote()) throw new Error("A teammate's turn cannot close a main of this device");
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
