import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { engaged } from "./engaged.ts";
import { execFileExe } from "./exe.mjs";
import { hostRows } from "./host/launch-proof.ts";
import { integratorOf } from "./integrator.ts";
import { MESSAGE_TYPE } from "./link/turn.ts";
import { waitsInQueue } from "./queued.ts";
import type { Kit } from "./state.ts";
import type { Probe } from "./stillruns.ts";
import { snapshotOfBranch } from "./todo.ts";
import { trainFromToken } from "./trainrole.ts";
import { monitorSource } from "./transfer/monitor.ts";

const MB = 1024 * 1024, HOUR = 3600_000, SAMPLE = HOUR / 4;
const PROCESS = Symbol.for("pi-straw-boss.long-run"), MESSAGE = "straw-boss-long-run";
interface Usage { hours: number; bytes: number }
/** Only numbers survive a /reload or boss_rotate. Nothing is written into the session a successor can inherit. */
export interface LongRunProcess {
	sample?: Usage & { at: number };
	since?: number;
	sent?: number;
	/** A test's process reading. */
	usage?(): Promise<Usage | undefined>;
}
const clock = () => (globalThis as { [PROCESS]?: LongRunProcess })[PROCESS] ??= {};

const resident = (): Usage => ({ bytes: process.memoryUsage.rss(), hours: process.uptime() / 3600 });
/** Resident pages alone miss compressed memory. Read just this pid, off the turn path, at most four times an hour. */
async function usage(): Promise<Usage | undefined> {
	if (process.platform !== "darwin") return resident();
	const bytes = await new Promise<number | undefined>(resolve => {
		execFileExe("/usr/bin/footprint", ["--noCategories", "-f", "bytes", "-p", String(process.pid)], { deadline: 3000, maxBuffer: 8192, encoding: "utf8" }, (error, out) => {
			const n = !error && Number(/^\s*phys_footprint:\s*(\d+) B\s*$/m.exec(out)?.[1]);
			resolve(n && Number.isSafeInteger(n) ? n : undefined);
		});
	});
	return bytes === undefined ? undefined : { bytes, hours: process.uptime() / 3600 };
}

function limits(dir: string) {
	let c: Record<string, unknown> | undefined;
	try { c = JSON.parse(readFileSync(join(dir, "config.json"), "utf8"))?.longRun; } catch { /* defaults */ }
	const positive = (n: unknown, fallback: number) => typeof n === "number" && Number.isFinite(n) && n > 0 ? n : fallback;
	return { enabled: c?.enabled !== false, hours: positive(c?.hours, 8), mb: positive(c?.mb, 700), anyAgeMB: positive(c?.anyAgeMB, 1024) };
}

function message({ hours, bytes }: Usage) {
	return { customType: MESSAGE, display: true, content: `sb: this pi process has been up ${Number(hours.toFixed(1))} h and used ${Math.round(bytes / MB)} MB at the last check. If work remains, consider continuing in a new pi process at a natural break: no live child, monitor or pending dialog, and your todos are current. Update the todos, call boss_handover with reason alone, write the handoff, then call boss_handover with its path and reason. Not boss_rotate or /reload: both keep this same process. This is a reminder, not a requirement. Don't interrupt work to do it.` };
}

type Facts = Awaited<ReturnType<Probe["gather"]>>;
/** An integrator may already have marked its own departure complete while the train runs in its own tab. */
function betweenTrains({ pi, s, me }: Kit, facts: Facts | undefined) {
	if (s.duty !== "integrator") return true;
	if (!facts?.all?.some(p => p.pane_id === s.at.paneId)) return false;
	const project = integratorOf(s.openedBy) ?? /^integ (\S+)$/.exec(pi.getSessionName() ?? "")?.[1];
	// Look past the board's 200-row display cut and large manifests, too.
	const snapshot = snapshotOfBranch(s.branch()) as { tasks?: { status?: string; metadata?: { sb?: { kind?: string } } }[] } | undefined;
	if (snapshot?.tasks?.some(t => t?.metadata?.sb?.kind === "train" && (t.status === "pending" || t.status === "in_progress"))) return false;
	return !facts.all.some(p => {
		const t = trainFromToken(p.tokens?.sb_train);
		if (!t && p.tokens?.sb_role !== "train") return false;
		return p.tokens?.sb_opened_by === me() || (project && t ? t.project === project : p.workspace_id === s.at.workspaceId);
	});
}

interface Checks { probe: Probe; canAdvise(): boolean; snoozed(): boolean; parked(): boolean; ownWake(): void }
/** Ride the existing minute look. A busy main can cross the limit too: after two hours attach the advice to its next local run instead of steering or waking it. */
export function registerLongRun(kit: Kit, d: Checks, state: LongRunProcess = clock()): (ctx: ExtensionContext) => Promise<boolean> {
	const { pi, cfg, s, me, guiDir } = kit;
	let epoch = 0, busy = false, dialogs = 0, stopped = false;
	pi.on("agent_start", () => { busy = true; epoch++; });
	pi.on("agent_settled", () => { busy = false; });
	pi.on("ui_prompt_start", () => { dialogs++; });
	pi.on("ui_prompt_end", () => { dialogs--; }); // unawaited: an end can precede its start (blocked.ts)
	pi.on("session_shutdown", () => { stopped = true; });
	const eligible = () => !stopped && kit.role() === "main" && !s.saved.wrapped && s.duty !== "worker" && s.duty !== "releaser" &&
		(state.sent === undefined || cfg.now() - state.sent >= 12 * HOUR);
	const due = () => {
		const sample = state.sample, l = limits(guiDir);
		if (!sample || !l.enabled || !(sample.bytes >= l.anyAgeMB * MB || sample.hours >= l.hours && sample.bytes >= l.mb * MB)) {
			delete state.since;
			return false;
		}
		state.since ??= sample.at;
		return true;
	};
	const ready = (facts?: Facts) => eligible() && due() && d.canAdvise() && engaged(kit) && !d.snoozed() && betweenTrains(kit, facts);
	const sent = () => { state.sent = cfg.now(); delete state.since; };
	pi.on("before_agent_start", async event => {
		// Straw Link marks a remote run at message_start, AFTER this hook. Check the initiating message itself too.
		if (state.since === undefined || cfg.now() - state.since < 2 * HOUR || !eligible() ||
			(event.messageType === "custom" && [MESSAGE_TYPE, MESSAGE].includes(event.message.customType))) return;
		const facts = s.duty === "integrator" ? await d.probe.gather() : undefined;
		if (!ready(facts)) return;
		sent();
		return { message: message(state.sample!) };
	});
	return async ctx => {
		if (!eligible()) return false;
		const start = epoch;
		if (!state.sample || cfg.now() - state.sample.at >= SAMPLE) {
			if (!limits(guiDir).enabled || !d.canAdvise() || !engaged(kit)) { delete state.since; return false; }
			const reading = await (state.usage ?? usage)();
			if (!eligible()) return false;
			// A slow footprint reading is not evidence that memory fell. Keep the last figures and the two-hour wait.
			state.sample = { ...(reading ?? state.sample ?? resident()), at: cfg.now() };
		}
		const idle = () => start === epoch && !busy && dialogs <= 0 && ctx.isIdle() && !ctx.hasPendingMessages();
		if (!due() || !idle() || !d.canAdvise() || d.snoozed() || waitsInQueue(guiDir, me(), s.file, cfg.now())) return false;
		const facts = await d.probe.gather();
		if (!idle() || !ready(facts) || d.probe.verdict(facts).length || hostRows()?.size || d.parked()) return false;
		try { if (monitorSource(pi, "handover", me()).active()) return false; } catch { return false; } // uncertain custody: skip this reminder, not the other idle wakes
		d.ownWake();
		pi.sendMessage(message(state.sample), { triggerTurn: true });
		sent();
		return true;
	};
}
