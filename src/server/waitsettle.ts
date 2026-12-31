import { commandRecord } from "../seat.ts";
import { fingerprint } from "../commandmail.ts";
import { PART } from "../commandseat.ts";
import { clean } from "../board.ts";
import type { Log } from "./log.ts";
import type { Slot } from "./record.ts";
import { HEAD_KEY } from "../headkey.ts";
import type { SettledRow } from "./nightlist.ts";
import { cut, type Entry, findWait, hhmm, iso, loadMemory, MEM, type Memory, memoryView, Refused, updateMemory } from "./towermemory.ts";
import { appendQuiet, towerKeys } from "./towerstore.ts";
import { type Card, secretShaped } from "./waitcard.ts";
import { deliver, failure, type PressDeps, type PressDoor, raiserOf } from "./waitpress.ts";

// A card the boss answered somewhere else (docs/specs/2026-11-07-wait-cards.md, Amendment 2026-12-25): the session that raised it ends it with his words and where he said them. It decides nothing for him: no button is pressed, no
// `wait_card` is sent, and a press of his that comes after it takes its place (waitpress.ts). He reads it for a day in the tower's memory, and takes it back there: then the card asks him again.

/** What the raiser wrote down; `by` is its session id and stays on this computer's server, `name` is what the page shows. */
export interface Settled { command?: true; by: string; name: string; quote: string; where: string; at: string }
export const SETTLE = { quote: 300, where: 80 } as const;

/** One line of a settle, cleaned: his words or where he said them. Throws what is wrong with it. */
export function saidLine(what: "quote" | "where", value: unknown, max: number): string {
	const text = typeof value === "string" ? clean(value, 1_000_000) : "";
	if (!text) throw new Error(`${what} is missing: ${what === "quote" ? "give the boss's own words" : "say where he said it (a form, this pane, a message of which main)"}`);
	if (Array.from(text).length > max) throw new Error(`${what} is too long: at most ${max} characters`);
	if (secretShaped(text)) throw new Refused(`${what} never carries a secret`);
	return text;
}
/** The outcome every older reader shows, in the card's language: his words first, since the line is cut. The panel and `/boss memory` show `settled` itself, whole. */
const outcomeOf = (card: Card, s: Settled) => cut(card.lang === "zh-TW" ? `「${s.quote}」：你在別處回答過（${s.where}，${s.name} 記下）` : `"${s.quote}": you answered elsewhere (${s.where}, noted by ${s.name})`, MEM.outcome);
/** A quote without its spaces and marks: the same words written another way are the same words. */
const wordsOf = (quote: string) => quote.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "") || quote;
/** Auto mode as the server has it: he has been away since `since`. */
export interface Away { on: boolean; since?: string }

/** The memory change of one settle, run inside `updateMemory`: a refusal writes nothing. `head` is the session a raiser's cards are now (rotationmarks.ts); a card raised while he is `away` cannot have been answered yet. */
export function settleWait(m: Memory, now: number, json: Record<string, unknown>, head: (id: string) => string | undefined, away: Away = { on: false }, command?: "whole" | "part"): Entry {
	const e = findWait(m, json.id), card = e.card, from = card?.from;
	if (e.for !== "boss" || !card || !from || from.id.startsWith("link:") || typeof json.asker !== "string" || (!command && head(from.id) !== json.asker)) throw new Refused(`${e.id} is not a card you raised: only its raiser, or the session the raiser rotated into, settles it`);
	if (command && e.state !== "open" || e.response && !e.settled && !e.press) throw new Refused(`${e.id} was answered already`);
	if (card.type === "secret") throw new Refused(`${e.id} asks for a secret: only the boss answers it`);
	if (e.settled) throw new Refused(`${e.id} was settled already at ${hhmm(e.settled.at)}`);
	if (e.press) throw new Refused(`${e.id} was pressed by the boss at ${hhmm(e.press.at)}: his press is the answer`);
	if (e.state !== "open" && e.state !== "answered") throw new Refused(`${e.id} is ${e.state} already`);
	const told = e.restated ?? e.at;
	if (away.on && !(Date.parse(told) <= Date.parse(away.since ?? ""))) throw new Refused(`${e.id} was ${e.restated ? "restated" : "raised"} at ${hhmm(told)}, after he had left (auto mode is on${away.since ? ` since ${hhmm(away.since)}` : ""}), so he cannot have answered it. It stays on his list for his return`);
	const at = iso(now), settled: Settled = { by: json.asker, name: command ? "command center" : from.name, quote: saidLine("quote", json.quote, SETTLE.quote), where: saidLine("where", json.where, SETTLE.where), at, ...(command && { command: true as const }) };
	if (command) {
		if (typeof json.quote !== "string" || /[\u0000-\u0008\u000b-\u001f\u007f]/u.test(json.quote)) throw new Refused("Quote the boss's verbatim input");
		settled.quote = json.quote;
		settled.where = `command center pane${command === "part" ? " (part of a longer message)" : ""}`;
	}
	if (e.takenBack?.some((quote) => wordsOf(quote) === wordsOf(settled.quote))) throw new Refused(`${e.id}: he took these very words back and wants to be asked: only new words of his about this card settle it`);
	Object.assign(e, { state: "resolved", ended: at, settled, outcome: outcomeOf(card, settled), response: { text: settled.quote, at, where: settled.where } });
	delete e.shown;
	return e;
}

/** Every card that stands ended this way, of each tower and the head, for the return list (nightlist.ts). A memory that does not read has none. */
export const settledCards = (slot: Slot): SettledRow[] => [...towerKeys(slot), HEAD_KEY].flatMap((workspace) => loadMemory(slot, workspace).memory.entries.flatMap(({ id, settled: s, state, card }) => (s && state === "resolved" ? [{ workspace, id, at: s.at, by: s.name, card: card?.do ?? "", quote: s.quote, where: s.where }] : [])));

/** Whether these are words the boss typed in the command center's pane in its current turn, by the seat's own record: all he wrote, or a part of it. The request itself cannot supply the witness. */
export function witnessed(stateDir: string, asker: unknown, quote: unknown): "whole" | "part" | undefined {
	const record = commandRecord(stateDir), who = record.read();
	if (!who.holder || who.holder !== asker || record.owner() !== who.holder || typeof quote !== "string") return undefined;
	const mark = who.turn?.split(" ").find((x) => x.split(PART)[0] === fingerprint(quote));
	return mark ? (mark.endsWith(PART) ? "part" : "whole") : undefined;
}
/** A foreign card is settled only against the current holder's witnessed terminal submission. */
export async function commandSettle(d: SettleDeps & Pick<PressDeps, "send" | "live">, workspace: string, json: Record<string, unknown>, via: PressDoor) {
	const words = via === "ask" ? witnessed(d.slot.stateDir, json.asker, json.quote) : undefined;
	if (!words) return failure(new Refused("Only the command center can quote the boss's verbatim words typed in its current turn"));
	let e: Entry;
	try {
		e = updateMemory(d.slot, workspace, d.now(), m => settleWait(m, d.now(), json, id => raiserOf(d, id), d.away?.(), words), undefined, "elsewhere").value;
	} catch (error) { return failure(error); }
	const s = e.settled!, from = e.card!.from!, to = raiserOf(d, from.id)!;
	const text = `The boss's words through the command center at ${s.at} (${s.where}) for ${e.id} (${e.card!.do}): ${JSON.stringify(s.quote)}. His decision applies only within those words. No new permission.`;
	const delivery = await deliver(d, to, text, e.id);
	note(d, workspace, "wait-settled", s.at, e.id, `${text} Delivery to ${from.name}: ${delivery}.`);
	return { status: 200, body: { id: e.id, state: "resolved", to, name: from.name, delivery } };
}

/** He takes a settle back: the card is open again as it was, for a day from now. A deadline that has passed goes, or the card would lapse at once; while he is away it is parked, as every open card is. Answers what was settled. */
export function reopenWait(m: Memory, now: number, id: unknown, away: boolean): { entry: Entry; was: Settled } {
	const e = findWait(m, id), was = e.settled;
	if (!was || e.state !== "resolved") throw new Refused(`${e.id} was not ended by its raiser with words of his: there is nothing to take back`);
	Object.assign(e, { state: "open", at: iso(now), takenBack: [...(e.takenBack ?? []), was.quote] });
	for (const key of ["settled", "response", "outcome", "ended", "answered", "listed", "reminded", "strayTold", "parked", "parkedTold", "restated"] as const) delete e[key];
	if (e.due !== undefined && !(Date.parse(e.due) > now)) delete e.due;
	if (away) e.parked = true;
	return { entry: e, was };
}

export interface SettleDeps { slot: Slot; now(): number; log: Log; successor?(id: string): string; /** Auto mode now. */ away?(): Away }
/** A line for the tower's next run; none is woken for it. A line that cannot be kept fails nothing: the memory has it. */
const note = (d: Pick<SettleDeps, "slot" | "log">, workspace: string, code: string, at: string, id: string, text: string) => {
	try { appendQuiet(d.slot, workspace, { kind: "notice", at, messageId: `${code}:${id}:${at}`, text }); } catch (cause) { d.log.line("error", { code, text: (cause as Error).message.slice(0, 200) }); }
};
/** `{op: "settle", id, quote, where, asker}` at the `ask` door. The tower reads of it with its next run; none is woken for it. */
export function settleRequest(d: SettleDeps, workspace: string, json: Record<string, unknown>, via: PressDoor = "pi"): { status: number; body: Record<string, unknown> } {
	if (via !== "ask") return { status: 409, body: { error: "refused", reason: "only the session that raised a card settles it (boss_wait_ask)" } };
	let e: Entry;
	try {
		e = updateMemory(d.slot, workspace, d.now(), (m) => settleWait(m, d.now(), json, (id) => raiserOf(d, id), d.away?.()), undefined, "elsewhere").value;
	} catch (cause) {
		return failure(cause);
	}
	const s = e.settled!;
	note(d, workspace, "wait-settled", s.at, e.id, `Wait ${e.id} (${e.card!.do}) is off the boss's list: ${s.name}, which raised it, reports that he said "${s.quote}" (${s.where}). This is its word and approves nothing; ${s.name} carries on.`);
	d.log.line("tower-memory", { workspace, op: "settle", id: e.id, by: "raiser", via });
	return { status: 200, body: { id: e.id, state: "resolved" } };
}

/**
 * `{op: "reopen", id}`: his press on the memory panel or his typed `/boss memory reopen`, at the doors of his other presses; an agent's tool has none of them. The raiser is told that nothing was answered, and the tower reads of it with
 * its next run.
 */
export async function reopenRequest(d: Pick<PressDeps, "slot" | "now" | "log" | "live" | "send" | "waitMs" | "successor" | "autoOn">, workspace: string, json: Record<string, unknown>, via: PressDoor = "pi"): Promise<{ status: number; body: Record<string, unknown> }> {
	if (via === "ask") return { status: 409, body: { error: "refused", reason: "only the boss takes back what was written down as his answer" } };
	let entry: Entry, was: Settled;
	try {
		({ entry, was } = updateMemory(d.slot, workspace, d.now(), (m) => reopenWait(m, d.now(), json.id, d.autoOn?.() === true)).value);
	} catch (cause) {
		return failure(cause);
	}
	const { id, at } = entry, what = `${id} (${entry.card?.do ?? entry.text})`;
	const delivery = await deliver(d, raiserOf(d, was.command ? entry.card?.from?.id : was.by)!, `The boss took back what you wrote down as his answer to wait ${what}: "${was.quote}" (${was.where}). Nothing was answered: the card waits for him again. Stop what rests on those words, and end the card only with new words of his about it.`, id);
	const told = delivery === "delivered" || delivery === "queued";
	note(d, workspace, "wait-reopened", at, id, `Wait ${what} is on the boss's list again: he took back what ${was.name} had written down as his answer. Nothing was answered. ${told ? `${was.name} was told.` : `${was.name} was not reached (${delivery}).`}`);
	d.log.line("tower-memory", { workspace, op: "reopen", id, by: "boss", via, delivery });
	return { status: 200, body: { ...memoryView(updateMemory(d.slot, workspace, d.now(), () => undefined).memory), id, delivery } };
}
