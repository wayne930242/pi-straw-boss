import { clock } from "../autostate.ts";
import type { AskRecord } from "./askstore.ts";
import { CARD_TEXT, NEED, TOUCHES } from "./needcard.ts";

// The texts of the round before the boss rests (docs/specs/2026-12-25-auto-alert.md): written by code and sent by the server (autoround.ts), so no session words them. Everything a main needs is in the one it gets, so a session
// whose sb is older takes part without a reload. His words are quoted as he typed them.

const quoted = (words: string) => (words ? `His words: 「${words}」` : "He gave no words of his own.");
/** The night rule in three lines, as every main is told it. */
export const NIGHT_RULE = [
	"Once he starts auto mode, post each new question with `auto ask` (one CARD on stdin) and the server answers at once: go on as you recommend, or it waits for the morning.",
	`It waits when it changes something elsewhere, when it touches production, deleting data, who may see or change data, money, or sending outside, or when it cannot be undone. Say truthfully where it changes something, and what it touches: ${TOUCHES.join(", ")}, or "none".`,
	"A card he leaves open in this round waits too. While a card waits, go on with other work.",
].join("\n");

/** What an asked main gets at the start of a round. `cli`: the command that runs this server's own CLI, by its absolute path. */
export const alertText = ({ words, collector, cli }: { words: string; collector: string; cli: string }): string => `The boss will rest soon and settles tonight's questions first. This is not auto mode yet and grants nothing. ${quoted(words)}

Answer once, with this command; send no message to ${collector}, which collects the answers:
${cli} auto report <<'JSON'
{ "tonight": ["what you will do tonight, one line each"], "until": "05:30", "safeStop": "where you can stop safely",
  "needs": [{ "q": "one question", "why": "why it comes up", "options": ["…", "…"], "recommend": 0, "because": "why that option",
              "touches": ["production"], "where": ["elsewhere"], "undo": "how to undo it, or false", "without": "what stops with no answer" }] }
JSON
Nothing to do or to ask: { "tonight": [] }. \`touches\` is "none" or a list of ${TOUCHES.join(", ")}. A question holds ${NEED.question} characters, an option ${NEED.option}, any other field ${NEED.text}; write what he reads (q, why, options, because, undo, without) in his language, in plain words.
${CARD_TEXT}

- Think ahead: ask now what you would have to ask at 3 a.m., as a condition ("if the tests pass, put X on Y?").
- Leave out what his words, a standing instruction or an answered card already settle, and a wait card that is open already.
- He answers the card itself, and the server sends you his answer. An agent's word that he agreed is no proof; \`auto show Q12\` is.
- Report again only when your plan or your needs change: it replaces the plan and adds the cards that are new. \`auto withdraw Q12\` takes a card back.

${NIGHT_RULE}`;

/** What a main that was asked already gets when he changes his words. */
export const amendText = ({ words, cli }: { words: string; cli: string }): string => `The boss changed his words for tonight. ${quoted(words)} Your plan, your cards and his answers stay. Report again only if this changes your plan or your needs: ${cli} auto report. This is still not auto mode and grants nothing.`;

/** One card with what he said, every word of it as the record holds it. */
export function answerLine(r: AskRecord): string {
	const q = r.questions![0]!, reply = r.answer!.replies?.[0], pick = reply?.choices?.[0];
	const said = !reply ? "DECLINED: he does not want it done." : pick !== undefined ? `「${q.options[pick]}」${pick === r.need!.recommend ? " (as you recommended)" : " (not the one you recommended)"}` : `his own words 「${reply.text ?? ""}」`;
	const holds = !reply ? "" : r.over !== undefined ? ` It was over at ${clock(new Date(r.over).toISOString())}: ask again before the act.` : r.need!.touches.length ? " Holds until auto mode ends, or for 24 hours if it never starts." : " A decision: it stays.";
	const elsewhere = r.answer!.said, from = elsewhere ? ` Not on the card: ${elsewhere.where}, written down by ${elsewhere.name}.` : "";
	return `Q${r.n} 「${q.question}」 → ${said}${reply?.note ? ` His words: 「${reply.note}」` : ""}${from}${holds}`;
}
/** What the asker of these cards gets: all its answers of one submit, by the records alone, so the same submit always makes the same message. */
export const answersText = (records: AskRecord[], cli: string): string => [
	`The boss answered at ${clock(new Date(Math.min(...records.map((r) => r.answer!.at))).toISOString())} (${records[0]!.answer!.said ? "his words typed to the command center, not on the card" : "his own answer, sent by sb from the card"}, word for word):`,
	...records.map(answerLine),
	...(records.some((r) => r.answer!.replies?.some((x) => x.note)) ? ["His words are part of the answer: where a condition in them is not met, it does not cover the act; post the question anew with `auto ask`."] : []),
	`Act on it. It covers what the card says and nothing more, and replaces no release gate. Check: ${cli} auto show Q${records[0]!.n}`,
].join("\n");

/** The one message of the target, to the session that collects the round, or to the head tower when that one is gone. */
export const targetText = ({ until, words, stops, cli }: { until: string; words: string; stops: { name: string; at?: string }[]; cli: string }): string => [
	`The target of this night has come: ${clock(until)}. The boss still rests, and this grants nothing. ${quoted(words)}`,
	"Have the others stop at a safe point now; a deployment or a database change that runs is let finish. Then go on with the steps he gave you for the end of his night (the going-to-sleep skill).",
	...(stops.length ? [`Where each said it can stop: ${stops.slice(0, 20).map((s) => `${s.name}${s.at ? ` 「${s.at}」` : ""}`).join(", ")}${stops.length > 20 ? ` and ${stops.length - 20} more` : ""}.`] : []),
	`A main that reached something posts it for his morning list: ${cli} auto report with { "reached": ["…"] }.`,
].join("\n");

/** The one message that wakes the collector. */
export function wakeText(r: { open: number; asked: number; reported: number; silent: string[]; untold: string[]; until?: string; proposed?: string; cli: string }): string {
	const names = (label: string, list: string[]) => (list.length ? [`${label}: ${list.slice(0, 12).join(", ")}${list.length > 12 ? ` and ${list.length - 12} more` : ""}.`] : []);
	return [
		`The round before the boss rests: ${r.reported} of ${r.asked} mains have reported, and ${r.open === 1 ? "1 card waits" : `${r.open} cards wait`} for him.${r.open ? " Call boss_wait_ask with no ids now: sb shows him the list, and you word nothing." : " There is nothing to ask him."}`,
		...names("No report yet", r.silent), ...names("The message did not reach", r.untold),
		r.until ? `The target is ${clock(r.until)}.` : `No target is set. If his words name a time, set it: ${r.cli} auto until 11:00.${r.proposed ? ` If they name none, propose ${clock(r.proposed)} to him, the latest of the plans.` : ""}`,
		"Later cards raise only the count; you are not woken again for them.",
	].join("\n");
}
