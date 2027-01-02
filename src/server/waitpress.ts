import { clean } from "../board.ts";
import { ACT_ON_IT } from "../moments.ts";
import { digestOf } from "../owners.ts";
import { rowsFromMemory } from "./waitlist.ts";
import type { Locale } from "../locale.ts";
import { UNATTENDED } from "./autoops.ts";
import type { AnsweredBy } from "./ledger.ts";
import type { Log } from "./log.ts";
import type { Slot } from "./record.ts";
import { closeCards, LIFT } from "./rulecard.ts";
import { DEPLOY } from "./shipcard.ts";
import { keepCard } from '../parkboss.ts';
import { cut, type Entry, findWait, hhmm, iso, MEM, type Memory, memoryView, Refused, resolveWait, type RuleAsk, type ShipCardAsk, updateMemory } from "./towermemory.ts";
import { ACTS, type Act, CARD, type Card, type Delivery, DONE_LABEL, type Press, secretShaped } from "./waitcard.ts";

// The press of a wait card (docs/specs/2026-11-07-wait-cards.md, The press): the boss's button on a card is one op of the memory route. The memory changes first (by id, so a double press finds the first one), then the raiser is told through
// intercom by its session id, and only then the tower's event is queued: the event says whether the raiser got the notice. There is no retry loop; the tower owns a notice that did not arrive.

/** How long the raiser's notice may take before the event goes on without it. */
export const NOTICE_WAIT_MS = 5000;

/** What intercom's outbox answered, as the press records it. */
export function deliveryOf(status: string | undefined): Delivery {
	if (status === "sent" || status === "delivered") return "delivered";
	return status === "queued" ? "queued" : "failed";
}

/** The door a press came in by, as the log records it (never the text): pi's `/boss wait` or `/boss memory`, the tower prompt's picker, the pane of a tower run, the GUI (a paired phone's, `phone`; a box controller's, `box`), or the dialog sb drew for an agent's `boss_wait_ask` (waitask.ts). */
export type PressDoor = "pi" | "prompt" | "run-pane" | "gui" | "phone" | "box" | "ask";
/** The door as the ledger's `wait_answered` names it: the page, a phone, a box's controller, or else a terminal. */
const byOf = (via: PressDoor): AnsweredBy => (via === "gui" || via === "phone" || via === "box" ? via : "terminal");
/** The doors a control request may name (main.ts): the GUI's is its own route's, never a client's word. */
export const doorOf = (via: unknown): PressDoor => (via === "prompt" || via === "run-pane" || via === "ask" ? via : "pi");
/**
 * `boss_wait_ask` on a device with no boss at it (autoops.ts `UNATTENDED`): its read of the list (`boss-waits` with `ask: true`), its press (`tower-memory` with `via: "ask"`) and the decision sheet's reply (an event with `sheetDigest`) are refused, so no card is drawn there.
 * The list and the memory themselves stay as they are: `/boss wait` and the prompt's picker are a controller's own doors.
 */
export const askRefused = (request: Record<string, unknown>, unattended: () => boolean): string | undefined =>
	((request.cmd === "boss-waits" && request.ask === true) || (request.cmd === "tower-memory" && request.via === "ask") || ((request.cmd === "tower-event" || request.cmd === "head-event") && request.sheetDigest !== undefined)) && unattended() ? UNATTENDED : undefined;
export interface PressDeps {
	slot: Slot;
	now(): number;
	log: Log;
	/** sb's locale: the label of the done button the event names. */
	locale: Locale;
	/** Whether a session id is live in the net now. */
	live(id: string): Promise<boolean>;
	/** One intercom message from the tower's identity to the session with this id, under a `wait_card` header for this wait; resolves with intercom's result. */
	send(to: string, text: string, wait: string): Promise<{ status?: string }>;
	/** The tower's event: the boss's text, marked as a press. */
	boss(text: string): void;
	waitMs?: number;
	/** Whether auto mode is on: a secret card's start button is refused then (the boss is not at the keyboard; docs/specs/2026-11-09-auto-mode.md §6, AM-F013). */
	autoOn?(): boolean;
	/** A card a teammate device raised (`link:<device>`, docs/specs/2026-11-21-box-mac-waits.md §2.4) has no session to tell: the wait router tells the device, and says how that went (undefined: no wait of its own). */
	linkPress?(card: string, act: string): Promise<Delivery | undefined>;
	/** The session a raiser rotated to in its own pane (rotationmarks.ts `rotatedTo`, docs/specs/2026-11-30-boss-rotate.md): its cards are that session's. Without it the raiser is told by its own id. */
	successor?(id: string): string;
	/** His yes to a card that asks for his computer (loans.ts): what its raiser is told, or undefined when no loan came of it. */
	lend?(session: string, name: string | undefined, ask: NonNullable<Card["mac"]>, yes: string): Promise<string | undefined>;
	/** The press on sb's own card about a rule (rulecard.ts): done before the memory is written, so one that fails leaves the card open. */
	rulePress?(ask: RuleAsk, option: number, via: PressDoor, by: string | undefined, card: string): void;
	/** His yes to a target, by sb's own card (shipcard.ts): it throws where that is no longer asked, and the card stays. */
	shipPress?(ask: ShipCardAsk): void;
}
/** The session a card's notice goes to: its raiser, or the session the raiser rotated to; a teammate device's card stays the device's. */
export const raiserOf = (d: Pick<PressDeps, "successor">, id: string | undefined) => (id && !id.startsWith("link:") && d.successor ? d.successor(id) : id);

/** One `wait_card` message to a session by its id, given up on after `waitMs`: what became of it. */
export async function deliver(d: Pick<PressDeps, "live" | "send" | "waitMs" | "slot" | "now">, to: string, text: string, wait: string): Promise<Delivery> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		if (keepCard(d.slot.stateDir, to, text, d.now())) return 'queued';
		if (!(await d.live(to))) return "gone";
		const cutOff = new Promise<{ status?: string }>((resolve) => { timer = setTimeout(() => resolve({ status: "failed" }), d.waitMs ?? NOTICE_WAIT_MS); timer.unref?.(); });
		return deliveryOf((await Promise.race([d.send(to, text, wait), cutOff])).status);
	} catch {
		return "failed";
	} finally {
		clearTimeout(timer);
	}
}

/** The `wait_card` message a raiser is sent: the notice, and for a done or a choice, that it is the boss's answer to act on (a secret's notice names its step, a decline leaves the next step to the tower) (main.md no longer says so: docs/specs/2026-11-26-just-in-time-prompts.md). */
const cardNotice = (plan: Pick<Plan, "act" | "notice">) => (plan.act === "done" || plan.act === "choose" ? `${plan.notice!} ${ACT_ON_IT}` : plan.notice!);
/** What a press decided: the notice for the raiser and how the event reads once the delivery is known. */
interface Plan { entry: Entry; card?: Card; act: Act; notice?: string; event(delivery: string): string }

const quoted = (reason: string | undefined) => (reason ? `: "${reason}"` : "");
const trimStop = (text: string) => text.replace(/[.。]+$/u, "");

/** The decision sheet's answer, a press or a reply, is bound to the row it showed: a wait that changed or closed since takes neither. */
export function seenRow(m: Memory, now: number, id: unknown, sheetDigest: unknown): void {
	const seen = rowsFromMemory(m, now).find(row => row.id === id);
	if (!seen || digestOf([seen]) !== sheetDigest) throw new Refused(`${String(id)} changed or closed after it was shown; read it again`);
}

/**
 * The memory change of one press. Refusals (a wait that is gone, a second press, the wrong act for the card's type) are `Refused` (409); a request that is wrong (an unknown act, an option that is no number, a reason too long) is an error (400).
 * The caller runs it inside `updateMemory`, so a refusal writes nothing.
 */
export function pressWait(m: Memory, now: number, json: Record<string, unknown>, locale: Locale): Plan {
	const act = ACTS.find((a) => a === json.act);
	if (!act) throw new Error(`act is ${ACTS.join(", ")}`);
	const e = findWait(m, json.id), id = e.id;
	if (e.for !== "boss") throw new Refused(`${id} waits for a session, not for the boss`);
	if (json.sheetDigest !== undefined) seenRow(m, now, id, json.sheetDigest);
	let reason: string | undefined;
	if (json.reason !== undefined && json.reason !== "") {
		if (act !== "decline") throw new Error("only a decline takes a reason");
		if (typeof json.reason !== "string") throw new Error("The reason has to be text");
		reason = clean(json.reason, 1_000_000);
		if (Array.from(reason).length > CARD.reason) throw new Error(`The reason is too long: at most ${CARD.reason} characters`);
		if (secretShaped(reason)) throw new Refused("a reason never carries a secret");
		if (!reason) reason = undefined;
	}
	// His own press outranks what his raiser wrote down of his words (AC3): the settled card is taken as open again, and both are told which one counts.
	const over = e.settled;
	if (over?.command) throw new Refused(`${id} was answered already: ${over.quote}`);
	if (over && act !== "restate") {
		Object.assign(e, { state: "open" });
		for (const key of ["settled", "outcome", "ended", "response"] as const) delete e[key];
	}
	const instead = over ? ` This takes the place of the answer ${over.name} had written down for him: "${over.quote}".` : "";
	const plan = pressed(e, now, act, json, reason, locale);
	return !instead ? plan : { ...plan, ...(plan.notice ? { notice: `${plan.notice}${/[.。"]$/u.test(plan.notice) ? "" : "."}${instead}` } : {}), event: (status) => `${plan.event(status)}${instead}` };
}
/** What the act does to the wait, and what the raiser and the tower are told. */
function pressed(e: Entry, now: number, act: Act, json: Record<string, unknown>, reason: string | undefined, locale: Locale): Plan {
	const id = e.id, card = e.card;
	const at = iso(now), raiserName = card?.from?.name ?? "the raiser", who = card?.from;
	const what = card?.do ?? e.text;
	/** The sentence that closes an event: whether the raiser got the notice. Nothing for a wait with no raiser. */
	const delivery = (status: string) => (!who ? "" : status === "delivered" || status === "queued" || status === "asked" ? ` ${raiserName} got it.` : ` ${raiserName} was not reached (${status}): tell it yourself, or tell its owner if it is gone.`);

	if (act === "decline") {
		if (e.state !== "open" && e.state !== "answered") throw new Refused(`${id} is ${e.state} already`);
		const outcome = cut(`declined by the boss${reason ? `: ${reason}` : ""}`, MEM.outcome);
		Object.assign(e, { state: "resolved", ended: at, outcome, press: { act, at, ...(reason ? { reason } : {}) } satisfies Press });
		delete e.shown;
		return {
			entry: e, ...(card ? { card } : {}), act,
			...(who ? { notice: `The boss will not do what wait ${id} asked (${what})${quoted(reason)}. The tower decides what comes next.` } : {}),
			event: (status) => `The boss declined wait ${id} (${what})${quoted(reason)}. Do not ask again unless something changed; tell the raiser what happens instead.${delivery(status)}`,
		};
	}
	// A reply in the card's box marks the wait `answered` with no press: it is not a press, so the card stays pressable (a secret card's first step leaves a press that is not the last word either).
	if (!(e.state === "open" || (e.state === "answered" && (!e.press || e.press.act === "secret")))) {
		const p = e.press;
		throw new Refused(p && p.act !== "secret" ? `${id} was pressed already: ${p.act === "choose" && card?.options?.[p.option ?? -1] ? card.options[p.option!]!.label : p.act === "restate" ? "restate" : DONE_LABEL[card?.lang ?? locale]} at ${hhmm(p.at)}` : `${id} is ${e.state} already`);
	}
	if (!card) {
		if (act !== "restate") throw new Refused(`${id} is an old free-text wait: it has no buttons; ask the tower to rewrite it as a card (restate)`);
		Object.assign(e, { state: "answered", answered: at, press: { act, at } satisfies Press });
		return { entry: e, act, event: () => `The boss asks you to record wait ${id} again as a card (tower_memory add kind wait with restates: "${id}"); its old text: ${e.text}` };
	}
	const asked = e.press?.secretAsked;
	switch (act) {
		case "restate":
			throw new Refused(`${id} is a card already`);
		case "done": {
			if (card.type === "choice") throw new Refused(`${id} is a choice: press one of its options`);
			if (card.type === "secret" && !asked) throw new Refused(`${id} needs the secret entered first: press the start button, then done`);
			Object.assign(e, { state: "answered", answered: at, press: { act, at, ...(asked ? { secretAsked: asked } : {}) } satisfies Press });
			const label = DONE_LABEL[card.lang];
			return {
				entry: e, card, act, ...(who ? { notice: `The boss did what wait ${id} asked: ${card.do}` } : {}),
				event: (status) => `The boss pressed "${label}" on wait ${id} (${card.do}). Check it, then resolve ${id}: ${card.after ?? "see what it asked"}${delivery(status)}`,
			};
		}
		case "choose": {
			if (card.type !== "choice") throw new Refused(`${id} is not a choice: it has no options`);
			const n = json.option;
			if (typeof n !== "number" || !Number.isInteger(n)) throw new Error("option is the number of the option picked");
			const picked = card.options?.[n];
			if (!picked) throw new Refused(`${id} has no option ${n}`);
			Object.assign(e, { state: "answered", answered: at, press: { act, option: n, at } satisfies Press });
			return {
				entry: e, card, act, ...(who ? { notice: `The boss chose "${picked.label}" on wait ${id}: ${picked.then}` } : {}),
				event: (status) => `The boss chose "${picked.label}" on wait ${id} (${card.do}): ${trimStop(picked.then)}. Act on it, then resolve ${id}.${delivery(status)}`,
			};
		}
		case "secret": {
			if (card.type !== "secret") throw new Refused(`${id} is not a secret card`);
			if (asked) throw new Refused(`${id}: the secret was asked for already at ${hhmm(asked)}`);
			const name = card.secret!.name;
			e.press = { act, at, secretAsked: at } satisfies Press;
			return {
				entry: e, card, act, ...(who ? { notice: `The boss is at this computer to enter ${name} (wait ${id}): call secret_drop now for it, in this session. Tell the tower with call_tower when it is stored.` } : {}),
				event: (status) => `The boss is ready to enter ${name} for wait ${id}; ${raiserName} was told to call secret_drop now.${delivery(status)}`,
			};
		}
	}
}

/** The error the memory route answers: a refusal is 409 `refused`, a wrong request 400, an unreadable file 409 `unreadable`. */
export const failure = (cause: unknown): { status: number; body: Record<string, unknown> } => {
	const error = cause as Error;
	const unreadable = /memory\.json/.test(error.message);
	return { status: error instanceof Refused || unreadable ? 409 : 400, body: { error: error instanceof Refused ? "refused" : unreadable ? "unreadable" : "bad_request", reason: error.message } };
};

/** The notice of a press whose raiser asked it itself (`asked`), kept in memory for `lateNotice`: the tool's result is that notice, unless its turn was stopped and the result never came (R-F006). A restart forgets them. */
const held = new Map<string, { text: string; at: number; act: string; pressAt: string | undefined; cleared?: boolean }>();
/** A held notice older than this is dropped: the stopped turn's raiser is not sent a decision that old. It outlasts a full round of 4 cards (`CAP_MS` 5 min each in waitask.ts) with a margin. */
export const HELD_MS = 25 * 60_000;

/** `{ op: "wait-notice", id, asker }` at the `ask` door: the asker's turn was stopped after its press, so the raiser (the asker) is sent the notice the result would have been. Once, and only to the session that asked. */
export async function lateNotice(d: PressDeps, workspace: string, json: Record<string, unknown>, via: PressDoor = "pi"): Promise<{ status: number; body: Record<string, unknown> }> {
	const key = `${workspace}\n${String(json.id)}`, hold = held.get(key);
	if (via !== "ask") return { status: 409, body: { error: "refused", reason: "no notice is held for that session" } };
	const raiser = raiserOf(d, updateMemory(d.slot, workspace, d.now(), () => undefined).memory.entries.find((e) => e.id === json.id)?.card?.from?.id);
	const mine = hold !== undefined && raiser !== undefined && json.asker === raiser;
	// `clear`: the tool's own result came back, so the held notice is not needed. Only the raiser's own call clears it, and the hold stays (marked) until it expires, so a stop that lands during the request can `recover` it.
	if (json.clear === true) return (mine && (hold.cleared = true), { status: 200, body: { cleared: mine } });
	if (!hold || !mine || (hold.cleared && json.recover !== true) || d.now() - hold.at > HELD_MS) return (!hold || d.now() - hold.at > HELD_MS ? held.delete(key) : false, { status: 409, body: { error: "refused", reason: "no notice is held for that session" } });
	held.delete(key);
	const status = await deliver(d, raiser, hold.text, String(json.id));
	try {
		updateMemory(d.slot, workspace, d.now(), (m) => {
			const e = m.entries.find((x) => x.id === json.id);
			if (e?.press && e.press.act === hold.act && e.press.at === hold.pressAt) e.press.main = { status, at: iso(d.now()) };
		});
	} catch { /* the wait is gone meanwhile */ }
	return { status: 200, body: { delivery: status } };
}

/**
 * `{ op: "press", id, act, option?, reason? }` of the boss's route. The raiser is told by its session id: a card whose raiser is not live now is `gone` and nothing is sent. The tower's event is queued last, with the delivery in its text.
 * At the `ask` door the press may name its `asker` (the session whose `boss_wait_ask` drew the dialog): when that is the raiser, the tool's own result is its notice, so none is sent and the delivery is `asked`.
 */
export async function pressRequest(d: PressDeps, workspace: string, json: Record<string, unknown>, via: PressDoor = "pi"): Promise<{ status: number; body: Record<string, unknown> }> {
	if (typeof json.id !== "string") return { status: 400, body: { error: "bad_request", reason: "A press names the wait (id)" } };
	if (json.sheetDigest !== undefined && d.autoOn?.()) return { status: 409, body: { error: "refused", reason: "auto mode started" } };
	if (json.act === "secret" && d.autoOn?.()) return { status: 409, body: { error: "refused", reason: "end auto mode first (/boss auto off): a secret is entered at the keyboard" } };
	if (json.value !== undefined) return { status: 400, body: { error: "bad_request", reason: "A press carries no value: a secret is entered in the terminal, never here" } };
	let plan: Plan;
	const now = d.now();
	try {
		plan = updateMemory(d.slot, workspace, now, (m) => {
			const previous = findWait(m, json.id).response;
			const next = pressWait(m, Math.max(now, previous ? Date.parse(previous.at) + 1 : now), json, d.locale), p = next.entry.press!;
			if (next.card && p.act !== "secret" && p.act !== "restate") {
				const text = p.act === "choose" ? next.card.options![p.option!]!.label : p.act === "decline" ? `Declined${quoted(p.reason)}` : DONE_LABEL[next.card.lang];
				next.entry.response = { text, at: p.at, where: via };
			}
			if (next.entry.rule && p.act === "choose") {
				resolveWait(m, next.entry.id, next.card!.options![p.option!]!.label, now); // first: when it is refused, the rule is untouched
				d.rulePress?.(next.entry.rule, p.option!, via, next.card?.from?.id, `card:${workspace}:${next.entry.id}`);
			}
			if (next.entry.shipAsk && p.act === "choose") {
				resolveWait(m, next.entry.id, next.card!.options![p.option!]!.label, now);
				if (p.option === DEPLOY) try { if (!d.shipPress) throw new Error("the ship list is not kept here"); d.shipPress(next.entry.shipAsk); } catch (error) { throw new Refused((error as Error).message); }
			}
			return next;
		}, undefined, byOf(via)).value;
	} catch (cause) {
		return failure(cause);
	}
	// Close siblings only after this memory write, or it would overwrite their new state.
	if (plan.entry.rule && plan.act === "choose" && plan.entry.press?.option === LIFT && d.rulePress) closeCards(d.slot, [plan.entry.rule.id], now);
	const raiser = raiserOf(d, plan.card?.from?.id);
	let status: Delivery | undefined, lent: string | undefined;
	if (plan.card?.mac && plan.act === "choose" && plan.entry.press?.option === 0 && raiser) {
		lent = (await d.lend?.(raiser, plan.card.from?.name, plan.card.mac, `card:${workspace}:${plan.entry.id}:${plan.entry.press.at}`).catch(() => undefined)) ?? "sb recorded no loan of his Mac: its session is gone.";
		plan.notice = `${plan.notice} ${lent}`;
	}
	if (raiser?.startsWith("link:") && d.linkPress) status = await d.linkPress(plan.entry.id, plan.act).catch((): Delivery => "failed");
	else if (plan.notice && raiser) {
		const asked = via === "ask" && json.asker === raiser;
		if (asked) {
			held.set(`${workspace}\n${plan.entry.id}`, { text: plan.notice, at: d.now(), act: plan.act, pressAt: plan.entry.press?.at });
			for (const k of [...held.keys()].slice(0, -64)) held.delete(k);
		}
		status = asked ? "asked" : await deliver(d, raiser, cardNotice(plan), plan.entry.id);
		try {
			updateMemory(d.slot, workspace, d.now(), (m) => {
				const e = m.entries.find((x) => x.id === plan.entry.id);
				if (e?.press && e.press.act === plan.act && e.press.at === plan.entry.press?.at) e.press.main = { status: status!, at: iso(d.now()) };
			});
		} catch { /* the wait was resolved or dropped meanwhile: the event below still goes */ }
	}
	const text = plan.event(status ?? "");
	if (!plan.entry.rule && !plan.entry.shipAsk) d.boss(text); // the rule itself says what holds now: nothing is left for a tower to do
	d.log.line("tower-memory", { workspace, op: "press", act: plan.act, id: plan.entry.id, by: "boss", via, ...(status ? { delivery: status } : {}) });
	const kept = updateMemory(d.slot, workspace, d.now(), () => undefined).memory;
	return { status: 200, body: { ...memoryView(kept), id: plan.entry.id, ...(lent ? { loan: lent } : {}), ...(kept.entries.find((x) => x.id === plan.entry.id)?.press ? { press: kept.entries.find((x) => x.id === plan.entry.id)!.press } : {}) } };
}
