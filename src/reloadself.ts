import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { panes } from "./herdr.ts";
import { subagents } from "./netdata.ts";
import { armedLoop } from "./armedloop.ts";
import { ENTRY, type Kit } from "./state.ts";

// A session's own part of the reload pass (docs/specs/2026-12-09-command-center.md §5, How a session is reloaded): the sb server asks through the session's bridge (bridge.ts `reload`); this sb checks the
// guards again here, in process and at the moment (a turn, a queued message, a dialog, words in the editor, a subagent, a monitor or loop), and when none holds it queues its own `/boss-reload <token>`
// once pi has settled. That command calls `ctx.reload()`: nothing is typed into the pane, so a draft is never touched. The new runtime finds the record this one left and tells the server through the
// bridge (`reloaded`, with the pass and the version it came from), and leaves one line in the session's context. A tower, a tower run, and a subagent never reload this way.

export const RELOAD_COMMAND = "boss-reload";
/** A record older than this is not this reload's. */
const RECORD_MS = 10 * 60_000;

export interface ReloadAsk { pass: string; armed: boolean; deadline?: number; note?: string; noteOnly?: boolean; movePid?: number }
/** What the bridge reads of its session at the moment of the ask. */
export interface InProcess { busy: boolean; queued: boolean; dialog: boolean; /** The editor's text; undefined when it cannot be read. */ editor: string | undefined; monitors: number }
/** What the bridge tells the hub of this session's sb, with every list it relays. */
export interface SbFacts { pi?:string; version: string; start: string; /** Its monitors and loops go on over a reload (pi-todo-monitor 0.3.0). */ keeps?: true; reloaded?: { pass: string; from: string } }
/** `register` adds its pi event handlers: the composition root calls it after the train's sign, which must be the first `session_start` handler (trainguard.ts `registerTrainSigns`). */
export interface ReloadSelf { pending?(): boolean; ask(a: ReloadAsk, f: InProcess): Promise<{ accepted: boolean; reason?: string }>; facts(): SbFacts; register(): void }

/**
 * `refusal`: why this session never reloads this way (a tower run), or undefined. `changed`: told when its facts change at a start (the bridge relays them again). `subagents` and `loops` replace the reads of
 * Herdr's panes and pi-loop-monitor's folder, for tests.
 */
export function createReloadSelf(kit: Kit, d: { refusal?(): string | undefined; changed?(): void; subagents?(): Promise<number>; loops?(deadline: number | undefined, keeps: boolean, monitors: number): boolean } = {}): ReloadSelf {
	const { pi, cfg, s, me, guiDir } = kit, file = () => join(guiDir, "reload-self", `${me().replace(/[^\w-]/g, "_")}.json`);
	let scheduled: { token: string; sent: boolean } | undefined, settled = true, start = "startup", reloaded: SbFacts["reloaded"];
	let reloading = false;
	const kids = d.subagents ?? (async () => { const all = await panes(cfg.run); return subagents(all.find((p) => p.pane_id === s.at?.paneId), all, cfg.now()).filter((r) => !r.ended).length; });
	const loops = d.loops ?? ((deadline, keeps, monitors) => armedLoop(join(homedir(), ".pi", "loops"), me(), cfg.now(), { deadline: deadline ?? Infinity, keeps, monitors }));
	/** The monitor extension answers for this session at this moment; an older one says nothing, and a reload stops what runs. */
	const keeps = () => { const q: { out?: { keeps?: unknown } } = {}; try { pi.events?.emit("todo-monitor:reload", q); } catch { return false; } return q.out?.keeps === true; };
	const fire = () => {
		if (!scheduled || scheduled.sent) return;
		scheduled.sent = true;
		pi.sendUserMessage(`/${RELOAD_COMMAND} ${scheduled.token}`, { expandPromptTemplates: true });
	};
	const started = (event: unknown) => {
		start = typeof (event as { reason?: unknown }).reason === "string" ? (event as { reason: string }).reason : "startup";
		[scheduled, settled, reloaded] = [undefined, true, undefined];
		if (start !== "reload") return;
		let kept: { pass?: unknown; from?: unknown; armed?: unknown; keeps?: unknown; at?: unknown } | undefined;
		try { kept = JSON.parse(readFileSync(file(), "utf8")); } catch { return; }
		rmSync(file(), { force: true });
		if (typeof kept?.pass !== "string" || typeof kept.from !== "string" || typeof kept.at !== "number" || cfg.now() - kept.at > RECORD_MS) return;
		reloaded = { pass: kept.pass.slice(0, 16), from: kept.from.slice(0, 40) };
		const text = `sb: reloaded by the command center (pass ${reloaded.pass}, sb ${reloaded.from} → ${cfg.version}).${kept.armed === true && kept.keeps !== true ? " Its monitors and loops stopped with the reload: arm again what this session minds." : ""}`;
		pi.sendMessage({ customType: ENTRY, content: text, display: true }, { triggerTurn: false });
	};
	const blocked = () => s.fence?.reason ?? (s.saved?.pendingClose?.session === me() ? 'a wrap or pause is pending' : undefined);
	const register = () => {
		pi.on("agent_start", () => void (settled = false));
		pi.on("agent_settled", () => void ((settled = true), fire()));
		pi.on("session_start", (event) => void (started(event), d.changed?.()));
	};
	pi.registerCommand(RELOAD_COMMAND, {
		description: "sb's own step of a reload pass (typing it does nothing)",
		handler: async (args, ctx) => {
			if (!scheduled || args.trim() !== scheduled.token) return void ctx.ui?.notify?.("sb: no reload of this session is scheduled here; the command center's reload pass schedules one.", "info");
			scheduled = undefined;
			const reason = blocked();
			if (reason) return kit.tell(reason, 'warning');
			reloading = true;
			try { await (ctx as ExtensionCommandContext).reload(); }
			finally { reloading = false; }
		},
	});
	async function ask(a: ReloadAsk, f: InProcess): Promise<{ accepted: boolean; reason?: string }> {
		// A move only probes. Older bridges receive noteOnly and refuse without scheduling a reload.
		if (a.noteOnly && a.movePid !== undefined) {
			if (a.movePid !== process.pid || !s.isMain || s.isTower || s.isTrain || s.duty === "worker" || d.refusal?.()) return { accepted: false, reason: "main" };
			// A question keeps its turn open: name it, or the boss waits for an idle that never comes.
			const why = blocked() || scheduled || reloading || s.closing || s.rotating ? "busy"
				: f.dialog ? "question" : f.busy || f.queued ? "busy" : f.editor !== "" ? "editor" : f.monitors ? "monitor"
				: loops(undefined, false, 0) ? "loop" : await kids().catch(() => 1) ? "subagents" : undefined;
			return why ? { accepted: false, reason: why } : { accepted: true };
		}
		if (a.noteOnly) return (a.note && kit.tell(a.note), { accepted: false, reason: "note" });
		const no = blocked() ?? d.refusal?.() ?? (s.isTower ? "a tower loads the new code with its next run" : undefined);
		if (no) return { accepted: false, reason: no };
		if (scheduled) return { accepted: true };
		if (f.busy || f.queued || f.dialog) return { accepted: false, reason: "busy" };
		if (f.editor === undefined || f.editor.trim() !== "") return { accepted: false, reason: "editor" };
		if (!a.armed) {
			const kept = keeps();
			if (f.monitors > 0 && !kept) return { accepted: false, reason: "monitor" };
			if (!kept && loops(a.deadline, kept, f.monitors)) return { accepted: false, reason: "loop" };
		}
		if ((await kids().catch(() => 1)) > 0 || blocked()) return { accepted: false, reason: blocked() ?? 'subagents' };
		try {
			mkdirSync(join(guiDir, "reload-self"), { recursive: true, mode: 0o700 });
			writeFileSync(file(), JSON.stringify({ pass: a.pass, from: cfg.version, armed: a.armed, keeps: keeps(), at: cfg.now() }), { mode: 0o600 });
		} catch (error) {
			return { accepted: false, reason: `its record could not be written: ${String((error as Error).message).slice(0, 80)}` };
		}
		if (a.note) kit.tell(a.note);
		scheduled = { token: randomUUID(), sent: false };
		d.changed?.();
		if (settled) fire();
		return { accepted: true };
	}
	return { ask, register, pending: () => Boolean(scheduled || reloading), facts: () => ({ version: cfg.version, start, ...(keeps() ? { keeps: true as const } : {}), ...(reloaded ? { reloaded } : {}) }) };
}
