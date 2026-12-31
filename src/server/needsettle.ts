import { randomBytes } from "node:crypto";
import type { AskRecord, AskStore, Said } from "./askstore.ts";
import { answerLine } from "./roundtext.ts";
import type { Reply } from "./socket.ts";
import { type Away, saidLine, SETTLE, witnessed } from "./waitsettle.ts";

// A need card the boss answered somewhere else (docs/specs/2026-12-25-auto-alert.md, Answered somewhere else): the session that asked it ends it with his words and where he said them, by the rules a wait card has (waitsettle.ts).
// The record says that the asker wrote them down, so `auto show` never passes them off as an answer he gave on the card. Another main's card needs the command center, and his words typed in its pane this turn.
//
//   auto-settle {session, name?, subagent?, remote?, q, quote, where, command?}   → {q, name, say} | {error, answered?, foreign?}

/** What the round (autoround.ts) knows of the card and of who asks. */
export interface NeedSettle {
	/** The state root, where the command center's seat is. */
	stateDir: string;
	now(): number;
	store: Pick<AskStore, "settle">;
	card: AskRecord;
	/** The main that asks. */
	by: { session: string; name: string };
	/** Whether the card is its own, or of a session that rotated into it. */
	own: boolean;
	away: Away;
	log(event: string, facts: Record<string, string | number | boolean>): void;
}
const no = (error: string, more: Record<string, unknown> = {}): Reply => ({ ok: false, error, ...more });
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/u;

/** One card, judged as it stands now; nothing is awaited, so his own answer and this one cannot both count. */
export function settleNeed(d: NeedSettle, request: Record<string, unknown>): Reply {
	const { card: r, own } = d, q = `Q${r.n}`, command = request.command === true && !own;
	const part = command ? witnessed(d.stateDir, d.by.session, request.quote) : undefined;
	if (command && !part) return no("Only the command center can quote the boss's verbatim words typed in its current turn");
	if (!own && !command) return no(`${q} is ${r.asker.name}'s: only the session that asked it, or the one that session rotated into, settles it`, { foreign: true });
	if (r.answer) return no(`${answerLine(r)}`, { answered: true });
	if (r.state !== "open") return no(`${q} is ${r.ruled ? "decided by the night rule" : `closed (${r.closed?.why})`} already`);
	const since = Date.parse(d.away.since ?? "");
	if (d.away.on && !(r.since <= since)) return no(`${q} was asked after he had left (auto mode is on), so he cannot have answered it. It waits for his return`);
	let said: Said;
	try {
		said = { quote: saidLine("quote", request.quote, SETTLE.quote), where: command ? `command center pane${part === "part" ? " (part of a longer message)" : ""}` : saidLine("where", request.where, SETTLE.where), session: d.by.session, name: command ? "command center" : d.by.name, ...(command ? { command } : {}) };
	} catch (error) { return no((error as Error).message); }
	if (command) {
		if (CONTROL.test(request.quote as string)) return no("Quote the boss's verbatim input");
		said.quote = request.quote as string;
	}
	// His words are an option only when they are that option and nothing else; any others stand as they are. They answer the card as a whole.
	const same = r.questions![0]!.options.flatMap((o, i) => (o === said.quote ? [i] : []));
	const done = d.store.settle(r.id, said, same.length === 1 ? { choices: same } : { text: said.quote }, command ? randomBytes(6).toString("hex") : undefined)!;
	d.log("auto-settle", { n: r.n, by: d.by.session.slice(0, 8), command });
	return { ok: true, q, name: r.asker.name, say: answerLine(done) };
}
