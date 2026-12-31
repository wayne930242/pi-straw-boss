import { clock } from "../autostate.ts";
import { TURN_REMOTE } from "../turnmark.ts";
import type { AskRecord } from "./askstore.ts";
import { CARD_SHAPE, CARD_TEXT, placesText } from "./needcard.ts";
import type { Asked } from "./procscli.ts";
import { NONCE_ENV } from "./runchild.ts";

// `cli.mjs auto` (docs/specs/2026-12-25-auto-alert.md, The message and the answer): how a main answers the round before the boss rests (its plan and its need cards), posts one card, takes one back, reads one, and how the
// session that collects the round sets the target. It asks the running sb server and never starts one. It has no word that answers a card or opens a round: the boss does both, in his terminal.
// Exit codes: 0 done, 1 the server refused or was not reached, 2 usage or no JSON.

export const AUTO_USAGE = `usage: cli.mjs auto report [--json] <<'JSON'   {"tonight": ["…"], "until": "05:30", "safeStop": "…", "reached": ["…"], "needs": [CARD, …]}
       cli.mjs auto ask [--json] <<'JSON'      CARD: ${CARD_SHAPE}
       cli.mjs auto withdraw Q12 | show Q12 [--json]
       cli.mjs auto until 11:00   (the session that collects the round only)
${CARD_TEXT}`;
const SUBS = ["report", "ask", "withdraw", "show", "until"] as const;
/** The most one report may carry. */
const INPUT_MAX = 256 * 1024;
/** What the server says of an answer that covers an act (autoround.ts `standing`): until when it holds, or that it is over. */
export interface Standing { over?: true; until?: number; auto?: true }
/** One card as the server's replies name it. */
export interface CardLine { q: string; state: AskRecord["state"]; question: string; fresh?: true; /** An open card of the same question with other facts. */ twin?: string }
export interface AutoIo { ask(request: { cmd: string } & Record<string, unknown>): Promise<Asked>; out(text: string): void; err(text: string): void; env: NodeJS.ProcessEnv; /** All of stdin; undefined for a terminal, which nobody pipes into. */ input(): Promise<string | undefined> }

/** All of a stream, up to `INPUT_MAX` bytes; undefined for a terminal. */
export async function readInput(stream: AsyncIterable<unknown> & { isTTY?: boolean }): Promise<string | undefined> {
	if (stream.isTTY) return undefined;
	const parts: Buffer[] = [];
	let size = 0;
	for await (const part of stream) {
		const bytes = Buffer.isBuffer(part) ? part : Buffer.from(String(part));
		if ((size += bytes.length) > INPUT_MAX) throw new Error(`the input is over ${INPUT_MAX / 1024} KB`);
		parts.push(bytes);
	}
	return Buffer.concat(parts).toString("utf8");
}

/** A stored card as an agent reads it. Who decided is said first and in full: the boss, the night rule, or nobody. */
export function cardText(r: AskRecord, standing?: Standing): string {
	const q = r.questions![0]!, n = r.need!, at = (ms: number) => clock(new Date(ms).toISOString()), reply = r.answer?.replies?.[0], picked = reply?.choices?.map((i) => q.options[i]).join(", ");
	const elsewhere = r.answer?.said;
	const said = r.state === "open" ? "OPEN: nobody has decided it."
		: elsewhere ? `ANSWERED SOMEWHERE ELSE, not on the card: ${elsewhere.name} wrote down at ${at(r.answer!.at)} that he said 「${elsewhere.quote}」 (${elsewhere.where}).`
		: r.state === "answered" ? `ANSWERED BY THE BOSS at ${at(r.answer!.at)}: ${picked !== undefined ? `「${picked}」` : `in his own words 「${reply?.text ?? ""}」`}${reply?.note ? ` His words: 「${reply.note}」` : ""}`
		: r.state === "cancelled" ? `DECLINED BY THE BOSS at ${at(r.answer!.at)}: the act is not to be done.`
		: r.ruled ? `NOT ANSWERED BY THE BOSS. The night rule let it go as recommended at ${at(r.ruled.at)}: 「${q.options[r.ruled.option]}」${r.ruled.undone ? ` He had it undone at ${at(r.ruled.undone)}.` : ""}`
		: `CLOSED with no answer at ${at(r.closed!.at)} (${r.closed!.why}).`;
	const holds = r.state !== "answered" || !standing ? "" : standing.over ? "This answer is over: ask again before the act." : standing.auto ? "It holds until auto mode ends." : standing.until !== undefined ? `It holds until ${at(standing.until)}, or until auto mode ends if that comes first.` : "It is a decision and stays.";
	return [
		`Q${r.n} ${said}`, ...(holds ? [holds] : []), `Asked by ${r.asker.name} at ${at(r.since)}: 「${q.question}」`, ...q.options.map((o, i) => `  ${i}. ${o}${i === n.recommend ? " (recommended by the asker)" : ""}`),
		`Why: ${n.why}`, `Why that one: ${n.because}`, `Touches: ${n.touches.join(", ") || "none"}`, `Where: ${placesText(n.where)}`, `Undo: ${n.undo === false ? "cannot be undone" : n.undo}`, `Without an answer: ${n.without}`,
	].join("\n");
}
const STATE: Record<AskRecord["state"], string> = { open: "open", answered: "answered by the boss", cancelled: "declined by the boss", closed: "closed" };
const line = (c: CardLine) => `${c.q} ${c.fresh ? "posted" : `there already, ${STATE[c.state]}`}: ${c.question}${c.twin ? `\n  ${c.twin} is open with the same question and other facts; take one back: auto withdraw ${c.twin}` : ""}`;

export async function runAuto(argv: string[], io: AutoIo): Promise<number> {
	const usage = (why?: string) => (io.err(`${why ? `${why}\n` : ""}${AUTO_USAGE}\n`), 2);
	const json = argv.includes("--json"), [sub, ...words] = argv.filter((a) => a !== "--json"), verb = SUBS.find((s) => s === sub);
	if (!verb) return usage(sub === undefined ? undefined : `auto has no ${sub.slice(0, 40)}`);
	const flag = words.find((w) => w.startsWith("--"));
	if (flag) return usage(`unknown option ${flag.slice(0, 40)}`);
	const fail = (error: string) => (io.err(`${json ? JSON.stringify({ error }) : error}\n`), 1), say = (reply: Record<string, unknown>, text: string) => (io.out(`${json ? JSON.stringify(reply) : text}\n`), 0);
	const wants = verb === "withdraw" || verb === "show" ? "a card, such as Q12" : verb === "until" ? "a time, such as 11:00" : undefined;
	if (words.length !== (wants ? 1 : 0)) return usage(wants ? `auto ${verb} needs ${wants}` : `auto ${verb} takes its JSON on stdin`);
	if (verb === "withdraw" || verb === "show") {
		if (!/^Q[1-9]\d{0,8}$/.test(words[0]!)) return usage(`auto ${verb} needs ${wants}`);
	}
	if (verb === "show") {
		const r = await io.ask({ cmd: "auto-show", q: words[0] });
		return r.ok ? say(r.reply, cardText(r.reply.card as AskRecord, r.reply.standing as Standing | undefined)) : fail(r.error);
	}
	// The rest is a main's own word. Its shell carries its intercom id; a subagent's names it too, so that one is told apart by its own mark, and a tower run by its nonce.
	if (io.env.PI_SUBAGENT_ID?.trim()) return fail("a subagent posts no plan and no card: tell your main what you need (caller_ping)");
	if (io.env[NONCE_ENV]?.trim()) return fail("a tower run posts no plan and no card");
	if (io.env[TURN_REMOTE]?.trim()) return fail("a teammate's turn posts no plan and no card in this main's name, takes none back, and sets no target: only the main's own turn does, and the boss would read the card as this main's own question");
	const session = io.env.PI_INTERCOM_SESSION_ID?.trim();
	if (!session) return fail("this shell belongs to no pi session (no PI_INTERCOM_SESSION_ID): run it from the main it speaks for");
	if (verb === "withdraw") {
		const r = await io.ask({ cmd: "auto-withdraw", session, q: words[0] });
		return r.ok ? say(r.reply, `${words[0]} is taken back.`) : fail(r.error);
	}
	if (verb === "until") {
		const r = await io.ask({ cmd: "auto-until", session, until: words[0] });
		return r.ok ? say(r.reply, `The target is ${clock(String(r.reply.until))}.`) : fail(r.error);
	}
	let body: unknown;
	try {
		const text = await io.input();
		if (text === undefined) return usage(`auto ${verb} takes its JSON on stdin`);
		body = JSON.parse(text);
	} catch (error) {
		// The parser's own words quote the text it was given.
		if (!(error instanceof SyntaxError)) return fail((error as Error).message);
		const where = /position \d+/.exec(error.message)?.[0];
		return (io.err(`the input is not JSON${where ? ` (at ${where})` : ""}\n`), 2);
	}
	if (verb === "ask") {
		const r = await io.ask({ cmd: "auto-ask", session, need: body });
		return r.ok ? say(r.reply, [line(r.reply.card as CardLine), ...(r.reply.say ? [String(r.reply.say)] : [])].join("\n")) : fail(r.error);
	}
	const r = await io.ask({ cmd: "auto-report", session, report: body });
	if (!r.ok) return fail(r.error);
	const cards = r.reply.cards as CardLine[];
	return say(r.reply, [String(r.reply.say), ...cards.map(line)].join("\n"));
}
