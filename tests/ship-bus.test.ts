import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import type { ShipEvent } from "../src/ship/events.ts";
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
	assert.deepEqual([w.state.holds.lane?.why, states()], [{ is: "conflict", text: "both renamed the same thing" }, "#1 ready, #2 ready"]);
	assert.match(w.told.at(-1)!.text, /both renamed the same thing/);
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
	assert.match(w.told.find((t) => t.to === "main-1" && /has to be repaired/.test(t.text))!.text, /^#1 fix\/a .* is merged into main and has to be repaired: .*\n.*\n\| P1 b\.txt is not what was reviewed\nRepair it on fix\/a, then call ship/);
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
	assert.deepEqual([killed, w.state.holds.lane?.why.is, w.state.join, w.events.filter((e) => e.ev === "blame").length, w.told.filter((t) => /has to be repaired/.test(t.text) && t.to === "main-1").length], [1, "another-tree", undefined, 1, 1], w.kinds());
});
