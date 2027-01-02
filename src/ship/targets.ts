import type { Why } from "../contracts/ship.ts";
import type { Bodies, Settings, ShipEvent, Target } from "./events.ts";
import type { Entry, Hold, Run, State, Version } from "./fold.ts";
import { unread } from "./unread.ts";

// The targets of a repository as its events give them (docs/specs/2027-01-01-ship-registry.md, "Deploys"): what was read there, what he allowed, what runs or failed, and which version is next. Pure. What needs git is asked in deploy.ts.

export interface Ran { commit: string; version?: string }
/** What a target answered: a commit git knows, or words that name none. */
export interface There { commit?: string; said?: string }
/** Whether the last read brought an answer, and how many failed one after another. What it answered is `Place.there`. */
export interface Reading { answered: boolean; failed: number }
/** How long the new version has to answer. */
export const BACK_MS = 10 * 60_000;
/** The failed version while sb waits to go back, including the wait for the first undo. */
export function undoFrom(s: State, x: Try | undefined): string | undefined {
	return x && (x.undo || x.spent >= BACK_MS || s.runs[x.run]?.end?.result === "red") ? x.version : undefined;
}
/** The one answer to "which version failed there and stands unproven": for the list, the replies and the messages. */
export const failedOn = (s: State, target: string): string | undefined => undoFrom(s, place(s, target).tries) ?? place(s, target).left;
/** What is known to run there: nothing after a failure, after words, or before the first answer since a command. */
export const nowOn = (s: State, target: string): Place["now"] => { const { now, there } = place(s, target); return failedOn(s, target) || there?.commit !== now?.commit ? undefined : now; };
/** A deploy on its way: from its start until the version was read there, or what came of its failure is written. */
export interface Try {
	/** The run of the deploy. */ run: string;
	version: string; commit: string;
	/** What he allowed, and how it is read: both as they were when it started. */ command: string; read?: string;
	/** What ran there before. If it too had failed, the way back (`from`) is the last good version instead. */ previous?: string; from?: Ran;
	/** The newest version the one before contained: what this step brings starts behind it. */ since?: string;
	/** Awake time without the answer it waits for, since the deploy or the undo ended. */ spent: number;
	/** The undo that runs or ran last, and the last read-back before the first one. */ undo?: string; bad?: string;
	/** Undos that broke off one after another. */ broke: number;
	/** Its target left the settings while sb held the undo. Somebody was told then, so it ends without another word. */ gone?: true;
}
export interface Failure extends Omit<Bodies["failed"], "target"> { at: number; /** What the step started from. */ since?: string }
export interface Place {
	/** What the target last answered since the last command that ran there. A read that fails does not change it, nor does a command that said 75 or never began. Every question about what would be overwritten goes by this alone. */ there?: There;
	/** What the last good read named, and since when; the newest version it contains. */ now?: Ran & { foreign?: true; failed?: string; at: number }; upto?: string;
	/** Versions below `upto` that the commit lacks after a base reset. */ missing?: string[];
	/** Since when each set of versions is live, oldest first. */ since: { upto: string; at: number; missing?: string[] }[];
	/** The last version that was live there, as the commit it ran as. */ good?: Ran;
	/** Stable cuts: by version, the commits on top of it that a deploy of it named here. */ cuts: Record<string, string[]>;
	/** The target went back without sb. */ reverted?: true;
	/** The command he said yes to, and the target it waited for then. */ allowed?: string; allowedAfter?: string;
	/** It asked him each time, and he has not said since that it need not. */ asked?: true;
	/** Since when this command, with what it waits for, waits for his yes. */ wants?: { command: string; after?: string; at: number };
	failed: Failure[];
	/** The versions whose deploy failed there and that no deploy brought since: a read that names one proves nothing. */ broken: string[];
	/** The last failure: only a version merged after it is tried. */ bar?: number;
	/** The versions that failed one after another. */ row: string[];
	/** The version a second try was asked for, by the deployer. */ again?: string;
	/** A deployer looks into it. */ look?: Failure;
	/** Its deploy broke off without a word, so often: the target is read before anything else. */ lost?: { times: number; run: string; version: string };
	/** Reads that broke off one after another. */ blind: number;
	/** The last read since a command. `n`: the event it began with. */ read?: Reading & { n: number; at: number };
	/** `there` is words. `held`: sb held the target for them and quoted them. `let`: a go lifted that very hold, so the next command that runs may go over them. Both end with that command, with a read that names a commit and with his pause. */ words?: "held" | "let";
	/** The version whose deploy failed and was not undone, until a read names a commit or another deploy passes: what was read before it says nothing of now. */ left?: string;
	/** A read already in flight when the target resumed is too old, even if it ends later. */ resumed?: number;
	/** Awake time a target that something else deploys to is behind. */ behind: number;
	/** Its command said "not now", and nothing else since. */ notNow?: { since: number; at: number; line: string; run: string; kind: Run["kind"] };
	tries?: Try;
}
const NONE: Place = { since: [], cuts: {}, failed: [], broken: [], row: [], blind: 0, behind: 0 };
/** Between two reads no more than this counts as awake: the computer slept, or nobody asked. */
const STEP_MS = 150_000, KEPT = 50, CUTS = 200, FAILURES = 20;

export const place = (s: State, target: string): Place => s.targets?.[target] ?? NONE;
export const targetsOf = (s: State): Record<string, Target> => s.settings?.targets ?? {};
/** The place of a version in their order; 0 for none. */
export const rank = (version: string | undefined): number => Number(version?.slice(1) ?? 0) || 0;
/** The one answer to what a commit stands for, wherever it is read: a version, or the cut that a deploy of one named on any target. Undefined: somebody else made it. */
export const versionAt = (s: State, commit: string): string | undefined => s.versions.findLast((v) => v.commit === commit)?.version ?? Object.values(s.targets ?? {}).flatMap((p) => Object.entries(p.cuts)).find(([, cuts]) => cuts.includes(commit))?.[0];
/** One that takes what is merged by itself, and of which sb can know what runs there. */
export const isFirst = (t: Target): boolean => !t.after && !t.ask && Boolean(t.deploy ?? t.read);
export const covers = (x: { upto?: string; missing?: string[] }, version: string): boolean => rank(version) <= rank(x.upto) && !x.missing?.includes(version);
export const isLive = (s: State, target: string, version: string): boolean => covers(place(s, target), version);
/** Why he is asked. */
export type Asks = "first" | "changed" | "reordered" | "asked-before";
/** Whether he has to say yes before anything of it runs. What something else deploys to needs none, and one with `ask` has his yes to each plan. */
export function yesFor(s: State, target: string, t: Target = targetsOf(s)[target]!): Asks | undefined {
	const p = place(s, target);
	return !t.deploy || t.ask ? undefined : p.asked ? "asked-before" : p.allowed === undefined ? "first" : p.allowed !== t.deploy ? "changed" : p.allowedAfter !== t.after ? "reordered" : undefined;
}
/** The first targets he said yes to, also where a changed one waits for a new yes. */
export const firsts = (s: State): string[] => Object.entries(targetsOf(s)).filter(([k, t]) => isFirst(t) && (!t.deploy || (place(s, k).allowed !== undefined && !place(s, k).asked))).map(([k]) => k);
/** A tested entry is over once it is live on every first target he said yes to, and on one at least; where there is no first target, at once. */
const over = (s: State, e: Entry): boolean => ((on) => (on.length ? on.every((k) => isLive(s, k, e.version!)) : !Object.values(targetsOf(s)).some(isFirst)))(firsts(s));
/** Whether a deployer may still answer on the failure there: not once the last two tries of it broke off (deploy.ts). */
const looks = (s: State, k: string): boolean => { const f = place(s, k).look, of = f ? Object.values(s.runs).filter((r) => r.kind === "deployer" && r.of === f.run).slice(-2) : []; return f !== undefined && !(of.length === 2 && of.every((r) => r.end?.result === "lost")); };
/** A merged one that may still have its end although ship is off: tested, or in a join that is open, and no first target still to come needs somebody first. */
export const comes = (s: State, e: Entry): boolean => s.join !== undefined || (!unread(s)?.entries.some((x) => x.id === e.id) && ((on) => on.length > 0 && on.every((k) => isLive(s, k, e.version!) || looks(s, k) || (!yesFor(s, k) && (s.holds[k] === undefined || s.holds[k].until !== undefined) && choose(s, k, targetsOf(s)[k]!).next !== undefined)))(firsts(s)));
/** It had its end, whatever came afterwards: what waits for it goes on. */
export const ended = (e: Entry): boolean => e.state === "merged" && e.done !== undefined;
/** A command of a target: the lane neither starts nor ends it (deploy.ts). */
export const onTarget = (r: Pick<Run, "kind">): boolean => r.kind === "deploy" || r.kind === "undo" || r.kind === "readback";
export const targetRuns = (s: State, target: string): Run[] => Object.values(s.runs).filter((r) => r.of === target && !r.end && onTarget(r));
/** A try that may still bring this version, not one that is being undone. */
export const shipping = (s: State, version: string): boolean => Object.entries(targetsOf(s)).some(([k, t]) => isFirst(t) && ((x) => x !== undefined && !undoFrom(s, x) && rank(x.version) >= rank(version))(place(s, k).tries) && !isLive(s, k, version));

/** The versions behind `since` up to `to`, oldest first. */
export const between = (s: State, since: string | undefined, to: string): Version[] => s.versions.filter((v) => rank(v.version) > rank(since) && rank(v.version) <= rank(to));
/** The versions that could ever go there next, oldest first. */
export const ahead = (s: State, target: string): Version[] => s.versions.filter((v) => !v.unchecked && rank(v.version) > rank(place(s, target).upto));
/**
 * The next version. One that is passed over goes nowhere by itself: an `unchecked` one, one that was merged before the last failure there, and every version outside `fits`, the set that contains what runs there. Where nothing undoes such a one,
 * the next that can go carries it and ships alone in its place. `waits`: it is not live on `after` yet.
 */
export function choose(s: State, target: string, t: Target, fits?: ReadonlySet<string>): { next?: Version; waits?: true } {
	const p = place(s, target), list: { v: Version; alone: boolean }[] = [];
	let carried = false;
	for (const v of s.versions) {
		if (rank(v.version) <= rank(p.upto)) continue;
		const alone = Boolean(v.alone) && !p.failed.some((f) => f.version === v.version);
		if (v.unchecked || (fits && !fits.has(v.version)) || v.n <= (p.bar ?? -1)) { carried ||= alone; continue; }
		list.push({ v, alone: alone || carried });
		carried = false;
	}
	const pick = (of: typeof list) => { const i = of.findIndex((x) => x.alone); return of.at(i < 0 ? -1 : Math.max(0, i - 1))?.v; }, next = pick(t.after ? list.filter((x) => isLive(s, t.after!, x.v.version)) : list);
	if (next) return { next };
	return t.after && list.length ? { next: pick(list)!, waits: true } : {};
}
/** Whether a step passes a version that nothing undoes. */
export const crossed = (s: State, x: Pick<Try, "since" | "version">): boolean => between(s, x.since, x.version).some((v) => v.alone);

/** What an event says of the targets. `lifted`: the stop that a `go` was for. The state given is a copy that may be changed, its parts are not. */
export function foldTargets(s: State, e: ShipEvent, lifted?: Hold): void {
	const put = (target: string, over: Partial<Place>, ...gone: (keyof Place)[]) => { const p = { ...place(s, target), ...over }; for (const k of gone) delete p[k]; s.targets = { ...s.targets, [target]: p }; };
	switch (e.ev) {
		case "join": case "settings": take(s, e.settings, e.at); break;
		case "allow": for (const { target, deploy, after } of e.targets) put(target, { allowed: deploy, ...(after === undefined ? {} : { allowedAfter: after }) }, "asked", "wants", ...(after === undefined ? (["allowedAfter"] as const) : [])); break;
		case "run": return started(s, e, put);
		case "end": return finished(s, e, put);
		case "running": {
			// What is read while sb goes back is told only once it is what sb went back to, and what is left of a failed deploy comes without `upto` of its own (deploy.ts), so a broken version that still answers is never live.
			const p = place(s, e.target), up = rank(e.upto) > rank(p.upto), on = up && (p.tries ? covers(e, p.tries.version) : (!p.lost || covers(e, p.lost.version)) && rank(e.upto) >= rank(p.failed.at(-1)?.version)), kept = p.since.filter((x) => covers(e, x.upto)), ran: Ran = { commit: e.commit, ...(e.version ? { version: e.version } : {}) };
			put(e.target, {
				...(!p.tries && !p.lost && rank(e.upto) < rank(p.upto) ? { reverted: true as const } : {}),
				there: { commit: e.commit }, now: { ...ran, ...(e.foreign ? { foreign: true } : {}), ...(e.failed ? { failed: e.failed } : {}), at: p.now?.commit === e.commit ? p.now.at : e.at }, since: [...kept, ...(e.upto && rank(e.upto) > rank(kept.at(-1)?.upto) ? [{ upto: e.upto, at: e.at, ...(e.missing ? { missing: e.missing } : {}) }] : [])].slice(-KEPT),
				...(e.upto ? { upto: e.upto } : {}), ...(e.missing ? { missing: e.missing } : {}), ...(e.version ? { good: ran } : {}), broken: p.broken.filter((v) => !covers(e, v)), ...(on ? { row: [] } : {}), ...(up ? { behind: 0 } : {}),
			}, "left", ...(on ? (["tries", "bar", "lost", "again", "look"] as const) : []), ...(e.upto ? [] : (["upto"] as const)), ...(e.missing ? [] : (["missing"] as const)));
			if (e.label) s.versions = s.versions.map((v) => (v.version === e.upto ? { ...v, label: e.label! } : v));
			break;
		}
		case "failed": {
			const p = place(s, e.target), { v: _v, n: _n, ev: _ev, by: _by, target, ...what } = e, one: Failure = { ...what, ...(p.tries?.since ? { since: p.tries.since } : {}) };
			put(target, { failed: [...p.failed, one].slice(-FAILURES), bar: s.runs[e.run]?.end?.n ?? e.n, row: [...p.row.filter((v) => v !== e.version), e.version], look: one, broken: [...p.broken.filter((v) => v !== e.version), ...(e.why.is === "deploy" ? [e.version] : [])], ...(e.undone ? {} : { left: e.version }) }, "tries", "lost", "notNow", ...(p.good?.version === e.version ? (["good"] as const) : []));
			break;
		}
		case "blame": if (e.target !== undefined) put(e.target, {}, "look"); return;
		case "hold":
			if (s.targets?.[e.on]) put(e.on, e.why.is === "lacks" && place(s, e.on).there?.said !== undefined ? { words: "held" } : {}, e.by === "boss" ? "words" : "look"); // in his pause he may put something else there, and nobody told him of that
			return;
		case "go": // what only lifted his pause over another stop, or what sb lifts itself, begins nothing anew
			if (!s.holds[e.on] && s.targets?.[e.on]) {
				const p = place(s, e.on), told = lifted?.why.is === "lacks" && p.words === "held";
				if (e.by !== "sb") put(e.on, { row: [], blind: 0, behind: 0, resumed: e.n, ...(told ? { words: "let" } : {}) }, "bar", "look", "lost", "again", "notNow", "read", "reverted", ...(told || p.words === "let" ? [] : (["words"] as const))); // one he gave before stays: no command ran since
				else put(e.on, p.tries ? { resumed: e.n } : {}, ...(p.tries ? (["read"] as const) : []));
			}
			return;
		case "merged": break;
		default: return;
	}
	settle(s, e);
}
type Put = (target: string, over: Partial<Place>, ...gone: (keyof Place)[]) => void;
function started(s: State, e: Extract<ShipEvent, { ev: "run" }>, put: Put): void {
	if (!onTarget(e)) return;
	const p = place(s, e.of);
	if (e.kind === "readback") { // what was read last is enough to know, and what a failure or a stop names
		const named = new Set([e.run, p.tries?.bad, ...p.failed.map((f) => f.read), ...Object.values(s.holds).flatMap((h) => [h.run, h.under?.run])]);
		s.runs = Object.fromEntries(Object.entries(s.runs).filter(([k, r]) => r.kind !== "readback" || r.of !== e.of || !r.end || named.has(k)));
	} else if (e.kind === "undo") {
		const bad = Object.values(s.runs).findLast((r) => r.kind === "readback" && r.of === e.of && r.end && r.n > (s.runs[p.tries?.run ?? ""]?.n ?? 0))?.run;
		if (p.tries) put(e.of, { tries: { ...p.tries, undo: e.run, spent: 0, ...(p.tries.undo || !bad ? {} : { bad }) } }, "read");
	} else {
		const v = s.versions.findLast((x) => x.commit === e.head), on = p.there?.commit ?? p.now?.commit, is = on && versionAt(s, on), from: Ran | undefined = p.there?.said !== undefined ? undefined : !on || (is && p.broken.includes(is)) ? p.good : { commit: on, ...(is ? { version: is } : {}) }, read = targetsOf(s)[e.of]?.read;
		if (v) put(e.of, { tries: { run: e.run, version: v.version, commit: v.commit, command: e.step, ...(read ? { read } : {}), ...(p.there?.commit ? { previous: p.there.commit } : {}), ...(from ? { from } : {}), ...(p.upto ? { since: p.upto } : {}), spent: 0, broke: 0 } }, "read");
	}
}
function finished(s: State, e: Extract<ShipEvent, { ev: "end" }>, put: Put): void {
	const r = s.runs[e.run];
	if (!r) return;
	if (r.kind === "deployer" && e.result === "ok" && e.word?.do === "again") {
		const target = s.runs[r.of]?.of ?? "", { look, again } = place(s, target);
		if (look?.run === r.of && again !== look.version) put(target, { again: look.version }, "look", "bar"); // the second time is no longer the network's fault: it is held (deploy.ts)
	}
	if (!onTarget(r)) return;
	const p = place(s, r.of), v = e.cuts && s.versions.findLast((x) => x.commit === r.head)?.version, deploys = r.kind !== "readback", waits = e.result === "notnow" && (deploys || !p.tries || undoFrom(s, p.tries) !== undefined);
	if (waits) put(r.of, { notNow: { since: p.notNow?.since ?? e.at, at: e.at, line: e.line ?? "", run: r.run, kind: r.kind } });
	else if (e.result === "ok" || e.result === "red") { if (deploys || p.notNow?.kind === "readback") put(r.of, {}, "notNow"); }
	if (e.commit !== undefined || e.said !== undefined) put(r.of, { there: e.commit !== undefined ? { commit: e.commit } : { said: e.said! } }, ...(e.commit !== undefined ? (["words"] as const) : []));
	else if (deploys && e.result !== "notnow" && e.result !== "stopped") put(r.of, {}, "there", "words");
	if (v) put(r.of, { cuts: Object.fromEntries(Object.entries({ ...p.cuts, [v]: [...new Set([...p.cuts[v] ?? [], ...e.cuts!])].slice(-KEPT) }).slice(-CUTS)) });
	if (r.kind === "deploy") {
		if (waits || e.result === "stopped") put(r.of, {}, "tries");
		else if (e.result === "lost") put(r.of, { lost: { times: (p.lost?.times ?? 0) + 1, run: r.run, version: p.tries?.version ?? "" } }, "tries", "notNow");
	} else if (r.kind === "undo") {
		if (p.tries && e.result !== "stopped") put(r.of, { tries: { ...p.tries, broke: e.result === "lost" ? p.tries.broke + 1 : 0 } });
	} else if (e.result === "lost") put(r.of, { blind: p.blind + 1 });
	else if (e.result !== "stopped") {
		const asked = s.runs[p.tries?.undo ?? p.tries?.run ?? ""]?.end?.at, gap = Math.min(Math.max(0, e.at - (p.read?.at ?? asked ?? e.at)), STEP_MS), idle = e.result === "notnow" && p.tries?.undo !== undefined, late = ahead(s, r.of).length > 0;
		put(r.of, { blind: 0, read: { n: r.n, at: e.at, answered: e.commit !== undefined || e.said !== undefined, failed: e.result === "red" && e.said === undefined ? (p.read?.failed ?? 0) + 1 : 0 }, behind: late ? p.behind + gap : 0, ...(p.tries ? { tries: { ...p.tries, spent: p.tries.spent + (idle ? 0 : gap) } } : {}) }, ...(e.commit ? (["left"] as const) : []));
	}
}
/** The settings in force. A target that asks him is remembered as such, a command or an order he has not said yes to waits from now on, and a stop goes with its target, but not his pause: the target may come back. */
function take(s: State, settings: Settings, at: number): void {
	s.settings = settings;
	for (const [k, t] of Object.entries(settings.targets)) {
		const p = place(s, k), { wants, ...rest } = p, why = yesFor(s, k, t), now: Place = t.ask ? { ...rest, asked: true } : why ? { ...rest, wants: wants?.command === t.deploy && wants?.after === t.after ? wants! : { command: t.deploy!, ...(t.after ? { after: t.after } : {}), at } } : rest;
		s.targets = { ...s.targets, [k]: now };
	}
	const stays = (on: string | undefined) => on === undefined || on === "lane" || on === "settings" || settings.targets[on] !== undefined;
	for (const [on, h] of Object.entries(s.holds)) {
		const p = place(s, on);
		if (!stays(on) && h.by !== "boss" && p.tries && undoFrom(s, p.tries)) s.targets = { ...s.targets, [on]: { ...p, tries: { ...p.tries, gone: true } } };
	}
	s.holds = Object.fromEntries(Object.entries(s.holds).filter(([on, h]) => stays(on) || h.by === "boss"));
	s.owed = s.owed.filter((o) => stays(o.on));
}
/** What is over now, and what is no longer: worked out again with each event that may change it. Who has tickets hears of its end, once. */
function settle(s: State, e: ShipEvent): void {
	const open = new Set(unread(s)?.entries.map((x) => x.id)); // put live by somebody or not: nobody knows yet whether the base is good with it
	for (const x of Object.values(s.entries)) {
		if (x.state !== "merged") continue;
		const is = !open.has(x.id) && over(s, x);
		// What it was blamed for on a target ends once it is live on that one, or the target is gone; what a reader named, with its end.
		const mended = is && x.blamed !== undefined && (x.blamedOn === undefined || !targetsOf(s)[x.blamedOn] || isLive(s, x.blamedOn, x.version!));
		if (is === (x.over !== undefined) && !mended) continue;
		const { over: _over, ...rest } = x, { blamed: _blamed, blamedAt: _at, blamedOn: _on, why: _why, run: _run, ...fine } = rest;
		s.entries = { ...s.entries, [x.id]: is ? { ...(mended || x.blamed === undefined ? fine : rest), over: x.over ?? e.at, done: x.done ?? e.at, ...(mended ? { cleared: e.at } : {}) } : rest };
		if (mended) s.owed = s.owed.filter((o) => o.is !== "blame" || o.entry !== x.id);
		if (is && x.done === undefined && x.tickets.length) s.owed = [...s.owed, { n: e.n, at: e.at, is: "merged", entry: x.id }];
	}
}
