import { compareCodes, type Holds, type LoadSpec } from "./spec.ts";
import { baseBreak, baseMerged, type StackFile } from "./stackfile.ts";

// What a train holds and what a step waits for (docs/specs/2026-11-07-train-workers.md §3.4, §7.3). Straw Boss derives every wait from the specs and the trainboards; the model writes none, and every wait is on a machine or an
// earlier train, never on a person (D11). "Earlier" is the departure order of the code, so two trains never wait on each other. Pure: the load, the locks and the boards come in as arguments.

export type StepStatus = "pending" | "in_progress" | "completed";
export type TrainState = "live" | "stale" | "ended" | "unreadable";
export interface FactStep { id: number; kind: string; status: StepStatus; round: number; holds?: Holds; load?: LoadSpec; lock?: string; outcome?: "passed" | "failed" | "void"; /** The step the train's `stack.recut` names: its re-cut (docs/specs/2026-12-11-stacked-trains.md §2). */ recut?: true }
/** A release written by `train clear`: a train whose session is gone no longer holds this lane or target. */
export interface Clear { lane?: string; target?: string; reason: string; by: string; at: string }
/** A train whose folder has no `board.json` yet (it opened and has not written its board): the app its open recorded (train/departure.ts) and the targets that app deploys to in those settings. */
export interface Unwritten { app: string; targets: string[]; /** `integration.overlap` as the train departed with it; absent when its snapshot has none. */ overlap?: 0 | 1 }
/** `unwritten` comes only with state `unreadable`: the board is not there to read, and what the train might hold is its app's. */
export interface TrainFacts {
	project: string; code: string; state: TrainState; steps: FactStep[]; clears?: Clear[]; unwritten?: Unwritten;
	/** Of a board that reads (stacked trains, §2): its app, its `stack.json` while current, else `stackUnknown`; the `overlap` it departed with; how it ended. */
	app?: string; stack?: StackFile; stackUnknown?: true; overlap?: 0 | 1; ended?: "landed" | "none";
}
export interface Holding { lanes: string[]; targets: string[]; all: boolean }
export interface Holder { code: string; why?: "stale" | "unreadable" }

/**
 * What a train holds: a lane or target from the start of the first step that declares it until every step that declares it has completed, in any round, so a re-assembly's new steps keep the hold across the gap.
 * An ended train holds nothing; a stale one holds what it held until `train clear`; a board that cannot be read holds everything of its project, since what it held cannot be known. A train that has not written its board
 * yet and whose open recorded its app holds what it might hold, that app's lane and targets, and no other app's, less what `train clear` released while it stayed unwritten. A clear of a written board is honored only
 * while the train is stale: one that resumed (live) holds again, so a step it runs later never shares the lane with another train; one that writes its board at last holds by its steps.
 */
export function holding(train: TrainFacts): Holding {
	if (train.state === "unreadable") {
		if (!train.unwritten) return { lanes: [], targets: [], all: true };
		const cleared = (key: "lane" | "target", name: string) => (train.clears ?? []).some((c) => c[key] === name);
		return { lanes: [train.unwritten.app].filter((n) => !cleared("lane", n)), targets: [...new Set(train.unwritten.targets)].filter((n) => !cleared("target", n)).sort(), all: false };
	}
	if (train.state === "ended") return { lanes: [], targets: [], all: false };
	const clears = train.state === "stale" ? train.clears ?? [] : [];
	const held = (key: "lane" | "target") => {
		const names = new Set<string>();
		for (const step of train.steps) if (step.holds?.[key] !== undefined) names.add(step.holds[key]!);
		return [...names].filter((name) => {
			const declaring = train.steps.filter((s) => s.holds?.[key] === name);
			return declaring.some((s) => s.status !== "pending") && declaring.some((s) => s.status !== "completed") && !clears.some((c) => c[key] === name);
		});
	};
	const lanes = held("lane"), app = train.app;
	// A stacked or broken round holds its app's lane until its re-cut passes or a new round starts, whatever its steps declare; so does an unknown `stack.json` of a train that departed with `overlap: 1` (§1).
	// A clear releases it while stale: the round's own `cleared` mark when the train's stack.json is current (RV-F010: a clear of an older round no longer counts), the board's clear when it is unknown.
	const part = train.stack?.stack, state = part?.state, released = train.state === "stale" && (part ? part.cleared === true : clears.some((c) => c.lane === app));
	if (app !== undefined && (state === "stacked" || state === "broken" || (train.stackUnknown && train.overlap === 1)) && !released && !lanes.includes(app)) lanes.push(app);
	return { lanes: lanes.sort(), targets: held("target").sort(), all: false };
}

export interface HoldQuery { project: string; lane?: string; target?: string; before?: string }

/** The trains of a project that hold a lane or a target, earliest first; with `before`, only those that departed earlier than that code. */
export function holders(trains: readonly TrainFacts[], query: HoldQuery): Holder[] {
	const out: Holder[] = [];
	for (const train of [...trains].sort((a, b) => compareCodes(a.code, b.code))) {
		if (train.project !== query.project || (query.before !== undefined && compareCodes(train.code, query.before) >= 0)) continue;
		const held = holding(train);
		if (held.all) out.push({ code: train.code, why: "unreadable" });
		else if ((query.lane !== undefined && held.lanes.includes(query.lane)) || (query.target !== undefined && held.targets.includes(query.target)))
			out.push(train.state === "stale" || train.state === "unreadable" ? { code: train.code, why: train.state } : { code: train.code });
	}
	return out;
}

export type Wait =
	| { load: { max: number; now: number } }
	| { lock: { name: string; holder?: { train: string; step: number } } }
	| { lane: { app: string; holder: string; why?: "stale" | "unreadable" } }
	| { target: { target: string; holder: string; why?: "stale" | "unreadable" } }
	/** A re-cut waits for its base train to merge B (stacked trains §2); `broken` ends the wait at once with the broken refusal. Never written into board.json. */
	| { base: { train: string; round: number; head: string; broken?: string; /** The train's own stack.json is not current, so which base it waits on is unknown (RV-F008). */ unknown?: true } };

export interface WaitContext {
	trains: readonly TrainFacts[];
	/** The 1-minute load average and the core count where the step runs; without a reading no load wait is invented. */
	load?: { now: number; cores: number };
	/** The holder of each named lock now. */
	locks?: Record<string, { train: string; step: number }>;
}

/** The load a step may start under: its `max`, or its `perCore` factor times the cores. */
export const loadLimit = (load: LoadSpec, cores: number) => load.max ?? (load.perCore ?? 0) * cores;

/** The waits of one step, in the order the wrapper checks them: load, lock, lane, target. */
export function stepWaits(train: TrainFacts, step: FactStep, ctx: WaitContext): Wait[] {
	const out: Wait[] = [];
	if (step.load && ctx.load) {
		const max = loadLimit(step.load, ctx.load.cores);
		if (ctx.load.now > max) out.push({ load: { max, now: ctx.load.now } });
	}
	const lock = step.lock !== undefined ? ctx.locks?.[step.lock] : undefined;
	if (step.lock !== undefined && lock && !(lock.train === train.code && lock.step === step.id)) out.push({ lock: { name: step.lock, holder: { ...lock } } });
	const first = (query: Omit<HoldQuery, "project" | "before">) => holders(ctx.trains, { ...query, project: train.project, before: train.code })[0];
	const lane = step.holds?.lane !== undefined ? first({ lane: step.holds.lane }) : undefined;
	if (lane) out.push({ lane: { app: step.holds!.lane!, holder: lane.code, ...(lane.why ? { why: lane.why } : {}) } });
	const target = step.holds?.target !== undefined ? first({ target: step.holds.target }) : undefined;
	if (target) out.push({ target: { target: step.holds!.target!, holder: target.code, ...(target.why ? { why: target.why } : {}) } });
	const base = step.recut ? baseWait(train, ctx.trains) : undefined;
	if (base) out.push(base);
	return out;
}

/** The wait of a re-cut on its base train, from the train's own `stack.json` (N, r and B; the frozen re-cut names none of them): broken when its round is, or the base breaks it; none once the base merged B. */
function baseWait(train: TrainFacts, trains: readonly TrainFacts[]): Wait | undefined {
	const part = train.stack?.stack;
	if (!part) return train.stack ? undefined : { base: { train: "unknown", round: 0, head: "", unknown: true } };
	const at = { train: part.on, round: part.round, head: part.head };
	if (part.state === "broken") return { base: { ...at, broken: part.why ?? "the round is broken" } };
	const found = trains.find((t) => t.project === train.project && t.code === part.on), base = found && { ...(found.stack ? { stack: found.stack } : {}), ...(found.ended ? { ended: found.ended } : {}) };
	const broken = baseBreak(base, part);
	if (broken) return { base: { ...at, broken } };
	return baseMerged(base, part) ? undefined : { base: at };
}

/** The codes of the trains with a step in progress that waits on a lane or target an earlier train holds: the page's 「互相等待」 count. Called without a load or locks, so those waits are not in it. */
export function waitingTrains(trains: readonly TrainFacts[]): string[] {
	return [...trains].sort((a, b) => compareCodes(a.code, b.code)).filter((train) => train.state !== "ended"
		&& train.steps.some((step) => step.status === "in_progress" && stepWaits(train, step, { trains }).length > 0)).map((t) => t.code);
}

const shortOf = (code: string) => { const m = /^\d{4}-(\d{2})-(\d{2})-([a-z]+)$/.exec(code); return m ? `${m[1]}${m[2]}${m[3]}` : code; };
const held = (holder: string, extra: string | undefined) => `held by ${holder}${extra ? `, ${extra}` : ""}`;

/** The English line of a step's waits, the `progress.message` of a waiting monitor line (§8.2); the page words the same fields itself. */
export function waitMessage(waits: readonly Wait[]): string {
	if (waits.length === 0) return "";
	const parts = waits.map((w) => {
		if ("load" in w) return `load <=${w.load.max} (now ${w.load.now})`;
		if ("lock" in w) return `lock ${w.lock.name}${w.lock.holder ? ` (held by ${w.lock.holder.train} #${w.lock.holder.step})` : ""}`;
		if ("lane" in w) return `lane ${w.lane.app} (${held(w.lane.holder, w.lane.why)})`;
		if ("base" in w && w.base.unknown) return "base unknown (this train's stack.json is not current)";
		if ("base" in w) return `base ${shortOf(w.base.train)} ${w.base.broken ? `broken: ${w.base.broken}` : "merging"} (${w.base.head.slice(0, 12)})`;
		return `target ${w.target.target} (${held(w.target.holder, w.target.why)})`;
	});
	return `waiting: ${parts.join("; ")}`;
}
