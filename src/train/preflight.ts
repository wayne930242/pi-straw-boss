import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { dirname } from "node:path";
import { isArchived } from "./archive.ts";
import { boardPath } from "./board.ts";
import { isObject } from "./spec.ts";
import { trainFromRequest, trainToken, type TrainId } from "../trainrole.ts";

const HANDOFF = /Straw Boss: the tower of workspace .*you are the train \S+ of project \S+/s, MARK = "Request, verbatim:\n";
/** A later message that looks like the handoff cannot replace the first manifest. */
export function manifestText(entries: readonly unknown[]): string | undefined {
	for (const entry of entries) {
		const e = entry as { content?: unknown; message?: { content?: unknown } } | null;
		const content = e?.content ?? e?.message?.content;
		const text = typeof content === "string" ? content : Array.isArray(content) ? content.map((b) => (isObject(b) && typeof b.text === "string" ? b.text : "")).join("\n") : "";
		const at = text.indexOf(MARK);
		if (at >= 0 && HANDOFF.test(text.slice(0, at))) return text.slice(at + MARK.length);
	}
	return undefined;
}

export const ABORT = "abort-before-assembly";
export const RETRY = "retry-before-assembly";
export const retryLine = (text: string) => /^[ \t]*retry-before-assembly\b/im.test(text);
export const requestKey = (sender: string, text: string) => createHash("sha256").update(JSON.stringify([sender, text, "train"])).digest("hex");
export interface AbortProof { train: string; sender: string; pane: string; key: string }

/** A board can only veto, live or in the archive of finished trains. A broken symlink or an unreadable path is not proof of absence. */
export function unusedBoard(stateDir: string, train: TrainId): boolean {
	try { return !lstatSync(dirname(boardPath(stateDir, train.project, train.code)), { throwIfNoEntry: false }) && !isArchived(stateDir, train.project, train.code); }
	catch { return false; }
}

/** Pi stores arguments on the assistant call, not the result. An unpaired success still vetoes a retry. */
function workedBefore(entries: readonly unknown[]): boolean {
	const help = new Set<string>();
	for (const entry of entries) {
		if (!isObject(entry)) continue;
		if (entry.type === "custom" && (entry.customType === "rpiv-todo-state" || String(entry.customType).startsWith("todo/"))) return true;
		const m = entry.message;
		if (!isObject(m)) continue;
		if (m.role === "assistant" && Array.isArray(m.content)) for (const call of m.content) {
			if (!isObject(call) || call.type !== "toolCall" || typeof call.id !== "string") continue;
			if (call.name === "todo" && isObject(call.arguments) && call.arguments.action === "help") help.add(call.id);
			else help.delete(call.id);
		}
		if (m.role !== "toolResult") continue;
		if (typeof m.toolCallId === "string" && help.delete(m.toolCallId) && m.toolName === "todo") continue;
		if (m.isError !== true && ["todo", "train_car", "MonitorCreate"].includes(String(m.toolName))) return true;
	}
	return false;
}

/** Voluntary, in-process consent. Never infer it from a stopped turn, a file, or a pane status. A reload loses consent. */
export function preflight(stateDir: string, session: () => { id: string; pane?: string }, train: () => TrainId | undefined) {
	let declared: { id: string; request: string } | undefined, worked = false;
	return {
		worked() { worked = true; },
		refusal() { return declared ? `sb: ${ABORT} declared; start no work. End this turn so the integrator can retry.` : undefined; },
		tool(name: string, input: unknown, log: { getBranch(): readonly unknown[]; getEntries?(): readonly unknown[] }) {
			const me = train();
			if (!me) return;
			if (name !== "call_tower" || !isObject(input) || input.message !== ABORT || input.why !== "blocked" || input.reply !== false) {
				if (declared) return this.refusal();
				if (name === "todo" && isObject(input) && input.action === "help") return;
				if (["todo", "MonitorCreate", "train_car"].includes(name) && !(isObject(input) && ["list", "get"].includes(String(input.action)))) worked = true;
				return;
			}
			const request = manifestText(log.getBranch()), read = request && trainFromRequest(request), entries = log.getEntries?.();
			if (!request || !read || !entries || "refusal" in read || trainToken(read) !== trainToken(me)) return `sb: ${ABORT} needs this train's original handoff`;
			if (worked || !unusedBoard(stateDir, me) || workedBefore(entries)) return `sb: ${ABORT} is only for preflight, before any step, board or car work`;
			declared = { id: session().id, request };
		},
		accepts(proof: unknown) {
			const me = train(), here = session();
			return !!(declared && !worked && me && here.id === declared.id && isObject(proof) && proof.pane === here.pane && proof.train === trainToken(me)
				&& typeof proof.sender === "string" && proof.key === requestKey(proof.sender, declared.request) && unusedBoard(stateDir, me));
		},
	};
}
