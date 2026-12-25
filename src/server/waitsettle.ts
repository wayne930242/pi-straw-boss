import { clean } from "../board.ts";
import type { Log } from "./log.ts";
import type { Slot } from "./record.ts";
import { cut, type Entry, findWait, hhmm, iso, MEM, type Memory, Refused, updateMemory } from "./towermemory.ts";
import { appendQuiet } from "./towerstore.ts";
import { type Card, secretShaped } from "./waitcard.ts";
import { failure, type PressDoor, raiserOf } from "./waitpress.ts";

// A card the boss answered somewhere else (docs/specs/2026-11-07-wait-cards.md, Amendment 2026-12-25): the session that raised it ends it with his words and where he said them. It decides nothing for him: no button is pressed, no
// `wait_card` is sent, and a press of his that comes after it takes its place (waitpress.ts).

/** What the raiser wrote down; `by` is its session id and stays on this computer's server, `name` is what the page shows. */
export interface Settled { by: string; name: string; quote: string; where: string; at: string }
export const SETTLE = { quote: 300, where: 80 } as const;

function line(what: string, value: unknown, max: number): string {
	const text = typeof value === "string" ? clean(value, 1_000_000) : "";
	if (!text) throw new Error(`${what} is missing: ${what === "quote" ? "give the boss's own words" : "say where he said it (a form, this pane, a message of which main)"}`);
	if (Array.from(text).length > max) throw new Error(`${what} is too long: at most ${max} characters`);
	if (secretShaped(text)) throw new Refused(`${what} never carries a secret`);
	return text;
}
/** The outcome every older reader shows, in the card's language. */
const outcomeOf = (card: Card, s: Settled) => cut(card.lang === "zh-TW" ? `你已在別處回答（${s.where}，${s.name} 記下）：「${s.quote}」` : `you answered elsewhere (${s.where}, noted by ${s.name}): "${s.quote}"`, MEM.outcome);

/** The memory change of one settle, run inside `updateMemory`: a refusal writes nothing. `head` is the session a raiser's cards are now (rotationmarks.ts). */
export function settleWait(m: Memory, now: number, json: Record<string, unknown>, head: (id: string) => string | undefined): Entry {
	const e = findWait(m, json.id), card = e.card, from = card?.from;
	if (e.for !== "boss" || !card || !from || from.id.startsWith("link:") || typeof json.asker !== "string" || head(from.id) !== json.asker) throw new Refused(`${e.id} is not a card you raised: only its raiser, or the session the raiser rotated into, settles it`);
	if (card.type === "secret") throw new Refused(`${e.id} asks for a secret: only the boss answers it`);
	if (e.settled) throw new Refused(`${e.id} was settled already at ${hhmm(e.settled.at)}`);
	if (e.press) throw new Refused(`${e.id} was pressed by the boss at ${hhmm(e.press.at)}: his press is the answer`);
	if (e.state !== "open" && e.state !== "answered") throw new Refused(`${e.id} is ${e.state} already`);
	const at = iso(now), settled: Settled = { by: json.asker, name: from.name, quote: line("quote", json.quote, SETTLE.quote), where: line("where", json.where, SETTLE.where), at };
	Object.assign(e, { state: "resolved", ended: at, settled, outcome: outcomeOf(card, settled) });
	delete e.shown;
	return e;
}

export interface SettleDeps { slot: Slot; now(): number; log: Log; successor?(id: string): string }
/** `{op: "settle", id, quote, where, asker}` at the `ask` door. The tower reads of it with its next run; none is woken for it. */
export function settleRequest(d: SettleDeps, workspace: string, json: Record<string, unknown>, via: PressDoor = "pi"): { status: number; body: Record<string, unknown> } {
	if (via !== "ask") return { status: 409, body: { error: "refused", reason: "only the session that raised a card settles it (boss_wait_ask)" } };
	let e: Entry;
	try {
		e = updateMemory(d.slot, workspace, d.now(), (m) => settleWait(m, d.now(), json, (id) => raiserOf(d, id)), undefined, "elsewhere").value;
	} catch (cause) {
		return failure(cause);
	}
	const s = e.settled!;
	try {
		appendQuiet(d.slot, workspace, { kind: "notice", at: s.at, messageId: `wait-settled:${e.id}:${s.at}`, text: `Wait ${e.id} (${e.card!.do}) is answered and off the boss's list: he said it elsewhere (${s.where}), and ${s.name}, which raised it, wrote it down: "${s.quote}". Do not ask him again; go on with what waited for it.` });
	} catch (cause) {
		d.log.line("error", { code: "wait-settled", text: (cause as Error).message.slice(0, 200) }); // the card is settled all the same: the memory says so
	}
	d.log.line("tower-memory", { workspace, op: "settle", id: e.id, by: "raiser", via });
	return { status: 200, body: { id: e.id, state: "resolved" } };
}
