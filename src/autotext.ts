import { clock } from "./autostate.ts";
import type { Night } from "./server/autoround.ts";
import { CARD_SHAPE, CARD_TEXT } from "./server/needcard.ts";
import { cliCommand } from "./server/version.ts";

// What an agent is told under auto mode (docs/specs/2026-11-09-auto-mode.md, §4): written by code, in English, and shaped by the kind of session. The model never writes any of it.

export type AgentKind = "main" | "subagent" | "train" | "run";
const KIND: Record<AgentKind, string> = {
	// The night rule (docs/specs/2026-12-25-auto-alert.md): the server, not a tower, says whether a main's question goes. A tab's other sessions have no card, so they keep the tower.
	main: `Decide yourself only where the boss's words in your brief or this session cover it, quoting them. Else, as a tab's main, post the question as a card, and the server answers at once, go on as you recommend or wait for the morning: ${cliCommand()} auto ask <<'JSON' with ${CARD_SHAPE}.\n${CARD_TEXT}\nA session that is no main, or whose card the server refuses, has to park it: call_tower why: blocked with the decision in boss and what you need. While it waits, go on with work that does not need it, or stop this line and say so in your todos.`,
	subagent: "Decide within your brief; else caller_ping your dispatcher with the decision and stop.",
	train: "call_tower blocked with reply: false naming what needs the boss, then end.",
	run: "Record a wait for the boss with tower_memory; it is parked.",
};
/** The tail of a refusal or a cancel: it opens with "Do not ask again or wait." and ends with who ends auto mode. */
export const tailOf = (kind: AgentKind, tool: string): string => ["Do not ask again or wait.", KIND[kind], tool === "secret_drop" ? "Name the secret, never its value." : "", "Only the boss or the head tower ends auto mode."].filter(Boolean).join(" ");
export function refusedText(since: string | undefined, tool: string, kind: AgentKind, input?: unknown): string {
	if (tool === "robot_hand" && input && typeof input === "object" && "command" in input && typeof input.command === "string" && /^\/(?:boss[ \t]+)?reload(?:[ \t]|$)/.test(input.command.trim())) {
		return "sb: auto mode is on. robot_hand is refused. After an install, ask the standing main to start a reload pass with cli.mjs reload.";
	}
	return `sb: auto mode is on (since ${clock(since)}; the boss is away): ${tool} waits for the boss and is refused. ${tailOf(kind, tool)}`;
}
export const cancelledText = (since: string | undefined, tool: string, kind: AgentKind) => `sb: auto mode started at ${clock(since)}: this ${tool} was cancelled by sb, not by the boss, who is away. ${tailOf(kind, tool)}`;
/** The transition notice, once per confirmed rev (a steer while a turn runs, `nextTurn` while idle). `night`: the round he rests after (autoround.ts), with his words and his target; only a main posts cards and what it reached. */
export function onNotice(since: string | undefined, kind: AgentKind = "main", night?: Night): string {
	const base = `sb: auto mode is on since ${clock(since)}: the boss is away until they end it. Nothing that waits for them runs; decide only where the boss's words cover it, or park it; never wait for the boss.`;
	if (!night) return base;
	const main = kind === "main" ? ` A tab's main posts each new question with \`${cliCommand()} auto ask\` (one CARD on stdin), and the server answers at once: go on as you recommend, or it waits for the morning. ${night.until ? `Before ${clock(night.until)}` : "Before you stop"}, post what you reached of your plan: \`auto report\` with {"reached": ["…"]}.` : "";
	return `${base} He rests now${night.until ? `, until about ${clock(night.until)}` : ""}${night.collector ? `; ${night.collector} collects the night` : ""}.${night.words ? ` His words: 「${night.words}」` : ""}${main}${retarget(night)}${main ? `\n${CARD_TEXT}` : ""}`;
}
/** To the session that collects: no code reads a time out of his words, so the target is still the one set before them. */
const retarget = (night: Night) => (night.retarget ? ` You collect this night, and these words came with his switch: the target is ${night.until ? `still ${clock(night.until)}` : "not set"}. If they name another time, set it now: \`${cliCommand()} auto until 10:00\`.` : "");
/** What a session hears when the server could not tell it his words with the notice, and can now. */
export const wordsNotice = (night: Night): string => `sb: of this night: ${night.collector} collects it${night.until ? `, and he rests until about ${clock(night.until)}` : ""}.${night.words ? ` His words: 「${night.words}」` : ""}${retarget(night)}`;
/** The night of a server's reply, or none: an older server sends none, and nothing else of the reply hangs on it. */
export function nightOf(value: unknown): Night | undefined {
	const n = value as Partial<Night> | null | undefined;
	if (typeof n !== "object" || n === null) return undefined;
	if (n.none === true) return { none: true };
	return { ...(typeof n.until === "string" ? { until: n.until } : {}), ...(typeof n.words === "string" && typeof n.collector === "string" ? { words: n.words, collector: n.collector, ...(n.retarget === true ? { retarget: true as const } : {}) } : {}) };
}
/**
 * The end notice (§8 item 5; boss 2026-12-06, A1, which replaces AR-D3's return): a parked wait stays open for the boss, shown with the others as one list, and its answer comes as any answer does; nobody asks it again. A main and a
 * tower run are also told of `boss_wait_ask` for a card the boss is with them for.
 */
export const offNotice = (at: string | undefined, kind: AgentKind) => `sb: auto mode ended at ${clock(at)}: the boss is back. A wait parked for them stays open for them, shown with the others as one list: do not ask it again; their answer comes to you as ${kind === "run" ? "an event" : kind === "subagent" ? "your dispatcher's word" : "a wait_card message"}.${kind === "main" ? " A card you posted with `auto ask` that is still open is on their morning list: they answer it with /boss auto ask. The server sends you the answer directly; do not withdraw it or ask again." : ""}${kind === "main" || kind === "run" ? ` When the boss is with you and the answer cannot wait, call boss_wait_ask (its id, or none for every card ${kind === "run" ? "of your tower's (the head's run: any tower's)" : "you raised"}): sb shows the card and his answer resolves it everywhere.` : ""}`;
export const CALL_TOWER_LINE = "Auto mode: no answer from the boss before it ends. Do not wait on this call: the tower parks it; go on with work that does not need it, or stop this line and say so in your todos.";
export const SHOW_DOC_LINE = "Auto mode: the boss sees this when they are back; do not wait for its form.";
/** A Straw Link gate's denial and the trust question's answer under auto mode (D3, AM-F011): neutral, since a teammate is not told of auto mode (D5). */
export const NO_CONFIRM = "no one can confirm this here now";
/** The once-per-session hint on the boss's first typed input (D2). */
export const typedHint = (since: string | undefined) => `Auto mode is on since ${clock(since)}: agents cannot ask you. /boss auto off ends it.`;
