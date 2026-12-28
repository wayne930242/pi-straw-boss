import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { clean, safeSession } from "./board.ts";
import type { Pane, Session } from "./herdr.ts";
import { coreHolder } from "./sbcore/facts.ts";
import { entryName, repoAt, taskTargets, type Topic, topicCovers, withTopicLock } from "./topic.ts";

// A fork (docs/specs/2026-11-30-boss-fork.md): a main moves named todos to a session id sb reserves, the tower opens the main under that id with the topic it records, and that main imports them. Its record is
// `<state>/forks/<target session id>.json`, read by the source, the opener and the target; every write takes the record's lock and never moves its step back. No pi imports: the sb server's opener reads it too.

export { FORK_OWED_ENTRY as FORK_ENTRY } from "./owed.ts";
export const FORK_IDS = 50;
export type ForkStep = "reserved" | "moved" | "asked" | "opened" | "imported";
const STEPS: readonly ForkStep[] = ["reserved", "moved", "asked", "opened", "imported"];
/** A reply the source owed that moves with the work: its asker, when it came, its first words, and whether a tower asked it (a call_tower answers that one). */
export interface ForkReply { id: string; from: { id: string; name?: string }; at: number; text: string; tower: boolean }
/** A process can die while it owns an asynchronous send or open. Older claims recorded only the pid. */
export interface ForkClaim { pid: number; started?: string; /** Linux: the start as /proc tells it (procs/birth.ts). */ birth?: string; at: number; token: string }
export interface Fork {
	v: 1;
	id: string; // The new main's reserved session id names the record.
	source: { id: string; name: string; workspace: string; cwd: string };
	/** The session the todos moved from (the ledger's `origin.session`), once `source` names a successor that took the fork over (boss_handover). */
	origin?: string;
	ids: number[];
	tasks: { id: number; uid?: string; subject: string }[];
	topic: Pick<Topic, "name" | "scope" | "repos">;
	model?: string; thinking?: string;
	why: string;
	replies: ForkReply[];
	step: ForkStep;
	at: number;
	/** Count attempts before sending, so two retries of the same observation cannot both send. */
	asks: number;
	lastAsk?: { at: number; by: string; reason: "absent" | "joined" | "gone"; pending?: ForkClaim | number };
	/** An opener's claim covers the asynchronous gap before its tab or session is visible. */
	opening?: ForkClaim | number;
	launchPane?: string;
	launchTerminal?: string;
	moveId?: string;
	movePath?: string;
	opened?: { tab: string; pane: string; terminal?: string; at: number; tower: string };
	imported?: { at: number; ids: { from: number; to: number }[]; /** When the tower took the milestone of the import. */ told?: number };
}
type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

export const forksDir = (stateDir: string) => join(stateDir, "forks");
const fileOf = (dir: string, id: string) => join(dir, `${id}.json`);
export const handoffPath = (dir: string, id: string) => join(dir, `${id}.md`);
export const stepAt = (step: ForkStep) => STEPS.indexOf(step);

/** The record of fork `id`, or none: a file that fails the structure check is none. */
export function readFork(dir: string, id: string): Fork | undefined {
	if (!safeSession(id)) return undefined;
	try {
		const raw = JSON.parse(readFileSync(fileOf(dir, id), "utf8")) as Fork;
		const ok = raw?.v === 1 && raw.id === id && STEPS.includes(raw.step) && Array.isArray(raw.ids) && raw.ids.every((n) => Number.isSafeInteger(n)) && isObject(raw.source) && typeof raw.source.id === "string" && typeof raw.source.cwd === "string" && isObject(raw.topic) && (raw.model === undefined || typeof raw.model === "string") && (raw.thinking === undefined || typeof raw.thinking === "string") && Array.isArray(raw.replies);
		return ok ? raw : undefined;
	} catch {
		return undefined;
	}
}
const put = (dir: string, fork: Fork) => {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const file = fileOf(dir, fork.id), temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
	writeFileSync(temp, `${JSON.stringify(fork)}\n`, { mode: 0o600 });
	renameSync(temp, file);
};
const locked = <T>(dir: string, id: string, fn: () => T): T => {
	if (!safeSession(id)) throw new Error(`The fork id ${JSON.stringify(id).slice(0, 80)} names no file`);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	return withTopicLock(fileOf(dir, id), fn);
};
/** The first record of a fork; a record already there stands and is returned. */
export const createFork = (dir: string, fork: Fork): Fork => locked(dir, fork.id, () => readFork(dir, fork.id) ?? (put(dir, fork), fork));
/** Fork `id` with `patch`, under its lock: its step is the later of the record's and `step`, so a late write of an earlier step never undoes a later one. None when there is no record. */
export function advanceFork(dir: string, id: string, step: ForkStep, patch: Partial<Omit<Fork, "v" | "id" | "step">> = {}, when?: (current: Fork) => boolean): Fork | undefined {
	return locked(dir, id, () => {
		const now = readFork(dir, id);
		if (!now || (when && !when(now))) return undefined;
		const whole: Fork = { ...now, ...patch, step: stepAt(step) > stepAt(now.step) ? step : now.step };
		put(dir, whole);
		return whole;
	});
}
/**
 * Fork `id` handed from main `from` to `to` (a handover or a rotation), under its lock: only while the record is there, not imported, and still names `from` as its source; it keeps the session the todos moved from.
 * The record as written, or why it was left (rotate review F005).
 */
export function handFork(dir: string, id: string, from: string, to: string): Fork | string {
	return locked(dir, id, () => {
		const now = readFork(dir, id);
		if (!now) return "its record is gone";
		if (now.step === "imported") return "its main imported it already";
		if (now.source.id !== from) return `it is session ${now.source.id}'s now`;
		const whole: Fork = { ...now, source: { ...now.source, id: to }, origin: now.origin ?? now.source.id };
		put(dir, whole);
		return whole;
	});
}
/** Removes a fork's record and handoff: a reserved fork whose move committed nothing, or an imported one a week on. */
export function dropFork(dir: string, id: string): void {
	if (!safeSession(id)) return;
	for (const f of [fileOf(dir, id), handoffPath(dir, id)]) rmSync(f, { force: true });
}
/** The panes whose session is a fork's main, by the record that names its session id: a fork's main takes no place of its source's among the mains a tower opened (opener.ts, reviver.ts; 2026-12-04). */
export const forkPanes = (stateDir: string | undefined, sessions: readonly Pick<Session, "id" | "herdrLocation">[]): Set<string> =>
	new Set(stateDir ? sessions.flatMap((x) => (x.herdrLocation?.paneId && readFork(forksDir(stateDir), x.id) ? [x.herdrLocation.paneId] : [])) : []);
/** Every record of the folder that passes the check; the imported ones older than a week are removed on the way. */
export function readForks(dir: string, now?: number): Fork[] {
	let names: string[] = [];
	try { names = readdirSync(dir).filter((n) => n.endsWith(".json")); } catch { /* no fork yet */ }
	return names.flatMap((n) => {
		const f = readFork(dir, n.slice(0, -5));
		if (now !== undefined && f?.step === "imported" && now - (f.imported?.at ?? f.at) > 7 * 24 * 3600_000) return (dropFork(dir, f.id), []);
		return f ? [f] : [];
	});
}

/** A run pi-subagents' registry of this process still holds: its run id, name and role. */
export interface Running { id: string; name?: string; agent?: string }
const REGISTRY = Symbol.for("pi-subagents/runtime");
/** The runs this process still waits on (`Symbol.for("pi-subagents/runtime").runningSubagents`), or none when no subagent host loaded the registry: then no child of this process runs. */
export function runningChildren(): Running[] | undefined {
	const map = (globalThis as Record<symbol, { runningSubagents?: unknown } | undefined>)[REGISTRY]?.runningSubagents;
	if (!(map instanceof Map)) return undefined;
	return [...map.values()].flatMap((r): Running[] => (isObject(r) && typeof r.id === "string" ? [{ id: r.id, ...(typeof r.name === "string" ? { name: r.name } : {}), ...(typeof r.agent === "string" ? { agent: r.agent } : {}) }] : []));
}
/** A run a task is bound to: the launch's record in `metadata.herdr` and each of its `runs` (pi-todo-ledger CONTRACT.md, Herdr run bindings), with the pane and session file a launch acknowledged. */
export interface Bound { id?: string; name?: string; pane?: string; session?: string }
export function boundRuns(task: Json): Bound[] {
	const herdr = isObject(task.metadata) && isObject(task.metadata.herdr) ? task.metadata.herdr : undefined, str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
	const one = (r: unknown): Bound[] => (isObject(r) && (str(r.id) || str(r.session) || str(r.pane)) ? [{ ...(str(r.id) ? { id: str(r.id) } : {}), ...(str(r.name) ? { name: str(r.name) } : {}), ...(str(r.pane) ? { pane: str(r.pane) } : {}), ...(str(r.session) ? { session: str(r.session) } : {}) }] : []);
	return herdr ? [...one(herdr), ...(Array.isArray(herdr.runs) ? herdr.runs.flatMap(one) : [])] : [];
}
/**
 * What sb can see of the children that may still run (fork-review-F002): this process's registry, Herdr's panes ("unknown" when the list did not answer), and the children this session's launch scripts and Herdr's panes
 * show (netdata.ts `subagents`), which a restart of the parent does not lose.
 */
export interface LiveFacts { runs?: Running[]; panes: Pick<Pane, "pane_id" | "agent" | "agent_session">[] | "unknown"; children?: { id?: string; file?: string; pane?: string; alias?: string; text?: string; ended?: boolean }[] }
/** Why `task` cannot move now: a child of it that still runs, or one sb cannot rule out; none when nothing of it can run. */
export function childLine(task: Json, f: LiveFacts): string | undefined {
	const bound = boundRuns(task), low = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : ""), owner = low(task.owner), shown = (n: unknown) => clean(n, 40);
	const r = f.runs?.find((x) => bound.some((b) => b.id === x.id)) ?? (owner ? f.runs?.find((x) => low(x.name) === owner) : undefined);
	if (r) return `has a child that still runs: ${shown(r.agent) || "subagent"} «${shown(r.name ?? r.id)}» (run ${r.id.slice(0, 8)})`;
	if (!bound.length && !owner) return undefined;
	const who = bound.length ? `subagent «${shown(bound[0]!.name ?? bound[0]!.id ?? bound[0]!.session)}»` : `owner «${shown(task.owner)}»`;
	if (f.panes === "unknown") return `is bound to ${who}, and sb cannot tell whether it still runs: Herdr's pane list did not answer`;
	for (const b of bound) {
		const held = coreHolder(f.panes, b.session, undefined, b.pane);
		if (held) return `is bound to ${who}, whose session core may still hold in pane ${held}`;
		const p = f.panes.find((x) => x.agent && (b.session ? x.agent_session?.value === b.session : x.pane_id === b.pane));
		if (p) return b.session ? `has a child that still runs: subagent «${shown(b.name ?? b.id)}» in pane ${p.pane_id}` : `is bound to subagent «${shown(b.name ?? b.id)}» in pane ${p.pane_id}, where an agent still runs that sb cannot tell from it`;
	}
	const c = f.children?.find((k) => !k.ended && (bound.some((b) => (b.id !== undefined && k.id === b.id) || (b.session !== undefined && k.file === b.session)) || (owner !== "" && low(k.alias ?? k.text) === owner)));
	return c ? `has a child that still runs: subagent «${shown(c.alias ?? c.text ?? c.id)}»${c.pane ? ` in pane ${c.pane}` : ""}` : undefined;
}
/** The refusal of a batch with a task whose child still runs or may (the boss: 「已經派工的 todo 必須等結束」), naming each task; none when nothing of any runs. `then` says what to do after. One check for boss_fork and the guard sb-fork. */
export function liveRefusal(tasks: readonly unknown[], ids: readonly number[], then: string, facts: LiveFacts): string | undefined {
	const lines = ids.flatMap((id) => {
		const t = tasks.find((x): x is Json => isObject(x) && x.id === id && x.status !== "deleted"), why = t && childLine(t, facts);
		return t && why ? [`sb: todo #${id} «${clean(t.subject, 60)}» ${why}.`] : [];
	});
	return lines.length ? [...lines, `Wait for its result, then ${then}; nothing moved.`].join("\n") : undefined;
}

/** The edges a move cuts, between a task of the batch and one that stays: `open` when both ends are pending or in progress (refused), else `settled` (an end completed or deleted, dropped). */
export function crossings(tasks: readonly Json[], ids: ReadonlySet<number>): { open: [number, number][]; settled: number } {
	const byId = new Map(tasks.map((t) => [t.id as number, t])), live = (t: Json | undefined) => t?.status === "pending" || t?.status === "in_progress", open: [number, number][] = [];
	let settled = 0;
	for (const t of tasks) {
		if (t.status === "deleted") continue; // a deleted task's own edges are history (the ledger leaves them)
		for (const d of Array.isArray(t.blockedBy) ? (t.blockedBy as number[]) : []) {
			if (ids.has(t.id as number) === ids.has(d)) continue;
			if (live(t) && live(byId.get(d))) open.push([t.id as number, d]);
			else settled++;
		}
	}
	return { open, settled };
}

/** The folders the moved tasks target (each one's `metadata.cwd` and the paths its anchor names, as the topic gate reads them), with the task that names each. */
export const forkTargets = (tasks: readonly Json[], cwd: string) => tasks.flatMap((t) => taskTargets(t, cwd).map((path) => ({ task: t, path })));
/** The default repos of a fork's topic (fork-review-F004): every repository the moved tasks target, and the one of the folder its main opens in, first, while there is room. More than a topic holds is refused, never cut. */
export function forkRepos(tasks: readonly Json[], cwd: string): string[] {
	const want = [...new Set(forkTargets(tasks, cwd).flatMap(({ path }) => repoAt(path)?.repo ?? []))], own = repoAt(cwd)?.repo ?? cwd;
	if (want.length > 8) throw new Error(`sb: the todos work in ${want.length} repositories, and a topic holds 8: fork them in two calls; nothing moved`);
	return want.includes(own) || want.length === 8 ? want : [own, ...want];
}
/** What a topic misses of the moved tasks: one line per task with a target outside it (its repository's name and folder), or none. */
export function uncovered(topic: Pick<Topic, "repos">, tasks: readonly Json[], cwd: string): string | undefined {
	const miss = forkTargets(tasks, cwd).filter((t) => repoAt(t.path) && !topicCovers(topic, t.path));
	const lines = [...new Map(miss.map((m) => [`${m.task.id as number}`, `todo #${m.task.id as number} «${clean(m.task.subject, 60)}» (${entryName(m.path)})`])).values()];
	return lines.length ? lines.join(", ") : undefined;
}
