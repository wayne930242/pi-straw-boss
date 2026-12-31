import type { NeedAnswer, NeedCardView } from "../src/contracts/need.ts";
import type { Reply } from "../src/owners.ts";
import { newId } from "./post.ts";

// What he chose and typed on the need cards (need.ts), kept in the tab at each change: closing the sheet, a new snapshot, an answer that never came or a card that was answered elsewhere loses none of it. Only an answer that arrived, or his own press, drops it.
// Nothing here is an answer yet: it goes when he has seen the list of what will be sent and pressed the button on it.

/** `pick`: the option he pressed, or `own` for words of his own. `note`: what he added to an option. `sent`: the id of an answer that is on its way, or whose end nobody knows, so that sending it again is never a second one. */
export interface Draft { card: NeedCardView; pick?: number | "own"; text: string; note: string; sent?: string }

/** What one reply may hold in bytes (src/owners.ts `REPLY_BYTES`; tests/need-page.test.ts holds the two together). */
export const BYTES = { text: 8192, note: 2048, all: 12_288 } as const;
/** So much of a request's 64 KB (src/control.ts `MAX_BODY`) is filled before another is made: three of the longest answers, or some two hundred plain ones. */
export const REQUEST = 48_000;
const size = (x: unknown) => new TextEncoder().encode(typeof x === "string" ? x : JSON.stringify(x)).length;
/** What a store takes: line breaks and tabs stay, other control characters go. */
const clean = (text: string) => text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "").trim();

const SLOT = "sb-need";
const drafts = new Map<string, Draft>();
let read = false;
function all() {
	if (!read) try {
		read = true;
		for (const [id, d] of Object.entries(JSON.parse(sessionStorage.getItem(SLOT) ?? "{}") as Record<string, Draft>)) if (typeof d?.card?.question === "string" && typeof d.text === "string" && typeof d.note === "string") drafts.set(id, d);
	} catch { /* a browser that keeps nothing keeps it in the page alone */ }
	return drafts;
}
const save = () => { try { drafts.size ? sessionStorage.setItem(SLOT, JSON.stringify(Object.fromEntries(drafts))) : sessionStorage.removeItem(SLOT); } catch { /* as above */ } };
/** As a page that was loaded again reads it (tests). */
export const reread = () => (drafts.clear(), (read = false));

/** The draft of a card. A choice made on another version of it is none; the words stay. */
export function draftOf(card: NeedCardView): Draft {
	const d = all().get(card.id);
	return !d ? { card, text: "", note: "" } : d.card.digest === card.digest ? d : { card, text: d.text, note: d.note };
}
export function keep(d: Draft) {
	d.pick === undefined && !d.text.trim() && !d.note.trim() ? all().delete(d.card.id) : all().set(d.card.id, d);
	save();
}
/** His own change: what was sent before is another answer now. */
export const change = (card: NeedCardView, over: Partial<Omit<Draft, "card" | "sent">>) => { const { sent: _sent, ...d } = draftOf(card); keep({ ...d, ...over }); };
export const drop = (id: string) => { all().delete(id); save(); };
/** The words he typed, his answer first. */
export const wordsOf = (d: Draft) => [d.text, d.note].map(clean).filter(Boolean);
/** The cards he typed on that are not among `here`. */
export const leftOver = (here: ReadonlySet<string>): NeedCardView[] => [...all().values()].filter((d) => !here.has(d.card.id) && wordsOf(d).length).map((d) => d.card);

const replyOf = ({ pick, text, note }: Draft): Reply | undefined => (pick === undefined ? undefined : pick === "own" ? (clean(text) ? { text: clean(text) } : undefined) : { choices: [pick], ...(clean(note) ? { note: clean(note) } : {}) });
/** Whether the words that go with his choice are more than an answer may hold. */
export function tooLong(d: Draft) {
	const r = replyOf(d);
	return Boolean(r && (size(r.text ?? "") > BYTES.text || size(r.note ?? "") > BYTES.note || size([r]) > BYTES.all));
}
/** What he answers a card with, when it can go as it stands. */
export const markOf = (card: NeedCardView): Reply | undefined => ((d) => (tooLong(d) ? undefined : replyOf(d)))(draftOf(card));

/** These go now: from here on nobody knows whether they arrived until a reply says so. */
export const going = (cards: readonly NeedCardView[], answers: readonly NeedAnswer[]) => { for (const a of answers) { const card = cards.find((c) => c.id === a.id); if (card) keep({ ...draftOf(card), sent: a.answerId }); } };

/** The requests that carry these cards' answers, an asker's together where they fit: each hears one message a request. */
export function requestsOf(cards: readonly NeedCardView[]): NeedAnswer[][] {
	const askers = new Map<string, NeedAnswer[]>();
	for (const card of cards) {
		const reply = markOf(card), d = draftOf(card);
		if (!reply) continue;
		const who = `${card.ws ?? ""} ${card.asker}`;
		askers.set(who, [...(askers.get(who) ?? []), { id: card.id, digest: card.digest, answerId: d.sent ?? newId(), replies: [reply] }]);
	}
	const out: NeedAnswer[][] = [];
	for (const own of askers.values()) {
		if (out.length && size([...out.at(-1)!, ...own]) <= REQUEST) out.at(-1)!.push(...own);
		else own.forEach((a, i) => (i && size([...out.at(-1)!, a]) <= REQUEST ? out.at(-1)!.push(a) : out.push([a])));
	}
	return out;
}
