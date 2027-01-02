import type { Why } from "../contracts/ship.ts";
import type { Bodies, Finding, Pressed, Result, Settings, ShipEvent, TabKind, Unknown } from "./events.ts";
import { foldTargets, onTarget, type Place, rank, undoFrom } from "./targets.ts";
import { neverTested, tested, unread } from "./unread.ts";

export { neverTested, tested, unread };

// The state of a ship registry, folded from its events (docs/specs/2027-01-01-ship-registry.md, "States"). Pure: no clock, no disk, no git. Plain objects all through, so `base.json` is the state as it is.

/** What an event of one kind says. */
type Of<K extends keyof Bodies> = Bodies[K];
export interface Entry extends Omit<Bodies["ready"], "entry"> {
	id: string;
	/** The number shown, by which the entries wait; `first` is the one its owner was told, where it took another's place since. */
	place: number; first: number;
	at: number;
	/** `ready` also while it is being joined: the open join says so (`joining`). */
	state: "ready" | "back" | "gone" | "merged"; since: number;
	/** `gone` for a newer head of its branch: it is not shown. */
	replaced?: string;
	why?: Why; run?: string; version?: string;
	/** Merged, and named as the one at fault since: by the reader of this run, or for the deploy of this run that failed on the target `blamedOn`; and when. */
	blamed?: string; blamedAt?: number; blamedOn?: string;
	/** Named so once, and the base passed with it since, or it is live after all: when. Its todo goes again and is settled by that time, as it opened in between. */
	cleared?: number;
	/** The ones it needs that got off, each with the event by which its owner is told. */
	lacks?: { n: number; need: string; name: string; why?: Why; off?: string }[];
	/** On `back` out of a join: how many others were in it, and the version they are merged as. */
	left?: { join: string; others: number; version?: string };
	/** Merged, and live on every first target he said yes to, or there is none, and tested as it stands on the base: since when. `done`: since when it was so first, which is its end. */
	over?: number; done?: number;
}
export interface Round extends Omit<Bodies["round"], "join"> { n: number; at: number }
export interface Join extends Omit<Bodies["join"], "join"> { id: string; at: number; rounds: Round[]; /** It began while the base had to be repaired, to repair it. */ repairs?: true }
/** One that left with a base that has to be repaired: who was on it, and what it met. `since`: that stop was known, so it was a try to repair it. */
export interface Try { entries: string[]; line?: string; since?: true }
export interface Run extends Of<"run"> { n: number; at: number; end?: Omit<Bodies["end"], "run"> & { n: number; at: number } }
export interface Hold extends Omit<Of<"hold">, keyof Pressed> { n: number; since: number; by: string; /** What stopped the lane beneath his pause: it stands when he lifts that. */ under?: Hold }
export interface Version extends Of<"merged"> { n: number; at: number; /** Nothing undoes one of its entries. */ alone?: true; /** Its tag, as read where it runs. */ label?: string; places: { id: string; place: number; title: string }[] }
export interface Verdict extends Of<"verdict"> { n: number; at: number; by: string }
/** An event somebody has to hear of. */
export interface Owed { n: number; at: number; is: "back" | "gone" | "off" | "merged" | "blame" | "hold" | "unknown" | "undo" | "lacks" | "note"; entry?: string; on?: string; version?: string }
export interface State {
	n: number;
	/** Missing before the first call. */
	on?: "on" | "off" | "asked"; onAt?: number; root?: string; name?: string; base?: string; found?: { gate: string[]; targets: string[] };
	/** The last settings a join began with: they stay in force while the base has a wrong file. */
	settings?: Settings;
	/** The sets that left with a base that has to be repaired, on the tip they were joined on: none of them tries there again before a `go`. */
	tried?: { tip: string; sets: Try[] };
	/** The stops for a fault on the base, by their words, each with its last event: one that somebody was told of is not told again, until a version passes or somebody says `go`. */
	heard?: Record<string, number>;
	/** What is known of each target that was ever set. */
	targets?: Record<string, Place>;
	/** The last `go` on the lane: what broke off before it is not counted. */
	went?: number;
	entries: Record<string, Entry>; places: number;
	join?: Join; /** The join before: its branch may still have to go. */ last?: { join: string; version: string };
	runs: Record<string, Run>;
	verdicts: Verdict[]; holds: Record<string, Hold>;
	versions: Version[]; /** How many there were, those included that are no longer kept. */ merged: number;
	owed: Owed[]; told: Record<string, { session: string; name: string; as: Bodies["told"]["as"]; at: number }>;
	/** His presses that wrote an event, with the time and what each was for (`pressedOn`): one that comes again after a crash, its answer never kept, is done already, and its id on anything else is no press. */
	pressed?: Record<string, { at: number; on: string }>;
	/** An event this version does not know: nothing moves. */
	unknown?: { what: string; at: number };
}
export const EMPTY: State = { n: 0, entries: {}, places: 0, runs: {}, verdicts: [], holds: {}, versions: [], merged: 0, owed: [], told: {} };
/** What a press did, as far as it named it: the time a pause ends, or the stop that a `go` was for. */
export const pressedOn = (act: "hold" | "go" | "allow", on: string, named?: number): string => `${act} ${on} ${named ?? ""}`.trimEnd();
/** How many verdicts are kept: one counts for its own head only. */
const VERDICTS = 200;

/** The entry that waits and goes on with the work of this one. */
const nextOf = (s: State, id: string): Entry | undefined => waiting(s).find((x) => x.after?.includes(id));
export const waiting = (s: State): Entry[] => Object.values(s.entries).filter((e) => e.state === "ready" && !joining(s, e.id)).sort((a, b) => a.place - b.place);
export const joining = (s: State, id: string): boolean => Boolean(s.join?.entries.includes(id)) && s.entries[id]?.state === "ready";
/** The entries of the open join that are still on it. */
export const aboard = (s: State): Entry[] => (s.join?.entries ?? []).flatMap((id) => (joining(s, id) ? [s.entries[id]!] : []));
/** An agent in a tab of its own, no command: the lane neither starts nor ends it (tabs.ts). */
export const isTab = <R extends Pick<Run, "kind">>(r: R): r is R & { kind: TabKind } => r.kind === "read" || r.kind === "joiner" || r.kind === "deployer";
/** The commands of the lane that run. */
export const openRuns = (s: State): Run[] => Object.values(s.runs).filter((r) => !r.end && !isTab(r) && !onTarget(r));
export const openTabs = (s: State): (Run & { kind: TabKind })[] => Object.values(s.runs).filter(isTab).filter((r) => !r.end);
/** The newest verdict on a commit decides. */
export const goodVerdict = (s: State, head: string): Verdict | undefined => ((v) => (v?.ok && !v.findings.some(serious) ? v : undefined))(s.verdicts.findLast((v) => v.head === head));
export const serious = (f: Finding): boolean => f.level === "P0" || f.level === "P1";
/** The runs of one step on one head, oldest first. */
export const stepRuns = (s: State, of: string, head: string, step: string, on?: "base"): Run[] => Object.values(s.runs).filter((r) => r.of === of && r.head === head && r.step === step && r.on === on && r.kind !== "merge" && !isTab(r));
export const mergeRuns = (s: State, of: string, head: string): Run[] => Object.values(s.runs).filter((r) => r.kind === "merge" && r.of === of && r.head === head);
/** What readers found on the base since the last version that passed, or from the verdict `from` on, by an entry that lies there or by none: each later reader looks at it again. */
export function faults(s: State, from = 0): Finding[] {
	const there = new Set(unread(s)?.entries.map((e) => e.id)), since = s.versions.findLast((v) => !v.unchecked)?.n ?? 0, all = s.verdicts.filter((v) => v.run && v.n > since && v.n >= from).flatMap((v) => v.findings.filter((f) => serious(f) && (!f.entry || there.has(f.entry))));
	return all.filter((f, i) => all.findLastIndex((x) => x.entry === f.entry && x.text === f.text) === i); // the newest word of each, last
}
/** What stops the lane until the base is repaired: meanwhile only an urgent entry or the repair of one that was blamed may try. */
export const broken = (h: Pick<Hold, "why"> | undefined): boolean => h?.why.is === "base-red" || h?.why.is === "another-tree";
/** It goes on with one that was blamed for what lies on the base, or is on its branch: shipped before the fault was named, it does not say so. */
export const repairs = (s: State, e: Entry): boolean => Object.values(s.entries).some((x) => x.blamed !== undefined && !tested(s, x) && (e.after?.includes(x.id) || x.branch === e.branch));
export const mayTry = (s: State, e: Entry): boolean => Boolean(e.urgent) || repairs(s, e);
/** How the last run of one ended; `open` while it runs, nothing before its first. */
export const lastOf = (runs: readonly Run[]): Result | "open" | undefined => { const r = runs.at(-1); return r && (r.end?.result ?? "open"); };
/** Every gate step passed on the round's head. Its read is the lane's to ask. */
export const gateGreen = (s: State, j: Join, r: Round): boolean => j.settings.gate.every((step) => lastOf(stepRuns(s, j.id, r.head, step)) === "ok");
/** A joiner was asked for the head that takes the place of this round's: nothing of this one counts any more. */
export const overtaken = (s: State, j: Join, r: Round): boolean => Object.values(s.runs).some((x) => x.kind === "joiner" && x.of === j.id && x.n > r.n && x.head !== r.head);
/** The newest round passed its gate and goes to the base: nobody gets off it, and nobody takes the lane from it. */
export const landing = (s: State): boolean => { const j = s.join, r = j?.rounds.at(-1); return j !== undefined && r !== undefined && gateGreen(s, j, r) && !overtaken(s, j, r); };
/** The step that was run once more after a red one. There is one such run for a head, and one that is green for a whole join. */
export const secondRun = (s: State, j: Join): Run | undefined => Object.values(s.runs).findLast((r) => r.of === j.id && !r.on && r.kind === "gate" && (r.head === j.rounds.at(-1)?.head || r.end?.result === "ok") && stepRuns(s, j.id, r.head, r.step).some((x) => x.n < r.n && x.end?.result === "red"));

/** Blamed for a deploy once more while its repair is on its way: it waits, or is merged and was not in what failed now. Its owner has done what he could. */
const goesOn = (s: State, e: Of<"blame">): boolean => {
	const failed = s.versions.findLast((v) => v.commit === s.runs[e.run ?? ""]?.head);
	return e.target !== undefined && failed !== undefined && s.entries[e.entry]?.blamed !== undefined && Object.values(s.entries).some((x) => x.after?.includes(e.entry) && (x.state === "ready" || (x.state === "merged" && rank(x.version) > rank(failed.version))));
};

/** One event more. The state given is not changed. */
export function fold(state: State, e: ShipEvent | Unknown): State {
	if ("unknown" in e) return { ...state, n: Math.max(state.n, e.n ?? 0), ...(state.unknown ? {} : { unknown: { what: e.unknown, at: e.at ?? 0 }, owed: [...state.owed, { n: e.n ?? -1, at: e.at ?? 0, is: "unknown" as const }] }) };
	if (e.n <= state.n) return state; // it is in the state already: a crash fell between the new base.json and the old lines' end
	const s = folded({ ...state, n: e.n }, e);
	foldTargets(s, e, e.ev === "go" ? state.holds[e.on] : undefined);
	if (e.ev === "end") { // a failure that comes after the reply to his pause: no new stop to lift, but he has to hear
		const on = s.runs[e.run]?.of, failed = on && undoFrom(s, s.targets?.[on]?.tries);
		if (on && failed && s.holds[on]?.by === "boss" && !undoFrom(state, state.targets?.[on]?.tries)) s.owed = [...s.owed, { n: e.n, at: e.at, is: "undo", on, version: failed }];
	}
	return s;
}
function folded(s: State, e: ShipEvent): State {
	if ((e.ev === "hold" || e.ev === "go") && e.press) s.pressed = { ...s.pressed, [e.press]: { at: e.at, on: pressedOn(e.ev, e.on, e.ev === "go" ? s.holds[e.on]?.since : e.until) } };
	if (e.ev === "allow" && e.press) s.pressed = { ...s.pressed, [e.press]: { at: e.at, on: pressedOn("allow", e.id ?? "") } };
	const put = (id: string, over: Partial<Entry>) => { const was = s.entries[id]; if (was) s.entries = { ...s.entries, [id]: { ...was, ...over } }; };
	const owe = (o: Omit<Owed, "n" | "at">) => { s.owed = [...s.owed, { n: e.n, at: e.at, ...o }]; };
	/** An entry gets off and waits again, unless one that goes on with its work waits already: that one takes its place. */
	const wait = (id: string, over: Partial<Entry> = {}) => {
		const mine = s.entries[id];
		if (!mine || mine.state !== "ready") return;
		const newer = nextOf(s, id);
		if (newer) (put(newer.id, { place: mine.place }), put(id, { state: "gone", since: e.at, replaced: newer.id, ...over }));
		else if (s.on === "off") (put(id, { state: "gone", since: e.at, ...over }), owe({ is: "off", entry: id }));
		else put(id, over);
	};
	switch (e.ev) {
		case "asked": case "on":
			return { ...s, on: e.ev, onAt: e.at, root: e.root, name: e.name, base: e.base, found: { gate: e.gate, targets: e.targets } };
		case "off":
			s.on = "off"; s.onAt = e.at;
			s.holds = without(s.holds, "settings"); // nothing reads the base's settings any more; switched on again, the first join does
			for (const w of waiting(s)) if (!e.there?.includes(w.id)) wait(w.id);
			return s;
		case "ready": {
			const { v: _v, n: _n, ev: _ev, by: _by, entry: id, ...facts } = e, was = new Set(e.after), olds = waiting(s).filter((x) => was.has(x.id)), place = olds[0]?.place ?? s.places + 1;
			for (const old of olds) put(old.id, { state: "gone", since: e.at, replaced: id });
			s.entries = { ...s.entries, [id]: { ...facts, id, place, first: place, state: "ready", since: e.at } };
			s.places = Math.max(s.places, place);
			s.owed = s.owed.filter((o) => o.is === "merged" || o.entry === undefined || !was.has(o.entry)); // who ships it again need not hear why it got off before
			return s;
		}
		case "set": { const { v: _v, n: _n, at: _at, ev: _ev, by: _by, entry, ...said } = e; put(entry, said); return s; }
		case "gone": if (s.entries[e.entry]?.state === "ready") { put(e.entry, { state: "gone", since: e.at }); if (e.other) owe({ is: "gone", entry: e.entry }); } return s;
		case "join": {
			const { v: _v, n: _n, ev: _ev, by: _by, join, ...facts } = e;
			for (const id of e.entries) put(id, { since: e.at });
			return { ...s, join: { ...facts, id: join, rounds: [], ...(broken(s.holds.lane) ? { repairs: true as const } : {}) } };
		}
		case "round": {
			if (s.join?.id !== e.join) return s;
			const { v: _v, ev: _ev, by: _by, join: _join, ...round } = e;
			return { ...s, join: { ...s.join, rounds: [...s.join.rounds, round] } };
		}
		case "left": {
			const j = s.join;
			if (j?.id !== e.join) return s;
			const off = aboard(s).map((x) => x.id), { base: tip, entries } = j.rounds.at(-1) ?? j;
			delete s.join;
			s.last = { join: j.id, version: j.version };
			if (entries.length && broken({ why: { is: e.why as Why["is"] } })) s.tried = { tip, sets: [...(s.tried?.tip === tip ? s.tried.sets : []), { entries, ...(e.line ? { line: e.line } : {}), ...(j.repairs ? { since: true as const } : {}) }] };
			for (const id of off) wait(id, { since: e.at });
			return s;
		}
		case "run": { const { v: _v, ev: _ev, by: _by, ...run } = e; return { ...s, runs: { ...s.runs, [e.run]: run } }; }
		case "end": {
			const was = s.runs[e.run];
			if (!was || was.end) return s;
			const { v: _v, ev: _ev, by: _by, run: _run, ...end } = e;
			return { ...s, runs: { ...s.runs, [e.run]: { ...was, end } } };
		}
		case "verdict": {
			const { v: _v, ev: _ev, ...verdict } = e;
			for (const id of new Set(e.run ? e.findings.map((f) => f.entry) : [])) if (id && s.entries[id] && !e.findings.some((f) => f.entry === id && serious(f))) owe({ is: "note", entry: id }); // who gets off hears of all of it then
			return { ...s, verdicts: [...s.verdicts, verdict].slice(-VERDICTS) };
		}
		case "lacks": put(e.entry, { lacks: [...s.entries[e.entry]?.lacks ?? [], { n: e.n, need: e.need, name: e.name, ...(e.why ? { why: e.why } : {}), ...(e.off ? { off: e.off } : {}) }] }); owe({ is: "lacks", entry: e.entry }); return s;
		case "blame": {
			if (s.entries[e.entry]?.state !== "merged" || goesOn(s, e)) return s;
			const { blamedOn: _on, ...was } = s.entries[e.entry]!, why: Why = typeof e.why === "string" ? { is: "deploy", text: e.why } : e.why; // the first registries had the deployer's words alone
			s.entries = { ...s.entries, [e.entry]: { ...was, why, blamed: e.run ?? "", blamedAt: e.at, ...(e.target ? { blamedOn: e.target } : {}), ...(e.run ? { run: e.run } : {}) } };
			owe({ is: "blame", entry: e.entry });
			return s;
		}
		case "back": {
			const mine = s.entries[e.entry], j = s.join?.entries.includes(e.entry) ? s.join : undefined;
			if (mine?.state !== "ready") return s;
			const newer = nextOf(s, mine.id);
			if (newer) put(newer.id, { place: mine.place });
			put(e.entry, { state: "back", since: e.at, why: e.why, ...(e.run ? { run: e.run } : {}), ...(newer ? { replaced: newer.id } : {}), ...(j ? { left: { join: j.id, others: j.entries.length - 1 } } : {}) });
			if (!newer) owe({ is: "back", entry: e.entry }); // else its work goes on in the newer one
			return s;
		}
		case "merged": {
			const { v: _v, ev: _ev, by: _by, ...version } = e, alone = e.entries.some((id) => s.entries[id]?.alone) ? { alone: true as const } : {};
			const places = e.entries.flatMap((id) => (s.entries[id] ? [{ id, place: s.entries[id].place, title: s.entries[id].title }] : []));
			for (const id of e.entries) { put(id, { state: "merged", since: e.at, version: e.version }); }
			for (const x of Object.values(s.entries)) if (x.left?.join === e.join) put(x.id, { left: { ...x.left, version: e.version } });
			const has = s.versions.find((x) => x.version === e.version); // the version that carried them already, tested
			if (has) return { ...s, versions: s.versions.map((x) => (x === has ? { ...x, ...alone, entries: [...x.entries, ...e.entries], places: [...x.places, ...places] } : x)) };
			if (!e.unchecked) delete s.heard;
			if (!e.unchecked) for (const x of unread(s)?.entries ?? []) if (x.blamed !== undefined) { // what was found there is repaired, or was never one: the base passed with it
				const { blamed: _blamed, blamedAt: _at, blamedOn: _on, why: _why, run: _run, ...fine } = x;
				s.entries = { ...s.entries, [x.id]: { ...fine, cleared: e.at } };
				s.owed = s.owed.filter((o) => o.is !== "blame" || o.entry !== x.id);
			}
			s.versions = [...s.versions, { ...version, ...alone, places }];
			s.merged++;
			const j = s.join?.id === e.join ? s.join : undefined;
			if (j) {
				delete s.join;
				s.last = { join: e.join, version: e.version };
				for (const id of j.entries) if (!e.entries.includes(id)) wait(id, { since: e.at }); // somebody merged one of them by hand: the others wait again
			}
			const held = s.holds.lane; // an urgent one repaired the base
			if (e.unchecked) return s;
			if (broken(held)) s.holds = without(s.holds, "lane");
			else if (broken(held?.under) && held) { const { under: _under, ...his } = held; s.holds = { ...s.holds, lane: his }; }
			return s;
		}
		case "hold": {
			const { v: _v, at: _at, ev: _ev, press: _press, door: _door, ...hold } = e, was = s.holds[e.on], his = was?.by === "boss" ? was : undefined, under = his ? his.under : was?.until === undefined ? was : undefined, before = his ? under : was; // one that lifts by itself is asked again anyway
			const stop: Hold = { ...hold, since: e.by !== "boss" && before?.why.is === e.why.is ? before.since : e.at }; // the same stop, with what was tried since
			s.holds = { ...s.holds, [e.on]: e.by === "boss" ? { ...stop, ...(under ? { under } : {}) } : his ? { ...his, under: stop } : stop };
			const words = e.why.is === "another-tree" ? JSON.stringify(e.why) : undefined, told = words === undefined ? undefined : s.told[s.heard?.[words] ?? 0]; // the base is read again after each push
			if (words !== undefined) s.heard = { ...s.heard, [words]: e.n };
			if (told) s.told = { ...s.told, [e.n]: told };
			else if (e.by !== "boss") owe({ is: "hold", on: e.on });
			return s;
		}
		case "go": {
			const under = s.holds[e.on]?.under;
			if (e.on === "lane" && e.by !== "sb" && s.holds.lane?.by !== "boss") delete s.heard;
			s.holds = { ...without(s.holds, e.on), ...(under ? { [e.on]: under } : {}) };
			if (e.on === "lane") s.went = e.n;
			if (e.on === "lane" && !under) delete s.tried;
			s.owed = s.owed.filter((o) => o.on !== e.on || o.n === under?.n); // nobody need hear of a stop that is over
			return s;
		}
		case "settings": case "running": case "failed": case "allow": return s; // all of it is the targets'
		case "told": return { ...s, owed: s.owed.filter((o) => o.n !== e.of || (e.entry !== undefined && o.entry !== e.entry)), told: { ...s.told, [e.of]: { session: e.session, name: e.name, as: e.as, at: e.at } } };
	}
}
const without = <T>(all: Record<string, T>, key: string): Record<string, T> => Object.fromEntries(Object.entries(all).filter(([k]) => k !== key));
export const foldAll = (events: Iterable<ShipEvent | Unknown>, from: State = EMPTY): State => { let s = from; for (const e of events) s = fold(s, e); return s; };

const DAY = 24 * 3600_000, PRESS_DAYS = 1, ENDED_DAYS = 30, RUN_DAYS = 14, VERSIONS = 200;
/** What `base.json` keeps: entries that ended a month ago, the runs whose logs are gone, and all but the newest versions go. */
export function trim(s: State, now: number): State {
	const entries = Object.fromEntries(Object.entries(s.entries).filter(([, e]) => e.state === "ready" || now - e.since < ENDED_DAYS * DAY));
	const trying = new Set(Object.values(s.targets ?? {}).flatMap(({ tries: t }) => (t ? [t.run, t.undo, t.bad] : [])));
	const runs = Object.fromEntries(Object.entries(s.runs).filter(([, r]) => !r.end || trying.has(r.run) || r.of === s.join?.id || (r.kind === "guard" && entries[r.of]?.state === "ready") || now - r.at < RUN_DAYS * DAY));
	const told = Object.fromEntries(Object.entries(s.told).filter(([, t]) => now - t.at < ENDED_DAYS * DAY));
	const pressed = s.pressed && { pressed: Object.fromEntries(Object.entries(s.pressed).filter(([, p]) => now - p.at < PRESS_DAYS * DAY)) };
	return { ...s, ...pressed, entries, runs, told, owed: s.owed.filter((o) => o.entry === undefined || entries[o.entry]), versions: s.versions.slice(-VERSIONS) };
}
