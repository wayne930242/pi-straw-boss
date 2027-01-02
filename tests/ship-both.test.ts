import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { type Entry, repairs, type State } from "../src/ship/fold.ts";
import { commit, git, MIN, type Play, ShipWorld } from "./ship-world.ts";

// What only the two halves together decide (docs/specs/2027-01-01-ship-registry.md): "landed" asks the base and the targets, and a fault of a deploy is none of the base's.

let w: ShipWorld;
afterEach(() => w?.close());
const DEPLOY = 'echo "$SHIP_COMMIT" > "$HOME/test"', READ = 'cat "$HOME/test"';
let gate: Play, deploys: Play;
async function open(): Promise<void> {
	[gate, deploys] = [{ code: 0 }, "real"];
	w = new ShipWorld({ ship: { gate: ["check"], targets: { test: { deploy: DEPLOY, read: READ } } }, play: (c) => (c === "check" ? gate : c === DEPLOY ? deploys : "real") });
	await w.on();
}
/** Merged, and read twice: nothing answers on the target before its first deploy. */
const out = async () => { for (let i = 0; i < 3; i++) await w.later(20_000); };
const entry = (place: number) => Object.values(w.state.entries).find((e) => e.place === place)!;
const said = (r: { ok: boolean; text?: string; error?: string }): string => (r.ok ? r.text! : r.error!);
/** A second repository "api" without targets, and a branch in it. */
async function api(): Promise<string> {
	const dir = join(w.dir, "api"), origin = join(w.dir, "api.git");
	git(w.dir, "clone", "-q", w.origin, dir);
	for (const [k, v] of [["user.name", "Ann"], ["user.email", "ann@acme.example"]]) git(dir, "config", k!, v!);
	commit(dir, { ".straw-boss/ship.json": '{ "gate": ["check"] }' });
	git(w.dir, "clone", "-q", "--bare", dir, origin);
	git(dir, "remote", "set-url", "origin", origin);
	git(dir, "fetch", "-q");
	assert.ok((await w.call({ do: "on", role: "boss", cwd: dir })).ok);
	git(dir, "checkout", "-q", "-b", "feat/field");
	commit(dir, { "a.txt": "field\n" });
	await w.review(dir);
	return dir;
}
const there = () => w.ship.views().find((v) => v.repo === "api")!.entries.map((e) => `#${e.place} ${e.state}`).join();

test("a need in another repository waits until that is live; one named by a commit its base holds does not", async () => {
	await open();
	deploys = "held";
	await w.entry("fix/a", { "a.txt": "two\n" });
	await out();
	const dir = await api();
	assert.deepEqual([entry(1).state, entry(1).done, w.running], ["merged", undefined, [DEPLOY]]);
	assert.match(said(await w.call({ cwd: dir, needs: ["web"] })), /it waits for web #1/);
	await w.later(MIN);
	assert.equal(there(), "#1 ready", "merged and tested is not live");
	w.release(DEPLOY);
	await out();
	assert.ok(entry(1).done);
	assert.equal(there(), "#1 merged", "it got in once web #1 was live");
	const b = await w.entry("fix/b", { "b.txt": "two\n" });
	await out();
	assert.deepEqual([entry(2).state, entry(2).done, w.running], ["merged", undefined, [DEPLOY]]);
	git(dir, "fetch", "-q");
	git(dir, "checkout", "-q", "-b", "feat/more", "origin/main");
	commit(dir, { "b.txt": "more\n" });
	await w.review(dir);
	assert.doesNotMatch(said(await w.call({ cwd: dir, needs: [`web@${b.head.slice(0, 9)}`] })), /waits for/, "the base holds that commit, and passed");
	await out();
	assert.deepEqual([there(), entry(2).done], ["#2 merged,#1 merged", undefined]);
});

test("one merged by hand and put live by hand has no end before the base passed with it, and sb deploys it nowhere until then", async () => {
	await open();
	await w.entry("fix/a", { "a.txt": "two\n" });
	await out();
	await w.call({ do: "hold", role: "boss" });
	const b = await w.entry("fix/b", { "b.txt": "two\n" });
	gate = "held";
	assert.ok(w.hand(b.head));
	git(w.root, "fetch", "-q");
	const ran = w.ran.filter((r) => r.command === DEPLOY).length;
	await w.call({ do: "go", role: "boss" });
	await w.settle();
	writeFileSync(join(w.dir, "test"), `${w.tip()}\n`);
	await w.later(16 * MIN);
	assert.deepEqual([entry(2).state, entry(2).done, w.state.versions.at(-1)!.unchecked], ["merged", undefined, true]);
	assert.equal(w.ran.filter((r) => r.command === DEPLOY).length, ran, "what nobody tested goes nowhere");
	assert.equal(readFileSync(join(w.dir, "test"), "utf8").trim(), w.tip());
	gate = { code: 0 };
	w.release("check", { code: 0 });
	await w.later(16 * MIN);
	assert.ok(entry(2).done, w.kinds());
});

test("one blamed for a deploy gives its branch no way onto a base that has to be repaired; one blamed for the base does", () => {
	const blamed = { id: "ea", place: 1, branch: "fix/a", state: "merged", blamed: "r1" } as unknown as Entry, again = { id: "eb", place: 1, branch: "fix/a", state: "ready" } as unknown as Entry;
	const state = (unchecked: boolean) => ({ entries: { ea: blamed, eb: again }, versions: [{ version: "v1", entries: ["ea"], places: [], ...(unchecked ? { unchecked: true } : {}) }] }) as unknown as State;
	assert.deepEqual([repairs(state(false), again), repairs(state(true), again)], [false, true]);
});
