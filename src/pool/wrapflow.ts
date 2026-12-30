import { isDeepStrictEqual } from "node:util";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { asBoss } from "../autoscope.ts";
import { terminalOnlyOpts } from "../intercept.ts";
import { ENTRY, type Kit } from "../state.ts";
import type { Probe } from "../stillruns.ts";
import type { WrapDeps } from "../wrapup.ts";
import { cleanupReport } from "../wrapledger.ts";
import { backlogPlan, wrapReader, type WrapMode } from "./backlog.ts";
import { poolAtWrap } from "./wrap.ts";
import { checkObligations } from "./wrapobligations.ts";
import { type OpenWaits, openAtWrap } from "./wraptodos.ts";

const reply = (text: string, details: unknown) => ({ content: [{ type: "text" as const, text }], details });
type WrapReply = ReturnType<typeof reply>;
export interface AfterAnswer {
	accept(commit: () => Promise<WrapReply>, recheck: () => Promise<string[] | void>): Promise<WrapReply>;
	check(): void;
}
export type WrapRequest = { mode: WrapMode; summary?: string; command: true; backlog?: never }
	| { mode?: WrapMode; summary: string; command?: never; backlog?: string };
export interface WrapDelivery {
	cars?: string[];
	/** sb wraps a finished tab by itself (selfwrap.ts): why, and the todos it closed. */
	own?: { why: string; done: string[] };
	lead?: true;
	verify(): Promise<void>;
	accepted(): void;
	saved: string;
	command?: boolean;
}
interface Steps extends Pick<WrapDeps, "flushMoves" | "attended" | "reach" | "here"> {
	probe: Probe;
	name(): string;
	hold(refused?: boolean): void;
	approval(c: ExtensionContext, session: string): (() => Promise<void>) | undefined;
	refusal(text: string, command?: boolean): string | undefined;
	/** The todos of a main that sb can put away which wait (parkmain.ts). */
	waits?: OpenWaits;
	/** Why no dialog is needed: a tower opened this main, and closed it without the boss before the wrap did (docs/specs/2026-12-23-car-settle.md); not once the boss wrote in its pane. */
	towers(): boolean;
	finish(text: string, auto: boolean, unattended: boolean | "tower", notes: string, delivery?: WrapDelivery): Promise<ReturnType<typeof reply>>;
}

/** Both entry points ask once. Only the summary, disposition and verified receipt travel. */
export function wrapFlow(kit: Kit, d: Steps) {
	const { pi, cfg, guiDir, me, s } = kit;
	const read = wrapReader(kit);
	let askingPool: Promise<void> | undefined;
	return async (c: ExtensionContext, request: WrapRequest, signal?: AbortSignal, handoff?: Pick<WrapDelivery, 'cars' | 'own' | 'verify'>, afterAnswer?: AfterAnswer) => {
		const { mode, backlog, command, summary } = request;
		const retry = command ? "run /boss wrap again" : "call boss_wrap again";
		if (mode !== undefined && (mode !== "save" && mode !== "leave" || backlog !== undefined)) throw new Error("mode must be save or leave, without backlog");
		const line = command && summary === undefined ? undefined : (summary ?? "").replace(/\s+/g, " ").trim();
		const cwd = c.cwd ?? cfg.cwd(), session = c.sessionManager.getSessionId(), file = s.file, main = me();
		const preview = backlog === "preview", planning = backlog !== undefined || !!mode;
		const initialList = mode ? structuredClone(read(session)) : undefined;
		const check = () => {
			signal?.throwIfAborted();
			afterAnswer?.check();
			const refused = d.refusal(line ?? mode ?? "", command);
			if (refused) throw new Error(refused);
			if (command && !c.isIdle()) throw new Error("A turn is running; wrap after it ends");
			if (c.sessionManager.getSessionId() !== session || me() !== main || s.file !== file || (mode && c.sessionManager.getSessionFile() !== file) || (c.cwd ?? cfg.cwd()) !== cwd) throw new Error("stale session or project; preview again");
		};
		check();
		const running = async () => {
			const active = await d.probe.wrap();
			return [...(c.hasPendingMessages() ? ["messages wait in your queue: read them first"] : []), ...active];
		};
		const notReady = async () => [...(planning ? [] : await openAtWrap(kit, session, cwd, d.waits)), ...await running()];
		const poolRead = () => poolAtWrap(guiDir, main, file, s.branch(), cfg.now());
		const grant = handoff?.verify ?? (!planning && !s.autoOn() && d.attended?.() !== false ? d.approval(c, session) : undefined);
		const why = await notReady();
		const plan = async () => {
			const current = await backlogPlan(kit, session, cwd, mode ? line : summary, mode, read);
			if (mode && !isDeepStrictEqual(initialList, read(session))) throw new Error("The todo list changed. Choose again.");
			if (!mode && !preview && backlog !== current.token) throw new Error("stale backlog preview; use backlog: 'preview' again");
			return current;
		};
		if (preview) {
			const { pool, timed } = poolRead();
			const view = await plan().catch((e: Error) => { why.push(e.message); });
			if (view) why.push(...view.blockers);
			if (!c.hasUI && (pool || (!s.autoOn() && d.attended?.() !== false))) why.push("no terminal for required approval");
			const token = !why.length && view ? view.token : undefined;
			const next = token ? `To apply, repeat boss_wrap with the same summary and backlog: "${token}". Normal approval applies.` : `Blocked: ${why.join("; ")}`;
			return reply(["Preview only. Nothing moved or closed.", view?.preview, timed, pool, next].filter(Boolean).join("\n").slice(0, 48_000), { wrapped: false, blockers: why, ...(token && { backlog: token }) });
		}
		const cleanup = await cleanupReport(pi.events, session); // listed, never run
		let missing = "";
		const first = planning ? await plan() : undefined;
		if (first) why.push(...first.blockers);
		if (why.length) throw new Error(`Not ready to wrap up: ${why.join("; ")}.${cleanup ? `\n${cleanup}` : ""}`);
		check();
		const pending = () => {
			const held = d.flushMoves(cwd), { pool, timed } = poolRead();
			return { pool, timed, report: [mode ? first!.text : line, held, timed].filter(Boolean).join("\n"), notes: [held, timed, cleanup, missing].filter(Boolean).join("\n") };
		};
		const initial = pending(), { pool, report } = initial, title = `Wrap up ${d.name()}?`, question = `${report}\n\n${pool}`;
		// A later turn invalidates readiness, not the milestone or an already applied backlog move.
		let verifyDisposition: (() => void | Promise<void>) | undefined;
		const recheck = async () => {
			check();
			const active = await notReady();
			if (active.length) throw new Error(`Not ready to wrap up: ${active.join('; ')}`);
			await verifyDisposition?.();
			check();
		};
		const commit = (run: () => Promise<WrapReply>) => afterAnswer ? afterAnswer.accept(run, recheck) : run();
		const approved = (auto: boolean, unattended: boolean | "tower", asked: boolean) => commit(async () => {
			if (!asked && !first && !afterAnswer) return d.finish(report, auto, unattended, initial.notes);
			check();
			first?.check();
			const current = first ? await plan() : undefined;
			if (first && current && (current.token !== first.token || current.preview !== first.preview)) throw new Error("Wrap plan changed. Choose again.");
			const since = await notReady();
			check();
			const latest = pending();
			if (!asked && !(unattended === 'tower' ? d.towers() : unattended ? d.attended?.() === false : s.autoOn())) throw new Error('Automatic approval changed. Preview again.');
			if ((latest.pool && latest.pool !== pool) || (mode && latest.report !== report)) since.push("unclaimed pool work or its worktrees changed");
			if (current) since.push(...current.blockers);
			if (since.length) {
				const why = command ? "Wrap blocked after approval" : `${auto ? "Auto mode approved" : "The boss said yes"}, but while he was asked`;
				return reply(`${why}: ${since.join("; ")}. Nothing closed and nothing was sent: handle them, then ${retry}.`, { wrapped: false });
			}
			const authority = () => {
				check();
				if (c.hasPendingMessages()) throw new Error("messages wait in your queue: read them first");
				if (!asked && !(unattended === "tower" ? d.towers() : unattended ? d.attended?.() === false : s.autoOn())) throw new Error("Automatic approval changed. Preview again.");
				const now = poolRead();
				if ((now.pool && now.pool !== pool) || (mode && (now.pool !== pool || now.timed !== initial.timed))) throw new Error("Unclaimed pool work changed. Nothing closed.");
				if (mode) checkObligations(kit, session);
			};
			verifyDisposition = authority;
			if (!current) return d.finish(latest.report, auto, unattended, latest.notes);
			authority();
			const { receipt, reportedSave } = await current.apply();
			verifyDisposition = () => { authority(); receipt(); };
			const verify = async () => {
				const active = await running();
				if (active.length) throw new Error(active.join("; "));
				authority();
				return receipt();
			};
			const saved = await verify().catch((e: Error) => {
				throw new Error(`${current.moving ? "Backlog move committed. " : ""}Nothing closed: ${e.message}`);
			});
			return d.finish([latest.report, saved].filter(Boolean).join("\n"), auto, unattended, [saved, latest.notes].filter(Boolean).join("\n"), {
				saved, command, async verify() { await verify(); },
				accepted() {
					if (reportedSave && s.file === file && c.sessionManager.getSessionId() === session) pi.appendEntry(ENTRY, { reportedSave });
				},
			});
		});
		if (grant) {
			const verify = async () => {
				await grant();
				check();
				const held = poolRead();
				if (held.pool || held.timed) throw new Error("unclaimed pool work");
			};
			try { await verify(); } catch (error) { if (handoff) throw error; missing = `Lead request did not approve this wrap: ${(error as Error).message}.`; }
			if (!missing) return commit(async () => {
				verifyDisposition = verify;
				if (afterAnswer) await verify();
				return d.finish(report, false, false, initial.notes, { ...(handoff ? { cars: handoff.cars, own: handoff.own } : { lead: true as const }), saved: "", verify, accepted() {} });
			});
			check();
		}
		if (!pool && s.autoOn()) return approved(true, false, false);
		if (!pool && d.attended?.() === false) return approved(true, true, false);
		if (!pool && !mode && d.towers()) return approved(false, "tower", false);
		if (!c.hasUI) {
			if (!pool) throw new Error(`${missing && `${missing} `}This session has no terminal to ask the boss in`);
			d.hold();
			const request = mode ? `${report}\nUnclaimed posts need your decision in this main's terminal.` : question;
			if (s.saved.poolWrapAsked !== main) await (askingPool ??= d.reach.callTower(`For the boss: ${title}\n${request}`, undefined, true, "blocked").then(() => { pi.appendEntry(ENTRY, { poolWrapAsked: (s.saved.poolWrapAsked = main) }); }).finally(() => { askingPool = undefined; }));
			return reply(`The tower has your wrap question. The boss's answer arrives as a message. Claim, drop or reassign the posts as directed, then ${retry}. Nothing closed.`, { wrapped: false });
		}
		const confirm = [report, missing, first?.preview, pool && `\n${pool}`].filter(Boolean).join("\n");
		const ask = () => { check(); return c.ui.confirm(title, confirm, mode ? { ...terminalOnlyOpts(), signal } : undefined); };
		const yes = mode ? await asBoss(() => d.here(ask)) : pool ? await asBoss(ask) : await ask(), auto = !mode && !pool && s.autoOn();
		if (!yes && !auto) {
			d.hold(true);
			const no = command ? "Wrap cancelled. Nothing closed." : "The boss said not now: nothing closed. Keep this session open and do nothing more about wrapping up; sb does not ask again until you have worked again.";
			return reply([no, missing].filter(Boolean).join(" "), { wrapped: false });
		}
		return approved(auto, false, true);
	};
}
