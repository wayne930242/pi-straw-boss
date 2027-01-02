import type { CarRowV1 } from "../carline.ts";
import { ENTRY_WORDS, SHIP_WORDS } from "../contracts/ship.ts";
import type { Move } from "../server/cartodos.ts";
import { iso } from "../server/phrase.ts";
import { sameLink } from "../todo/handed.ts";
import { current, off, offWhy } from "./fate.ts";
import { type Entry, joining, neverTested, type State } from "./fold.ts";
import { ended as over, shipping } from "./targets.ts";
import { type Lang, short, whyLine, word } from "./words.ts";

// The owner's todo follows his entry (docs/specs/2027-01-01-ship-registry.md, "Who is told"). What is due is the difference between the registry and the todo as its list has it: nothing is kept of a move, one whose answer was lost is
// found again at the next look, and one made twice changes nothing. The session that has the todo writes it (src/shiprows.ts). Pure.

export interface Home { id: string; s: State }
/** A todo that is open, or that was handed over to these links and holds them still. */
export interface Held { uid: string; rides: string[] }
interface At { h: Home; e: Entry }
const linkOf = ({ e }: At) => `car:${e.head}`, latest = (of: readonly At[], at: (e: Entry) => number): number => Math.max(-Infinity, ...of.map((x) => at(x.e)));

export function todoMoves(homes: readonly Home[], held: readonly Held[], lang: Lang): { moves: Move[]; rows: CarRowV1[] } {
	const moves: Move[] = [], rows: CarRowV1[] = [];
	const find = (is: (e: Entry) => boolean): At[] => [...new Map(homes.flatMap((h) => Object.values(h.s.entries).filter(is).map((x) => { const e = current(h.s, x); return [`${h.id} ${e.id}`, { h, e }] as const; }))).values()];
	for (const { uid, rides } of held) {
		const of = find((e) => e.owner.todo?.uid === uid), failed = (e: Entry) => off(e) || e.blamed !== undefined, sinceOf = (e: Entry) => e.blamedAt ?? e.since, ended = of.filter((x) => failed(x.e)), good = of.filter((x) => !failed(x.e)), back = latest(ended, sinceOf), sent = latest(good, (e) => e.cleared ?? e.at);
		const add = (event: Move["event"], at: number, fields: Record<string, unknown>) => void moves.push({ id: `${event} ${uid} ${at}`, event, item: uid, fields: { ...fields, at: iso(at) } });
		if (sent > back) {
			// It goes with every entry it has, once one was shipped since the last that got off, and it goes again with a newer head.
			const goes = !rides.length || good.some((x) => x.e.state === "ready" && !rides.some((l) => sameLink(l, linkOf(x)))), links = goes ? [...good.map(linkOf), ...rides.filter((l) => !find((e) => sameLink(l, `car:${e.head}`)).length)] : rides;
			const names = good.map(({ h, e }) => `${h.s.name} #${e.first} (${short(e.head)})`).join(", ");
			if (goes) add("todo:hand-over", sent, { to: links.join(" "), receipt: `registered as ${names}`, line: `ship ${names}` });
			for (const link of links) for (const { h, e } of find((x) => sameLink(link, `car:${x.head}`))) if (over(e)) add("todo:settle", Math.max(e.done!, e.cleared ?? 0), { link, line: `landed ${e.version} @ ${(h.s.versions.find((v) => v.version === e.version)?.commit ?? e.head).slice(0, 9)}` });
		} else if (ended.length && rides.length) {
			const last = ended.find((x) => sinceOf(x.e) === back)!;
			add("todo:reopen", back, { link: linkOf(last), reason: offWhy(last.h.s, last.e) });
		}
		for (const { h, e } of of) if (e.state === "ready" || e.state === "back" || (e.state === "merged" && !over(e))) {
			const is = joining(h.s, e.id) ? "joining" : e.state === "merged" && shipping(h.s, e.version!) ? "shipping" : e.state, moves = is !== "ready" && is !== "back", why = e.why ?? (e.state === "merged" ? undefined : h.s.holds.lane?.why);
			rows.push({ id: `ship:${h.id}:${e.id}`, item: uid, tickets: e.tickets, phase: moves ? "riding" : is === "ready" ? "waiting" : "returned", tone: is === "back" || e.blamed !== undefined ? "bad" : moves ? "ok" : "wait", line: `🚢 ${h.s.name} #${e.first} · ${word(lang, ENTRY_WORDS[is].words)}`, ...(why ? { wait: whyLine(lang, why) } : neverTested(h.s).some((v) => v.version === e.version) ? { wait: word(lang, SHIP_WORDS.untested.words) } : {}), since: e.since });
		}
	}
	return { moves, rows };
}
