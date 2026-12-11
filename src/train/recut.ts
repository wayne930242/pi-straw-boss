import { devNull } from "node:os";
import { isObject } from "./spec.ts";
import type { StackFile } from "./stackfile.ts";
import { gatesNotStanding, roundFacts, type StackRow, stepFacts } from "./stack.ts";

// The re-cut of a stacked train (docs/specs/2026-12-11-stacked-trains.md §3, slice S4): once the base train N merged its head B, the train merges the base tip D into its stacked head S, giving R, and the guard checks, in the re-cut's
// folder, with the train's git and no fetch, that D is on the base (the server's word), that R holds D and every kept car, which paths S and R differ by (the tree verdict), and that no kept car carries a car N removed. Every
// git question runs with replace refs off and no graft file (RD0801-F002, R0802-F003), and the diff sees submodule pointers whatever the repository's settings say.

/** git in a folder: the guard's seam (trainguard.ts `git`), which throws on a non-zero exit. */
export type Git = (cwd: string, args: string[], env?: Record<string, string>) => string;
const HARD = { GIT_GRAFT_FILE: devNull };
const MAX_JSON = 1024 * 1024;

/** Whether `older` is an ancestor of `newer` in `cwd`, hardened: replace refs off, no graft file, no commit-graph. */
export const ancestorIn = (git: Git, cwd: string) => (older: string, newer: string): boolean => {
	try { git(cwd, ["--no-replace-objects", "-c", "core.commitGraph=false", "merge-base", "--is-ancestor", older, newer], HARD); return true; } catch { return false; }
};

/** The JSON object of a blob, or undefined when it is none, is over 1 MB, or cannot be read. */
function jsonBlob(git: Git, cwd: string, commit: string, path: string): Record<string, unknown> | undefined {
	try {
		const text = git(cwd, ["--no-replace-objects", "cat-file", "blob", `${commit}:${path}`], HARD);
		if (Buffer.byteLength(text) > MAX_JSON) return undefined;
		const value: unknown = JSON.parse(text);
		return isObject(value) ? value : undefined;
	} catch { return undefined; }
}
const sorted = (value: unknown): unknown => (Array.isArray(value) ? value.map(sorted) : isObject(value) ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, sorted(value[k])])) : value);

/**
 * §3 check 3, the tree verdict of S and R: `same` when their trees are equal, or when every path they differ by is in `ignore` (a path, or `path#field`: both blobs are JSON objects equal without that top-level field); else
 * `differs`. Throws when git cannot resolve either tree.
 */
export function treeVerdict(git: Git, cwd: string, s: string, r: string, ignore: readonly string[]): "same" | "differs" {
	const tree = (c: string) => git(cwd, ["--no-replace-objects", "rev-parse", "--verify", `${c}^{tree}`], HARD).trim();
	if (tree(s) === tree(r)) return "same";
	const paths = git(cwd, ["--no-replace-objects", "-c", "diff.ignoreSubmodules=none", "diff-tree", "-r", "--no-renames", "--ignore-submodules=none", "--name-only", "-z", s, r], HARD).split("\0").filter(Boolean);
	const plain = new Set(ignore.filter((e) => !e.includes("#"))), fields = ignore.filter((e) => e.includes("#")).map((e) => e.split("#") as [string, string]);
	for (const path of paths) {
		if (plain.has(path)) continue;
		const field = fields.find(([p]) => p === path)?.[1];
		if (field === undefined) return "differs";
		const a = jsonBlob(git, cwd, s, path), b = jsonBlob(git, cwd, r, path);
		if (!a || !b) return "differs";
		const { [field]: _a, ...restA } = a, { [field]: _b, ...restB } = b;
		if (JSON.stringify(sorted(restA)) !== JSON.stringify(sorted(restB))) return "differs";
	}
	return "same";
}

/** What the server answered for D (`cars-onbase`): whether D is on the base it checked, and that base; or why it did not answer. */
export type OnBase = { on: boolean; base: string } | { refusal: string };

export interface RecutCheck {
	git: Git; cwd: string;
	/** The stacked head S (`spec.recut.from`), B (the base train's head), D (`result.onto`), R (`result.head`), and the verdict the step claims. */
	s: string; b: string; d: string; r: string; tree: unknown;
	/** The base train's code, its current `stack.json` (undefined when unknown), and the kept cars of this train. */
	on: string; base: StackFile | undefined; cars: readonly { ticket: string; head: string }[];
	/** The server's answer for D, and `integration.base` as this train departed with it (the branch the re-cut fetched). */
	onBase: OnBase; departedBase: string | undefined;
	ignore: readonly string[];
}

/** §3's checks 1 to 4 at a re-cut's pass; empty when it passes. */
export function recutRefusals(c: RecutCheck): string[] {
	const out: string[] = [], isAncestor = ancestorIn(c.git, c.cwd), short = (h: string) => h.slice(0, 12);
	// 1: B is in D here, and D is on the base on the remote by the server's word, for the base this train fetched.
	if (!isAncestor(c.b, c.d)) out.push(`sb: ${c.on}'s head ${short(c.b)} is not in the base tip ${short(c.d)} the re-cut merged: the base train has not merged it`);
	if ("refusal" in c.onBase) out.push(c.onBase.refusal);
	else if (!c.onBase.on) out.push(`sb: the sb server finds ${short(c.d)} on no branch ${c.onBase.base} of the remote: a re-cut passes once the base train's merge is on the base`);
	else if (c.departedBase === undefined || c.onBase.base !== c.departedBase) out.push(`sb: the server checked base ${c.onBase.base}, but this train departed with integration.base ${c.departedBase ?? "(none)"}: the re-cut fetched another branch than the base train merges to`);
	// 2: R holds D and every kept car.
	if (!isAncestor(c.d, c.r)) out.push(`sb: the re-cut head ${short(c.r)} does not hold the base tip ${short(c.d)}`);
	for (const car of c.cars) if (!isAncestor(car.head, c.r)) out.push(`sb: the re-cut head ${short(c.r)} does not hold car ${car.ticket} (${short(car.head)}): a re-cut drops no car`);
	// 3: the tree verdict.
	let verdict: "same" | "differs" | undefined;
	try { verdict = treeVerdict(c.git, c.cwd, c.s, c.r, c.ignore); } catch (error) { out.push(`sb: the trees of ${short(c.s)} and ${short(c.r)} cannot be compared: ${String((error as Error).message).split("\n")[0]!.slice(0, 160)}`); }
	if (verdict && c.tree !== verdict) out.push(`sb: result.tree is ${String(c.tree)}, but the trees of ${short(c.s)} and ${short(c.r)} are ${verdict}: set result.tree to ${verdict}`);
	// 4: no kept car carries a car the base train removed (§9 Q2b).
	if (!c.base) out.push(`sb: ${c.on} has no current stack.json, so the cars it removed cannot be checked`);
	else if (c.base.removedUnknown) out.push(`sb: ${c.on} removed a car whose head is unknown, so no car of this train can be checked against it; start a new round on the base`);
	else for (const car of c.cars) for (const removed of c.base.removedHeads) if (isAncestor(removed, car.head)) out.push(`sb: car ${car.ticket} (${short(car.head)}) includes car ${short(removed)} that train ${c.on} dropped: drop it (train_car dropped, reason "its commits include a car that train ${c.on} dropped") and start a new round`);
	return out;
}

// ---- the phase after the gates (§3, §5; slice S5)

/** The kinds that come after the gates: in a round that began stacked none starts, nor passes, before the re-cut passed. */
export const AFTER_GATES = ["merge", "ci", "deploy", "deploy-verify", "land"];

/**
 * Why step `id` of kind `kind` may not start or pass now in a round that began stacked (§3, §5); empty when it may, and for a round that did not begin stacked (sb checks no gate heads of unstacked trains). `broken` is the
 * round's broken word (§4), `on` the step's `on.head`. At a merge's start every `full-check` and `review` name must stand (on R, or on S with a `same` tree) and its `on.head` must be R.
 */
export function phaseRefusals(id: number, kind: string, rows: readonly StackRow[], o: { starting: boolean; /** The step was in progress before this pass (RV2-F001): a base turning red under a running step does not refuse its pass. */ started?: boolean; on?: string; broken?: string }): string[] {
	if (!AFTER_GATES.includes(kind)) return [];
	const r = roundFacts(stepFacts(rows));
	if (!r.stack) return [];
	if (o.broken && !r.merged && (o.starting || !o.started)) return [o.broken];
	if (!r.recutPassed) return [`sb: step #${id} (${kind}) waits for this stacked round's re-cut${r.recut ? ` #${r.recut.id}` : ""} to pass: a stacked train merges nothing before the base train's merge is on the base (create the re-cut, an assemble with spec.recut, and pass it first)`];
	if (kind !== "merge" || !o.starting) return [];
	const out = gatesNotStanding(r).map((g) => `sb: step #${id} (merge): ${g.kind} ${g.name} does not stand (${g.why}): ${g.kind === "review" ? "run a delta review on" : "run it again on"} the re-cut head ${r.head!.slice(0, 12)}`);
	if (o.on !== r.head) out.push(`sb: step #${id} (merge): its on.head must be the re-cut head ${r.head!.slice(0, 12)}, not ${o.on?.slice(0, 12) ?? "none"}`);
	return out;
}
