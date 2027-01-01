import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import type { ShipEvent } from "../src/ship/events.ts";
import { releaseRecorded } from "../src/pool/releases.ts";
import { commit, git, HOUR, MIN, type Play, ShipWorld, type WorldOptions } from "./ship-world.ts";

// Deploys (docs/specs/2027-01-01-ship-registry.md, "Deploys"). A target is a file of the fixture: `deploy` writes the commit it is given there, `read` prints what stands there. No real target exists.

let w: ShipWorld;
afterEach(() => w?.close());
const DEPLOY = 'echo "$SHIP_COMMIT" > "$HOME/$SHIP_TARGET"', READ = 'cat "$HOME/$SHIP_TARGET"', T = { deploy: `: $SHIP_TARGET; ${DEPLOY}`, read: `: $SHIP_TARGET; ${READ}` }, deployOf = (key: string) => `: ${key}; ${DEPLOY.replaceAll("$SHIP_TARGET", key)}`, readOf = (key: string) => `: ${key}; ${READ.replaceAll("$SHIP_TARGET", key)}`;
/** A Herdr in which a tab never opens and never fails. */
const slowTabs = (): NonNullable<WorldOptions["tabs"]> => ({ run: () => new Promise(() => {}), sleep: async () => {} });
const SEC = 1000;
type Targets = Record<string, object>;
/** `yes`: the boss typed /boss ship on. Without it an agent's two calls switched it on, and he was asked nothing yet. */
async function open(targets: Targets, o: WorldOptions & { yes?: boolean } = {}): Promise<void> {
	w = new ShipWorld({ ship: { gate: ["true"], targets }, tabs: slowTabs(), ...o });
	if (o.yes !== false) return w.on();
	const { dir } = w.branch("fix/zero", { "zero.txt": "0\n" });
	await w.review(dir);
	await w.call({ cwd: dir });
	await w.call({ cwd: dir });
	await w.settle();
}
let n = 0;
const ship = async (over: Record<string, unknown> = {}, files?: Record<string, string>): Promise<string> => { const r = await w.entry(`fix/${++n}`, files ?? { [`f${n}.txt`]: "x\n" }, over); assert.ok(r.reply.ok, JSON.stringify(r.reply)); await w.settle(); return w.state.versions.at(-1)!.version; };
const at = (key = "test"): string | undefined => { try { return readFileSync(join(w.dir, key), "utf8").trim(); } catch { return undefined; } };
const put = (key: string, text: string) => writeFileSync(join(w.dir, key), `${text}\n`);
const commitOf = (v: string) => w.state.versions.find((x) => x.version === v)!.commit;
const view = (key = "test") => w.ship.views()[0]!.targets.find((t) => t.target === key)!;
const entry = (place: number) => w.ship.views()[0]!.entries.find((e) => e.place === place)!;
/** What ran on a target, with the version it was given: reads left out. */
const deploys = (key = "test") => w.ran.filter((r) => r.env.SHIP_TARGET === key && r.command === deployOf(key)).map((r) => r.env.SHIP_VERSION);
const of = <K extends ShipEvent["ev"]>(ev: K) => w.events.filter((e): e is Extract<ShipEvent, { ev: K }> => e.ev === ev);
const runs = (kind: string) => of("run").filter((e) => e.kind === kind);
const given = () => w.ran.at(-1)!.env.SHIP_VERSION!;
const failing = (versions: string[], how: Play = { code: 1, out: "error: disk is full\n" }, key = "test") => { w.play = (command) => (command === deployOf(key) && versions.includes(given()) ? how : "real"); };
const go = (on = "test", role = "lead") => w.call({ do: "go", on, role });
const press = (p: object) => w.ship.press({ repo: w.ship.views()[0]!.id, press: `press-${++n}-aaaaaaaa`, ...p } as never, "gui");

test("a merged version goes to its target, is read back there, and is live", async () => {
	await open({ test: T });
	const v = await ship();
	assert.deepEqual([v, at(), deploys()], ["v1", commitOf("v1"), ["v1"]]);
	assert.deepEqual([view().now?.version, view().next, entry(1).state, w.ship.views()[0]!.versions[0]!.live.map((x) => x.target)], ["v1", undefined, "live", ["test"]]);
	const env = w.ran.find((r) => r.command === deployOf("test"))!;
	assert.deepEqual([env.head, env.env.SHIP_COMMIT, env.env.SHIP_PREVIOUS, env.cwd.endsWith("deploy-test")], [commitOf("v1"), commitOf("v1"), "", true]);
	assert.equal(runs("readback").length, 2, "read before and after");
	await ship();
	assert.equal(w.ran.findLast((r) => r.command === deployOf("test"))!.env.SHIP_PREVIOUS, commitOf("v1"));
});

test("the newest wins while one is on its way, and the skipped one is live by ancestry", async () => {
	await open({ test: T });
	w.play = (c) => (c === deployOf("test") && given() === "v1" ? "held" : "real");
	await ship(); await ship(); await ship();
	assert.deepEqual([deploys(), entry(1).state, entry(2).state], [["v1"], "shipping", "merged"]);
	w.release(deployOf("test"));
	await w.settle();
	assert.deepEqual([deploys(), at(), entry(2).state, entry(2).inside, entry(3).inside], [["v1", "v3"], commitOf("v3"), "live", "v3", undefined]);
});

test("nothing runs on a new target before his yes, and the yes is to the command he saw", async () => {
	await open({ test: T }, { yes: false });
	assert.equal(w.state.versions.length, 1);
	assert.deepEqual([w.ran.filter((r) => r.env.SHIP_TARGET).length, view().yes?.why.is, view().yes?.command, entry(1).state], [0, "first", deployOf("test"), "merged"]);
	const seen = view().yes!.id;
	w.push({ ".straw-boss/ship.json": JSON.stringify({ gate: ["true"], targets: { test: { ...T, deploy: "rm everything" } } }) });
	await ship();
	assert.equal(((await press({ act: "allow", id: seen })) as { error?: string }).error, "changed", "he saw another command");
	assert.equal(w.ran.filter((r) => r.env.SHIP_TARGET).length, 0);
	w.push({ ".straw-boss/ship.json": JSON.stringify({ gate: ["true"], targets: { test: T } }) });
	await ship();
	assert.equal(view().yes!.id, seen, "the same question again");
	assert.match(((await press({ act: "allow", id: seen })) as { text: string }).text, /^Yes/);
	await w.settle();
	assert.deepEqual([at(), view().yes, deploys().length], [commitOf("v3"), undefined, 1]);
});

test("a changed, a renamed and a freed target each wait for a yes", async () => {
	await open({ test: T, shop: { ...T, ask: true } });
	await ship();
	assert.deepEqual([deploys().length, deploys("shop").length, view("shop").kind, view("shop").yes], [1, 0, "ask", undefined]);
	const set = async (targets: Targets) => { w.push({ ".straw-boss/ship.json": JSON.stringify({ gate: ["true"], targets }) }); await ship(); };
	await set({ test: { ...T, deploy: `${T.deploy} ` }, shop: T });
	const ids = [view().yes!, view("shop").yes!];
	assert.deepEqual([ids.map((y) => y.why.is), ids[0]!.before, ids[0]!.id === ids[1]!.id, deploys().length, deploys("shop").length], [["changed", "asked-before"], deployOf("test"), false, 1, 0]);
	const said = await w.call({ do: "on", role: "boss" });
	await w.settle();
	assert.match((said as { text: string }).text, /shop: .*until now/);
	assert.deepEqual([view().yes, view("shop").yes?.why.is, deploys("shop").length], [undefined, "asked-before", 0], "his typed line is no yes for one that asked before");
	await set({ stage: T });
	assert.deepEqual([view("stage").yes?.why.is, existsSync(join(w.dir, "stage"))], ["first", false]);
	assert.ok(!(await w.call({ do: "go", role: "boss", on: "stage" })).ok, "go is no yes");
});

test("`after`: only what is live there, and a closed staging holds up its own target alone", async () => {
	await open({ test: T, "a b": T, "a2": { ...T, after: "a" }, "b2": { ...T, after: "b" } });
	w.play = (c) => (c === deployOf("a") ? { code: 75, out: "closed until 18:00\n" } : "real");
	await ship();
	assert.deepEqual([at("b2"), at("a2"), view("a").notNow?.line, view("a2").waits, view("a2").next], [commitOf("v1"), undefined, "closed until 18:00", true, "v1"]);
	assert.equal(w.ran.filter((r) => r.env.SHIP_TARGET === "a2" && r.command === deployOf("a2")).length, 0);
	w.play = () => "real";
	await w.later(16 * MIN);
	assert.deepEqual([at("a"), at("a2"), view("a").notNow], [commitOf("v1"), commitOf("v1"), undefined]);
});

test("a command that says not now is no failure: asked every 15 minutes, told after a day, and the stop goes with it", async () => {
	await open({ test: T });
	w.play = (c) => (c === deployOf("test") ? { code: 75, out: "locked\n" } : "real");
	await ship();
	await w.later(10 * MIN);
	assert.equal(runs("deploy").length, 1);
	await w.later(6 * MIN);
	assert.equal(runs("deploy").length, 2);
	for (let i = 0; i < 25; i++) await w.later(HOUR);
	assert.deepEqual([view().hold?.why.is, of("failed").length, w.told.filter((t) => /test are held/.test(t.text)).length], ["not-now", 0, 1]);
	w.play = () => "real";
	await w.later(16 * MIN);
	assert.deepEqual([view().hold, at()], [undefined, commitOf("v1")]);
});

test("a failed deploy goes back to what ran, and only a version merged afterwards is tried", async () => {
	await open({ test: T });
	await ship();
	failing(["v2"]);
	await ship();
	assert.deepEqual([at(), deploys()], [commitOf("v1"), ["v1", "v2", "v1"]]);
	const f = of("failed")[0]!;
	assert.deepEqual([f.version, f.why, f.undone, view().now?.version], ["v2", { is: "deploy", raw: "error: disk is full" }, "v1", "v1"]);
	assert.deepEqual([runs("deployer").length, entry(2).state], [1, "merged"]);
	await w.later(HOUR);
	assert.equal(deploys().length, 3, "not again by itself");
});

test("with no deployer to be had the target is held, and told once; go tries the newest again, also the one that failed", async () => {
	await open({ test: T }, { tabs: { run: async () => { throw new Error("no Herdr here"); }, sleep: async () => {} } });
	await ship();
	failing(["v2"]);
	await ship();
	for (let i = 0; i < 40 && !view().hold; i++) { await new Promise((r) => setTimeout(r, 5)); await w.later(MIN); }
	assert.equal(view().hold?.why.is, "no-agent");
	await w.settle();
	assert.equal(w.told.filter((t) => t.to === "lead-1" && /held/.test(t.text) && t.text.includes('"on":"test"')).length, 1);
	w.play = () => "real";
	assert.ok(!(await w.call({ do: "go", on: "test" })).ok, "no main's to start");
	assert.match((await go() as { text: string }).text, /tried again/);
	await w.settle();
	assert.deepEqual([at(), view().hold], [commitOf("v2"), undefined]);
});

test("a deploy that ends well and never answers with the version is undone after ten minutes of reading", async () => {
	await open({ test: T });
	await ship();
	w.play = (c) => (c === deployOf("test") && given() === "v2" ? { code: 0 } : "real");
	await ship();
	assert.equal(of("failed").length, 0);
	for (let i = 0; i < 29; i++) await w.later(20 * SEC);
	assert.equal(of("failed").length, 0);
	for (let i = 0; i < 3; i++) await w.later(20 * SEC);
	assert.deepEqual([of("failed")[0]?.why.is, of("failed")[0]?.undone, at()], ["readback", "v1", commitOf("v1")]);
});

test("a read that fails, prints a date, a tag's name or half an unknown id proves nothing", async () => {
	await open({ test: T });
	await ship();
	git(w.root, "tag", "20270104", commitOf("v1"));
	for (const out of [undefined, "2027-01-04 up since 20270104\n", "1.4.0\n", "healthy, built from abcdef1\n", ""]) {
		w.play = (c) => (c === readOf("test") ? { code: out === undefined ? 1 : 0, out: out ?? "" } : "real");
		await w.later(16 * MIN);
		assert.equal(of("end").at(-1)!.result, "red", String(out));
	}
	assert.equal(of("running").length, 1);
	await ship();
	for (let i = 0; i < 65; i++) await w.later(20 * SEC);
	assert.deepEqual([w.state.entries[w.state.versions[1]!.entries[0]!]!.over, of("running").length], [undefined, 1], "never live");
	assert.equal(view().hold?.why.is, "undo", "nor is the way back proven");
});

test("an undo that never took hold stops the target, and a broken version that still answers is not live", async () => {
	await open({ test: T });
	await ship();
	w.play = (c) => (c !== deployOf("test") ? "real" : given() === "v2" ? (put("test", w.ran.at(-1)!.env.SHIP_COMMIT!), { code: 1, out: "error: half done\n" }) : { code: 0 });
	await ship();
	for (let i = 0; i < 35; i++) await w.later(20 * SEC);
	assert.deepEqual([view().hold?.why.is, of("failed").map((f) => f.undone), deploys()], ["undo", [undefined], ["v1", "v2", "v1"]]);
	await ship();
	assert.equal(deploys().length, 3, "held");
});

test("two versions in a row that fail hold the target", async () => {
	await open({ test: T });
	await ship();
	failing(["v2", "v3"]);
	await ship();
	await endDeployer("blame");
	assert.equal(view().hold, undefined);
	await ship();
	assert.deepEqual([of("failed").map((f) => f.version), view().hold?.why.is, at()], [["v2", "v3"], "twice", commitOf("v1")]);
});

/** The deployer's one call, as its tab makes it. */
async function endDeployer(verb: string, over: object = {}): Promise<void> {
	for (let i = 0; i < 20 && !runs("deployer").some((r) => !w.state.runs[r.run]?.end); i++) await w.ship.look();
	const run = runs("deployer").find((r) => !w.state.runs[r.run]?.end)!, v = w.state.versions.find((x) => x.commit === run.head)!;
	const r = await w.call({ role: "tab", session: `ship-deployer-${run.run}`, do: verb, ...(verb === "blame" ? { entry: `#${v.places[0]!.place}` } : {}), ...(verb === "again" ? {} : { why: "the new page needs a setting that is missing" }), ...over });
	assert.ok(r.ok, JSON.stringify(r));
	await w.settle();
}

test("the deployer's word: again once, blame tells the owner, hold holds with its reason", async () => {
	await open({ test: T });
	await ship();
	failing(["v2", "v3", "v4"]);
	await ship();
	await endDeployer("again");
	assert.deepEqual(deploys(), ["v1", "v2", "v1", "v2", "v1"]);
	await endDeployer("again");
	assert.deepEqual([view().hold?.why.is, deploys().length], ["deploy", 5], "the second time it is held");
	await go();
	await w.settle();
	await endDeployer("blame");
	const e = entry(2);
	assert.deepEqual([e.state, e.why?.text], ["merged", "the new page needs a setting that is missing"]);
	assert.ok(w.told.some((t) => t.to === "main-1" && /at fault/.test(t.text)));
	w.play = () => "real";
	await ship();
	assert.deepEqual([entry(2).state, entry(2).why, at()], ["live", undefined, commitOf("v3")], "its repair carries it");
	failing(["v4"]);
	await ship();
	await endDeployer("hold");
	assert.deepEqual([view().hold?.why.is, view().hold?.why.text], ["deploy", "the new page needs a setting that is missing"]);
});

test("an alone version goes by itself, is not undone, and its repair ships in one step with it", async () => {
	await open({ test: T });
	await ship();
	w.play = (c) => (c === deployOf("test") && given() === "v2" ? "held" : "real");
	await ship();
	await ship({ alone: true, undo: "restore the column from the copy" });
	await ship();
	w.release(deployOf("test"));
	await w.settle();
	assert.deepEqual(deploys(), ["v1", "v2", "v3", "v4"], "up to it, it, then the rest");
	failing(["v5"]);
	await ship({ alone: true, undo: "restore it" });
	assert.deepEqual([view().hold?.why.is, deploys().at(-1), of("failed")[0]!.undone], ["alone", "v5", undefined]);
	w.play = () => "real";
	await ship();
	assert.equal(deploys().length, 5);
	await go();
	await w.settle();
	assert.deepEqual([deploys().at(-1), at()], ["v6", commitOf("v6")]);
});

test("a stable cut stands for its version, and the way back finds the same one", async () => {
	const cut = `v=$(git -C "$SHIP_ROOT" rev-parse "cut/$SHIP_VERSION" 2>/dev/null) || { v=$(git commit-tree "$SHIP_COMMIT^{tree}" -p "$SHIP_COMMIT" -m "cut $SHIP_VERSION"); git tag "cut/$SHIP_VERSION" "$v"; v=$(git rev-parse "cut/$SHIP_VERSION"); }; echo "$v" > "$HOME/test"`;
	await open({ test: { deploy: cut, read: READ } });
	await ship();
	const first = at();
	assert.notEqual(first, commitOf("v1"));
	assert.deepEqual([view().now?.version, view().now?.commit, entry(1).state], ["v1", first, "live"]);
	w.play = (c) => (c === cut && given() === "v2" ? { code: 1 } : "real");
	await ship();
	assert.deepEqual([at(), of("failed")[0]!.undone], [first, "v1"]);
});

test("a hotfix that was not merged back holds, go is refused, and after the merge back it goes on", async () => {
	await open({ test: T });
	await ship();
	git(w.root, "checkout", "-q", "-b", "hotfix", commitOf("v1"));
	const fix = commit(w.root, { "hot.txt": "fix\n" }, "hotfix");
	git(w.root, "checkout", "-q", "main");
	put("test", fix);
	await w.later(2 * MIN); // what was read within the last minute still counts
	await ship();
	assert.deepEqual([at(), view().hold?.why.is, view().now?.foreign, entry(1).state], [fix, "by-hand", true, "live"]);
	const no = await go();
	assert.ok(!no.ok && no.error.includes(fix.slice(0, 7)) && /ship that/.test(no.error), JSON.stringify(no));
	const { dir } = w.branch("fix/back", { "back.txt": "1\n" });
	git(dir, "merge", "-q", "-m", "back", fix);
	await w.review(dir);
	await w.call({ cwd: dir });
	await w.settle();
	assert.equal(at(), fix);
	assert.ok((await go()).ok);
	await w.settle();
	assert.equal(at(), commitOf("v3"));
});

test("a commit git does not know is not overwritten either", async () => {
	await open({ test: T });
	put("test", "c".repeat(40));
	await ship();
	assert.deepEqual([at(), view().hold?.why.is, deploys()], ["c".repeat(40), "by-hand", []]);
});

test("one moved back by hand holds; go puts the newest there again", async () => {
	await open({ test: T });
	await ship(); await ship();
	put("test", commitOf("v1"));
	await w.later(16 * MIN);
	assert.deepEqual([view().hold?.why.is, view().now?.version, at()], ["by-hand", "v1", commitOf("v1")]);
	await w.later(HOUR);
	assert.equal(at(), commitOf("v1"));
	await go();
	await w.settle();
	assert.equal(at(), commitOf("v2"));
});

test("a newer one put there by somebody else is left, and live", async () => {
	await open({ test: T });
	w.play = (c) => (c === deployOf("test") ? { code: 75 } : "real");
	await ship(); await ship();
	put("test", commitOf("v2"));
	w.play = () => "real";
	await w.later(16 * MIN);
	assert.deepEqual([view().now?.version, entry(1).state, entry(2).state, runs("deploy").length], ["v2", "live", "live", 1]);
});

test("where something else deploys sb only reads: live once it is there, held after an hour, and the stop goes by itself", async () => {
	await open({ test: { read: T.read } });
	put("test", git(w.root, "rev-parse", "main"));
	await ship();
	assert.deepEqual([view().yes, view().hold, entry(1).state], [undefined, undefined, "merged"]);
	for (let i = 0; i < 65; i++) await w.later(MIN);
	assert.deepEqual([view().hold?.why.is, runs("deploy").length], ["readback", 0]);
	put("test", commitOf("v1"));
	await w.later(16 * MIN);
	assert.deepEqual([view().hold, entry(1).state], [undefined, "live"]);
});

test("after an alone version the lane merges nothing until CI's target runs it", async () => {
	await open({ test: { read: T.read } });
	await ship({ alone: true, undo: "x" });
	const v = await ship();
	assert.deepEqual([v, w.state.versions.length, entry(2).state], ["v1", 1, "ready"]);
	put("test", commitOf("v1"));
	await w.later(2 * MIN);
	assert.equal(w.state.versions.length, 2);
});

test("without `read` the exit counts, and the target says so", async () => {
	await open({ test: { deploy: T.deploy } });
	await ship();
	assert.deepEqual([view().unread, view().now?.version, entry(1).state], [true, "v1", "live"]);
	w.play = (c) => (c === deployOf("test") ? "lost" : "real");
	await ship();
	assert.deepEqual([view().hold?.why.is, deploys().length], ["lost", 2], "with nothing to read, one that broke off is not run again");
});

test("his pause lets a deploy end and starts no new one; only he lifts it, and one with a time lifts itself", async () => {
	await open({ test: T });
	w.play = (c) => (c === deployOf("test") ? "held" : "real");
	await ship();
	assert.match(((await press({ act: "hold", on: "test", until: w.now + HOUR })) as { text: string }).text, /paused/);
	w.release(deployOf("test"));
	await w.settle();
	assert.equal(at(), commitOf("v1"));
	w.play = () => "real";
	await ship();
	assert.deepEqual([at(), view().hold?.his, (await go()).ok], [commitOf("v1"), true, false]);
	await w.later(61 * MIN);
	assert.deepEqual([at(), view().hold], [commitOf("v2"), undefined]);
	await press({ act: "hold", on: "test" });
	assert.equal(((await press({ act: "go", on: "test", since: view().hold!.since })) as { text?: string }).text !== undefined, true);
	assert.ok(!(await w.call({ do: "hold", role: "boss", on: "nowhere" })).ok);
});

for (const [name, bad] of [["deploy", false], ["undo", true]] as const) test(`a server killed after any event of a${bad ? "n" : ""} ${name} goes on rightly, and never runs two at once`, async () => {
	for (let k = 0; k < 14; k++) {
		await open({ test: T });
		await ship();
		if (bad) failing(["v2"]);
		const from = w.events.at(-1)!.n;
		let left = k, hit = false;
		w.killAt = (e) => { if (e.n <= from || !["run", "end", "running", "failed"].includes(e.ev) || (e.ev === "run" && ["gate", "guard"].includes(e.kind)) || (e.ev === "end" && w.state.runs[e.run]?.kind === "gate") || left-- > 0) return false; hit = true; return true; };
		await w.entry(`fix/${++n}`, { [`f${n}.txt`]: "x\n" });
		await w.settle();
		if (!hit) { w.close(); break; }
		w.restart();
		await w.settle();
		for (let i = 0; i < 3; i++) await w.later(30 * SEC);
		const where = `${name}, killed at ${k}: ${w.kinds()}`;
		assert.equal(at(), commitOf(bad ? "v1" : "v2"), where);
		if (bad) assert.deepEqual(of("failed").map((f) => [f.version, f.undone]), [["v2", "v1"]], where);
		alternate(where);
		w.close();
	}
});
/** One command at a time, and a read before each that is not the undo of the one before. */
function alternate(where: string): void {
	let open: string | undefined, read = false;
	for (const e of w.events) {
		if (e.ev === "run" && ["deploy", "undo", "readback"].includes(e.kind)) {
			assert.equal(open, undefined, `two at once, ${where}`);
			open = e.run;
			if (e.kind === "deploy") assert.ok(read, `a deploy without a read before it, ${where}`);
			if (e.kind !== "readback") read = false;
		}
		if (e.ev === "end" && e.run === open) { open = undefined; if (w.state.runs[e.run]?.kind === "readback" || runs("readback").some((r) => r.run === e.run)) read ||= e.result === "ok" || e.result === "red"; }
	}
}

test("a deploy whose end nobody knows: one that runs is watched, one that is gone is read first and run again once", async () => {
	await open({ test: T });
	w.play = (c) => (c === deployOf("test") ? "held" : "real");
	await ship();
	w.restart();
	await w.later(30 * MIN);
	assert.equal(deploys().length, 1, "it still runs");
	w.play = (c) => (c === deployOf("test") ? "lost" : "real");
	w.release(deployOf("test"), "lost");
	await w.settle();
	alternate(w.kinds());
	assert.deepEqual([deploys().length, view().hold?.why.is], [2, "lost"]);
	put("test", commitOf("v1"));
	await w.later(16 * MIN);
	assert.equal(entry(1).state, "live", "one of them had come through after all");
});

test("a version with a tag goes by it, and who waits for that release hears of it", async () => {
	await open({ test: T });
	w.play = (c) => (c === deployOf("test") && !git(w.root, "tag") ? (git(w.root, "tag", "v1.4.0", w.ran.at(-1)!.head), "real") : "real");
	await ship();
	assert.equal(w.ship.views()[0]!.versions[0]!.name, "v1.4.0");
	assert.equal(await releaseRecorded(w.stateDir, "release:web/test@1.4.0"), true);
	await ship();
	assert.equal(w.ship.views()[0]!.versions[0]!.name, "v2");
});

test("an entry with tickets is told when it is live, and one line says where", async () => {
	await open({ test: T });
	w.play = (c) => (c === deployOf("test") ? "held" : "real");
	const { dir } = w.branch("fix/APP-12", { "t.txt": "1\n" });
	await w.review(dir);
	await w.call({ cwd: dir });
	await w.settle();
	assert.equal(w.told.length, 0);
	w.release(deployOf("test"));
	await w.settle();
	assert.equal(w.told.length, 1);
	assert.match(w.told[0]!.text, /is live on test of web as v1, .*APP-12/);
});

test("after `off` what is merged still goes to its target, and he can pause that", async () => {
	await open({ test: T });
	w.play = (c) => (c === deployOf("test") ? { code: 75 } : "real");
	await ship();
	await w.call({ do: "off", role: "boss" });
	assert.match(((await w.call({ do: "hold", role: "boss", on: "test" })) as { text: string }).text, /test is paused/);
	w.play = () => "real";
	await w.later(16 * MIN);
	assert.deepEqual([at(), deploys().length], [undefined, 1]);
	await w.call({ do: "go", role: "boss", on: "test" });
	await w.settle();
	assert.equal(at(), commitOf("v1"));
});

test("with the real runner: one version gets there, and one that fails is undone", async () => {
	await open({ test: T }, { real: true });
	const until = async (is: () => boolean) => { for (let i = 0; i < 200 && !is(); i++) { await w.ship.look(); await new Promise((r) => setTimeout(r, 100)); } assert.ok(is(), w.kinds()); };
	await w.entry("fix/real", { "real.txt": "x\n" });
	await until(() => entry(1)?.state === "live");
	assert.equal(at(), commitOf("v1"));
	w.push({ ".straw-boss/ship.json": JSON.stringify({ gate: ["true"], targets: { test: { ...T, deploy: `${T.deploy}; test ! -f broken` } } }) });
	await w.entry("fix/broken", { broken: "x\n" });
	await until(() => w.state.versions.length === 2 && view().yes !== undefined);
	assert.equal(at(), commitOf("v1"), "the changed command waits for him");
	await press({ act: "allow", id: view().yes!.id });
	await until(() => of("failed").length > 0);
	assert.deepEqual([of("failed")[0]!.version, of("failed")[0]!.undone, at()], ["v2", "v1", commitOf("v1")]);
});
