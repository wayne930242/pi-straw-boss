import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getKeybindings } from "@earendil-works/pi-tui";

import { draftReader } from "./topicpending.ts";
import { lastParagraph, noteSaid } from "./rules/said.ts";

/** The transcript cannot tell who supplied a user message. Pi tags sendUserMessage inputs and fires input before template expansion, but a preceding input handler can already have rewritten event.text, and a CLI prompt defaults to interactive too. */
export function recordTopicInput(pi: ExtensionAPI, state: string, pane?: string, mode: "quotes" | "turn-only" = "quotes", seatTime?: () => number | undefined, now: () => number = Date.now) {
	const dir = join(state, "typed"), words = new Set<string>();
	// One candidate per submit, not per keystroke: compaction can defer pi's input events until several more prompts have been submitted. Each event consumes just its matching candidate.
	const submitted: { text: string; at: number }[] = [], queued: { text: string; /** Typed while this main held the seat. */ at?: number; typed: number }[] = [];
	let file: string | undefined, off: (() => void) | undefined, generation = 0, witnessed: string | undefined;
	const clear = () => { off?.(); off = undefined; generation++; submitted.length = queued.length = 0; file = witnessed = undefined; words.clear(); };
	pi.on("session_shutdown", clear);
	pi.on("session_start", (_event, ctx) => {
		clear();
		const id = ctx.sessionManager.getSessionId();
		if (!/^[\w-]{1,128}$/.test(id)) return;
		file = join(dir, `${id}.jsonl`);
		if (mode === "quotes") try {
			for (const line of readFileSync(file, "utf8").split("\n")) {
				try { const text: unknown = JSON.parse(line); if (typeof text === "string") words.add(text); } catch { /* empty or incomplete row */ }
			}
		} catch { /* no private record, no prior quotes */ }
		if (ctx.mode !== "tui") return;
		const taint = draftReader(state, [ctx.sessionManager.getSessionFile(), pane && `pane:${pane}`]);
		let observed: (() => void) | undefined;
		off = ctx.ui.onTerminalInput?.((key) => {
			const at = generation, kb = getKeybindings(), submit = kb.matches(key, "tui.input.submit"), follow = kb.matches(key, "app.message.followUp");
			try {
				// A draft can be cleared between keys. Retire only marks previously seen on it, not the mark for the new key about to arrive.
				if (observed && ctx.ui.getEditorText() === "") { observed(); observed = undefined; }
				const clearTaint = taint();
				if (typeof clearTaint === "string") { observed = undefined; return; } // in flight or still inside the unknown outcome's quiet interval
				if (typeof clearTaint === "object") {
					observed = undefined;
					// A submit empties the editor too, but is not a manual clear. An sb key is itself a new send and cannot supply a quiet-period clear.
					if (!submit && !follow && (ctx.ui.getEditorText() !== "" || kb.matches(key, "app.clear"))) queueMicrotask(() => {
						try { if (generation === at && ctx.ui.getEditorText() === "") clearTaint.manualClear(); } catch { /* keep the unknown outcome */ }
					});
					return;
				}
				if (clearTaint) {
					// Look after pi handles the key: an empty editor *before* a panel paste is not evidence the resulting draft is clean.
					const hadDraft = ctx.ui.getEditorText() !== "";
					if (hadDraft) observed = clearTaint;
					queueMicrotask(() => {
						if (generation !== at) return;
						try { if (ctx.ui.getEditorText() !== "") observed = clearTaint; else clearTaint(); } catch { /* retain the mark */ }
					});
					return; // nothing in this draft counts, not even words the boss added himself
				}
			} catch { return; } // if provenance cannot be read, do not attest
			if (submit || follow) {
				try {
					const text = ctx.ui.getEditorText(), raw = text.trim();
					if (!raw || ((!follow || ctx.isIdle()) && raw.startsWith("!") && raw.slice(raw.startsWith("!!") ? 2 : 1).trim())) return; // idle follow-up uses Enter; a queued follow-up bypasses pi's shell parser
					// pi dispatches extension commands by the name before the first literal space. Its TUI handles built-ins before input, but passes unknown slash lines through: require the actual input event instead of guessing from the prefix.
					if (raw.startsWith("/") && pi.getCommands().some((c) => c.source === "extension" && c.name === raw.slice(1).split(" ", 1)[0])) return;
					queueMicrotask(() => { // pi clears the editor on submit, including when it queues during compaction. A key taken by a dialog is not a submit.
						try { if (generation === at && ctx.ui.getEditorText() === "") submitted.push({ text, at: now() }); } catch { /* replaced UI: no witness */ }
					});
				} catch { /* unreadable editor: do not attest or interfere with the key */ }
			}
		});
	});
	pi.on("input", async (event, ctx) => {
		witnessed = undefined;
		if (event.source !== "interactive" || ctx.mode !== "tui") return;
		const at = generation, asked = mode === "quotes" ? lastParagraph(ctx.sessionManager.getBranch()) : undefined;
		await Promise.resolve(); // the submitting key's synchronous editor handler has now returned
		if (!file || generation !== at || !event.text) return;
		const i = submitted.findIndex((s) => s.text.trim() === event.text);
		if (i < 0) return;
		const { text: raw, at: typed } = submitted.splice(i, 1)[0]!;
		witnessed = event.text;
		if (mode === "quotes") queued.push({ text: event.text, at: seatTime?.(), typed });
		if (mode === "turn-only") return;
		noteSaid(state, ctx.sessionManager.getSessionId(), { at: now(), via: "typed", text: raw, about: asked }); // the witness of a rule (rules/said.ts): each time he says it, with what he was answering
		if (words.has(raw)) return;
		try {
			mkdirSync(dir, { recursive: true, mode: 0o700 });
			appendFileSync(file, `${JSON.stringify(raw)}\n`, { mode: 0o600 });
			words.add(raw);
		} catch { /* do not attest a submission that could not be recorded */ }
	});
	const takeQueued = (text: string) => {
		const i = queued.findIndex(q => q.text === text);
		return i < 0 ? undefined : queued.splice(i, 1)[0];
	};
	pi.on("agent_settled", () => { queued.length = 0; });
	return Object.assign(() => [...words], { takeQueued, takeSubmit: (text: string) => { const own = witnessed !== undefined && witnessed === text; witnessed = undefined; return own; } });
}
