import { createHash } from "node:crypto";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { poolKey } from "../pool/store.ts";
import { ticketHolder } from "../pool/tickets.ts";
import type { Kit } from "../state.ts";
import { TOP_SESSION } from "../turnmark.ts";
import { commandActs, type Doing } from "./acts.ts";
import { rulesStop, ticketKey } from "./gate.ts";
import { fileId } from "../peertargets.ts";
import { type Place, projectOf, readRules, rulesText } from "./record.ts";
import { registerSaid } from "./said.ts";

// A session's part in the boss's rules (docs/specs/2026-12-29-rules.md): the witness of dialogs and pages, the gate on the calls that make or start tickets, and the rules in force as text at the start of a run. In
// every session, linked or not, and in every child. An idle session is never woken: it reads a change at its next run.

export const RULES_MESSAGE = "sb-rules";
const NONE = "No rule or preference of the boss is in force for you now. This replaces any earlier list.";
type Entry = { type?: string; id?: string; customType?: string; details?: unknown; firstKeptEntryId?: string };
/** The signature of the last list this session was told that its context still holds: a compaction may have taken it. */
function toldIn(branch: readonly unknown[]): string | undefined {
	const entries = branch as readonly Entry[], cut = entries.findLastIndex((e) => e.type === "compaction"), keep = cut < 0 ? 0 : entries.findIndex((e) => e.id !== undefined && e.id === entries[cut]!.firstKeptEntryId);
	const last = entries.findLastIndex((e) => e.type === "custom_message" && e.customType === RULES_MESSAGE);
	return last < 0 || last < (keep < 0 ? cut : keep) ? undefined : (entries[last]!.details as { sig?: string } | undefined)?.sig;
}

/** The main a child works for: its session file, set for a launch with an item (host/parentlink.ts), else the artifacts folder its activity file is in. */
function parentOf(env: NodeJS.ProcessEnv): string | undefined {
	const { PI_SUBAGENT_PARENT_SESSION: file, PI_SUBAGENT_ACTIVITY_FILE: activity } = env;
	return file ? fileId(file) : /[\\/]artifacts[\\/]([^\\/]+)[\\/]/.exec(activity ?? "")?.[1];
}

export function registerRules({ pi, cfg, guiDir, role, tell, s }: Kit, d: { child?: true; repos?(cwd: string): readonly string[]; /** A run for a teammate hears none of the boss's words. */ silent?(): boolean } = {}): void {
	registerSaid(pi, guiDir, cfg.now);
	const parent = d.child ? parentOf(cfg.env) : undefined, top = d.child ? cfg.env[TOP_SESSION] : undefined;
	/** The session and the mains it works for: the one that launched it and the one at the top. A worker Herdr reopened has no launch environment, only what its launch script says (reopened.ts). */
	const who = (ctx: ExtensionContext) => [...new Set([ctx.sessionManager.getSessionId(), ...[parent, top, s.worker && fileId(s.worker.launcher), s.worker?.top].filter((x) => x !== undefined)])];
	const roleNow = () => (d.child || s.worker ? "child" : role());
	let warned = false;
	const readable = () => {
		const { problem } = readRules(guiDir);
		if (problem && !warned) (warned = true, tell(`Straw Boss: the boss's rules cannot be read, so the last good reading stands: ${problem}`, "warning"));
	};
	pi.on("tool_call", (event, ctx) => {
		const p = event.input as Record<string, unknown>, cwd = ctx.cwd ?? cfg.cwd(), name = event.toolName;
		if (name !== "bash" && name !== "MonitorCreate" && name !== "team_work") return undefined;
		readable();
		if (!readRules(guiDir).file.rules.length) return undefined;
		const doing: Doing[] = name === "team_work"
			? p.action === "create" ? [{ act: "ticket.create", cwd, ...(p.priority === 1 ? { urgent: true as const } : {}) }] : p.action === "start" ? [{ act: "work.start", cwd, ...(typeof p.ticket === "string" ? { ticket: p.ticket } : {}) }] : []
			: typeof p.command === "string" ? commandActs(p.command, cwd) : [];
		const sessions = who(ctx), acts: Parameters<typeof rulesStop>[1][number][] = [];
		for (const [i, { act, cwd: at, ticket, urgent }] of doing.entries()) {
			if (act === "work.start" && ticket && ticketHolder(guiDir, poolKey(at).key, ticket) === sessions[0]) continue; // its own ticket already: nothing starts
			acts.push({ act, at: { projects: [projectOf(at)], path: at, role: roleNow(), ...(ticket ? { ticket } : {}), sessions, now: cfg.now(), ...(urgent ? { urgent } : {}), key: act === "work.start" && ticket ? ticketKey(ticket) : `${event.toolCallId}#${i}` } });
		}
		const stop = acts.length ? rulesStop(guiDir, acts) : undefined;
		return stop === undefined ? undefined : { block: true, reason: stop };
	});
	// The present list, when it is not the one this session holds. The transcript says what it holds, so a reload tells it nothing twice and a compaction tells it again; it is read once a run, not at every tool result.
	let told: string | undefined;
	const due = (ctx: ExtensionContext) => {
		if (d.silent?.()) return undefined;
		readable();
		if (!readRules(guiDir).file.rules.length) return undefined; // none was ever stated: a record is never removed, so nobody was told one either
		told ??= toldIn(ctx.sessionManager.getBranch()) ?? "";
		const cwd = ctx.cwd ?? cfg.cwd(), place: Place = { projects: [projectOf(cwd), ...(d.repos?.(cwd) ?? []).map(projectOf)], role: roleNow(), sessions: who(ctx) };
		const text = rulesText(guiDir, place, cfg.now()), sig = text ? createHash("sha256").update(text).digest("hex").slice(0, 16) : "";
		if (sig === told) return undefined;
		told = sig;
		return { customType: RULES_MESSAGE, content: text || NONE, display: false, details: { sig } };
	};
	pi.on("before_agent_start", (_event, ctx) => {
		told = undefined;
		cfg.env[TOP_SESSION] = who(ctx).at(-1)!; // for what this run launches
		const message = due(ctx);
		return message && { message };
	});
	pi.on("tool_result", (_event, ctx) => {
		const message = due(ctx);
		if (message) pi.sendMessage(message, { deliverAs: "steer" });
	});
	for (const event of ["session_compact", "session_tree", "session_start"] as const) pi.on(event as "session_compact", () => { told = undefined; });
}
