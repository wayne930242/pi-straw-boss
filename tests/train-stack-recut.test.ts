import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { type Board, writeBoard } from "../src/train/board.ts";
import { writeDeparture } from "../src/train/departure.ts";
import { type Git, recutRefusals, type RecutCheck, treeVerdict } from "../src/train/recut.ts";
import { writeStack } from "../src/train/stack.ts";
import type { StackFile } from "../src/train/stackfile.ts";
import { validateStep } from "../src/train/spec.ts";
import { createCarClient } from "../src/traincar.ts";
import { specHash } from "../src/trainguard.ts";
import { CODE, type Json, result, sb, slip } from "./train-fixtures.ts";
import { carWorld, repo as carRepo } from "./train-car-rig.ts";
import { cleanup, git, handoffOf, MANIFEST_HEADER, type Rig, rig } from "./train-guard-rig.ts";

// docs/specs/2026-12-11-stacked-trains.md §2 and §3, slice S4: the re-cut (`spec.recut`), its tree verdict on a real repository, the server's `cars-onbase` against the real remote, and §3's checks 1 to 4 at its pass.

afterEach(cleanup);
const worlds: { done(): void }[] = [];
afterEach(() => { for (const w of worlds.splice(0)) w.done(); });
const N = "2026-11-06-a";
const realGit: Git = (cwd, args, env) => execFileSync("git", ["-c", "core.fsmonitor=false", "-C", cwd, ...args], { encoding: "utf8", env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] }).trim();

/** A repository: develop with B; a car from below B; S, the train's head (B with the car merged); D, develop after N's merge and its release commit; R, S with D merged. */
function stackRepo(dir: string, release: (dir: string) => void = (d) => { writeFileSync(join(d, "CHANGELOG.md"), "## 1.1.0\n"); writeFileSync(join(d, "package.json"), JSON.stringify({ name: "v3", version: "1.1.0", dependencies: { a: "1" } })); }) {
	mkdirSync(dir, { recursive: true });
	const commit = (name: string, write: () => void) => (write(), git(dir, "add", "-A"), git(dir, "commit", "-q", "-m", name), git(dir, "rev-parse", "HEAD"));
	git(dir, "init", "-q", "-b", "develop");
	const root = commit("root", () => { writeFileSync(join(dir, "CHANGELOG.md"), "## 1.0.0\n"); writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "v3", version: "1.0.0", dependencies: { a: "1" } })); });
	const removed = commit("a car N dropped", () => writeFileSync(join(dir, "dropped.txt"), "x"));
	git(dir, "reset", "-q", "--hard", root);
	const b = commit("n's head", () => writeFileSync(join(dir, "n.txt"), "n"));
	git(dir, "checkout", "-q", "-b", "car", root);
	const car = commit("car", () => writeFileSync(join(dir, "car.txt"), "car"));
	git(dir, "checkout", "-q", "-b", "train", b);
	git(dir, "merge", "-q", "--no-ff", "-m", "car", car);
	const s = git(dir, "rev-parse", "HEAD");
	git(dir, "checkout", "-q", "develop");
	const d = commit("chore(release)", () => release(dir));
	git(dir, "checkout", "-q", "train");
	git(dir, "merge", "-q", "--no-ff", "-m", "re-cut", d);
	return { dir, root, b, car, s, d, r: git(dir, "rev-parse", "HEAD"), removed };
}
const tmp = (r: Rig, name: string) => join(r.root, name);

test("the tree verdict: equal trees same; a release commit same with recutIgnore and differs without; a dependency change differs", () => {
	const r = rig();
	const g = stackRepo(tmp(r, "a"));
	assert.equal(treeVerdict(realGit, g.dir, g.s, g.s, []), "same");
	assert.equal(treeVerdict(realGit, g.dir, g.s, g.r, ["CHANGELOG.md", "package.json#version"]), "same");
	assert.equal(treeVerdict(realGit, g.dir, g.s, g.r, ["CHANGELOG.md"]), "differs");
	assert.equal(treeVerdict(realGit, g.dir, g.s, g.r, []), "differs");
	const dep = stackRepo(tmp(r, "b"), (d) => { writeFileSync(join(d, "CHANGELOG.md"), "## 1.1.0\n"); writeFileSync(join(d, "package.json"), JSON.stringify({ name: "v3", version: "1.1.0", dependencies: { a: "2" } })); });
	assert.equal(treeVerdict(realGit, dep.dir, dep.s, dep.r, ["CHANGELOG.md", "package.json#version"]), "differs");
});

test("a submodule pointer change differs even with diff.ignoreSubmodules=all; a replaced tree or a replaced R commit is not same", () => {
	const r = rig();
	const sub = tmp(r, "sub");
	mkdirSync(sub);
	git(sub, "init", "-q", "-b", "main");
	writeFileSync(join(sub, "x"), "1"); git(sub, "add", "x"); git(sub, "commit", "-q", "-m", "1");
	const one = git(sub, "rev-parse", "HEAD");
	writeFileSync(join(sub, "x"), "2"); git(sub, "commit", "-qam", "2");
	const two = git(sub, "rev-parse", "HEAD");
	const dir = tmp(r, "super");
	mkdirSync(dir);
	git(dir, "init", "-q", "-b", "develop");
	git(dir, "update-index", "--add", "--cacheinfo", `160000,${one},lib`);
	writeFileSync(join(dir, ".gitmodules"), "[submodule \"lib\"]\n\tpath = lib\n\turl = ../sub\n\tignore = all\n");
	git(dir, "add", ".gitmodules"); git(dir, "commit", "-q", "-m", "s");
	const s = git(dir, "rev-parse", "HEAD");
	git(dir, "update-index", "--cacheinfo", `160000,${two},lib`); git(dir, "commit", "-q", "-m", "r");
	const pointer = git(dir, "rev-parse", "HEAD");
	git(dir, "config", "diff.ignoreSubmodules", "all");
	assert.equal(treeVerdict(realGit, dir, s, pointer, []), "differs");
	// refs/replace maps R to S: with replace refs on, R would read as S.
	const g = stackRepo(tmp(r, "c"));
	git(g.dir, "replace", g.r, g.s);
	assert.equal(treeVerdict(realGit, g.dir, g.s, g.r, []), "differs", "a replaced R commit");
	git(g.dir, "replace", "-d", g.r);
	const sTree = git(g.dir, "rev-parse", `${g.s}^{tree}`), rTree = git(g.dir, "rev-parse", `${g.r}^{tree}`);
	git(g.dir, "replace", rTree, sTree);
	assert.equal(treeVerdict(realGit, g.dir, g.s, g.r, []), "differs", "a replaced tree");
});

const stackFile = (over: Partial<StackFile> = {}): StackFile => ({ v: 1, app: "web", updated: "2026-11-07T08:00:00.000Z", round: 1, ready: true, merged: true, red: false, removedHeads: [], removedUnknown: false, ...over });
function check(g: ReturnType<typeof stackRepo>, over: Partial<RecutCheck> = {}): RecutCheck {
	return { git: realGit, cwd: g.dir, s: g.s, b: g.b, d: g.d, r: g.r, tree: "same", on: N, base: stackFile({ head: g.b }), cars: [{ ticket: "T-15", head: g.car }], onBase: { on: true, base: "develop" }, departedBase: "develop", ignore: ["CHANGELOG.md", "package.json#version"], ...over };
}

test("§3's checks: passes on the real repository; a server that does not answer, D off the base, another base than departed, a wrong tree, a car holding a removed head, and removedUnknown refuse", () => {
	const r = rig(), g = stackRepo(tmp(r, "a"));
	assert.deepEqual(recutRefusals(check(g)), []);
	assert.match(recutRefusals(check(g, { onBase: { refusal: "sb: the sb server did not answer" } })).join("; "), /did not answer/);
	assert.match(recutRefusals(check(g, { onBase: { on: false, base: "develop" } })).join("; "), /on no branch develop of the remote/);
	assert.match(recutRefusals(check(g, { departedBase: "main" })).join("; "), /checked base develop, but this train departed with integration\.base main/);
	assert.match(recutRefusals(check(g, { tree: "differs" })).join("; "), /result\.tree is differs, but the trees .* are same: set result\.tree to same/);
	assert.match(recutRefusals(check(g, { ignore: [] })).join("; "), /set result\.tree to differs/);
	assert.match(recutRefusals(check(g, { b: g.car })).join("; "), /is not in the base tip/);
	assert.match(recutRefusals(check(g, { cars: [{ ticket: "T-15", head: g.car }, { ticket: "T-16", head: g.removed }] })).join("; "), /does not hold car T-16/);
	// A car of N+1 whose head contains a head N removed in an earlier round.
	assert.match(recutRefusals(check(g, { base: stackFile({ head: g.b, round: 2, removedHeads: [g.root] }) })).join("; "), /car T-15 \([0-9a-f]{12}\) includes car [0-9a-f]{12} that train 2026-11-06-a dropped/);
	assert.match(recutRefusals(check(g, { base: stackFile({ head: g.b, removedUnknown: true }) })).join("; "), /removed a car whose head is unknown/);
	assert.match(recutRefusals(check(g, { base: undefined })).join("; "), /has no current stack\.json/);
});

test("spec.recut: an assemble on its stacked head, a run check only, no removed, lock or load; a passed re-cut needs head, onto and tree; the frozen spec's hash ignores the result", () => {
	const S = "c".repeat(40), recut = (spec: Json = {}, over: Json = {}) => sb({ kind: "assemble", name: "re-cut", ...over }, { on: { head: S }, recut: { from: S }, ...spec });
	assert.deepEqual(validateStep(recut()), []);
	assert.match(validateStep(recut({ check: { type: "git", cwd: "/w", contains: [S] } })).join("; "), /a re-cut runs a run check/);
	for (const key of ["removed", "lock", "load"]) assert.match(validateStep(recut({ [key]: key === "removed" ? [{ ticket: "T-1", why: "x" }] : key === "lock" ? "heavy" : { max: 4 } })).join("; "), new RegExp(`a re-cut takes no ${key}`));
	assert.match(validateStep(recut({ on: { head: "d".repeat(40) } })).join("; "), /on\.head must be its recut\.from/);
	assert.match(validateStep(recut({}, { kind: "full-check" })).join("; "), /only an assemble step takes recut/);
	assert.match(validateStep({ ...recut(), result: result() }, { status: "completed" }).join("; "), /a re-cut passes with result\.head \(R\), result\.onto/);
	const done = { ...recut(), result: result({ head: "d".repeat(40), onto: "e".repeat(40), tree: "same" }) };
	assert.deepEqual(validateStep(done, { status: "completed" }), []);
	assert.equal(specHash(done), specHash(recut()));
});

test("cars-onbase: D on the remote base answers on; a local refs/remotes/origin/<base> moved to it does not; base and URL in the request are ignored; a train with no record nor kept row is refused; failures leave landed's limit alone", async () => {
	const w = carWorld(); worlds.push(w);
	const r = carRepo(w);
	await w.opened("develop", [r.pushed]);
	assert.deepEqual(await w.train.onBase(CODE, r.pushed), { on: true, base: "develop" });
	git(w.work, "update-ref", "refs/remotes/origin/develop", r.local);
	assert.deepEqual(await w.train.onBase(CODE, r.local), { on: false, base: "develop" });
	const secret = await w.train.ensure();
	const asked = await w.call({ cmd: "cars-onbase", secret, code: CODE, head: r.pushed, base: "main", url: "https://elsewhere.test/x.git" });
	assert.deepEqual([asked?.ok, asked?.on, asked?.base], [true, true, "develop"]);
	await assert.rejects(w.train.onBase("2026-11-06-z", r.pushed), /holds no open of train 2026-11-06-z/);
	for (let i = 0; i < 4; i++) assert.equal((await w.train.onBase(CODE, r.local)).on, false);
	assert.equal((w.book as unknown as { landing: { failures: Map<string, number[]> } }).landing.failures.size, 0, "no landed failure was counted");
	const integ = await w.call({ cmd: "cars-onbase", secret: await w.integ.ensure(), code: CODE, head: r.pushed });
	assert.match(String(integ?.error), /only a train asks cars-onbase/);
});

test("the client asks cars-onbase with the long wait a landed set uses, not the 10 s default", async () => {
	const waits: (number | undefined)[] = [];
	const client = createCarClient({ call: async (req: Record<string, unknown>, wait?: number) => { waits.push(wait); return req.cmd === "cars-register" ? { ok: true, secret: "s" } : { ok: true, on: true, base: "develop" }; }, session: () => "s", pane: () => "p", pid: 1, held: new Map(), started: () => "x" } as never);
	assert.deepEqual(await client.onBase(N, "a".repeat(40)), { on: true, base: "develop" });
	assert.ok((waits.at(-1) ?? 0) >= 10 * 60_000, String(waits.at(-1)));
});

/** The whole flow in the guard: N's board and stack.json, the stacked assemble on B, then the re-cut after N merged. `onBase` is the server's answer. */
async function recutFlow(onBase: (code: string, head: string) => Promise<{ on: boolean; base: string }>) {
	const apps = JSON.stringify({ apps: [{ name: "web", dir: ".", integration: { base: "develop", stages: ["merge"], overlap: 1, recutIgnore: ["CHANGELOG.md", "package.json#version"] } }] });
	const r = rig({ apps, cars: { views: [], onBase } });
	writeDeparture(r.stateDir, { project: "acme", code: CODE }, r.cwd, "web");
	const g = stackRepo(join(r.cwd, "repo"));
	git(g.dir, "checkout", "-q", g.s);
	r.entries.push({ type: "custom_message", customType: "straw-tower", content: handoffOf(`${MANIFEST_HEADER}\n${slip({ head: g.car, accept: "none" })}\n`), timestamp: r.iso() });
	const nStack = (over: Partial<StackFile> = {}) => writeStack(r.stateDir, "acme", N, stackFile({ updated: r.iso(), head: g.b, merged: false, ...over }));
	const nBoard: Board = { v: 1, project: "acme", app: "web", code: N, writer: { session: "s-n", pid: 4242, started: "2026-11-07T07:00:00.000Z" }, updated: r.iso(), round: 1, cars: [], steps: [] };
	writeBoard(r.stateDir, nBoard);
	nStack();
	const assemble = await r.begin(sb({ kind: "assemble", name: "round 1" }, { check: { type: "git", cwd: g.dir, contains: [g.b, g.car] }, on: { head: g.s }, stack: { on: N, round: 1, head: g.b } }));
	const passed = await r.complete(assemble, result({ head: g.s }));
	assert.equal(passed.ok, true, passed.reason ?? "");
	const recut = await r.begin(sb({ kind: "assemble", name: "re-cut" }, { check: { type: "run", cwd: g.dir, run: "true", log: join(r.cwd, "recut.log") }, on: { head: g.s }, recut: { from: g.s } }));
	await r.runStep(recut);
	nStack({ merged: true });
	return { r, g, recut };
}

test("in the guard: the re-cut passes once the server says D is on the base, and only after that answer, however long it takes", async () => {
	let answer: (v: { on: boolean; base: string }) => void = () => {};
	const asked: string[] = [];
	const { r, g, recut } = await recutFlow((code, head) => (asked.push(`${code} ${head}`), new Promise((done) => (answer = done))));
	let settled = false;
	const done = r.complete(recut, result({ head: g.r, onto: g.d, tree: "same" })).then((reply) => ((settled = true), reply));
	for (let i = 0; i < 20; i++) await new Promise((next) => setImmediate(next));
	assert.deepEqual([settled, asked], [false, [`${N} ${g.d}`]], "the completion waits for the server's answer");
	r.tick(11_000);
	answer({ on: true, base: "develop" });
	const reply = await done;
	assert.equal(reply.ok, true, reply.reason ?? "");
});

test("in the guard: a server that does not answer refuses the re-cut, and so does a base other than the one the train departed with", async () => {
	const down = await recutFlow(async () => { throw new Error("connect ECONNREFUSED"); });
	const refused = await down.r.complete(down.recut, result({ head: down.g.r, onto: down.g.d, tree: "same" }));
	assert.match(refused.reason ?? "", /did not answer whether [0-9a-f]{12} is on the base of 2026-11-06-a \(connect ECONNREFUSED\)/);
	const other = await recutFlow(async () => ({ on: true, base: "main" }));
	const moved = await other.r.complete(other.recut, result({ head: other.g.r, onto: other.g.d, tree: "same" }));
	assert.match(moved.reason ?? "", /checked base main, but this train departed with integration\.base develop/);
});

test("RV-F003: after a restart (no record of N, only its ledger row) the server takes the app from the asking train's own record, and refuses when apps have remotes of their own and it cannot tell", async () => {
	const w = carWorld(); worlds.push(w);
	const r = carRepo(w);
	const asker = (app?: string) => w.book.noteTrain({ project: "acme", code: CODE, session: "sess-train-1", pane: "wA:p2", integrator: "sess-integ-1", ...(app ? { app } : {}), base: "develop", heads: [r.pushed], url: r.url });
	// A taken-back asking train whose manifest named no app.
	asker();
	w.opens.set(`acme/${N}`, { main: "sess-train-n", sender: "sess-integ-1", kept: { base: "develop", heads: [r.pushed], url: "https://elsewhere.test/x.git", appUrls: { web: r.url } } });
	await assert.rejects(w.train.onBase(N, r.pushed), /cannot tell which app asks/);
	w.opens.set(`acme/${N}`, { main: "sess-train-n", sender: "sess-integ-1", kept: { base: "develop", heads: [r.pushed], url: r.url } });
	assert.deepEqual(await w.train.onBase(N, r.pushed), { on: true, base: "develop" }, "no app of its own: the project's remote");
	w.opens.set(`acme/${N}`, { main: "sess-train-n", sender: "sess-integ-1", kept: { base: "develop", heads: [r.pushed], url: "https://elsewhere.test/x.git", appUrls: { web: r.url } } });
	(w.book as unknown as { landing: { trains: Map<string, unknown> } }).landing.trains.clear();
	asker("web");
	assert.deepEqual(await w.train.onBase(N, r.pushed), { on: true, base: "develop" }, "app web from the asking train's record: its own remote is checked, not the project's");
});
