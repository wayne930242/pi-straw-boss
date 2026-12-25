import type { Slot } from "./record.ts";
import type { By } from "../autostate.ts";
import type { Decided, Note, Period } from "./automode.ts";
import { type WatchReport, watchLines } from "./autowatch.ts";
import { cardLines, type NightList, planLines } from "./nightlist.ts";
import { type Entry, hhmm, lapsed, readMemory, updateMemory } from "./towermemory.ts";

// What auto mode adds for the towers (docs/specs/2026-11-09-auto-mode.md, §6 and §8): the line of a brief, the waits parked, the message to the raiser of a parked card, the check of a `basis`, and the return list the end of auto
// mode builds from one period. When the period ends, every parked card still waiting is shown to the boss again, open, as one list (boss 2026-12-06, A1, which replaces AR-D3's close-and-return of docs/specs/2026-11-21-auto-return.md). Pure
// functions over the memory files and the period; the server wires them in towers.ts and automode.ts.

/** The one line every tower and head brief gains while auto mode is on, written by code (§6). */
export const briefLine = (since: string | undefined): string =>
	`Auto mode: on since ${since ? hhmm(since) : "?"} (the boss is away). A wait for the boss you record is parked and raises no alert. Answer a blocked call yourself only from your memory's standing instructions and decisions or a boss event you took; a sender's quote alone is not enough: record the wait and tell the sender with tower_reply to go on without it.`;
/** What the raiser of a parked card is told, once, under the `wait_parked` header (not `wait_card`, which means the boss's answer). */
export const parkedText = (id: string): string => `Wait ${id} is parked: the boss is away (auto mode). Do not wait on it, and do not ask it again: if it has not lapsed when they are back it is shown to them with the other parked cards, and their answer comes to you as a wait_card message.`;

/** A tower's workspace as the memory files know it (the head's is its own workspace, bound to its folder). */
export interface Target { workspace: string; label: string; /** The head tower's own memory (its wait ids are counted apart from the towers'). */ head?: true }
/**
 * Where a parked card went when auto mode ended under AR-D3 (2026-11-21 to 2026-12-06): `raiser`, a message to the session that raised it; `tower`, an event of the tower that holds it; `gone`, closed with nobody to take it. Only a
 * list or a card written then carries it; since A1 every parked card stays open for the boss.
 */
export type Returned = "raiser" | "tower" | "gone";
export interface ParkedRow { workspace: string; /** Set for the head's rows: a wait id alone does not tell the head's W1 from a tower's. */ head?: true; tower: string; id: string; text: string; type: string; from?: string; at: string; /** Only in a list written under AR-D3 (see `Returned`). */ returned?: Returned }

const waitsForBoss = (e: Entry, now: number) => e.kind === "wait" && e.for === "boss" && (e.state === "open" || e.state === "answered") && !lapsed(e, now);

/** Parks every open boss wait that is not parked yet (auto mode just turned on); returns the ones newly parked, with the raiser that must be told once (`parkedTold` is set in the same write, so a restart never tells twice). */
export function parkOpen(slot: Slot, now: number, targets: Target[]): { target: Target; entry: Entry }[] {
	const out: { target: Target; entry: Entry }[] = [];
	for (const target of targets) {
		const probe = readMemory(slot, target.workspace, now);
		if (probe.problem || !probe.memory.entries.some((e) => waitsForBoss(e, now) && !e.parked)) continue;
		const { value } = updateMemory(slot, target.workspace, now, (m) => m.entries.filter((e) => waitsForBoss(e, now) && !e.parked).map((e) => (Object.assign(e, { parked: true, ...(e.card?.from && !e.card.from.gone ? { parkedTold: true } : {}) }), { ...e })));
		out.push(...value.map((entry) => ({ target, entry })));
	}
	return out;
}
/** The parked waits that are still open, for the return list. */
export function parkedRows(slot: Slot, now: number, targets: Target[]): ParkedRow[] {
	return targets.flatMap((t) => {
		const { memory, problem } = readMemory(slot, t.workspace, now);
		return problem ? [] : memory.entries.filter((e) => waitsForBoss(e, now) && e.parked).map((e) => rowOf(t, e));
	});
}
const rowOf = (t: Target, e: Entry, returned?: Returned): ParkedRow => ({ workspace: t.workspace, ...(t.head ? { head: true as const } : {}), tower: t.label, id: e.id, text: e.text.slice(0, 160), type: e.card?.type ?? "legacy", ...(e.card?.from ? { from: e.card.from.name } : {}), at: e.at, ...(returned ? { returned } : {}) });

// --- the end of the period: the parked cards are shown to the boss again (A1) -------------------------------------------------------------------------------------------------

/** A card that still waits for the boss: open, with no press but a secret's first step, which still waits for the value. One the boss answered (a press, or a reply in its box) is the tower's to resolve. */
const waitsStill = (e: Entry, now: number) => waitsForBoss(e, now) && e.state === "open" && (!e.press || e.press.act === "secret");
/**
 * The period is over (boss 2026-12-06, A1): every parked card loses the flag and stays as it is, so a card that still waits is open for the boss again. On the primary slot a boss wait keeps `listed`: the return list (the page's
 * return panel, `/boss auto off`'s text, `/boss wait`) replaces its initial alert, not its pre-lapse reminder. A secondary slot's cards are on no return list (the list is the primary's), so they stay plain open cards that alert as
 * any card does (review R-F003). Nothing is closed and nobody is told to ask again. Returns the rows of every card that still waits, for the list, parked or not (boss 2026-12-22): one whose tower did not stand at the switch on was
 * never parked, and it is either silent (an earlier list named it) or alerted while he was away.
 */
export function showParked(slot: Slot, now: number, targets: Target[]): ParkedRow[] {
	const out: ParkedRow[] = [];
	for (const target of targets) {
		const probe = readMemory(slot, target.workspace, now);
		if (probe.problem || !probe.memory.entries.some((e) => e.parked || waitsStill(e, now))) continue;
		const { value } = updateMemory(slot, target.workspace, now, (m) => m.entries.flatMap((e) => {
			const still = waitsStill(e, now);
			if (slot.primary && (still || (e.parked && waitsForBoss(e, now)))) e.listed = true;
			delete e.parked;
			delete e.parkedTold;
			return still ? [rowOf(target, e)] : [];
		}));
		out.push(...value);
	}
	return out;
}
/**
 * The entries of a tower that a list names; undefined for a list with a row that cannot be read. A row names its card by id. A card worded anew since has a new id and the time it was first raised, so a row whose id is gone names
 * the newest later card of that time no other row names: cards raised in the same millisecond are told apart.
 */
function namedBy(list: Report, workspace: string, head: boolean, entries: Entry[]): Set<Entry> | undefined {
	if (!list.parked.every((r: Partial<ParkedRow> | null) => typeof r?.workspace === "string" && typeof r.id === "string" && typeof r.at === "string")) return undefined;
	const rows = list.parked.filter((r) => (head ? r.head === true : !r.head && r.workspace === workspace)), n = (id: string) => Number(id.slice(1));
	const named = new Set(entries.filter((e) => rows.some((r) => r.id === e.id && r.at === e.at)));
	for (const r of rows) {
		const anew = entries.some((e) => e.id === r.id) ? undefined : entries.filter((e) => e.at === r.at && n(e.id) > n(r.id) && !named.has(e)).at(-1);
		if (anew) named.add(anew);
	}
	return named;
}
/**
 * A tower that stands with auto mode off: a card `showParked` never saw, since the tower did not stand when auto mode ended (closed then, or its server stopped before the list was built), is silent and on no list. It loses the
 * silent marks and is a plain open card that alerts, as a secondary slot's is. That is every card still parked, and a waiting card an earlier list named that the last one (`list`) does not. A restart or a reseat changes nothing: the
 * last list names every card that waited then. With no list, or one that cannot be read, only the parked cards are released. A card that had its reminder stays as it is.
 */
export function releaseParked(slot: Slot, now: number, workspace: string, list?: Report, head = false): void {
	if (readMemory(slot, workspace, now).problem) return;
	updateMemory(slot, workspace, now, (m) => {
		const named = list && namedBy(list, workspace, head, m.entries);
		for (const e of m.entries) if (e.parked || (named && e.listed && !e.reminded && waitsStill(e, now) && !named.has(e))) (delete e.parked, delete e.parkedTold, delete e.listed);
	});
}

/** `basis` of a reply that decides a blocked call (§6): a standing instruction or decision of the memory, or a boss event of the run that is no press. Anything else is `none`. */
export function basisOf(basis: unknown, memory: { entries: Entry[] }, events: { id: string; press?: true }[]): string {
	if (typeof basis !== "string") return "none";
	const id = basis.trim();
	if (/^[SD]\d+$/.test(id)) return memory.entries.some((e) => e.id === id && (e.kind === "standing" || e.kind === "decision")) ? id : "none";
	return events.some((e) => e.id === id && !e.press) ? id : "none";
}

// --- the return list -----------------------------------------------------------------------------------------------------------------------------------------------

export interface Line { session: string; tool: string; kind: Note["kind"]; count: number; first: string; gist: string }
/** An ask a controlled box forwarded and auto mode left waiting (D6). */
export interface BoxAsk { box: string; gist: string }
export interface Report {
	v: 1;
	since: string;
	until: string;
	on: string;
	off: string;
	parked: ParkedRow[];
	lines: Line[];
	decided: Decided[];
	stillWaiting: Line[];
	boxes: BoxAsk[];
	foreign: { at: string; why: string }[];
	/** What the head tower's watch saw and did (autowatch.ts); absent when it never came due, and in a list written before it existed. */
	watch?: WatchReport;
	/** What the night rule decided, the need cards that wait, and each main's plan (nightlist.ts); absent with nothing to say, and in a list written before it existed. */
	night?: NightList;
	/** A terminal has printed it (`auto-printed`); until then the next list carries what the night rule decided. */
	printed?: true;
	/** When the list before it ended, if no terminal had printed that one when this was made: a card that closed between the two belongs here. */
	unread?: string;
	/** Sleep measured in this period, even when the watch never came due. */
	sleptMs?: number;
}
const who = (by: By) => `${by.via}: ${by.name}`;
const group = (notes: Note[]): Line[] => {
	const lines = new Map<string, Line>();
	for (const n of notes) {
		const key = `${n.session}\u0000${n.tool}\u0000${n.kind}`, had = lines.get(key);
		if (had) had.count++;
		else lines.set(key, { session: n.session, tool: n.tool, kind: n.kind, count: 1, first: n.at, gist: n.gist });
	}
	return [...lines.values()];
};
export function buildReport(p: Period, on: By, off: By, until: string, parked: ParkedRow[], boxes: BoxAsk[] = [], watch?: WatchReport, night?: NightList): Report {
	return {
		v: 1, since: p.since, until, on: who(on), off: who(off), parked, lines: group(p.notes.filter((n) => n.kind !== "still-waiting")), decided: p.decided,
		stillWaiting: group(p.notes.filter((n) => n.kind === "still-waiting")), boxes, foreign: p.foreign, ...(watch ? { watch } : {}), ...(night ? { night } : {}), ...(p.sleep?.sleptMs ? { sleptMs: p.sleep.sleptMs } : {}),
	};
}
const sleepLine = (r: Report): string => {
	const min = Math.round((r.sleptMs ?? 0) / 60_000);
	return min ? ` The Mac slept for about ${Math.floor(min / 60)} h ${min % 60} min. No auto watch ran during sleep.` : "";
};
/** What a person did not choose: the cancels and refusals of the period (the count of the head's event). */
const cancelled = (r: Report) => r.lines.filter((l) => l.kind !== "re-asked").reduce((n, l) => n + l.count, 0);
export const summaryOf = (r: Report) => ({ parked: r.parked.length, towers: new Set(r.parked.map((p) => p.workspace)).size, cancels: cancelled(r), decided: r.decided.length, stillWaiting: r.stillWaiting.length, boxes: r.boxes.length, foreign: r.foreign.length });
/**
 * The one event the head tower gets when auto mode ends (§8, 4; A1): the parked cards wait for the boss, open, as one list. The head tells him once where they wait, never card by card, and may show them at its pane with
 * `boss_wait_ask` and no id, where each answer resolves its card everywhere.
 */
export const endEvent = (r: Report): string => {
	const s = summaryOf(r), n = r.night, back = (n?.taken?.length ?? 0) + (n?.gone?.length ?? 0);
	const cards = n && (n.ruled.length || n.open.length || back || n.settled?.length) ? ` The night rule decided ${n.ruled.length} question${n.ruled.length === 1 ? "" : "s"} without him, and ${n.open.length} wait${n.open.length === 1 ? "s" : ""} for him${back ? `; ${back} closed with no word of his` : ""}${n.settled?.length ? `; ${n.settled.length} card${n.settled.length === 1 ? " was" : "s were"} ended with words said to be his` : ""}: tell him once that /boss auto in any pi lists them.` : "";
	return `Auto mode ended at ${hhmm(r.until)} (${r.off}): ${s.parked ? `${s.parked} parked waits on ${s.towers} towers wait for the boss, open, as one list (the page's return panel, /boss wait)` : "no parked wait still needs the boss"}; ${s.cancels} cancels or refusals.${sleepLine(r)}${s.parked ? " Tell him once that they wait there, not card by card; boss_wait_ask with no id shows them to him one after another at your pane." : ""}${cards}`;
};
/** Where a row of a list written under AR-D3 went, as the printed list says it. */
const wentTo = (p: ParkedRow) => (p.returned === "tower" ? " → back to the tower" : p.returned === "gone" ? ` → closed: ${p.from ?? "the raiser"} is gone` : p.returned ? ` → back to ${p.from ?? "the raiser"}` : "");
/** What `/boss auto off` prints (§8, 2): the parked waits by `W<n>` first, open for the boss (A1), the rest folded by session. */
export function reportText(r: Report): string {
	const s = summaryOf(r);
	const out = [`Auto mode ended at ${hhmm(r.until)} (${r.off}); it ran from ${hhmm(r.since)} (${r.on}).${sleepLine(r)}`];
	if (r.night) out.push(...cardLines(r.night));
	// A1 (boss 2026-12-06): the parked cards are the boss's to answer now, together; an answer anywhere resolves the card everywhere.
	if (r.parked.length) out.push(`Parked waits (${r.parked.length}) wait for your answer, open as they were: answer them together on the page's return panel or with /boss wait; each answer resolves its card everywhere:`, ...r.parked.map((p) => `- ${p.id} (${p.tower}, ${p.type}${p.from ? `, from ${p.from}` : ""}): ${p.text}${wentTo(p)}`));
	else out.push("No parked wait still needs your answer.");
	if (r.night) out.push(...planLines(r.night));
	const bySession = Object.groupBy(r.lines, (l) => l.session || "(unknown)");
	if (r.lines.length) out.push(`Cancelled or refused (${s.cancels}):`, ...Object.entries(bySession).map(([session, lines]) => `- ${session}: ${lines!.map((l) => `${l.tool} ${l.kind}${l.count > 1 ? ` ×${l.count}` : ""}${l.gist ? ` "${l.gist}"` : ""} (from ${hhmm(l.first)})`).join("; ")}`));
	if (r.decided.length) out.push(`A tower answered a blocked call itself (${r.decided.length}):`, ...r.decided.map((d) => `- ${hhmm(d.at)} to ${d.to}, basis ${d.basis}: ${d.gist}`));
	if (r.stillWaiting.length) out.push(`Still waiting (no cancel: answer or close them):`, ...r.stillWaiting.map((l) => `- ${l.session}: ${l.tool}${l.gist ? ` "${l.gist}"` : ""}`));
	if (r.boxes.length) out.push("Asks of the boxes you control, left waiting:", ...r.boxes.map((b) => `- ${b.box}: ${b.gist}`));
	else out.push("Asks of the boxes you control: not collected in this version; look at the page's waiting dialogs.");
	if (r.foreign.length) out.push(`${r.foreign.length} foreign or unreadable write${r.foreign.length > 1 ? "s" : ""} to the state file were put back.`);
	if (r.watch) out.push(...watchLines(r.watch));
	return out.join("\n");
}
