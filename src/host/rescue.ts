import { coreClaims, coreHolder, incomplete, sameSession } from "../sbcore/facts.ts";
import { inCore } from "../sbcore/ids.ts";
import { idOfName, sessionHeader } from "../revive.ts";
import type { Session } from "../intercom/session.ts";
import { rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { type HerdrRun, type Pane, panes, type Sleep, waitFor } from "../herdr.ts";
import { artifacts } from "../netdata.ts";
import { loopRule, newTerminal, type Rescue, reopenedIn, RESCUE_HEAD } from "../straggler.ts";
import { readRecord, type StragglerRecord, updateRecord } from "../stragglerrecord.ts";
import { readMark } from "../workermark.ts";
import { lineageOf, runsOf } from "../stragglerscan.ts";
import { herdrOperations } from "../terminal/herdr.ts";
import type { TerminalOperations } from "../terminal/operations.ts";
import { shapeOf } from "./run-stop.ts";

// The rescue call (docs/specs/2026-12-01-straggler-rescue.md §3): sb's side of a `subagent_resume`. Before it runs, the two-pis guard (two pis on one session file corrupt it), widened so a pane a
// notice offered for adoption (`restored`, `idle-own`) is closed first, after its proof is checked again; the loop guard; and an adopter's import guard (closeout.ts). After it, the records:
// every offered run on that file is `rescued`, and the rescuing launcher's record notes the rescue for the loop rule. A resume no `offered` record names passes as it did.

const CLOSE_MS = 5000, EXIT_MS = 5 * 60_000;
const IDLE = ["idle", "done"];
export const NO_CONTROL = { block: true, reason: "This session does not control the subagent host." } as const;
export const LOOP_REFUSAL = "sb: it stopped twice right after a rescue; launch a new run with its task instead.";
export const foreignRefusal = (pane: string) => `sb: pane ${pane} runs that session file now, and two pis on one file corrupt it: do not resume it. Wait for its result, or ask it over intercom.`;

export interface RescueDeps {
	run: HerdrRun;
	sessions?(): Promise<Session[]>;
	terminal?: Pick<TerminalOperations, "closePane">;
	sleep: Sleep;
	now(): number;
	stateDir: string;
	file(): string | undefined;
	/** The heads an adopter took over, each with its lineage (closeout.ts). */
	heads?(): string[];
	/** Recheck after Herdr replies, before either adopting a pane or allowing the resume. */
	active(): boolean;
	/** The ids of the runs Maestro tracks now. */
	tracked(): Set<string>;
	/** The transcript entries of this session: a rescue that reported counts for no loop. */
	entries?(): readonly unknown[];
	/** An adopter's refusal of a rescue before its import (closeout.ts), or undefined. */
	importRefusal?(sessionPath: string): string | undefined;
	tell(text: string, level?: "info" | "warning"): void;
	windows?: boolean;
}

/** The rescues of `file` the records of `launchers` note, with when each stopped (its activity's last move, while Maestro no longer tracks it) and whether it reported. */
export function rescuesOf(launchers: string[], file: string, tracked: Set<string>, reported: (run: string) => boolean = () => false): Rescue[] {
	return launchers.flatMap((l) => (readRecord(l).rescues[file] ?? []).flatMap((x): Rescue[] => {
		const at = Date.parse(x.at);
		if (!Number.isFinite(at)) return [];
		let stoppedAt: number | undefined;
		try { if (!tracked.has(x.run)) stoppedAt = Math.max(at, statSync(join(artifacts(l), "subagent-activity", `${x.run}.json`)).mtimeMs); } catch { /* never started */ }
		return [{ at, reported: reported(x.run), ...(stoppedAt !== undefined ? { stoppedAt } : {}) }];
	}));
}

/** Whether a run reported in `entries`: a `subagent_result` or `subagent_ping` with its id and no error. */
export const reportedIn = (entries: readonly unknown[]) => (run: string) => entries.some((e) => {
	const x = e as { type?: string; customType?: string; details?: { id?: unknown; error?: unknown; errorMessage?: unknown; exitCode?: unknown } };
	return x.type === "custom_message" && (x.customType === "subagent_result" || x.customType === "subagent_ping") && x.details?.id === run && x.details.error === undefined && x.details.errorMessage === undefined && (x.details.exitCode === undefined || x.details.exitCode === 0);
});

const leftAt = (file: string) => { try { return statSync(file).mtimeMs; } catch { return undefined; } };

export function createRescue(d: RescueDeps) {
	const lineage = () => ((f) => (f ? lineageOf(d.stateDir, f, d.heads?.() ?? []) : []))(d.file());
	/** The `offered` entry of the lineage that names `pane` on `path`, with the launcher it is in and its run id. */
	const offeredOn = (files: string[], path: string, pane: string) => {
		for (const f of files) for (const [id, e] of Object.entries(readRecord(f).runs)) if (e.file === path && (e.state === "offered" || e.state === "adopting") && e.pane === pane) return { launcher: f, id, entry: e };
		return undefined;
	};

	// A dead run has no adoptable pane. Its launch note or script can still name its host.
	function mayBeCore(path: string, never: boolean) {
		const places = lineage().flatMap(file => {
			const { runs, notes } = readRecord(file);
			return [...Object.entries(runs).filter(([, r]) => r.file === path).flatMap(([id, r]) => [r.pane, notes[id]?.pane]),
				...runsOf(file, d.now()).filter(r => r.session === path).map(r => r.surface)].filter(Boolean);
		});
		return never ? !places.length || places.some(p => !/^(?:w[\w-]+:)?p[\w-]+$/.test(p!)) : places.some(inCore);
	}

	/** The pane of a run on `path` that Herdr restarted with a pi in it and did not name the session of yet. */
	async function unnamed(path: string, all: Pane[]): Promise<string | undefined> {
		for (const file of lineage()) {
			const { notes } = readRecord(file);
			for (const r of runsOf(file, d.now())) {
				const p = r.session === path ? all.find((x) => x.pane_id === r.surface && !x.agent_session?.value) : undefined;
				if (!p || !newTerminal({ surface: r.surface, noted: notes[r.id], pane: { pane: p.pane_id, terminal: p.terminal_id, shape: "unknown" } })) continue;
				if ((await shapeOf(d.run, p.pane_id, r.script, d.windows)) === "plain") return p.pane_id;
			}
		}
		return undefined;
	}

	/** Whether the pane `p` still is the run's adoptable pane: its own restored pane (plain pi alone, a new terminal), or its own script, idle or done. */
	async function proven(launcher: string, id: string, p: Pane, rec: StragglerRecord): Promise<boolean> {
		const r = runsOf(launcher, d.now()).find((x) => x.id === id);
		if (!r || !IDLE.includes(p.agent_status ?? "")) return false;
		const shape = await shapeOf(d.run, p.pane_id, r.script, d.windows);
		if (shape === "script") return !r.autoExit;
		const mark = readMark(r.session);
		if (mark?.main && mark.run === id) return false; // the boss made it a main
		return Boolean(reopenedIn({ surface: r.surface, noted: rec.notes[id], panes: [{ pane: p.pane_id, ...(p.terminal_id ? { terminal: p.terminal_id } : {}), shape }], ...(mark?.run === id ? { worker: { terminal: mark.terminal } } : {}) }));
	}

	/** The block of a `subagent_resume` call, or undefined to let it through. */
	async function call(input: unknown): Promise<{ block: true; reason: string } | undefined> {
		if (!d.active()) return NO_CONTROL;
		const path = (input as { sessionPath?: unknown } | undefined)?.sessionPath;
		if (typeof path !== "string") return undefined;
		// The refusals that close nothing come first: a pane is never closed for a call that is refused after (SR-F007).
		const own = d.file();
		if (own && loopRule(rescuesOf(lineage(), path, d.tracked(), reportedIn(d.entries?.() ?? [])), d.now())) return { block: true, reason: LOOP_REFUSAL };
		const refused = d.importRefusal?.(path);
		if (refused) return { block: true, reason: refused };
		// A reopened worker that ended by itself meanwhile: until the look reads its `.exit` (stragglers.ts), a new run on this file would take that for its own end.
		// One that lies there longer is read by nobody any more; what it reported is the last message of the session that is resumed.
		const left = leftAt(`${path}.exit`);
		if (left !== undefined && lineage().some((f) => Object.values(readRecord(f).runs).some((e) => e.file === path && ["offered", "watching", "adopting"].includes(e.state)))) {
			if (d.now() - left < EXIT_MS) return { block: true, reason: "sb: that run just ended by itself, and its report comes to you within seconds. Read it first; resume the run after it if there is more to do." };
		}
		const all = await panes(d.run).catch(() => d.run.core ? undefined : [] as Pane[]);
		const unknown = { block: true, reason: "sb: cannot confirm this file is free in core and the broker; do not resume it yet." } as const;
		if (!all) return unknown;
		const holders = all.filter((p) => p.agent_session?.value === path);
		const id = "coreRead" in all ? sessionHeader(path)?.id ?? idOfName(path) : undefined;
		if ("coreRead" in all) {
			const sessions = await d.sessions?.().catch(() => undefined);
			if (incomplete(all) && mayBeCore(path, all.coreRead === "never")) return unknown;
			if (coreClaims(all)?.some(r => sameSession(r, path, id) && (incomplete(all) || !holders.some(p => p.pane_id === r.pane)))) return unknown;
			if (!sessions || !id || sessions.some(s => s.id === id && !holders.some(p => p.pane_id === s.herdrLocation?.paneId))) return unknown;
		}
		if (!holders.length) {
			const pane = await unnamed(path, all);
			if (pane) return { block: true, reason: `sb: Herdr restarted pane ${pane}, a pi runs there, and Herdr does not say yet which session it is: most likely this very run, and two pis on one file corrupt it. Do not resume it now. If it goes on, its report comes to you; else ask again in a minute.` };
		}
		if (!d.active()) return NO_CONTROL;
		const files = holders.length ? lineage() : [];
		for (const holder of holders) {
			const offered = holders.length === 1 ? offeredOn(files, path, holder.pane_id) : undefined;
			if (!offered) return { block: true, reason: foreignRefusal(holder.pane_id) };
			if (!(await proven(offered.launcher, offered.id, holder, readRecord(offered.launcher)))) return { block: true, reason: `sb: pane ${holder.pane_id} runs that session file and no longer shows the proof that it is the run's own idle pane (a plain pi alone in a new terminal, or its own script, idle), so it is not closed: do not resume it now.` };
			if (!d.active()) return NO_CONTROL;
			updateRecord(offered.launcher, (r) => void (r.runs[offered.id] = { ...offered.entry, state: "adopting", at: new Date(d.now()).toISOString() }));
			try { await (d.terminal ?? herdrOperations(d)).closePane(holder.pane_id); } catch (error) { return { block: true, reason: `sb: could not close pane ${holder.pane_id}, which runs that session file: ${(error as Error).message}. Do not resume it while it runs.` }; }
			if (!d.active()) return NO_CONTROL;
			const gone = await waitFor(d.sleep, async () => {
				const next = await panes(d.run).catch(() => all);
				return !coreHolder(next, path, id, holder.pane_id) && !next.some(p => p.pane_id === holder.pane_id);
			}, CLOSE_MS, 250);
			if (!d.active()) return NO_CONTROL;
			if (!gone) return { block: true, reason: `sb: pane ${holder.pane_id} was asked to close and is still open after 5 s; two pis on one file corrupt it, so do not resume it yet.` };
		}
		if (left !== undefined && d.now() - left >= EXIT_MS) rmSync(`${path}.exit`, { force: true }); // only a call that goes through
		return undefined;
	}

	/** After a `subagent_resume`: a started rescue marks the lineage's offered runs on that file `rescued` and notes the rescue for the loop rule; a failed one leaves them offered. */
	function result(event: { toolName: string; input: unknown; details?: unknown; isError?: boolean }): void {
		if (event.toolName !== "subagent_resume" || !d.active()) return;
		const { sessionPath: path, message } = (event.input ?? {}) as { sessionPath?: unknown; message?: unknown }, det = event.details as { id?: unknown; error?: unknown } | undefined, own = d.file();
		if (typeof path !== "string" || !own) return;
		const at = new Date(d.now()).toISOString(), ok = !event.isError && typeof det?.id === "string" && det.error === undefined, files = lineage();
		let offered = false;
		for (const f of files) {
			const rec = readRecord(f), hits = Object.entries(rec.runs).filter(([, e]) => e.file === path && (e.state === "offered" || e.state === "adopting" || e.state === "closed-out"));
			if (!hits.length) continue;
			offered = true;
			if (ok) updateRecord(f, (r) => hits.forEach(([id, e]) => void (r.runs[id] = { ...e, state: "rescued", at, rescuedBy: det!.id as string })));
		}
		if (ok && (offered || (typeof message === "string" && message.startsWith(RESCUE_HEAD)))) updateRecord(own, (r) => void (r.rescues[path] = [...(r.rescues[path] ?? []), { at, run: det!.id as string }].slice(-8)));
		else if (!ok && offered) d.tell(`Straw Boss: the rescue of ${path} did not start${typeof det?.error === "string" ? ` (${det.error})` : ""}; it stays offered, and the main may call it again.`, "warning");
	}
	/** What the lost paragraph (lost.ts) adds for a run of this session: auto-exit off for an interactive run, and the loop rule. */
	function lostFacts(l: { id?: string; file: string }): { autoExit?: false; looping?: boolean } {
		const own = d.file(), run = own && l.id ? runsOf(own, d.now()).find((r) => r.id === l.id) : undefined;
		return { ...(run && !run.autoExit ? { autoExit: false as const } : {}), ...(loopRule(rescuesOf(lineage(), l.file, d.tracked(), reportedIn(d.entries?.() ?? [])), d.now()) ? { looping: true } : {}) };
	}
	return { call, result, lostFacts, active: d.active };
}
