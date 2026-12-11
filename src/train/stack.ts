import { dirname, join } from "node:path";
import { boardPath, readStackFile, trainboardDir, writePrivate } from "./board.ts";
import { compareCodes, isObject, type Json, SHA_RE } from "./spec.ts";
import { baseBreak, MAX_REMOVED_HEADS, MAX_STACK_BYTES, type RemovedCar, STACK_FILE, type StackFile, type StackPart, validateStack } from "./stackfile.ts";
import type { TrainFacts } from "./waits.ts";

// Stacked trains (docs/specs/2026-12-11-stacked-trains.md): what a train's todo list says of its stacking, as its `stack.json` holds it (§2), and the words of a step that reads it. Pure but for the file's write and read: the guard
// (trainguard.ts) calls `writeStack` at the same `publish` as its board, with the same `updated`.

/** A row of a train's todo list, as the guard and the board read it. */
export interface StackRow { id: number; status: string; metadata?: Record<string, unknown> }
/** One step of the list, as the stacking rules read it. */
export interface StepFact { id: number; kind: string; name: string; status: string; round: number; spec: Json; result?: Json; outcome?: string; at: number; on?: string; head?: string }

export function stepFacts(rows: readonly StackRow[]): StepFact[] {
	return rows.flatMap((row): StepFact[] => {
		const sb = isObject(row.metadata?.sb) ? (row.metadata!.sb as Json) : undefined;
		if (!sb || typeof sb.kind !== "string" || !Number.isInteger(sb.round)) return [];
		const spec = isObject(sb.spec) ? sb.spec : {}, result = isObject(sb.result) ? sb.result : undefined, on = isObject(spec.on) && typeof spec.on.head === "string" ? spec.on.head : undefined;
		const at = typeof result?.at === "string" ? Date.parse(result.at) : Number.NaN;
		return [{ id: row.id, kind: sb.kind, name: typeof sb.name === "string" ? sb.name : "", status: row.status, round: sb.round as number, spec, ...(result ? { result } : {}), ...(row.status === "completed" && typeof result?.outcome === "string" ? { outcome: result.outcome } : {}), at: Number.isNaN(at) ? 0 : at, ...(on ? { on } : {}), ...(typeof result?.head === "string" && SHA_RE.test(result.head) ? { head: result.head } : {}) }];
	});
}

/** The newest completed step that is not void among `steps` (§1): the latest `result.at`, the higher id on a tie. */
export function newestDone(steps: readonly StepFact[]): StepFact | undefined {
	return steps.filter((s) => s.status === "completed" && s.outcome !== undefined && s.outcome !== "void").reduce<StepFact | undefined>((top, s) => (!top || s.at > top.at || (s.at === top.at && s.id > top.id) ? s : top), undefined);
}
const byName = (steps: readonly StepFact[], kinds: readonly string[]) => {
	const out = new Map<string, StepFact[]>();
	for (const s of steps) if (kinds.includes(s.kind)) out.set(`${s.kind}\u0000${s.name}`, [...(out.get(`${s.kind}\u0000${s.name}`) ?? []), s]);
	return out;
};

/** The round's facts the stacking rules share: its number, steps, stacked assemble's `spec.stack`, re-cut step, and the head (R once the re-cut passed). */
export interface RoundFacts { round: number; steps: StepFact[]; stack?: { on: string; round: number; head: string }; recut?: StepFact; recutPassed: boolean; /** The round's merge, or any step after the gates, passed (RV-F001): from then on a base turning red no longer undoes the round. */ merged: boolean; /** A merge or ci step of the round started after the re-cut (RV2-F001): the round no longer turns broken. */ begun: boolean; stacked?: string; head?: string; tree?: "same" | "differs"; onto?: string }
export function roundFacts(steps: readonly StepFact[]): RoundFacts {
	const round = steps.reduce((top, s) => Math.max(top, s.round), 1), cur = steps.filter((s) => s.round === round);
	const assembles = cur.filter((s) => s.kind === "assemble").sort((a, b) => a.id - b.id), first = assembles[0];
	const raw = first && isObject(first.spec.stack) ? first.spec.stack : undefined;
	const stack = raw && typeof raw.on === "string" && Number.isInteger(raw.round) && typeof raw.head === "string" ? { on: raw.on, round: raw.round as number, head: raw.head } : undefined;
	const recut = assembles.find((s) => isObject(s.spec.recut)), recutPassed = recut?.outcome === "passed" && recut.head !== undefined;
	const plain = newestDone(assembles.filter((s) => s !== recut)), stacked = plain?.outcome === "passed" ? plain.head : undefined;
	const tree = recutPassed && (recut!.result?.tree === "same" || recut!.result?.tree === "differs") ? (recut!.result!.tree as "same" | "differs") : undefined;
	const onto = recutPassed && typeof recut!.result?.onto === "string" ? (recut!.result!.onto as string) : undefined;
	const head = recutPassed ? recut!.head : stacked;
	const merged = recutPassed && cur.some((s) => ["merge", "ci", "deploy", "deploy-verify", "land"].includes(s.kind) && s.outcome === "passed");
	const begun = recutPassed && cur.some((s) => (s.kind === "merge" || s.kind === "ci") && (s.status === "in_progress" || s.outcome === "passed"));
	return { round, steps: cur, ...(stack ? { stack } : {}), ...(recut ? { recut } : {}), recutPassed, merged, begun, ...(stacked ? { stacked } : {}), ...(head ? { head } : {}), ...(tree ? { tree } : {}), ...(onto ? { onto } : {}) };
}

/** The heads a gate may stand on in this round (§3): the head, and the stacked head S too when the re-cut's tree is `same`. */
export const standingHeads = (r: RoundFacts): string[] => [r.head, ...(r.recutPassed && r.tree === "same" && r.stacked ? [r.stacked] : [])].filter((h): h is string => !!h);

/** Each `full-check` and `review` name of the round that does not stand (§1, §3): its newest completed non-void step is not `passed`, or is on another head. A name with none completed does not stand. */
export function gatesNotStanding(r: RoundFacts): { kind: string; name: string; why: string }[] {
	const heads = standingHeads(r), out: { kind: string; name: string; why: string }[] = [];
	for (const [, steps] of byName(r.steps, ["full-check", "review"])) {
		const top = newestDone(steps), { kind, name } = steps[0]!;
		if (!top) out.push({ kind, name, why: "has no completed step" });
		else if (top.outcome !== "passed") out.push({ kind, name, why: `#${top.id} ${top.outcome}` });
		else if (!top.on || !heads.includes(top.on)) out.push({ kind, name, why: `#${top.id} passed on ${top.on?.slice(0, 12) ?? "no head"}, not on ${heads.map((h) => h.slice(0, 12)).join(" or ")}` });
	}
	return out;
}

/** §1's ready to merge: an assemble of the round passed with a head, and every gate name stands on it. */
export const readyToMerge = (r: RoundFacts): boolean => r.head !== undefined && gatesNotStanding(r).length === 0;

/** §2's `red`: in the current round a `ci` or `deploy-verify` name whose newest non-void step failed, or any `rollback` started. A failure a newer passed rerun follows is a flake. */
export function isRed(r: RoundFacts): boolean {
	if (r.steps.some((s) => s.kind === "rollback" && s.status !== "pending")) return true;
	return [...byName(r.steps, ["ci", "deploy-verify"]).values()].some((steps) => newestDone(steps)?.outcome === "failed");
}

/** The tickets every round's assembles removed, in order (`spec.removed`), each once: of assembles that passed, since a removal stands only then, and the guard reads the car book in that call (`needsCars`). */
export function removedTicketsOf(steps: readonly StepFact[]): string[] {
	const out: string[] = [];
	for (const s of [...steps].sort((a, b) => a.id - b.id)) if (s.kind === "assemble" && s.outcome === "passed" && Array.isArray(s.spec.removed)) for (const r of s.spec.removed as unknown[]) if (isObject(r) && typeof r.ticket === "string" && !out.includes(r.ticket)) out.push(r.ticket);
	return out;
}

export interface StackInput {
	app: string; updated: string; rows: readonly StackRow[];
	/** Heads by ticket: the manifest's, then those the guard took from the car book during the call (a removed joined car's `dropped` or `returned` life). */
	manifestHeads: ReadonlyMap<string, string>; bookHeads?: ReadonlyMap<string, string>;
	/** The train's existing `stack.json` when it is current; anything else gives nothing. */
	existing?: StackFile;
	/** A train's facts as read now, by code: the base train of a stacked round. */
	base?: (code: string) => Pick<TrainFacts, "stack" | "ended"> | undefined;
}

/** The `stack.json` of a train from its todo list (§2). */
export function stackOf(i: StackInput): StackFile {
	const steps = stepFacts(i.rows), r = roundFacts(steps);
	const merged = !!r.head && r.steps.some((s) => s.kind === "merge" && s.outcome === "passed" && s.on === r.head);
	const known = new Map((i.existing?.removedCars ?? []).map((c) => [c.ticket, c.head]));
	const removed: RemovedCar[] = [];
	let unknown = false;
	for (const ticket of removedTicketsOf(steps)) {
		const head = i.manifestHeads.get(ticket) ?? i.bookHeads?.get(ticket) ?? known.get(ticket);
		if (head && SHA_RE.test(head)) removed.push({ ticket, head });
		else unknown = true;
	}
	if (i.existing?.removedUnknown) unknown = true;
	const part = r.stack ? partOf(r, i) : undefined;
	const file: StackFile = {
		v: 1, app: i.app, updated: i.updated, round: r.round, ...(r.head ? { head: r.head } : {}), ready: readyToMerge(r), merged, red: isRed(r),
		removedHeads: [...new Set(removed.map((c) => c.head))].slice(0, MAX_REMOVED_HEADS), removedCars: removed.slice(0, MAX_REMOVED_HEADS), removedUnknown: unknown || removed.length > MAX_REMOVED_HEADS, ...(part ? { stack: part } : {}),
	};
	// Within 4 KB: the ticket list goes first (only a later fallback reads it), then the heads, which makes every re-cut on this train refuse (fail closed).
	if (Buffer.byteLength(JSON.stringify(file)) > MAX_STACK_BYTES) delete file.removedCars;
	if (Buffer.byteLength(JSON.stringify(file)) > MAX_STACK_BYTES) (file.removedHeads = [], file.removedUnknown = true);
	return file;
}

function partOf(r: RoundFacts, i: StackInput): StackPart {
	// The prior part counts only for the same round of this train (RV-F002): a new round stacked on the same base head starts clean.
	const s = r.stack!, prior = i.existing?.round === r.round ? i.existing.stack : undefined, same = prior && prior.on === s.on && prior.round === s.round && prior.head === s.head ? prior : undefined;
	const at = { on: s.on, round: s.round, head: s.head, ...(r.recut ? { recut: r.recut.id } : {}), ...(same?.cleared ? { cleared: true } : {}) };
	// Broken stays broken within the round (§4: the red is recorded when first read, so the base's end cannot erase it); a lane cleared while stale breaks it once the train writes again (§1).
	const recut = { ...at, state: "recut" as const, ...(r.tree ? { tree: r.tree } : {}), ...(r.onto ? { onto: r.onto } : {}) };
	if (r.merged || r.begun) return recut;
	if (same?.state === "broken") return { ...at, state: "broken", why: same.why ?? "the round is broken" };
	const broke = baseBreak(i.base?.(s.on), s), why = same?.cleared ? "its lane was cleared while it was stale" : broke && `base train ${s.on} ${broke}`;
	if (why) return { ...at, state: "broken", why: why.slice(0, 300) };
	return r.recutPassed ? recut : { ...at, state: "stacked" };
}

/** `<state>/trainboard/<project>/<code>/stack.json`. */
export const stackPath = (stateDir: string, project: string, code: string) => join(dirname(boardPath(stateDir, project, code)), STACK_FILE);

/** Writes a train's `stack.json` whole or not at all, privately; refuses one its readers would refuse. */
export function writeStack(stateDir: string, project: string, code: string, stack: StackFile): string {
	const refusals = validateStack(stack);
	if (refusals.length) throw new Error(refusals.join("; "));
	const file = stackPath(stateDir, project, code), folder = dirname(file);
	writePrivate(file, `${JSON.stringify(stack)}\n`, [trainboardDir(stateDir), dirname(folder), folder]);
	return file;
}
/** A train's `stack.json`, read and checked; none when it is not there or does not read. */
export const readStack = (stateDir: string, project: string, code: string): StackFile | undefined => readStackFile(boardPath(stateDir, project, code)).stack;

// ---- the stacked assemble (§1, slice S3)

/**
 * Why train `me` may not start or pass a stacked assemble on `on` (§1), from the trains of its project as read now; empty when it may. `overlap` is the train's own, from its departure snapshot. Fails closed: a base or a train of
 * the app whose `stack.json` is unknown refuses, and so does a board that cannot be read.
 */
export function stackStartRefusals(me: { project: string; code: string; app: string }, overlap: 0 | 1 | undefined, on: { on: string; round: number; head: string }, trains: readonly TrainFacts[]): string[] {
	const word = (why: string) => [`sb: a stacked assemble on ${on.on} is refused: ${why}; assemble on the base instead`];
	if (overlap !== 1) return word(`app ${me.app} departed with integration.overlap ${overlap ?? 0}, not 1`);
	const base = trains.find((t) => t.project === me.project && t.code === on.on);
	if (!base) return word(`train ${on.on} has no board in project ${me.project}`);
	if (base.app !== me.app) return word(`train ${on.on} is of app ${base.app ?? "unknown"}, not ${me.app}`);
	if (compareCodes(on.on, me.code) >= 0) return word(`train ${on.on} departed after ${me.code}`);
	if (base.state !== "live") return word(`train ${on.on} is ${base.state}`);
	if (!base.stack) return word(`train ${on.on} has no current stack.json (a train on an older sb, a failed write, or one behind its board), so it is unknown`);
	if (base.stack.round !== on.round || base.stack.head !== on.head) return word(`train ${on.on} names head ${base.stack.head?.slice(0, 12) ?? "none"} in round ${base.stack.round}, not ${on.head.slice(0, 12)} in round ${on.round}`);
	if (!base.stack.ready) return word(`train ${on.on} is not ready to merge`);
	if (base.stack.merged) return word(`train ${on.on} has merged already`);
	for (const t of trains) {
		if (t.code === me.code || t.project !== me.project || t.state === "ended") continue;
		if (t.state === "unreadable") {
			if (!t.unwritten || t.unwritten.app === me.app) return word(`train ${t.code}'s board cannot be read, so whether it is stacked is unknown`);
			continue;
		}
		if (t.app !== me.app) continue;
		if (t.stackUnknown) return word(`train ${t.code} of app ${me.app} has no current stack.json, so whether it is stacked is unknown`);
		const state = t.stack?.stack?.state;
		if (state === "stacked" || state === "broken") return word(`train ${t.code} of app ${me.app} is ${state} already (one stacked train per app)`);
	}
	return [];
}

/** What a stacked assemble's pass adds to §1's rule (§2): its `git` check contains B, and no kept car head of the train is an ancestor of B, which would carry and land a car of the base train a second time. */
export function stackPassRefusals(on: { on: string; head: string }, check: Json, cars: readonly { ticket: string; head: string }[], isAncestor: (older: string, newer: string) => boolean): string[] {
	const out: string[] = [];
	if (check.type !== "git" || !Array.isArray(check.contains) || !check.contains.includes(on.head)) out.push(`sb: a stacked assemble passes on a git check whose contains holds ${on.on}'s head ${on.head.slice(0, 12)}`);
	for (const car of cars) if (car.head !== on.head && isAncestor(car.head, on.head)) out.push(`sb: car ${car.ticket} (${car.head.slice(0, 12)}) is already in ${on.on}'s head ${on.head.slice(0, 12)}: it would land twice; remove it from this train`);
	return out;
}
