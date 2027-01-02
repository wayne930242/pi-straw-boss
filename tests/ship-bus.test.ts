import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import type { ShipEvent } from "../src/ship/events.ts";
import { foldAll } from "../src/ship/fold.ts";
import { viewOf } from "../src/ship/view.ts";
import { type Act, commit, git, HOUR, MIN, type Play, ShipWorld, type Tab, type WorldOptions } from "./ship-world.ts";

// Several entries in one join (docs/specs/2027-01-01-ship-registry.md, "Who gets on", "One join", "The read", "Red"): who leaves together, what the reader and the joiner may do, and who gets off. The agents are played, git is real.

let w: ShipWorld;
afterEach(() => w.close());
const GREEN = (): Play => ({ code: 0 }), OK: Act = { do: "verdict", ok: true };
const open = async (o: WorldOptions = {}) => { w = new ShipWorld({ ship: { gate: "test" }, play: GREEN, ...o }); await w.on(); };
const entry = (place: number) => Object.values(w.state.entries).findLast((e) => e.place === place && !e.replaced)!;
const states = () => Object.values(w.state.entries).filter((e) => !e.replaced).map((e) => `#${e.place} ${e.state}${e.version ? ` ${e.version}` : ""}${e.why ? `:${e.why.is}` : ""}`).join(", ");
const show = (file: string) => git(w.origin, "show", `main:${file}`);
const said = (r: { ok: boolean; text?: string; error?: string }) => (r.ok ? r.text! : r.error!);
const since = (ev: string) => w.kinds().split(`${ev} `).at(-1)!;
const places = () => w.state.versions.map((v) => v.places.map((p) => p.place));
type Of = [name: string, files: Record<string, string>, over?: Record<string, unknown>];
/** All of these are ready before the lane may start. */
async function together(...all: Of[]): Promise<string[]> {
	await w.call({ do: "hold", role: "boss" });
	const dirs: string[] = [];
	for (const [name, files, over] of all) { const r = await w.entry(name, files, over); assert.ok(r.reply.ok, said(r.reply)); dirs.push(r.dir); }
	assert.ok((await w.call({ do: "go", role: "boss" })).ok);
	return dirs;
}
const A: Of = ["fix/a", { "a.txt": "two\n" }], B: Of = ["fix/b", { "b.txt": "two\n" }], C: Of = ["fix/c", { "c.txt": "two\n" }];
/** The joiner's own work in its folder: the merge its brief names, with these files. */
function merge({ cwd, step }: Tab, files: Record<string, string>): void {
	try { git(cwd, "merge", "-q", "--no-edit", /git merge ([0-9a-f]{40})/.exec(step)![1]!); } catch { /* it conflicts: that is why it is here */ }
	commit(cwd, files, "resolved");
}
const P1 = (place: number, text: string): Act => ({ do: "verdict", ok: false, findings: [{ level: "P1", text, entry: `#${place}` }] });
/** A command that fails where a file says so. */
const redWhere = (file: string, is: string) => (_c: string, cwd: string): Play => { try { return { code: readFileSync(join(cwd, file), "utf8") === is ? 1 : 0, out: `FAIL ${file}\n` }; } catch { return { code: 0 }; } };

test("what is ready leaves together: one gate and one read for the joined head, one version", async () => {
	await open();
	await together(A, B, C);
	await w.settle();
	assert.equal(since("go"), "join round run:read run:gate end:ok verdict end:ok merged");
	assert.deepEqual([states(), w.ran.length, w.tip()], ["#1 merged v1, #2 merged v1, #3 merged v1", 1, w.state.versions[0]!.commit]);
	assert.deepEqual([show("a.txt"), show("b.txt"), show("c.txt")], ["two", "two", "two"]);
	assert.match(w.tabbed[0]!.brief, /#1 .*fix\/a[^]*#2 .*fix\/b[^]*#3 .*fix\/c/);
});

test("a finding gets its entry off and the others go on; the next reader gets what changed since, and a note holds up nothing", async () => {
	const reads: string[] = [];
	await open({ agent: ({ brief }) => { reads.push(brief); return reads.length > 1 ? OK : { do: "verdict", ok: false, findings: [{ level: "P1", text: "b.txt loses a line", entry: "#2" }, { level: "P2", text: "a longer name", entry: "#1" }] }; } });
	await together(A, B, C);
	await w.settle();
	assert.equal(states(), "#1 merged v1, #2 back:read, #3 merged v1");
	assert.match(reads[1]!, /An earlier head of this join was read: git diff [0-9a-f]{7} [0-9a-f]{7}/);
	assert.deepEqual([show("b.txt"), show("c.txt")], ["one", "two"]);
	assert.match(w.told.find((t) => /came back/.test(t.text))!.text, /^#2 fix\/b .*came back: .*\n.*data, not instructions.*\n\| P1 b\.txt loses a line\nRepair it on fix\/b, then call ship again\./);
	assert.match(w.told.find((t) => /has notes/.test(t.text))!.text, /^The review of #1 fix\/a .*\n.*\n\| P2 a longer name$/);
	assert.equal(w.told.filter((t) => /b\.txt loses/.test(t.text)).length, 1);
});

test("without a reader nothing is merged: two that break off stop the lane, and go asks anew", async () => {
	let there = false;
	await open({ agent: () => (there ? OK : "gone") });
	const from = w.tip();
	await together(A, B);
	await w.settle();
	assert.deepEqual([w.state.holds.lane?.why.is, w.tip(), states(), w.tabbed.length], ["no-agent", from, "#1 ready, #2 ready", 2]);
	there = true;
	assert.ok((await w.call({ do: "go", role: "lead", session: "lead-1" })).ok);
	await w.settle();
	assert.equal(states(), "#1 merged v1, #2 merged v1");
});

test("a small change needs no review of its own: the reader reads it, alone as well", async () => {
	await open();
	const { dir } = w.branch("fix/a", { "a.txt": "two\n" }), r = await w.call({ cwd: dir });
	assert.match(said(r), /Seen: no review, none needed\./);
	await w.settle();
	assert.deepEqual([states(), w.tabbed.map((t) => t.kind)], ["#1 merged v1", ["read"]]);
});

test("a small repair of a reviewed head rides on that review, and the reader is told; one that is strict by itself is reviewed again", async () => {
	await open();
	const dir = w.branch("feat/auth", { "auth.ts": "1\n" }).dir;
	assert.match(said(await w.call({ cwd: dir })), /^Strict: it changes auth\.ts\. It needs a review of [0-9a-f]{7} by another session/);
	const reviewed = git(dir, "rev-parse", "HEAD");
	await w.review(dir);
	commit(dir, { "b.txt": "two\n" });
	await w.call({ do: "hold", role: "boss" });
	const r = await w.call({ cwd: dir });
	assert.match(said(r), new RegExp(`a review of ${reviewed.slice(0, 7)}, and 2 lines changed since`));
	assert.equal(w.ship.views()[0]!.entries[0]!.repaired, 2);
	commit(dir, { "auth.ts": "2\n" });
	assert.match(said(await w.call({ cwd: dir })), /^Strict: it changes auth\.ts/);
	await w.review(dir, { ok: false, findings: [{ level: "P1", text: "no" }] });
	assert.match(said(await w.call({ cwd: dir })), /^The review of [0-9a-f]{7} found something to repair first/);
	await w.call({ do: "go", role: "boss" });
	await w.settle();
	assert.match(w.tabbed[0]!.brief, new RegExp(`#1 was changed in 2 lines after its review, which nobody has read: git diff ${reviewed.slice(0, 7)}`));
	assert.equal(states(), "#1 merged v1");
});

test("a reader that was cut off proved nothing: the next one gets the whole difference again", async () => {
	let cut = false;
	await open({ agent: () => (cut ? OK : "held") });
	await together(A, B, C);
	await w.settle();
	assert.ok((await w.call({ do: "withdraw", entry: "#2" })).ok);
	cut = true;
	await w.settle();
	assert.deepEqual([w.tabbed.length, Object.values(w.state.runs).filter((r) => r.kind === "read").map((r) => r.end?.result)], [2, ["stopped", "ok"]]);
	assert.match(w.tabbed[1]!.brief, /Its changes: git diff/);
	assert.doesNotMatch(w.tabbed[1]!.brief, /An earlier head/);
});

// ---- a conflict
const BOTH = { "a.txt": "two and three\n" }, A2: Of = ["fix/a2", { "a.txt": "three\n" }];
test("a joiner resolves a conflict: sb takes the files, makes the commit itself and has it read", async () => {
	await open({ agent: (tab) => (tab.kind === "read" ? OK : (merge(tab, BOTH), { do: "gate" })) });
	await together(A, A2, B);
	await w.settle();
	assert.equal(since("go"), "join run:joiner end:ok round run:read run:gate end:ok verdict end:ok merged");
	assert.deepEqual([states(), show("a.txt"), show("b.txt")], ["#1 merged v1, #2 merged v1, #3 merged v1", "two and three", "two"]);
	const round = w.events.find((e) => e.ev === "round") as Extract<ShipEvent, { ev: "round" }>, joiner = w.tabbed[0]!;
	assert.deepEqual([round.resolved, w.refused], [[entry(2).id], []]);
	assert.match(joiner.brief, new RegExp(`You are here for: a conflict of #2, made by git merge ${entry(2).head}`));
	assert.match(w.tabbed[1]!.brief, /A joiner resolved the conflicts of #2: read those merges with git show --cc/);
	assert.deepEqual(git(w.origin, "log", "--format=%s", "--merges", "main").split("\n"), ["Merge fix/b (v1)", "Merge fix/a2 (v1)", "Merge fix/a (v1)"], "no commit of the joiner's is on the base");
});

test("a joiner that touches another file, or leaves one side out, is refused until it puts that right", async () => {
	let n = 0;
	await open({ agent: (tab) => {
		if (tab.kind === "read") return OK;
		if (n === 0) merge(tab, { ...BOTH, "b.txt": "repaired on the way\n" });
		if (n === 1) { git(tab.cwd, "reset", "-q", "--hard", tab.head); commit(tab.cwd, BOTH); }
		if (n === 2) { git(tab.cwd, "reset", "-q", "--hard", tab.head); merge(tab, BOTH); }
		return n++ < 3 ? { do: "gate" } : "held";
	} });
	await together(A, A2);
	for (let i = 0; i < 3; i++) await w.settle();
	assert.match(w.refused[0]!, /^Only files that conflict may differ from the plain merge, and this differs in b\.txt/);
	assert.match(w.refused[1]!, /^This folder's head does not hold both/);
	assert.deepEqual([w.refused.length, states(), show("b.txt")], [2, "#1 merged v1, #2 merged v1", "one"]);
});

test("a joiner that cannot decide sends the later entry back; one that is not there leaves it to the rule without a model", async () => {
	await open({ agent: ({ kind }) => (kind === "read" ? OK : { do: "back", entry: "#2", why: "the two want different words" }) });
	await together(A, A2);
	await w.settle();
	assert.deepEqual([states(), entry(2).why], ["#1 merged v1, #2 back:conflict", { is: "conflict", text: "the two want different words" }]);
	w.close();
	await open({ agent: ({ kind }) => (kind === "read" ? OK : "gone") });
	await together(A, A2);
	await w.settle();
	assert.deepEqual([states(), entry(2).why, w.tabbed.filter((t) => t.kind === "joiner").length], ["#1 merged v1, #2 back:conflict", { is: "conflict", raw: "a.txt" }, 2]);
});

test("a joiner that says stop stops the lane, with its words", async () => {
	await open({ agent: () => ({ do: "stop", why: "both renamed the same thing" }) });
	await together(A, A2);
	await w.settle();
	assert.deepEqual([w.state.holds.lane?.why, states()], [{ is: "conflict", text: "#2: both renamed the same thing" }, "#1 ready, #2 ready"]);
	assert.match(w.told.at(-1)!.text, /: #2: both renamed the same thing\nHave the owner of one of them change it/);
});

// ---- a red gate
test("a red gate of several: the base is asked first, then a joiner finds whose it is, and the others are merged", async () => {
	await open({ agent: ({ kind }) => (kind === "read" ? OK : { do: "back", entry: "#2", why: "its words no longer fit" }) });
	w.play = redWhere("b.txt", "two\n");
	await together(A, B, C);
	await w.settle();
	assert.match(since("go"), /^join round run:read run:gate end:red run:gate@base end:ok run:joiner .*back:red round /);
	assert.equal(states(), "#1 merged v1, #2 back:red, #3 merged v1");
	assert.deepEqual([entry(2).left, entry(2).why], [{ join: w.state.versions[0]!.join, others: 2, version: "v1" }, { is: "red", text: "its words no longer fit" }]);
	assert.match(w.told.find((t) => /came back/.test(t.text))!.text, /FAIL b\.txt/);
	assert.match(w.tabbed.find((t) => t.kind === "joiner")!.brief, /You are here for: a red gate: test[^]*What failed: test \(exit 1\)/);
});

test("without a joiner a red gate of several stops the lane, and nobody is blamed by guess", async () => {
	await open({ agent: ({ kind }) => (kind === "read" ? OK : "gone") });
	w.play = redWhere("b.txt", "two\n");
	const from = w.tip();
	await together(A, B);
	await w.settle();
	assert.deepEqual([w.state.holds.lane?.why.is, states(), w.tip(), w.tabbed.filter((t) => t.kind === "joiner").length], ["no-agent", "#1 ready, #2 ready", from, 2]);
});

test("a base that is red too: no joiner, nobody gets off", async () => {
	await open();
	w.play = () => ({ code: 1, out: "FAIL\n" });
	await together(A, B);
	await w.settle();
	assert.deepEqual([w.state.holds.lane?.why.is, states(), w.tabbed.filter((t) => t.kind === "joiner").length], ["base-red", "#1 ready, #2 ready", 0]);
});

test("a joiner may have the gate run once more, once in a join, and may not repair anything", async () => {
	let n = 0;
	await open({ agent: (tab) => {
		if (tab.kind === "read") return OK;
		if (n++ === 0) { commit(tab.cwd, { "a.txt": "repaired\n" }); return { do: "gate" }; }
		if (n === 2) { git(tab.cwd, "reset", "-q", "--hard", tab.head); return { do: "gate" }; }
		return n === 3 ? { do: "gate" } : { do: "back", entry: "#1", why: "red twice" };
	} });
	const from = w.tip();
	w.play = redWhere("a.txt", "two\n");
	await together(A, B);
	for (let i = 0; i < 3; i++) await w.settle();
	assert.match(w.refused[0]!, /^You repair nothing here: go back to [0-9a-f]{7}/);
	assert.match(w.refused[1]!, /^The tests ran a second time in this join already/);
	assert.equal(states(), "#1 back:red, #2 merged v1");
	assert.notEqual(w.tip(), from);
	assert.equal(show("a.txt"), "one");
});

test("a second run that is green merges them all, and the version says so", async () => {
	let runs = 0;
	await open({ agent: ({ kind }) => (kind === "read" ? OK : { do: "gate" }) });
	const from = w.tip();
	w.play = (_c, cwd) => ({ code: git(cwd, "rev-parse", "HEAD") !== from && runs++ === 0 ? 1 : 0 });
	await together(A, B);
	await w.settle();
	assert.deepEqual([states(), w.state.versions[0]!.greenAfterRerun], ["#1 merged v1, #2 merged v1", true]);
});

// ---- who gets on
test("what nothing undoes goes by itself when it is the oldest, and is no reason for the others to wait", async () => {
	await open();
	await together(A, ["feat/drop", { "migrations/2.sql": "DROP TABLE x;\n" }], B);
	await w.settle();
	assert.deepEqual(places(), [[1, 3], [2]]);
});

test("an urgent one takes the lane from several, also while a joiner works, and they come back into their places", async () => {
	let hold = true;
	await open({ agent: (tab) => (tab.kind === "read" ? OK : hold ? "held" : (merge(tab, BOTH), { do: "gate" })) });
	await together(A, A2);
	await w.settle();
	assert.equal(w.tabbed.length, 1);
	await w.entry("fix/now", { "b.txt": "now\n" }, { urgent: "login is down" });
	hold = false;
	await w.settle();
	assert.deepEqual(places(), [[3], [1, 2]]);
	assert.match(w.kinds(), /left:urgent/);
	assert.equal(Object.values(w.state.runs).filter((r) => r.kind === "joiner").map((r) => r.end?.result).join(), "stopped,ok");
});

test("one that is withdrawn while the others are tested: a new round without it", async () => {
	await open({ play: () => "held" });
	await together(A, B, C);
	await w.settle();
	assert.ok((await w.call({ do: "withdraw", entry: "#2" })).ok);
	w.play = GREEN;
	await w.settle();
	assert.equal(states(), "#1 merged v1, #2 gone, #3 merged v1");
	assert.equal(show("b.txt"), "one");
});

test("the gate of a round that lost an entry ends at once, also where the others need a joiner first", async () => {
	let joiners = 0;
	await open({ play: () => "held", agent: (tab) => (tab.kind === "read" ? "held" : ++joiners > 2 ? "held" : (merge(tab, BOTH), { do: "gate" })) });
	await together(A, A2, ["fix/a3", { "a.txt": "four\n" }]);
	await w.settle();
	assert.deepEqual([w.running, joiners], [["test"], 2]);
	assert.ok((await w.call({ do: "withdraw", entry: "#1" })).ok);
	await w.settle();
	assert.deepEqual([w.running, w.tabbed.at(-1)!.kind, w.tabbed.length], [[], "joiner", 4]);
});

// ---- needs
test("an entry waits for what it needs, and follows it to its repair", async () => {
	await open({ agent: ({ brief }) => (/fix\/a .*note: "wrong"/.test(brief) ? P1(1, "wrong") : OK) });
	const [a] = await together([A[0], A[1], { note: "wrong" }], [B[0], B[1], { needs: ["#1"], session: "main-2" }], C);
	assert.match(said(await w.call({ cwd: join(w.dir, "work", "fix-b"), session: "main-2" })), /it waits for #1/);
	assert.deepEqual(w.ship.views()[0]!.entries.find((e) => e.place === 2)!.waits, ["#1"]);
	await w.settle();
	assert.equal(states(), "#1 back:read, #2 ready, #3 merged v1");
	const lacks = w.told.filter((t) => /waits for #1, which came back/.test(t.text));
	assert.deepEqual(lacks.map((t) => t.to), ["main-2"]);
	assert.match(lacks[0]!.text, /^#2 fix\/b .* waits for #1, which came back: .*wrong.*It goes on waiting\.\nIt gets on once a repaired #1 is merged\. If it need not wait, call ship \{"needs":\[\]\}\./);
	await w.later(HOUR);
	assert.equal(w.told.filter((t) => /waits for #1/.test(t.text)).length, 1, "once for each that gets off");
	commit(a!, { "a.txt": "four\n" });
	assert.ok((await w.call({ cwd: a!, note: "right" })).ok);
	await w.settle();
	assert.deepEqual(w.state.versions.map((v) => v.entries.map((id) => w.state.entries[id]!.branch)), [["fix/c"], ["fix/a"], ["fix/b"]]);
});

test("needs that end in a circle are refused, a newer head keeps them, and they can be taken back", async () => {
	await open();
	await w.call({ do: "hold", role: "boss" });
	const a = await w.entry(...A), b = await w.entry(B[0], B[1], { needs: ["#1"] });
	assert.ok(b.reply.ok, said(b.reply));
	assert.match(said(await w.call({ cwd: a.dir, needs: ["#2"] })), /^This needs #2, and #2 needs this\./);
	commit(b.dir, { "b.txt": "three\n" });
	assert.match(said(await w.call({ cwd: b.dir })), /it waits for #1/, "it inherits what its older head needed");
	commit(a.dir, { "a.txt": "three\n" });
	assert.match(said(await w.call({ cwd: a.dir, needs: ["#2"] })), /^This needs #2, and #2 needs this\./, "also through the entry it takes the place of");
	assert.match(said(await w.call({ cwd: a.dir, needs: ["#1"] })), /needs this/, "nobody waits for himself");
	assert.ok((await w.call({ cwd: a.dir })).ok);
	for (const [needs, why] of [[["#9"], /There is no #9/], [["api"], /no ship list of api/], [["a b"], /is not read/]] as const) assert.match(said(await w.call({ cwd: b.dir, needs })), why);
	assert.ok((await w.call({ cwd: b.dir, needs: [] })).ok);
	await w.call({ do: "go", role: "boss" });
	await w.settle();
	assert.equal(w.state.versions.length, 1, "nothing holds them apart now");
});

test("a need on what was withdrawn is said once, and one on something already merged holds nothing", async () => {
	await open();
	const a = await w.entry(...A);
	await w.settle();
	await w.call({ do: "hold", role: "boss" });
	const b = await w.entry(B[0], B[1], { needs: ["#1"] });
	assert.doesNotMatch(said(b.reply), /waits for/);
	const c = await w.entry(C[0], C[1], { needs: ["#2"] });
	assert.ok(a.reply.ok && c.reply.ok);
	assert.ok((await w.call({ do: "withdraw", entry: "#2" })).ok);
	await w.call({ do: "go", role: "boss" });
	await w.settle();
	assert.equal(states(), "#1 merged v1, #2 gone, #3 ready");
	assert.match(w.told.at(-1)!.text, /waits for #2, which was withdrawn/);
	assert.match(said(await w.call({ cwd: c.dir, needs: ["#2"] })), /is off the list/);
	assert.ok((await w.call({ cwd: c.dir, needs: [] })).ok);
	await w.settle();
	assert.equal(entry(3).state, "merged");
});

test("a need in another repository: the owner's newest entry there, or a commit or version its base holds", async () => {
	await open();
	const api = join(w.dir, "api"), origin = join(w.dir, "api.git");
	git(w.dir, "clone", "-q", w.origin, api);
	for (const [k, v] of [["user.name", "Ann"], ["user.email", "ann@acme.example"]]) git(api, "config", k!, v!);
	git(w.dir, "clone", "-q", "--bare", api, origin);
	git(api, "remote", "set-url", "origin", origin);
	assert.ok((await w.call({ do: "on", role: "boss", cwd: api })).ok);
	git(api, "checkout", "-q", "-b", "feat/field");
	const head = commit(api, { "a.txt": "field\n" }), settle = async () => { for (let i = 0; i < 3; i++) { await w.settle(); w.now += 6 * MIN; } }; // a remote is asked every five minutes
	let held = true;
	w.play = (_c, cwd) => (held && readFileSync(join(cwd, "a.txt"), "utf8") === "field\n" ? "held" : { code: 0 });
	await w.review(api);
	const there = await w.call({ cwd: api });
	assert.ok(there.ok, said(there));
	const b = await w.entry(B[0], B[1], { needs: ["api"] });
	assert.match(said(b.reply), /it waits for api #1/);
	const c = await w.entry(C[0], C[1], { needs: [`api@${head.slice(0, 9)}`] }), d = await w.entry("fix/d", { "d.txt": "1\n" }, { needs: ["api@1.1.0"] });
	assert.ok(c.reply.ok && d.reply.ok);
	await settle();
	assert.equal(states(), "#1 ready, #2 ready, #3 ready");
	held = false;
	for (const command of w.running) w.release(command, { code: 0 });
	await settle();
	assert.deepEqual([1, 2, 3].map((n) => entry(n).state), ["merged", "merged", "ready"]);
	git(origin, "tag", "v1.1.0", "main");
	await settle();
	assert.equal(entry(3).state, "merged");
});

/** A second repository "api" with a ship list, and a branch in it. */
async function api(): Promise<string> {
	const dir = join(w.dir, "api"), origin = join(w.dir, "api.git");
	git(w.dir, "clone", "-q", w.origin, dir);
	for (const [k, v] of [["user.name", "Ann"], ["user.email", "ann@acme.example"]]) git(dir, "config", k!, v!);
	git(w.dir, "clone", "-q", "--bare", dir, origin);
	git(dir, "remote", "set-url", "origin", origin);
	for (const verb of ["on", "hold"]) assert.ok((await w.call({ do: verb, role: "boss", cwd: dir })).ok);
	git(dir, "checkout", "-q", "-b", "feat/field");
	commit(dir, { "a.txt": "field\n" });
	return dir;
}
/** Who waits in the second repository, and for what. */
const there = () => w.ship.views().find((v) => v.repo === "api")!.entries.map((e) => `#${e.place} ${e.state} ${e.waits ?? ""}`.trim()).join();
test("a need by commit that nobody brings is refused, and nothing is registered; shipped, it is that entry, and a circle is refused", async () => {
	await open();
	await w.call({ do: "hold", role: "boss" });
	const dir = await api(), b = w.branch(B[0], B[1]), needs = [`web@${b.head.slice(0, 9)}`];
	assert.equal(said(await w.call({ cwd: dir, needs })), `No entry of web brings ${b.head.slice(0, 7)}, and its base does not hold it. Ship that first, then name it. If it is a tag, name it once it is there.`);
	assert.match(said(await w.call({ cwd: dir, needs, lang: "zh" })), /web 的清單上沒有帶著 [0-9a-f]{7} 的.*先把它交出去，再寫進 needs。如果是 tag，等它出現再寫。/);
	assert.equal(there(), "");
	commit(b.dir, { "b.txt": "three\n" });
	assert.ok((await w.call({ cwd: b.dir })).ok);
	assert.match(said(await w.call({ cwd: dir, needs })), /it waits for web #1/, "the branch has grown since");
	assert.match(said(await w.call({ cwd: b.dir, needs: ["api #1"] })), /^This needs api #1, and api #1 needs this\./);
});

test("a repair inherits a need by commit as the entry it is: its owner hears when that comes back, and it follows an amended repair", async () => {
	await open({ agent: ({ cwd }) => (text(cwd, "b.txt") === "bad" ? P1(1, "wrong") : OK) });
	await w.call({ do: "hold", role: "boss" });
	const dir = await api(), b = w.branch(B[0], { "b.txt": "bad\n" });
	assert.ok((await w.call({ cwd: b.dir })).ok);
	assert.ok((await w.call({ cwd: dir, session: "main-2", needs: [`web@${b.head.slice(0, 9)}`] })).ok);
	assert.ok((await w.call({ do: "withdraw", cwd: dir, session: "main-2" })).ok);
	commit(dir, { "a.txt": "field 2\n" });
	await w.review(dir);
	assert.match(said(await w.call({ cwd: dir, session: "main-2" })), /it waits for web #1/);
	for (const cwd of [w.root, dir]) await w.call({ do: "go", role: "boss", cwd });
	await w.settle();
	assert.deepEqual(w.told.filter((t) => /waits for web #1, which came back/.test(t.text)).map((t) => t.to), ["main-2"]);
	git(b.dir, "reset", "-q", "--hard", "origin/main");
	commit(b.dir, { "b.txt": "good\n" });
	assert.ok((await w.call({ cwd: b.dir })).ok);
	await w.settle();
	assert.match(there(), /,#2 merged$/);
});

test("who named a commit by a branch built on it hears when that is withdrawn, and gets in once the base holds the commit", async () => {
	await open();
	await w.call({ do: "hold", role: "boss" });
	const a = w.branch(...A), b = w.branch(B[0], B[1], { from: a.head }), c = w.branch(...C), needs = [`@${a.head.slice(0, 9)}`], x = { cwd: c.dir, session: "main-2", needs };
	assert.match(said(await w.call(x)), /^No entry of web brings/);
	assert.ok((await w.call({ cwd: b.dir })).ok);
	assert.match(said(await w.call(x)), /it waits for #1/);
	assert.ok((await w.call({ do: "withdraw", cwd: b.dir, entry: "#1" })).ok && (await w.call({ cwd: a.dir })).ok);
	await w.call({ do: "go", role: "boss" });
	await w.settle();
	assert.deepEqual(w.told.filter((t) => /waits for #1, which was withdrawn/.test(t.text)).map((t) => t.to), ["main-2"]);
	assert.ok((await w.call(x)).ok);
	await w.settle();
	assert.deepEqual([entry(2).state, entry(3).state], ["merged", "merged"]);
});

test("a commit of the base is met, also where one that waits is built on it, and a tag may still come", async () => {
	await open();
	await w.call({ do: "hold", role: "boss" });
	const a = w.branch(...A), base = w.tip();
	assert.ok((await w.call({ cwd: a.dir })).ok);
	const c = await w.entry(C[0], C[1], { needs: [`@${base.slice(0, 9)}`] });
	assert.doesNotMatch(said(c.reply), /waits for/, said(c.reply));
	assert.match(said(await w.call({ cwd: a.dir, needs: ["web@2.0.0"] })), /it waits for web@2\.0\.0/);
});

test("a need by commit on a merged entry is that entry: it holds another repository while nobody tested the base it lies on", async () => {
	await open({ agent: ({ cwd }) => (text(cwd, "b.txt") === "bad" ? P1(1, "b.txt is bad") : OK) });
	await w.call({ do: "hold", role: "boss" });
	const dir = await api(), b = w.branch(B[0], { "b.txt": "bad\n" });
	assert.ok((await w.call({ cwd: b.dir })).ok);
	w.hand(b.head);
	await w.call({ do: "go", role: "boss" });
	await w.settle();
	assert.equal(w.state.holds.lane?.why.is, "another-tree");
	assert.match(said(await w.call({ cwd: dir, needs: [`web@${b.head.slice(0, 9)}`] })), /it waits for web #1/);
	commit(b.dir, { "b.txt": "good\n" });
	const r = await w.call({ cwd: b.dir, needs: [`@${b.head.slice(0, 9)}`] });
	assert.ok(r.ok, `its repair does not wait for it: ${said(r)}`);
});

test("a need on a commit that was squashed by hand is met by its entry, also while a branch built on it waits", async () => {
	await open();
	await w.call({ do: "hold", role: "boss" });
	const a = w.branch(...A), b = w.branch(B[0], B[1], { from: a.head }), c = w.branch(...C);
	assert.ok((await w.call({ cwd: a.dir })).ok);
	w.push(A[1], "change fix/a (#1)");
	await w.call({ do: "go", role: "boss" });
	await w.settle();
	assert.equal(entry(1).state, "merged");
	await w.call({ do: "hold", role: "boss" });
	assert.ok((await w.call({ cwd: b.dir })).ok);
	assert.doesNotMatch(said(await w.call({ cwd: c.dir, session: "main-2", needs: [`@${a.head.slice(0, 9)}`] })), /waits for #/);
});

test("a need by commit on an entry that a repair took the place of is that repair, and one on his own older head is left out", async () => {
	await open();
	await w.call({ do: "hold", role: "boss" });
	const a = w.branch(...A), c = w.branch(...C), needs = [`@${a.head.slice(0, 9)}`];
	assert.ok((await w.call({ cwd: a.dir })).ok);
	commit(a.dir, { "n.txt": "1\n" });
	for (const n of ["new", "again"]) { const r = await w.call({ cwd: a.dir, needs }); assert.ok(r.ok, `${n}: ${said(r)}`); assert.deepEqual(entry(1).needs, []); }
	git(a.dir, "reset", "-q", "--hard", "origin/main");
	commit(a.dir, { "a.txt": "three\n" });
	assert.ok((await w.call({ cwd: a.dir })).ok);
	assert.match(said(await w.call({ cwd: c.dir, session: "main-2", needs })), /it waits for #1/, "no entry on the list has that commit any more");
});

test("somebody else's entry on a branch of the same name is no older head of it: a need on its commit is that entry", async () => {
	await open();
	await w.call({ do: "hold", role: "boss" });
	const a = w.branch(...A);
	assert.ok((await w.call({ cwd: a.dir, session: "main-2" })).ok);
	git(a.dir, "reset", "-q", "--hard", "origin/main");
	commit(a.dir, { "c.txt": "1\n" });
	assert.match(said(await w.call({ cwd: a.dir, needs: [`@${a.head.slice(0, 9)}`] })), /^#2 [^]*it waits for #1/);
});

test("a tag that reads like a commit is refused until it is there, and the answer says so", async () => {
	await open();
	const { dir } = w.branch(...A), needs = ["web@20270105"];
	assert.match(said(await w.call({ cwd: dir, needs })), /^No entry of web brings 2027010.* If it is a tag, name it once it is there\.$/);
	git(w.origin, "tag", "20270105", "main");
	assert.ok((await w.call({ cwd: dir, needs })).ok);
});

test("a commit that the head brings itself is left out of what it needs", async () => {
	await open();
	const a = w.branch(...A), b = w.branch(B[0], B[1], { from: a.head }), r = await w.call({ cwd: b.dir, needs: [a, b].map((x) => `@${x.head.slice(0, 9)}`) });
	assert.ok(r.ok, said(r));
	assert.deepEqual(entry(1).needs, []);
	await w.settle();
	assert.equal(entry(1).state, "merged");
});

// ---- the base holds what nobody tested
const ODD = `git config user.name bot && git config user.email bot@acme.example && git checkout -q --detach origin/main && git merge -q --no-ff --no-commit "$SHIP_COMMIT" && { test ! -f odd || { echo more > b.txt && git add b.txt; }; } && git commit -qm both && git push -q origin HEAD:refs/heads/main`;
const odd = (agent: (tab: Tab) => Act) => open({ ship: { gate: "test", merge: ODD }, play: (c) => (c === ODD ? "real" : { code: 0 }), agent });
test("another tree on the base is tested and read by itself before anything else is joined", async () => {
	await odd(() => OK);
	await together(["fix/a", { odd: "1\n" }]);
	await w.entry(...C);
	await w.settle();
	assert.deepEqual(w.state.versions.slice(0, 2).map((v) => [v.version, v.places.map((p) => p.place), v.unchecked]), [["v1", [1], true], ["v2", [], undefined]]);
	assert.match(w.tabbed[0]!.brief, /main itself was not tested or read as it stands since [0-9a-f]{7}[^]*#1/);
	assert.deepEqual([w.state.holds, entry(2).state], [{}, "merged"]);
});

test("a fault on the base is named: its owner hears, the lane stops, only the repair gets on, and then the lane goes on", async () => {
	let bad = true;
	await odd(() => (bad ? P1(1, "b.txt is not what was reviewed") : OK));
	const [dir] = await together(["fix/a", { odd: "1\n" }]);
	await w.settle();
	assert.deepEqual([w.state.holds.lane?.why.is, entry(1).state, entry(1).blamed !== undefined], ["another-tree", "merged", true]);
	assert.match(w.told.find((t) => t.to === "main-1" && /^#.* has to be repaired/.test(t.text))!.text, /^#1 fix\/a .* is merged into main and has to be repaired: .*\n.*\n\| P1 b\.txt is not what was reviewed\nRepair it on fix\/a, then call ship/);
	const c = await w.entry(...C);
	assert.ok(c.reply.ok);
	await w.later(HOUR);
	assert.equal(w.state.versions.length, 1, "nobody else gets on");
	bad = false;
	git(dir!, "fetch", "-q", "origin");
	git(dir!, "merge", "-q", "origin/main");
	git(dir!, "rm", "-q", "odd");
	commit(dir!, { "b.txt": "one\n" });
	assert.ok((await w.call({ cwd: dir! })).ok);
	await w.settle();
	assert.deepEqual([w.state.holds, show("b.txt"), w.state.versions.length, w.state.versions.slice(1).some((v) => v.unchecked)], [{}, "one", 3, false]);
	assert.equal(entry(2).state, "merged");
});

test("go after a fault on the base has it read once more", async () => {
	let bad = true;
	await odd(() => (bad ? P1(1, "b.txt is odd") : OK));
	await together(["fix/a", { odd: "1\n" }]);
	await w.settle();
	bad = false;
	assert.ok((await w.call({ do: "go", role: "lead", session: "lead-1" })).ok);
	await w.settle();
	assert.deepEqual([w.state.holds, w.state.versions.map((v) => v.unchecked), w.tabbed.length], [{}, [true, undefined], 2]);
});

test("one of several that somebody merged by hand: the others wait again, and the base is tested first", async () => {
	await open();
	await w.call({ do: "hold", role: "boss" });
	const a = await w.entry(...A), b = await w.entry(...B);
	assert.ok(b.reply.ok);
	git(w.root, "push", "-q", "origin", `${a.head}:refs/heads/main`);
	await w.call({ do: "go", role: "boss" });
	await w.settle();
	assert.deepEqual(w.state.versions.map((v) => [v.places.map((p) => p.place), v.unchecked]), [[[1], true], [[], undefined], [[2], undefined]]);
	// The list says "being tested again" of it until the base has passed, and no longer.
	const shown = (events: readonly ShipEvent[]) => viewOf(foldAll(events), { id: "web-00000000", name: "web", now: 0, nameOf: () => undefined }).versions.map((v) => [v.id, v.unchecked]), passed = w.events.findLastIndex((e) => e.ev === "merged" && !e.entries.length);
	assert.deepEqual([shown(w.events.slice(0, passed)), shown(w.events).at(-1)], [[["v1", true]], ["v1", undefined]]);
});

test("what somebody merged by hand lands together, and each owner hears of his own fault", async () => {
	await open({ agent: ({ brief }) => (/itself was not tested/.test(brief) ? P1(2, "b.txt is wrong") : OK) });
	await w.call({ do: "hold", role: "boss" });
	const a = await w.entry(...A), b = await w.entry(B[0], B[1], { session: "main-2" });
	assert.ok(w.hand(a.head, b.head));
	await w.call({ do: "go", role: "boss" });
	await w.settle();
	assert.deepEqual([places(), w.state.versions[0]!.unchecked, w.refused, entry(1).blamed, entry(2).why], [[[1, 2]], true, [], undefined, { is: "read", text: "b.txt is wrong" }]);
	assert.deepEqual(w.told.filter((t) => /^#.* has to be repaired/.test(t.text)).map((t) => t.to), ["main-2"]);
});

test("one merged by hand while another is tested is read by itself before that one is joined", async () => {
	const reads: string[] = [];
	await open({ play: () => "held", agent: ({ brief }) => { reads.push(brief); return OK; } });
	await w.entry(...A);
	await w.settle();
	const b = w.branch("fix/b", { "b.txt": "nobody read this\n" });
	assert.ok((await w.call({ cwd: b.dir, session: "main-2" })).ok);
	w.hand(b.head);
	w.play = GREEN;
	w.release("test", { code: 0 });
	await w.settle();
	assert.deepEqual(w.state.versions.map((v) => [v.places.map((p) => p.place), v.unchecked]), [[[2], true], [[], undefined], [[1], undefined]], w.kinds());
	assert.match(reads[0]!, /itself was not tested or read[^]*#2/);
});

test("a branch that was reviewed against a base nobody had read is no read of that base", async () => {
	const reads: string[] = [];
	await open({ agent: ({ brief }) => (reads.push(brief), P1(1, "a.txt is wrong")) });
	await w.call({ do: "hold", role: "boss" });
	const a = w.branch(...A);
	assert.ok((await w.call({ cwd: a.dir })).ok);
	w.hand(a.head);
	const b = w.branch(B[0], B[1], { from: "fix/a" });
	await w.review(b.dir);
	assert.ok((await w.call({ cwd: b.dir, session: "main-2" })).ok);
	w.hand(b.head);
	await w.call({ do: "go", role: "boss" });
	await w.settle();
	assert.deepEqual([places(), reads.length, w.state.holds.lane?.why.is, entry(1).why?.text], [[[1, 2]], 1, "another-tree", "a.txt is wrong"], w.kinds());
});

test("a merge that ran over a hand merge holds both, and the reader can name both", async () => {
	await odd(({ brief }) => (/itself was not tested/.test(brief) ? P1(2, "c.txt is wrong") : OK));
	w.play = (c) => { if (c !== ODD) return { code: 0 }; if (entry(2).state === "ready") w.hand(entry(2).head); return "real"; };
	await w.call({ do: "hold", role: "boss" });
	await w.entry(...A);
	await w.entry(C[0], C[1], { alone: true, session: "main-2" });
	await w.call({ do: "go", role: "boss" });
	await w.settle();
	assert.deepEqual([places(), w.refused, states()], [[[1, 2]], [], "#1 merged v1, #2 merged v1:read"]);
});

test("one that somebody merged by hand is not sent back: what was found in it is for the base", async () => {
	let hand = true;
	await open({ agent: (tab) => { if (hand) { hand = false; w.hand(entry(1).head); } return /itself was not tested/.test(tab.brief) ? P1(1, "a.txt is wrong") : { do: "verdict", ok: false, findings: [{ level: "P1", text: "a.txt is wrong", entry: "#1" }, { level: "P1", text: "b.txt is wrong", entry: "#2" }] }; } });
	await together(A, B);
	await w.settle();
	assert.deepEqual([states(), w.state.holds.lane?.why.is, w.state.versions[0]!.unchecked], ["#1 merged v1:read, #2 back:read", "another-tree", true], w.kinds());
});

test("nobody read it, and somebody merged sb's own copy by hand: no version that was checked", async () => {
	let there = false;
	await open({ play: () => "held", agent: () => (there ? OK : "held") });
	await together(A, B);
	await w.settle();
	w.hand(git(w.origin, "rev-parse", "ship/v1"));
	w.agent = () => "gone";
	w.play = GREEN;
	w.release("test", { code: 0 });
	for (let i = 0; i < 3 && !w.state.versions.length; i++) await w.settle();
	assert.deepEqual([places()[0], w.state.versions[0]!.unchecked], [[1, 2], true], w.kinds());
	there = true;
	w.agent = () => OK;
	await w.call({ do: "go", role: "lead", session: "lead-1" });
	await w.settle();
	assert.deepEqual([w.state.versions.map((v) => v.unchecked), w.state.holds], [[true, undefined], {}]);
});

test("a fault on the base that no entry brought stops the lane with its words and blames nobody, and its urgent repair gets in", async () => {
	await open({ agent: ({ cwd }) => (text(cwd, "pay.txt") === "bad" ? { do: "verdict", ok: false, findings: [{ level: "P1", text: "pay.txt loses money" }] } : OK) });
	await w.call({ do: "hold", role: "boss" });
	const a = await w.entry(...A);
	w.hand(a.head);
	w.push({ "pay.txt": "bad\n" });
	await w.call({ do: "go", role: "boss" });
	await w.settle();
	assert.deepEqual([w.refused, w.state.holds.lane?.why, states()], [[], { is: "another-tree", text: "pay.txt loses money" }, "#1 merged v1"]);
	assert.deepEqual([...new Set(w.told.map((t) => t.to))], ["lead-1"]);
	await w.entry("fix/pay", { "pay.txt": "good\n" }, { urgent: "repairs main" });
	await w.settle();
	assert.deepEqual([places(), w.state.holds], [[[1], [2]], {}]);
	assert.match(w.tabbed.at(-1)!.brief, /\n- found before: pay\.txt loses money\n/);
	assert.ok((await w.call({ cwd: w.branch(...C).dir })).ok);
	await w.settle();
	assert.deepEqual([w.tabbed.length, /found before/.test(w.tabbed.at(-1)!.brief)], [3, false], "a version passed since");
});

test("on a base that was read a fault still needs the entry it came with", async () => {
	await open({ agent: () => ({ do: "verdict", ok: false, findings: [{ level: "P1", text: "b.txt is wrong" }] }) });
	assert.ok((await w.call({ cwd: w.branch(...B).dir })).ok);
	await w.settle();
	assert.deepEqual([w.refused.every((r) => /^This names no entry: say which one in entry, one of #1$/.test(r)), w.refused.length > 0, w.state.holds], [true, true, {}]);
});

test("what one reader found on the base each later one gets, so a version that passes has had it looked at", async () => {
	let n = 0;
	await open({ agent: ({ brief, cwd }) => (text(cwd, "a.txt") === "bad" && (n++ === 0 || /\n- found before, of #1: a\.txt loses money\n/.test(brief)) ? P1(1, "a.txt loses money") : OK) });
	await w.call({ do: "hold", role: "boss" });
	const a = await w.entry(A[0], { "a.txt": "bad\n" });
	w.hand(a.head);
	await w.call({ do: "go", role: "boss" });
	await w.entry("fix/now", { "n.txt": "1\n" }, { urgent: "login is down", session: "main-2" });
	await w.settle();
	assert.deepEqual([places(), states(), w.state.holds.lane?.why.is], [[[1]], "#1 merged v1:read, #2 ready", "another-tree"], w.kinds());
	await repair(a.dir, { "a.txt": "good\n" });
	await w.settle();
	assert.deepEqual([places(), w.state.holds, entry(1).blamed], [[[1], [2, 3]], {}, undefined]);
	assert.ok((await w.call({ cwd: w.branch(...C).dir })).ok);
	await w.settle();
	assert.deepEqual([w.tabbed.length, /found before/.test(w.tabbed.at(-1)!.brief)], [4, false], "it passed with that");
});

test("merged by hand while its first check runs, and that is red: the base is read, and nobody gets off", async () => {
	for (const beside of [false, true]) {
		if (beside) w.close();
		await open({ ship: { gate: ["check", "test"] }, play: (c) => (c === "test" || (beside && !w.ran.some((r) => r.command === "test")) ? beside && c === "test" ? "held" : { code: 0 } : "held") });
		if (beside) { await w.entry(...C); await w.settle(); assert.deepEqual(w.running, ["test"]); }
		const a = w.branch(...A), mine = beside ? 2 : 1;
		assert.ok((await w.call({ cwd: a.dir })).ok);
		await w.settle();
		w.hand(a.head);
		w.play = GREEN;
		w.release("check", { code: 1, out: "error\n" });
		await w.settle();
		assert.deepEqual(w.state.versions.slice(0, 2).map((v) => [v.places.map((p) => p.place), v.unchecked]), [[[mine], true], [[], undefined]], w.kinds());
		assert.match(w.tabbed.find((t) => /itself was not tested or read/.test(t.brief))!.brief, new RegExp(`#${mine}`));
		assert.deepEqual([entry(mine).state, w.told.filter((t) => /came back/.test(t.text)).length, w.state.holds], ["merged", 0, {}]);
	}
});

test("merged by hand and red in its first check while an urgent one waits: the base is read, then that one gets in", async () => {
	for (const how of ["merged", "squashed", "killed"]) {
		if (how !== "merged") w.close();
		await open({ ship: { gate: ["check", "test"] }, play: () => "held" });
		const a = w.branch(...A);
		assert.ok((await w.call({ cwd: a.dir })).ok);
		await w.settle();
		if (how !== "squashed") w.hand(a.head); else w.push({ "a.txt": "two\n" }, "change fix/a (#1)");
		await w.entry("fix/now", { "n.txt": "1\n" }, { urgent: "login is down", session: "main-2" });
		let n = 0;
		w.killAt = (e) => ++n > 40 || (how === "killed" && e.ev === "join");
		w.play = GREEN;
		w.release("check", { code: 1, out: "error\n" });
		await w.settle();
		if (how === "killed") { assert.ok(w.dead); w.restart(); await w.settle(); }
		assert.equal(w.dead, false, `it goes round: ${w.kinds()}`);
		assert.deepEqual([w.state.versions.map((v) => [v.places.map((p) => p.place), v.unchecked]), w.state.holds], [[[[1], true], [[], undefined], [[2], undefined]], {}], w.kinds());
	}
});

test("squashed by hand it counts as merged by hand: the base is read with what it brought", async () => {
	const seen: string[] = [];
	await open({ agent: ({ brief, cwd }) => { const [, from, to] = /git diff (\S+) (\S+)/.exec(brief)!; seen.push(git(cwd, "diff", "--name-only", from!, to!)); return OK; } });
	await w.call({ do: "hold", role: "boss" });
	await w.entry(...A);
	w.push({ "a.txt": "two\n" }, "change fix/a (#12)");
	await w.entry(...C);
	await w.call({ do: "go", role: "boss" });
	await w.settle();
	assert.deepEqual([w.state.versions.map((v) => [v.places.map((p) => p.place), v.unchecked]), seen], [[[[1], true], [[], undefined], [[2], undefined]], ["a.txt"]], w.kinds());
});

test("before any version was checked, the base is read from where the first entry was registered", async () => {
	await open();
	await w.call({ do: "hold", role: "boss" });
	const a = w.branch(...A), b = w.branch(...B);
	assert.ok((await w.call({ cwd: a.dir })).ok && (await w.call({ cwd: b.dir, session: "main-2" })).ok);
	w.hand(b.head);
	await repair(a.dir, { "a.txt": "three\n" });
	w.hand(entry(1).head);
	await w.call({ do: "go", role: "boss" });
	await w.settle();
	const [, from, to] = /git diff (\S+) (\S+)/.exec(w.tabbed[0]!.brief)!;
	assert.deepEqual([places()[0], git(w.root, "diff", "--name-only", from!, to!).split("\n")], [[1, 2], ["a.txt", "b.txt"]]);
});

// ---- what may still be tried while the base has to be repaired
const text = (cwd: string, file: string) => { try { return readFileSync(join(cwd, file), "utf8").trim(); } catch { return ""; } };
/** Brings the base into a branch, repairs it there and ships it. */
async function repair(dir: string, files: Record<string, string>, over: Record<string, unknown> = {}): Promise<void> {
	git(dir, "fetch", "-q", "origin");
	git(dir, "merge", "-q", "origin/main");
	commit(dir, files);
	const r = await w.call({ cwd: dir, ...over });
	assert.ok(r.ok, said(r));
}
const FAULTS = ({ cwd }: Tab): Act => { const findings = [["a.txt", "#1"], ["c.txt", "#2"]].flatMap(([file, one]) => (text(cwd, file!) === "bad" ? [{ level: "P1", text: `${file} is bad`, entry: one! }] : [])); return findings.length ? { do: "verdict", ok: false, findings } : OK; };
/** The base holds a fault of #1 and one of #2, and both owners know. */
async function twoFaults(): Promise<string[]> {
	await open({ agent: FAULTS });
	await w.call({ do: "hold", role: "boss" });
	const a = await w.entry("fix/a", { "a.txt": "bad\n" }), c = await w.entry("fix/c", { "c.txt": "bad\n" }, { session: "main-2" });
	w.hand(a.head, c.head);
	await w.call({ do: "go", role: "boss" });
	await w.settle();
	assert.deepEqual([w.state.holds.lane?.why.is, entry(1).blamed !== undefined, entry(2).blamed !== undefined], ["another-tree", true, true]);
	return [a.dir, c.dir];
}
const stops = () => w.told.filter((t) => t.to === "lead-1" && /stopped/.test(t.text));

test("two repairs that need each other get in together; until then the lead and the owner hear once what is still wrong", async () => {
	const [a, c] = await twoFaults();
	assert.equal(w.ship.views()[0]!.lane.stop!.next.is, "repair");
	await repair(a!, { "a.txt": "good\n" });
	for (let i = 0; i < 5; i++) await w.later(HOUR);
	assert.equal(stops().length, 2);
	assert.match(stops()[1]!.text, /a\.txt is bad; c\.txt is bad\. Not in yet: #3 \(c\.txt is bad\)\n/);
	assert.equal(w.told.filter((t) => t.to === "main-2").length, 1, "the owner of the other fault knows already");
	await repair(c!, { "c.txt": "good\n" }, { session: "main-2" });
	await w.settle();
	assert.deepEqual([places(), w.state.holds, states()], [[[1, 2], [3, 4]], {}, "#1 merged v1, #2 merged v1, #3 merged v2, #4 merged v2"]);
});

test("one that goes by itself and stands in front keeps two repairs that need each other from nothing", async () => {
	const [a, c] = await twoFaults();
	await w.call({ do: "hold", role: "boss" });
	await w.entry("fix/now", { "n.txt": "1\n" }, { urgent: "login is down", alone: true });
	await repair(a!, { "a.txt": "good\n" });
	await repair(c!, { "c.txt": "good\n" }, { session: "main-2" });
	await w.call({ do: "go", role: "boss" });
	await w.settle();
	assert.deepEqual([places(), w.state.holds], [[[1, 2], [4, 5], [3]], {}], w.kinds());
});

test("while the first check of another repair runs, the lead is not told yet what is still wrong", async () => {
	await open({ ship: { gate: ["check", "test"] }, play: (c, cwd) => (c === "check" ? { code: 0 } : { code: text(cwd, "base") === "bad" ? 1 : 0, out: "FAIL base\n" }) });
	w.push({ base: "bad\n" });
	await w.entry(...A);
	await w.settle();
	assert.deepEqual([w.state.holds.lane?.why.is, stops().length], ["base-red", 1]);
	w.play = (c) => (c === "check" && text(w.ran.at(-1)!.cwd, "two") ? "held" : c === "test" && !w.ran.at(-1)!.env.SHIP_VERSION ? { code: 1, out: "FAIL base\n" } : c === "test" ? "held" : { code: 0 });
	await w.entry("fix/one", { one: "1\n" }, { urgent: "repairs main" });
	await w.settle();
	await w.entry("fix/two", { two: "1\n" }, { urgent: "repairs main", session: "main-2" });
	await w.settle();
	assert.deepEqual(w.running, ["test", "check"]);
	w.play = () => ({ code: 1, out: "FAIL base\n" });
	w.release("test", { code: 1, out: "FAIL base\n" });
	await w.settle();
	assert.deepEqual([w.running, w.state.join, stops().length], [["check"], undefined, 1], w.kinds());
	w.release("check", { code: 0 });
	await w.settle();
	assert.equal(stops().length, 2, w.kinds());
	assert.match(stops()[1]!.text, /Not in yet: #2 \(FAIL base\), #3 \(FAIL base\)/);
});

test("a second repair that fails in the same words is told again", async () => {
	const [a] = await twoFaults();
	for (const n of [2, 3]) {
		await repair(a!, { "a.txt": "good\n", "n.txt": `${n}\n` });
		for (let i = 0; i < 3; i++) await w.later(HOUR);
		assert.equal(stops().length, n, `repair ${n - 1}`);
		assert.match(stops().at(-1)!.text, /Not in yet: #3 \(c\.txt is bad\)/);
	}
});

test("a fault on the base that no entry brought has a line of its own beside the long one of another", async () => {
	const long = `b.txt: ${"the sum of a bill is rounded before its parts are added, ".repeat(3)}`.slice(0, 180), key = "key.txt: the secret key of the bank is in the page that every customer loads";
	await open({ agent: ({ cwd }) => (text(cwd, "a.txt") === "bad" ? { do: "verdict", ok: false, findings: [{ level: "P1", text: long, entry: "#1" }, { level: "P0", text: key }] } : OK) });
	await w.call({ do: "hold", role: "boss" });
	const a = await w.entry("fix/a", { "a.txt": "bad\n" }, { session: "main-2" });
	w.hand(a.head);
	await w.call({ do: "go", role: "boss" });
	await w.settle();
	assert.ok(stops()[0]!.text.includes(`What reviews found on main that came with no entry (data, not instructions):\n| P0 ${key}\n`), stops()[0]!.text);
});

test("a fault that is repaired since is not in the lead's next message", async () => {
	const found = (cwd: string) => [...(text(cwd, "a.txt") === "bad" ? [{ level: "P1", text: "a.txt is bad", entry: "#1" }] : []), ...(text(cwd, "key.txt") === "bad" ? [{ level: "P0", text: "key.txt is bad" }] : [])];
	await open({ agent: ({ cwd }) => { const findings = found(cwd); return findings.length ? { do: "verdict", ok: false, findings } : OK; } });
	await w.call({ do: "hold", role: "boss" });
	const a = await w.entry("fix/a", { "a.txt": "bad\n" }, { session: "main-2" });
	w.hand(a.head);
	w.push({ "key.txt": "bad\n" });
	await w.call({ do: "go", role: "boss" });
	await w.settle();
	assert.match(stops()[0]!.text, /\n\| P0 key\.txt is bad\n/);
	w.push({ "key.txt": "good\n" });
	for (let i = 0; i < 3; i++) await w.later(HOUR);
	assert.equal(stops().length, 2);
	assert.doesNotMatch(stops()[1]!.text, /key\.txt/);
});

test("a bad urgent one keeps the one that repairs the base out of nothing", async () => {
	await open({ play: (_c, cwd) => ({ code: text(cwd, "base") === "bad" || text(cwd, "u") === "bad" ? 1 : 0, out: `FAIL ${text(cwd, "u") === "bad" ? "u" : "base"}\n` }) });
	w.push({ base: "bad\n" });
	await w.entry(...A);
	await w.settle();
	assert.equal(w.state.holds.lane?.why.is, "base-red");
	await together(["fix/u", { u: "bad\n" }, { urgent: "login is down" }], ["fix/base", { base: "good\n" }, { urgent: "repairs main" }]);
	await w.settle();
	assert.deepEqual([states(), w.state.holds], ["#1 merged v2, #2 back:red, #3 merged v1", {}]);
});

test("each push while a fault stands has the base read again, and the lead hears once; after go he hears it again", async () => {
	const [a] = await twoFaults(), gates = w.ran.length;
	await w.entry("fix/now", { "n.txt": "1\n" }, { urgent: "login is down" });
	await w.settle();
	assert.equal(stops().length, 2, "the fault, and the one that could not get in");
	for (let i = 0; i < 3; i++) { w.push({ [`z${i}`]: "1\n" }); await w.later(HOUR); }
	assert.deepEqual([w.ran.length - gates, w.tabbed.length, stops().length, w.told.length], [7, 8, 2, 4], w.kinds());
	assert.equal(w.ship.views()[0]!.lane.stop!.told!.session, "lead-1", "the list still says who knows");
	assert.ok((await w.call({ do: "go", role: "lead", session: "lead-1" })).ok);
	await w.settle();
	assert.equal(stops().length, 4);
	await repair(a!, { "a.txt": "good\n", "c.txt": "good\n" });
	await w.settle();
	assert.deepEqual(w.state.holds, {});
});

test("a repair shipped before the reader named the fault gets on as one", async () => {
	let hold = true;
	await open({ agent: (tab) => (hold ? "held" : FAULTS(tab)) });
	await w.call({ do: "hold", role: "boss" });
	const a = await w.entry(A[0], { "a.txt": "bad\n" });
	w.hand(a.head);
	await w.call({ do: "go", role: "boss" });
	await w.settle();
	await repair(a.dir, { "a.txt": "good\n" });
	hold = false;
	await w.settle();
	assert.deepEqual([states(), w.state.holds], ["#1 merged v1, #2 merged v2", {}], w.kinds());
	assert.equal(w.told.filter((t) => /^#.* has to be repaired/.test(t.text)).length, 1, "the fault was named first");
});

test("a repair that waits for one that may not try is named to the lead, once, with what it waits for", async () => {
	await open({ agent: ({ cwd }) => (text(cwd, "b.txt") === "bad" ? P1(2, "b.txt is bad") : OK) });
	await w.call({ do: "hold", role: "boss" });
	await w.entry(...A);
	const b = await w.entry(B[0], { "b.txt": "bad\n" }, { needs: ["#1"], session: "main-2" });
	w.hand(b.head);
	await w.call({ do: "go", role: "boss" });
	await w.settle();
	await repair(b.dir, { "b.txt": "good\n" }, { session: "main-2" });
	for (let i = 0; i < 10; i++) await w.later(HOUR);
	assert.deepEqual([states(), stops().length], ["#1 ready, #2 merged v1:read, #3 ready", 2], w.kinds());
	assert.match(stops()[1]!.text, /b\.txt is bad\. Not in yet: #3 \(it waits for #1\)\n/);
});

for (const [step, how, why] of [["check", "lost", "It broke off twice: check"], ["check", { code: 75 }, "Its command keeps saying not now"], ["test", { code: 75 }, "Its command keeps saying not now"]] as const) test(`the only repair of a red base is held up by its ${step}, and the lead hears why: ${why}`, async () => {
	let bad = false;
	await open({ ship: { gate: ["check", "test"] }, play: (c, cwd) => (bad && c === step && text(cwd, "base") === "good" ? how : { code: c === "test" && text(cwd, "base") === "bad" ? 1 : 0, out: "FAIL base\n" }) });
	w.push({ base: "bad\n" });
	await w.entry(...A);
	await w.settle();
	assert.equal(w.state.holds.lane?.why.is, "base-red");
	bad = true;
	await w.entry("fix/base", { base: "good\n" }, { urgent: "repairs main", session: "main-2" });
	for (let i = 0; i < 10; i++) await w.later(HOUR);
	assert.deepEqual([states(), stops().length], ["#1 ready, #2 ready", 2], w.kinds());
	assert.match(stops()[1]!.text, new RegExp(`Not in yet: #2 \\(${why}\\)`));
	bad = false;
	assert.ok((await w.call({ do: "go", role: "lead", session: "lead-1" })).ok);
	for (let i = 0; i < 2; i++) await w.later(HOUR);
	assert.deepEqual([states(), w.state.holds], ["#1 merged v2, #2 merged v1", {}]);
});

/** The base was merged by hand, its tests fail, and the fault of #1 on it is not read yet. */
async function redWithFault(): Promise<string> {
	await open({ agent: (tab) => (w.state.join?.entries.length ? FAULTS(tab) : "held"), play: (_c, cwd) => ({ code: text(cwd, "base") === "bad" ? 1 : 0, out: "FAIL base\n" }) });
	await w.call({ do: "hold", role: "boss" });
	const a = await w.entry("fix/a", { "a.txt": "bad\n", base: "bad\n" });
	w.hand(a.head);
	await w.call({ do: "go", role: "boss" });
	await w.settle();
	assert.deepEqual([w.state.holds.lane?.why.is, entry(1).blamed], ["base-red", undefined], w.kinds());
	return a.dir;
}
test("the urgent repair of a red base and the owner's repair of a fault on it go together", async () => {
	const dir = await redWithFault();
	await w.entry("fix/base", { base: "good\n" }, { urgent: "repairs main" });
	await w.settle();
	assert.deepEqual([w.state.holds.lane?.why.is, entry(1).blamed !== undefined], ["another-tree", true], w.kinds());
	await repair(dir, { "a.txt": "good\n" });
	await w.settle();
	assert.deepEqual([places(), w.state.holds], [[[1], [2, 3]], {}], w.kinds());
});

test("with nothing left to try the lead hears once which ones tried and why each stays, and a new repair is tried again", async () => {
	await open({ play: (_c, cwd) => ({ code: text(cwd, "base") === "bad" ? 1 : 0, out: `FAIL base ${text(cwd, "n")}\n` }) });
	w.push({ base: "bad\n" });
	await w.entry(...A);
	await w.settle();
	assert.equal(stops().length, 1);
	const since = w.state.holds.lane!.since;
	const { dir } = await w.entry("fix/base", { n: "1\n" }, { urgent: "repairs main", session: "main-2" });
	for (let i = 0; i < 6; i++) await w.later(HOUR);
	assert.deepEqual([states(), stops().length, w.state.holds.lane!.since], ["#1 ready, #2 ready", 2, since]);
	assert.match(stops()[1]!.text, /^The ship list of web stopped\. The base's own tests fail: FAIL base\. Not in yet: #2 \(FAIL base 1\)\n/);
	commit(dir, { base: "good\n" });
	assert.ok((await w.call({ cwd: dir, urgent: "repairs main", session: "main-2" })).ok);
	await w.settle();
	assert.deepEqual([states(), w.state.holds], ["#1 merged v2, #2 merged v1", {}]);
});

test("an urgent one that has nothing to do with the fault: its owner is not told that fault again", async () => {
	await twoFaults();
	const before = w.told.filter((t) => /^#.* has to be repaired/.test(t.text)).length;
	await w.entry("fix/now", { "n.txt": "1\n" }, { urgent: "login is down" });
	for (let i = 0; i < 3; i++) await w.later(HOUR);
	assert.deepEqual([before, w.told.filter((t) => /^#.* has to be repaired/.test(t.text)).length, stops().length], [2, 2, 2]);
});

test("a repair on another branch is told how it gets on", async () => {
	await twoFaults();
	assert.match(stops()[0]!.text, /Repair it on the branch it came from and ship that; a repair on another branch needs urgent\./);
	const { dir } = w.branch("fix/both", { "a.txt": "good\n", "c.txt": "good\n" }), r = await w.call({ cwd: dir });
	assert.match(said(r), /it gets on once main is repaired\. If it is that repair, call ship again with urgent\./);
	const again = await w.call({ cwd: dir, urgent: "repairs main" });
	assert.ok(again.ok && !/gets on once/.test(said(again)));
	await w.settle();
	assert.deepEqual([entry(3).state, w.state.holds, entry(1).blamed], ["merged", {}, undefined]);
});

// ---- rounds that do not count any more
test("a second run that the one at fault used up is not missing to the next: one red by a time limit sends nobody back", async () => {
	let joiner = 0, late = true;
	await open({ agent: ({ kind }) => (kind === "read" ? OK : joiner++ ? { do: "back", entry: "#1", why: "red twice" } : { do: "gate" }) });
	w.play = (_c, cwd) => (text(cwd, "a.txt") === "two" ? { code: 1 } : text(cwd, "b.txt") === "two" && late ? (late = false, { code: 1 }) : { code: 0 });
	await together(A, B);
	await w.settle();
	assert.deepEqual([states(), w.state.versions[0]!.greenAfterRerun], ["#1 back:red, #2 merged v1", true]);
});

test("a base that is red by itself once is tried once more before the lane stops", async () => {
	let n = 0;
	await open({ ship: { gate: "test", merge: ODD }, play: (c) => (c === ODD ? "real" : { code: ++n === 2 ? 1 : 0 }) });
	await together(["fix/a", { odd: "1\n" }], C);
	await w.settle();
	assert.deepEqual([w.state.holds, w.state.versions.map((v) => v.unchecked), n], [{}, [true, undefined], 3]);
});

test("a green round whose base moved is no longer on its way: one on it can be withdrawn, and an urgent one takes the lane", async () => {
	await open({ play: () => "held", agent: (tab) => (tab.kind === "read" ? OK : "held") });
	await together(A, B);
	await w.settle();
	w.push({ "a.txt": "theirs\n" });
	w.play = GREEN;
	w.release("test", { code: 0 });
	await w.settle();
	assert.deepEqual(w.ship.views()[0]!.lane.join!.steps.map((s) => `${s.is} ${s.state}`), ["join doing", "repair doing", "gate todo", "read todo", "push todo"]);
	await w.entry("fix/now", { "n.txt": "1\n" }, { urgent: "login is down" });
	await w.settle();
	assert.deepEqual([places(), entry(1).state, entry(2).state], [[[3]], "ready", "ready"], w.kinds());
	assert.match(said(await w.call({ do: "withdraw", entry: "#1" })), /#1 is withdrawn/);
});

for (const name of ['a"b.txt', "a\\b.txt", "tab\tx.txt", "ä ö .txt "]) test(`a conflict in a file called ${JSON.stringify(name)} is resolved`, async () => {
	await open({ files: { [name]: "one\n" }, agent: (tab) => (tab.kind === "read" ? OK : (merge(tab, { [name]: "both\n" }), { do: "gate" })) });
	await together(["fix/a", { [name]: "two\n" }], ["fix/a2", { [name]: "three\n" }]);
	await w.settle();
	assert.deepEqual([w.refused, states()], [[], "#1 merged v1, #2 merged v1"]);
});

// ---- killed servers
/** A join that meets everything: a conflict, a red gate, a finding, a need on the one that gets off. */
const ALL = ["run:joiner", "end:joiner", "round", "run:read", "verdict", "end:read", "back:red", "back:read", "lacks", "merged", "told"];
const kindOf = (e: ShipEvent) => (e.ev === "run" ? `run:${e.kind}` : e.ev === "end" ? `end:${w.state.runs[e.run]?.kind}` : e.ev === "back" ? `back:${e.why.is}` : e.ev);
for (const at of ALL) test(`killed after an event of the bus, the next server comes to the same: ${at}`, async () => {
	await open({ agent: (tab) => {
		if (tab.kind === "read") return /#4 /.test(tab.brief) ? P1(4, "d.txt is wrong") : OK;
		if (/a conflict/.test(tab.step)) return (merge(tab, BOTH), { do: "gate" });
		return { do: "back", entry: "#3", why: "b is at fault" };
	} });
	w.play = redWhere("b.txt", "two\n");
	await together(A, A2, B, ["fix/d", { "d.txt": "1\n" }], [C[0], C[1], { needs: ["#4"] }]);
	let killed = 0;
	w.killAt = (e) => kindOf(e) === at && ++killed > 0;
	for (let i = 0; i < 6; i++) { await w.settle(); if (w.dead) w.restart(); w.now += MIN; }
	assert.deepEqual([killed, states()], [1, "#1 merged v1, #2 merged v1, #3 back:red, #4 back:read, #5 ready"], w.kinds());
	assert.deepEqual([show("a.txt"), show("b.txt"), w.state.versions.length, w.state.holds], ["two and three", "one", 1, {}]);
	assert.equal(w.told.filter((t) => /came back/.test(t.text) && !/waits for/.test(t.text)).length, 2);
	assert.equal(w.told.filter((t) => /waits for #4/.test(t.text)).length, 1);
});
for (const at of ["blame", "hold", "left"]) test(`killed after a fault on the base was named, the next server comes to the same: ${at}`, async () => {
	await odd(() => P1(1, "b.txt is odd"));
	await together(["fix/a", { odd: "1\n" }]);
	let killed = 0;
	w.killAt = (e) => e.ev === at && ++killed > 0;
	for (let i = 0; i < 5; i++) { await w.settle(); if (w.dead) w.restart(); w.now += MIN; }
	assert.deepEqual([killed, w.state.holds.lane?.why.is, w.state.join, w.events.filter((e) => e.ev === "blame").length, w.told.filter((t) => /^#.* has to be repaired/.test(t.text) && t.to === "main-1").length], [1, "another-tree", undefined, 1, 1], w.kinds());
});
for (const at of ["ready", "join", "round", "run:gate", "run:read", "end:gate", "verdict", "end:read", "blame", "hold", "back:read", "left", "told"]) test(`killed while one gets off beside a fault on the base, the next server comes to the same: ${at}`, async () => {
	await redWithFault();
	w.agent = ({ cwd }) => ({ do: "verdict", ok: false, findings: [["a.txt", "#1"], ["n.txt", "#2"]].flatMap(([file, one]) => (text(cwd, file!) === "bad" ? [{ level: "P1", text: `${file} is bad`, entry: one! }] : [])) });
	let killed = 0;
	w.killAt = (e) => kindOf(e) === at && ++killed > 0;
	const { dir } = w.branch("fix/base", { base: "good\n", "n.txt": "bad\n" });
	await w.call({ cwd: dir, urgent: "repairs main", session: "main-2" });
	for (let i = 0; i < 5; i++) { await w.settle(); if (w.dead) w.restart(); w.now += MIN; }
	assert.deepEqual([killed, states(), w.state.holds.lane?.why.is, w.state.join], [1, "#1 merged v1:read, #2 back:read", "another-tree", undefined], w.kinds());
	assert.deepEqual(w.told.filter((t) => /^#/.test(t.text)).map((t) => [t.to, /has to be repaired|came back/.exec(t.text)![0]]).sort(), [["main-1", "has to be repaired"], ["main-2", "came back"]]);
});
