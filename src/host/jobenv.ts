import { readFileSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import { join } from "node:path";
import { autoSlots, heavySlots } from "../heavy.ts";
import { CAP_VARS, MIN_OF } from "../heavycaps.ts";
import { isName } from "../train/spec.ts";
import { SESSION_PROJECT, TOP_SESSION } from "../turnmark.ts";

interface Capacity { heavySlots?: unknown; jobThreads?: unknown }
const whole = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

export function jobThreads(cap: Capacity, cores: number, memoryGiB: number): number {
	if (whole(cap.jobThreads)) return cap.jobThreads;
	// The slot table's own count (heavy.ts, review F005); disabling slot admission does not disable the per-job cap.
	const slots = heavySlots(cap, cores, memoryGiB) || autoSlots(cores, memoryGiB);
	return Math.max(1, Math.floor(cores / slots));
}

export function readJobThreads(stateDir: string): number {
	let cap: Capacity = {};
	try { cap = JSON.parse(readFileSync(join(stateDir, "config.json"), "utf8").replace(/^\uFEFF/, ""))?.capacity ?? {}; } catch { /* use hardware defaults */ }
	return jobThreads(cap, availableParallelism(), totalmem() / 2 ** 30);
}

/** What the admission gave each worker launch, by its name (workercap.ts): its effective tier and its todo's uid. A global slot, so a host kept across a /reload reads what the reloaded admission wrote. */
const ADMITTED = Symbol.for("pi-straw-boss/admitted-launches"), KEEP_MS = 10 * 60_000, TIER = /^(?:low|normal|high|urgent)$/, UID = /^t_[a-z2-7]{10}$/;
interface Admitted { tier: string; todo?: string; at: number }
const admitted = () => ((globalThis as Record<symbol, Map<string, Admitted> | undefined>)[ADMITTED] ??= new Map<string, Admitted>());
/** Notes the tier and todo the admission gave the worker launch `name`; its launch script exports them (`admittedExports`). Notes older than 10 minutes go. */
export function noteAdmitted(name: string, tier: string, todo: string | undefined, now = Date.now()): void {
	const map = admitted();
	for (const [key, a] of map) if (now - a.at > KEEP_MS) map.delete(key);
	map.set(name, { tier, ...(todo ? { todo } : {}), at: now });
}
/** `SB_TIER` and `SB_TODO` for the launch `command` names (its `PI_SUBAGENT_NAME`), from the admission's note (docs/specs/2026-12-05-load-gate.md §5): the heavy slots rank its commands by the tier. */
export function admittedExports(command: string, now = Date.now()): string | undefined {
	const name = /(?:^|\s)PI_SUBAGENT_NAME='((?:[^']|'\\'')*)'/.exec(command)?.[1]?.replaceAll("'\\''", "'"), a = name === undefined ? undefined : admitted().get(name);
	if (!a || now - a.at > KEEP_MS || !TIER.test(a.tier)) return undefined;
	return [`export SB_TIER=${a.tier}`, ...(a.todo && UID.test(a.todo) ? [`export SB_TODO='${a.todo}'`] : [])].join("\n");
}

/** The launching session's project, for the resource lines: a subagent's entries are of its main's project, wherever it works. */
export const projectExports = (env: NodeJS.ProcessEnv = process.env): string | undefined => (isName(env[SESSION_PROJECT]) ? `export ${SESSION_PROJECT}='${env[SESSION_PROJECT]}'` : undefined);

/** The top main's session, for the boss's rules (rules/hook.ts). */
export const topExports = (env: NodeJS.ProcessEnv = process.env): string | undefined => (/^[\w-]{1,128}$/.test(env[TOP_SESSION] ?? "") ? `export ${TOP_SESSION}='${env[TOP_SESSION]}'` : undefined);

export function jobExports(threads: number): string | undefined {
	if (!whole(threads) || threads === 0) return undefined;
	// The variables the level caps lower at slot time (heavycaps.ts), set once here as the fallback for a runner sb does not see; and libuv's pool, which is no worker count and has no level cap.
	return [...CAP_VARS, "UV_THREADPOOL_SIZE"].map(name => {
		const value = name === "MAKEFLAGS" ? `-j${threads}` : name === "UV_THREADPOOL_SIZE" ? Math.min(4, threads) : Object.values(MIN_OF).includes(name) ? 1 : threads; // a pool's minimum is 1 (review RV-F001)
		return `: "\${${name}:=${value}}"; export ${name}`;
	}).join("\n");
}
