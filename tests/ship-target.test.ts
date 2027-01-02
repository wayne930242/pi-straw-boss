import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, test } from "node:test";
import type { ShipEvent } from "../src/ship/events.ts";
import { releaseRecorded } from "../src/pool/releases.ts";
import { parseSettings } from "../src/ship/settings.ts";
import { BEGUN, cutsIn, runShipLook } from "../src/ship/seen.ts";
import { runDir } from "../src/ship/store.ts";
import { CLI, commit, git, HOUR, MIN, type Play, ShipWorld, type WorldOptions } from "./ship-world.ts";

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
const ship = async (over: Record<string, unknown> = {}, files?: Record<string, string>): Promise<string> => { const r = await w.entry(`fix/${++n}`, files ?? { [`f${n}.txt`]: "x\n" }, over); assert.ok(r.reply.ok, JSON.stringify(r.reply)); await w.settle(); await twice(); return w.state.versions.at(-1)!.version; };
/** One failed read starts no deploy: it is read again 20 seconds later. */
const twice = async () => { if (Object.values(w.state.targets ?? {}).some((p) => p.read?.failed === 1)) await w.later(20 * SEC); };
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
	assert.equal(runs("readback").length, 3, "read twice before, as nothing answers there yet, and once after");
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
	await twice();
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

test("his yes is to the command and its `after`: changed, removed or added, nothing goes there before he says yes again", async () => {
	const set = async (targets: Targets) => { w.push({ ".straw-boss/ship.json": JSON.stringify({ gate: ["true"], targets }) }); await ship(); }, shop = (after?: string) => ({ test: T, stage: T, shop: { ...T, ...(after ? { after } : {}) } });
	await open(shop("test"));
	await ship();
	assert.deepEqual([at("shop"), view("shop").yes], [commitOf("v1"), undefined]);
	const ids: string[] = [];
	for (const [after, was] of [["stage", { after: "test" }], [undefined, { after: "test" }]] as const) {
		await set(shop(after));
		const yes = view("shop").yes!;
		assert.deepEqual([yes?.why.is, yes?.command, yes?.before, yes?.after, yes?.was, at("shop"), at("stage")], ["reordered", deployOf("shop"), undefined, after, was, commitOf("v1"), commitOf(w.state.versions.at(-1)!.version)], `after: ${after}`);
		ids.push(yes.id);
	}
	assert.notEqual(ids[0], ids[1], "another order is another question");
	assert.equal(((await press({ act: "allow", id: ids[0]! })) as { error?: string }).error, "changed", "he saw another order");
	assert.ok((await press({ act: "allow", id: ids[1]! }) as { text?: string }).text);
	await w.settle();
	assert.deepEqual([at("shop"), view("shop").yes], [commitOf("v3"), undefined]);
	await set(shop("test"));
	assert.deepEqual([view("shop").yes?.why.is, view("shop").yes?.was, at("shop")], ["reordered", {}, commitOf("v3")], "one that took everything waits for another now");
	await set(shop());
	assert.deepEqual([view("shop").yes, at("shop")], [undefined, commitOf("v5")], "put back as he allowed it, it needs no new yes");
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

test("an undo reads after the build failed and holds for a hotfix instead of overwriting it", async () => {
	await open({ test: T }); await ship();
	const fix = hotfix("v1");
	w.play = (c) => c === deployOf("test") && given() === "v2" ? (put("test", fix), { code: 1 }) : "real";
	await ship();
	assert.deepEqual([at(), view().hold?.why.is, runs("undo").length], [fix, "by-hand", 0]);
	assert.ok(w.told.some((t) => t.text.includes(fix.slice(0, 7))));
});

test("an undo that says not now is told at once, retries, and reads again before each try", async () => {
	await open({ test: T }); await ship();
	w.play = (c) => c !== deployOf("test") ? "real" : given() === "v2" ? (put("test", w.ran.at(-1)!.head), { code: 1 }) : { code: 75, out: "locked\n" };
	await ship();
	assert.match(w.told[0]?.text ?? "", /v2.*locked|locked.*v2/);
	await w.later(16 * MIN);
	assert.deepEqual([runs("undo").length, w.told.length], [2, 1]);
	const fix = hotfix("v1"); put("test", fix); w.play = () => "real";
	await w.later(16 * MIN);
	assert.deepEqual([at(), runs("undo").length, view().hold?.why.is], [fix, 2, "by-hand"]);
});

test("if a running deploy fails under his pause, he hears why nothing went back", async () => {
	await open({ test: T }); await ship();
	w.play = (c) => c === deployOf("test") ? "held" : "real";
	await ship();
	const reply = await w.call({ do: "hold", on: "test", role: "boss" });
	assert.match((reply as { text: string }).text, /If v2 fails/);
	put("test", commitOf("v2")); w.release(deployOf("test"), { code: 1 }); await w.settle();
	assert.deepEqual([runs("undo").length, view().undoFrom], [0, "v2"]);
	assert.match(w.told[0]?.text ?? "", /v2.*paused/);
	const fix = hotfix("v1"); put("test", fix);
	await go("test", "boss"); await w.settle();
	assert.deepEqual([view().hold?.why.is, runs("undo").length, at()], ["by-hand", 0, fix]);
});

for (const back of [false, true]) test(`a read begun before go cannot start ${back ? "an undo" : "a deploy"}`, async () => {
	await open({ test: T }); await ship();
	let hold = !back;
	w.play = (c) => {
		if (back && c === deployOf("test") && given() === "v2") {
			put("test", w.ran.at(-1)!.head); hold = true; return { code: 1 };
		}
		return c === readOf("test") && hold ? "held" : "real";
	};
	await ship();
	const old = at()!, fix = hotfix("v1");
	await press({ act: "hold", on: "test" }); put("test", fix); await go("test", "boss");
	w.play = () => "real"; w.release(readOf("test"), { code: 0, out: old }); await w.settle();
	assert.deepEqual([at(), view().hold?.why.is, runs("undo").length], [fix, "by-hand", 0]);
});

test("a pause stops an undo, names the failed version in the reply and list, and go reads again", async () => {
	await open({ test: T }); await ship();
	w.play = (c) => c !== deployOf("test") ? "real" : given() === "v2" ? (put("test", w.ran.at(-1)!.head), { code: 1 }) : { code: 75 };
	await ship();
	const hold = await w.call({ do: "hold", on: "test", role: "boss" });
	w.play = () => "real"; await w.later(16 * MIN);
	assert.deepEqual([runs("undo").length, at()], [1, commitOf("v2")]);
	for (const r of [hold, await w.call({ do: "list" })]) assert.match((r as { text: string }).text, /v2 .*failed.*not.*back/i);
	const n = runs("readback").length;
	await go("test", "boss"); await w.settle();
	assert.deepEqual([runs("readback").length - n, of("failed")[0]?.undone, at()], [2, "v1", commitOf("v1")]);
});

test("a failed deploy goes back to what ran, and only a version merged afterwards is tried", async () => {
	await open({ test: T });
	await ship();
	failing(["v2"]);
	await ship();
	assert.deepEqual([at(), deploys()], [commitOf("v1"), ["v1", "v2", "v1"]]);
	const f = of("failed")[0]!;
	assert.deepEqual([f.version, f.why, f.undone, view().now?.version], ["v2", { is: "deploy", raw: "error: disk is full" }, "v1", "v1"]);
	assert.deepEqual([runs("deployer").length, entry(2).state, view().agent?.is], [1, "merged", "deployer"]);
	assert.match(((await w.call({ do: "list" })) as { text: string }).text, /test .*an agent looks into the failure/);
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
	let sent = false;
	w.play = (c) => { sent ||= c === deployOf("test"); return sent && c === readOf("test") ? { code: 0, out: "2027-01-04\n" } : "real"; };
	await ship();
	for (let i = 0; i < 65; i++) await w.later(20 * SEC);
	assert.deepEqual([w.state.entries[w.state.versions[1]!.entries[0]!]!.over, of("running").filter((e) => e.version !== "v1").length], [undefined, 0], "never live");
	assert.deepEqual([view().hold?.why.is, runs("undo").length], ["lacks", 0], "nothing goes over words without go, not even the way back");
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

test("a version whose deploy failed is not live while it still answers, and no way back goes to it", async () => {
	await open({ test: T });
	await ship();
	w.play = (c) => (c !== deployOf("test") ? "real" : given() === "v2" ? (put("test", w.ran.at(-1)!.env.SHIP_COMMIT!), { code: 1, out: "error: smoke test failed\n" }) : { code: 1, out: "error: cannot go back\n" });
	await w.entry("fix/APP-12", { "t.txt": "1\n" });
	await w.settle();
	await endDeployer("blame");
	await w.later(16 * MIN);
	assert.deepEqual([at(), entry(2).state, entry(2).why?.text, view().now?.version, view().now?.failed, entry(1).state], [commitOf("v2"), "merged", "the new page needs a setting that is missing", undefined, "v2", "live"]);
	assert.deepEqual([w.ship.views()[0]!.versions[0]!.live, w.told.filter((t) => /is live/.test(t.text)).length], [[], 0]);
	await ship();
	failing(["v3"]);
	await go();
	await w.settle();
	assert.deepEqual([deploys(), of("failed").at(-1)!.undone, at()], [["v1", "v2", "v1", "v3", "v1"], "v1", commitOf("v1")], "back to the last good one");
});

test("an alone version that failed and still answers is live once a deploy of it passes, not before", async () => {
	await open({ test: T });
	await ship();
	w.play = (c) => (c !== deployOf("test") ? "real" : (put("test", w.ran.at(-1)!.env.SHIP_COMMIT!), { code: 1, out: "error: stopped half way\n" }));
	await ship({ alone: true, undo: "restore it" });
	await endDeployer("hold");
	await w.later(16 * MIN);
	assert.deepEqual([at(), entry(2).state], [commitOf("v2"), "merged"]);
	w.play = () => "real";
	await go();
	await w.settle();
	assert.deepEqual([deploys(), entry(2).state, view().now?.version], [["v1", "v2", "v2"], "live", "v2"]);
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

/** A `deploy` that makes the release commit of its version once and prints it; then it puts that there. */
const MAKE = 'v=$(git rev-parse -q --verify "cut/$SHIP_VERSION^{commit}") || { v=$(git commit-tree "$SHIP_COMMIT^{tree}" -p "$SHIP_COMMIT" -m "cut $SHIP_VERSION"); git tag "cut/$SHIP_VERSION" "$v"; }; echo "ship-cut: $v"', CUT = `${MAKE}; echo "$v" > "$HOME/$SHIP_TARGET"`, tag = (v: string) => git(w.root, "rev-parse", `cut/${v}`), isCut = (c: string) => c.includes("ship-cut:");
test("a stable cut stands for its version, and the way back finds the same one", async () => {
	await open({ test: { deploy: CUT, read: READ } });
	await ship();
	assert.notEqual(at(), commitOf("v1"));
	assert.deepEqual([at(), view().now?.version, view().now?.commit, entry(1).state], [tag("v1"), "v1", tag("v1"), "live"]);
	w.play = (c) => (isCut(c) && given() === "v2" ? { code: 1 } : "real");
	await ship();
	assert.deepEqual([at(), of("failed")[0]!.undone], [tag("v1"), "v1"]);
});

test("a deploy with a stable cut that broke off and came through stands for its version", async () => {
	await open({ test: { deploy: CUT, read: READ } });
	await ship();
	w.play = (c) => { if (!isCut(c)) return "real"; const { cwd, env } = w.ran.at(-1)!; return { code: null, out: execFileSync("sh", ["-c", c], { cwd, encoding: "utf8", env: { ...process.env, ...env, GIT_AUTHOR_NAME: "Ann", GIT_AUTHOR_EMAIL: "ann@acme.example", GIT_COMMITTER_NAME: "Ann", GIT_COMMITTER_EMAIL: "ann@acme.example" } }) }; };
	await ship();
	assert.deepEqual([of("end").filter((e) => e.cuts).at(-1)!.result, view().now?.version, view().now?.foreign, entry(2).state], ["lost", "v2", undefined, "live"]);
	w.play = () => "real";
	await ship();
	assert.deepEqual([view().hold, view().now?.version], [undefined, "v3"]);
});

test("a release commit whose deploy then says not now stands for its version", async () => {
	await open({ test: { deploy: `${MAKE}; test -e "$HOME/built" || { echo "the build is not there yet"; exit 75; }; echo "$v" > "$HOME/$SHIP_TARGET"`, read: READ } });
	for (const v of ["v1", "v2"]) {
		await ship(); put("built", ""); await w.later(16 * MIN); rmSync(join(w.dir, "built"));
		assert.deepEqual([at(), view().now?.version, view().hold], [tag(v), v, undefined]);
	}
	await ship(); put("test", tag("v3")); await w.later(16 * MIN);
	assert.deepEqual([view().now?.version, view().hold, runs("deploy").filter((r) => r.head === commitOf("v3")).length], ["v3", undefined, 1], "the build put it there itself");
});

test("a cut that only the first target's deploy named counts on the next one, also once the record of that run is gone", async () => {
	await open({ test: { deploy: CUT, read: T.read }, prod: { deploy: 'git rev-parse "cut/$SHIP_VERSION" > "$HOME/$SHIP_TARGET"', read: T.read, after: "test" } });
	await press({ act: "hold", on: "prod" }); await ship();
	await w.later(16 * 24 * HOUR); w.rotate();
	assert.ok(!Object.values(w.state.runs).some((r) => r.kind === "deploy"));
	await go("prod", "boss"); await w.settle(); await twice();
	assert.deepEqual([at("prod"), view("prod").now?.version], [tag("v1"), "v1"]);
	await ship();
	assert.deepEqual([at("prod"), view("prod").now?.version, view("prod").hold], [tag("v2"), "v2", undefined]);
});

/** The cuts of a version that a log with these lines names. */
const named = (v: string, lines: string[], ...fetch: [(() => Promise<void>)?]) => { const dir = runDir(w.home, "log"); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "out.log"), lines.join("\n")); return cutsIn(w.root, w.home, "log", commitOf(v), w.state.versions, ...fetch); };
test("only an id after `ship-cut:` is a cut, and only on top of its version", async () => {
	await open({ test: T }); await ship(); await ship();
	const [cut, other, fix] = [1, 2, 3].map(() => on("v1", (w.now += SEC))) as [string, string, string], far = w.push({ "far.txt": "1\n" });
	assert.deepEqual(await named("v1", [fix, `${fix.slice(0, 7)} login`, `   ${"b".repeat(7)}..${fix.slice(0, 7)}  main -> origin/main`, "ship-cut: ", fix, `ship-cut: HEAD ${fix}`]), [], "what other tools print");
	assert.deepEqual(await named("v1", [`[10:02] web | \u001b[32mship-cut: ${cut.slice(0, 7)}\u001b[0m done; ship-cut:${other}`]), [cut, other]);
	assert.deepEqual(await named("v1", [commitOf("v1"), git(w.root, "rev-parse", `${commitOf("v1")}~1`), on("v2", w.now), commitOf("v2"), "a".repeat(40)].map((x) => `ship-cut: ${x}`)), []);
	assert.deepEqual(await named("v2", [`ship-cut: ${far}`]), [far], "one that git has to fetch first");
});

test("a partial clone does not ask its remote for a cut that git does not know", async () => {
	await open({ test: T }); await ship();
	const asked = join(w.dir, "asked"), pack = join(w.dir, "pack"); writeFileSync(pack, `#!/bin/sh\necho x >> "${asked}"\nexec git-upload-pack "$@"\n`); chmodSync(pack, 0o755);
	for (const [k, v] of [["remote.origin.promisor", "true"], ["remote.origin.partialclonefilter", "blob:none"], ["remote.origin.uploadpack", pack]] as const) git(w.root, "config", k, v);
	const cut = on("v1", w.now);
	assert.deepEqual([await named("v1", ["a".repeat(40), cut].map((x) => `ship-cut: ${x}`), async () => {}), existsSync(asked)], [[cut], false]);
});

test("a hotfix that was not merged back holds again after go, and after the merge back it goes on", async () => {
	await open({ test: T });
	await ship();
	git(w.root, "checkout", "-q", "-b", "hotfix", commitOf("v1"));
	const fix = commit(w.root, { "hot.txt": "fix\n" }, "hotfix");
	git(w.root, "checkout", "-q", "main");
	put("test", fix);
	await w.later(2 * MIN); // what was read within the last minute still counts
	await ship();
	assert.deepEqual([at(), view().hold?.why.is, view().now?.foreign, entry(1).state], [fix, "by-hand", true, "live"]);
	const reads = runs("readback").length;
	assert.ok((await go()).ok);
	await w.settle();
	assert.deepEqual([runs("readback").length, view().hold?.why.is, at()], [reads + 1, "by-hand", fix]);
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

test("go reads anew even after a hotfix and two lost reads", async () => {
	await open({ test: T });
	await ship(); put("test", hotfix("v1")); await ship();
	w.play = (c) => c === readOf("test") ? "lost" : "real";
	await w.later(16 * MIN);
	put("test", commitOf("v2")); w.play = () => "real";
	const reply = await go();
	assert.ok(reply.ok, JSON.stringify(reply));
	await w.settle();
	assert.deepEqual([view().hold, entry(2).state, deploys()], [undefined, "live", ["v1"]]);
});

for (const [what, said] of [["a whole id", "c".repeat(40)], ["a short id", "abcdef1"], ["a version", "1.4.1-hotfix"], ["nothing", ""]] as const) test(`a read that ends well and prints ${what} git does not know holds the target, and go lets that go`, async () => {
	await open({ test: T });
	await ship();
	put("test", said);
	await w.later(16 * MIN);
	assert.deepEqual([view().said, view().now, (await text()).trim()], [`it names no commit${said && `: ${said}`}`, undefined, `test · it names no commit${said && `: ${said}`}`]);
	await ship();
	assert.deepEqual([at(), view().hold?.why.is, deploys()], [said, "lacks", ["v1"]]);
	assert.match(view().hold!.why.raw!, new RegExp(`names no commit${said && `: ${said}`}$`));
	assert.ok(w.told.some((t) => /test are held/.test(t.text) && t.text.includes(said)), "it is quoted");
	put("test", "2.0.0-other");
	await w.later(2 * MIN);
	assert.ok((await go()).ok);
	await w.settle();
	assert.deepEqual([at(), view().hold, deploys()], [commitOf("v2"), undefined, ["v1", "v2"]], "one go even when the words change");
	assert.equal(w.ran.findLast((r) => r.command === deployOf("test"))!.env.SHIP_PREVIOUS, "");
	put("test", said); await ship();
	assert.equal(view().hold?.why.is, "lacks", "the next deploy needs its own go");
});

test("a whole id git does not know counts before a known one that comes after it", async () => {
	await open({ test: T });
	await ship();
	put("test", `running ${"c".repeat(40)} based on ${commitOf("v1")}`);
	await ship();
	assert.deepEqual([view().hold?.why.is, deploys()], ["lacks", ["v1"]]);
	assert.match(view().hold!.why.raw!, /cccccccc/);
});

/** A commit on top of a version, of that moment. */
const on = (v: string, ms: number): string => execFileSync("git", ["commit-tree", `${commitOf(v)}^{tree}`, "-p", commitOf(v), "-m", "later"], { cwd: w.root, encoding: "utf8", env: { ...process.env, GIT_COMMITTER_DATE: new Date(ms).toISOString() } }).trim();
/** A commit on top of a version that nobody merged back. */
function hotfix(on: string): string {
	git(w.root, "checkout", "-q", "--detach", commitOf(on));
	const fix = commit(w.root, { "hot.txt": "fix\n" }, "hotfix");
	git(w.root, "checkout", "-q", "main");
	return fix;
}

const text = async (): Promise<string> => ((await w.call({ do: "list" })) as { text: string }).text.split("\n").find((l) => l.startsWith("  test"))!;
/** v2 stands there and its deploy failed; what then goes back says `undo`. */
const broken = (undo: Play) => { w.play = (c) => (c !== deployOf("test") ? "real" : given() === "v2" ? (put("test", w.ran.at(-1)!.env.SHIP_COMMIT!), { code: 1, out: "error: smoke\n" }) : undo); };

for (const way of ["a deploy", "an undo"]) test(`ending his pause is no go for words nobody told him of (${way})`, async () => {
	await open({ test: T }); await ship();
	if (way === "an undo") { broken({ code: 75, out: "closed\n" }); await ship(); }
	await w.call({ do: "hold", on: "test", role: "boss" });
	put("test", "1.4.1-hotfix"); w.play = () => "real"; await w.later(16 * MIN);
	if (way === "a deploy") await ship();
	await go("test", "boss"); await w.settle();
	assert.deepEqual([at(), view().hold?.why.is], ["1.4.1-hotfix", "lacks"]);
	assert.ok(w.told.some((t) => t.text.includes("1.4.1-hotfix")));
	await go(); await w.settle();
	assert.equal(at(), commitOf(way === "an undo" ? "v1" : "v2"), "told, and let go");
});

test("a go with nothing held is none for what is put there afterwards", async () => {
	await open({ test: T }); await ship();
	failing(["v2"]); await ship(); await endDeployer("blame");
	w.play = (c) => (c === deployOf("test") ? "held" : "real"); await ship();
	await go();
	put("test", "1.4.1-hotfix"); w.release(deployOf("test"), { code: 1 }); w.play = () => "real"; await w.settle();
	assert.deepEqual([at(), view().hold?.why.is], ["1.4.1-hotfix", "lacks"]);
});

test("a go for words ends when a read names a commit", async () => {
	await open({ test: T }); await ship();
	put("test", "1.4.1-hotfix"); await ship();
	assert.equal(view().hold?.why.is, "lacks");
	w.play = (c) => (c === readOf("test") ? { code: 75 } : "real"); await go(); await w.settle();
	assert.equal(w.state.targets!.test!.words, "let");
	put("test", commitOf("v2")); w.play = () => "real"; await w.later(16 * MIN);
	put("test", "2.0.0-other"); await ship();
	assert.deepEqual([at(), view().hold?.why.is], ["2.0.0-other", "lacks"]);
});

test("a hotfix on top of a version stays when the computer went down in that deploy", async () => {
	await open({ test: T }); await ship();
	w.play = (c) => (c === deployOf("test") ? "held" : "real"); await ship();
	w.ship.close(); w.release(deployOf("test"), "lost");
	w.now += 30 * MIN; const fix = on("v2", w.now); put("test", fix); w.now += 30 * MIN;
	w.play = () => "real"; w.restart(); await w.settle(); await ship();
	assert.deepEqual([at(), view().now?.foreign, view().hold?.why.is], [fix, true, "by-hand"]);
});

test("a deploy that made its cut and then failed is undone; where its cut stays it is no change by hand, and the repair may go over it", async () => {
	const cut = `${CUT}; test "$SHIP_VERSION" != v2`;
	await open({ test: { deploy: cut, read: READ } }); await ship(); await ship();
	assert.deepEqual([at(), of("failed")[0]!.undone, view().hold], [tag("v1"), "v1", undefined]);
	await endDeployer("blame"); w.play = (c) => (isCut(c) && given() === "v1" ? { code: 1, out: "disk full\n" } : "real");
	await go(); await w.settle();
	assert.deepEqual([at(), view().hold?.why.is, view().undoFrom], [tag("v2"), "undo", "v2"]);
	await endDeployer("blame"); await w.later(16 * MIN);
	assert.deepEqual([view().now?.failed, view().now?.version], ["v2", undefined]);
	await ship(); await go(); await w.settle();
	assert.deepEqual([at(), view().now?.version, view().hold], [tag("v3"), "v3", undefined]);
});

test("a version merged while a deploy waits for its turn does not keep that deploy from starting", async () => {
	await open({ test: T }); await ship();
	mkdirSync(join(w.stateDir, "locks", "lines", "test"), { recursive: true });
	w.play = (c) => (isTurn(c) ? "held" : "real");
	await ship(); await w.later(40 * MIN); await ship();
	assert.equal(await look(runs("deploy").at(-1)!.run), 0);
	put("test", commitOf("v2")); w.release(w.running[0]!, { code: 0 }); await w.settle();
	assert.deepEqual([view().now?.version, view().running?.version], ["v2", "v3"]);
});

test("after an undo that failed, list and message begin with the failed version and call none live until a read names one", async () => {
	await open({ test: T }); await ship();
	broken({ code: 1, out: "error: disk full\n" }); await ship();
	assert.deepEqual([view().undoFrom, view().now, view().hold?.why.is], ["v2", undefined, "undo"]);
	assert.match(await text(), /^ +test · v2 failed(?!.*v1)/);
	assert.match(w.told[0]!.text, /^web on test: v2 failed(?![^]*Last read there)/);
	assert.match((await w.call({ do: "hold", on: "test", role: "boss" }) as { text: string }).text, /v2 failed/);
	await endDeployer("blame"); await w.later(16 * MIN);
	assert.deepEqual([view().undoFrom, view().now?.failed], [undefined, "v2"]);
});

test("a failed deploy that left words there is held with its name, and go takes up the undo", async () => {
	await open({ test: T }); await ship();
	w.play = (c) => (c === deployOf("test") && given() === "v2" ? (put("test", "down for maintenance"), { code: 1, out: "error: migration\n" }) : "real");
	await ship();
	assert.deepEqual([view().hold?.why.is, of("failed").length, view().undoFrom], ["lacks", 0, "v2"]);
	assert.match(w.told[0]!.text, /^web on test: v2 failed.*down for maintenance[^]*puts the version before over it/);
	const reads = runs("readback").length; await w.later(HOUR);
	assert.equal(runs("readback").length, reads, "it waits for him");
	await go(); await w.settle();
	assert.deepEqual([at(), deploys(), of("failed").map((f) => f.undone), view().hold], [commitOf("v1"), ["v1", "v2", "v1"], ["v1"], undefined]);
});

test("a cut that its deploy does not name is held, and the message says what to print", async () => {
	await open({ test: T }); await ship();
	w.play = (c) => (c === deployOf("test") ? (put("test", on(given(), w.now)), { code: 0 }) : "real");
	await ship(); w.play = () => "real"; await ship();
	assert.deepEqual([at(), view().hold?.why], [at(), { is: "by-hand", raw: at()!.slice(0, 7), on: "v2" }]);
	assert.ok(w.told[0]!.text.includes(`${at()!.slice(0, 7)} is on top of v2, and sb does not know it as its release commit. If CI made it, see the guide; if deploy did, let it run this right after: echo "ship-cut: $(git rev-parse HEAD)"`), w.told[0]!.text);
});

test("not now is no failure of an undo, however often its command and its read say it", async () => {
	await open({ test: T }); await ship();
	let asked = 0;
	w.play = (c) => (c === deployOf("test") ? (given() === "v2" ? (put("test", w.ran.at(-1)!.env.SHIP_COMMIT!), { code: 1, out: "error: smoke\n" }) : asked++ ? "real" : { code: 75, out: "closed\n" }) : asked ? { code: 75, out: "closed\n" } : "real");
	await ship(); for (let i = 0; i < 6; i++) await w.later(16 * MIN);
	assert.deepEqual([of("failed").length, view().hold?.why.is, w.told.length], [0, "not-now", 1]);
	w.play = () => "real"; await w.later(16 * MIN);
	assert.deepEqual([at(), of("failed")[0]?.undone, view().hold], [commitOf("v1"), "v1", undefined]);
});

test("an undo whose turn is killed in the line tries again and tells nobody", async () => {
	await open({ test: T }); await ship();
	mkdirSync(join(w.stateDir, "locks", "lines", "test"), { recursive: true });
	w.play = (c) => (isTurn(c) ? "held" : "real"); await ship();
	assert.equal(await look(runs("deploy").at(-1)!.run), 0);
	put("test", commitOf("v2")); w.release(w.running[0]!, { code: 1 }); await w.settle();
	for (let i = 0; i < 2; i++) { w.release(w.running[0]!, "lost"); await w.settle(); }
	assert.deepEqual([runs("undo").length, w.told], [3, []]);
});

test("a hold for words is no go when its target leaves the settings and comes back", async () => {
	await open({ test: T });
	await ship(); put("test", "1.4.1-hotfix"); await ship();
	for (const targets of [{}, { test: T }]) { w.push({ ".straw-boss/ship.json": JSON.stringify({ gate: ["true"], targets }) }); await ship(); }
	assert.deepEqual([at(), view().hold?.why.is, of("go").length], ["1.4.1-hotfix", "lacks", 0]);
});

test("a go on another hold is none for words sb did not tell of; the next one is, with no invented previous commit", async () => {
	await open({ test: T });
	await ship(); failing(["v1", "v2"]); await ship(); await endDeployer("blame");
	put("test", "unidentified"); await w.later(16 * MIN);
	w.play = () => "real"; await go(); await w.settle();
	assert.deepEqual([at(), view().hold?.why.is], ["unidentified", "lacks"]);
	await go(); await w.settle();
	assert.deepEqual([deploys(), w.ran.findLast((r) => r.command === deployOf("test"))!.env.SHIP_PREVIOUS], [["v1", "v2", "v1", "v2"], ""]);
});

test("one failed read starts no deploy: a hotfix that restarts just then stays; a target that is down takes its repair", async () => {
	await open({ test: T });
	await ship();
	const fix = hotfix("v1");
	put("test", fix);
	let down = 1;
	w.play = (c) => (c === readOf("test") && down-- > 0 ? { code: 22, out: "curl: (22) 502\n" } : "real");
	await w.entry("fix/during", { "during.txt": "x\n" });
	await w.settle();
	await w.later(10 * SEC);
	assert.equal(deploys().length, 1, "nothing starts on one failed read");
	await w.later(10 * SEC);
	assert.deepEqual([at(), view().hold?.why.is], [fix, "by-hand"]);
	put("test", commitOf("v2"));
	await w.later(16 * MIN);
	await go();
	w.play = (c) => (c === readOf("test") && at() === commitOf("v2") ? { code: 22, out: "curl: (22) 502\n" } : "real");
	await ship();
	assert.equal(at(), commitOf("v3"));
});

test("a deploy needs a read that began after the merge of its version", async () => {
	await open({ test: T });
	await ship();
	const fix = hotfix("v1");
	await w.later(40 * SEC);
	put("test", fix);
	await ship();
	assert.deepEqual([at(), view().hold?.why.is], [fix, "by-hand"]);
});

test("a version that lacks what runs there is held too where the base was reset", async () => {
	await open({ test: T });
	await ship(); await ship();
	git(w.origin, "update-ref", "refs/heads/main", commitOf("v1"));
	git(w.root, "fetch", "-q");
	await ship();
	assert.deepEqual([at(), view().hold?.why, entry(2).state], [commitOf("v2"), { is: "lacks", raw: "v2" }, "live"]);
	assert.ok((await go()).ok);
	await w.settle();
	assert.equal(view().hold?.why.is, "lacks");
	const { dir } = w.branch("fix/again", { "again.txt": "1\n" });
	git(dir, "merge", "-q", "-m", "back", commitOf("v2"));
	await w.review(dir);
	await w.call({ cwd: dir });
	await w.settle();
	await go();
	await w.settle();
	assert.deepEqual([at(), deploys()], [commitOf("v4"), ["v1", "v2", "v4"]]);
});

const reset = () => { git(w.origin, "update-ref", "refs/heads/main", commitOf("v1")); git(w.root, "fetch", "-q"); };

test("after a reset, only the waiting version that contains what runs there may go", async () => {
	await open({ test: T });
	await ship(); await ship();
	await press({ act: "hold", on: "test" });
	await ship(); reset(); await ship();
	await go("test", "boss"); await w.settle();
	assert.deepEqual([deploys(), view().hold?.why.is], [["v1", "v2", "v3"], "lacks"]);
});

test("after a reset, a missing version is not live, also after an unread deploy", async () => {
	await open({ test: T, mirror: { deploy: T.deploy, after: "test" } });
	await ship(); failing(["v2"]);
	await w.entry("fix/APP-12", { "two.txt": "x\n" }); await w.settle();
	await endDeployer("blame"); reset(); await ship();
	const two = w.ship.views()[0]!.versions.find((v) => v.id === "v2")!;
	assert.deepEqual([entry(2).state, two.live, two.inside, w.told.some((m) => /#2 .*is live/.test(m.text))], ["merged", [], undefined, false]);
	assert.deepEqual([view("mirror").now?.version, w.state.targets!.mirror!.missing], ["v3", ["v2"]]);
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

/** What a target answers stays what is there while it does not answer. */
const off = (key = "test", text = at(key)) => { w.play = (c) => (c === readOf(key) && at(key) === text ? { code: 22, out: "curl: (22) 502\n" } : "real"); };
for (const way of ["read before", "put there in his pause", "a hotfix"]) test(`what a target answered last still counts while it is down (${way})`, async () => {
	await open({ test: T }); await ship();
	if (way === "put there in his pause") await press({ act: "hold", on: "test" });
	put("test", way === "a hotfix" ? hotfix("v1") : "1.4.1-hotfix");
	const his = at()!; await w.later(16 * MIN); off();
	await ship(); await w.later(MIN);
	if (way === "put there in his pause") { await go("test", "boss"); await w.settle(); await w.later(20 * SEC); }
	assert.deepEqual([at(), view().hold?.why.is, deploys()], [his, way === "a hotfix" ? "by-hand" : "lacks", ["v1"]]);
	assert.ok(w.told.some((m) => /test are held/.test(m.text) && m.text.includes(his.slice(0, 7))));
	if (way === "a hotfix") return;
	await go(); await w.settle(); await w.later(20 * SEC);
	assert.equal(at(), commitOf("v2"), "told and let go: a target that is down takes its repair");
});

for (const way of ["a deploy", "the way back"]) test(`a command that failed may have changed nothing: until the target answers, ${way} keeps the fix from before it`, async () => {
	await open({ test: T }); await ship();
	const fix = hotfix("v1"), { dir } = w.branch("fix/back", { "back.txt": "1\n" }); put("test", fix);
	git(dir, "merge", "-q", "-m", "back", fix); await w.review(dir); await w.later(2 * MIN);
	let down = false, full = true;
	w.play = (c) => (c === readOf("test") && down ? { code: 22, out: "curl: (22) 502\n" } : c === deployOf("test") && (full || given()) ? (down = true, { code: 1, out: "error: no disk\n" }) : "real");
	await w.call({ cwd: dir }); await w.settle(); for (let i = 0; i < 3; i++) await w.later(20 * SEC);
	assert.deepEqual([deploys(), view().hold?.why.is, at()], [["v1", "v2", ""], "undo", fix], "neither v2 nor the way back touched it, and it answers no more");
	await endDeployer("blame"); if (way === "a deploy") reset();
	await ship(); full = false; await go(); await w.settle(); for (let i = 0; i < 3; i++) await w.later(20 * SEC);
	assert.deepEqual([at(), deploys().slice(3)], [fix, [way === "a deploy" ? "v2" : "v3", ""]], "the newest that holds it, then back to it");
});

test("what a turn read before it stood back counts, also when the target is down afterwards", async () => {
	await lined((c) => (isTurn(c) ? "held" : "real"));
	put("test", git(w.root, "rev-parse", "main")); await ship();
	assert.equal(await look(runs("deploy")[0]!.run), 0);
	put("test", commitOf("v1")); w.release(w.running[0]!, { code: 0 }); await w.settle(); await ship();
	put("test", "1.4.1-hotfix");
	assert.equal(await look(runs("deploy")[1]!.run), 75);
	off(); w.release(w.running[0]!, { code: 75 });
	for (let i = 0; i < 4; i++) await w.later(16 * MIN);
	assert.deepEqual([at(), view().hold?.why.is, runs("deploy").length], ["1.4.1-hotfix", "lacks", 2]);
});

for (const way of ["words", "his pause", "75"]) test(`a repair merged while the undo waits goes next (${way})`, async () => {
	await open({ test: T }); await ship();
	let shut = way === "75";
	w.play = (c) => (c !== deployOf("test") ? "real" : given() === "v2" ? (way === "his pause" ? "held" : (put("test", way === "words" ? "down for maintenance" : commitOf("v2")), { code: 1, out: "error: migration\n" })) : shut ? { code: 75, out: "closed\n" } : "real");
	await ship();
	if (way === "his pause") { await press({ act: "hold", on: "test" }); put("test", commitOf("v2")); w.release(deployOf("test"), { code: 1 }); await w.settle(); }
	await w.later(30 * MIN); await ship(); shut = false;
	if (way === "75") await w.later(16 * MIN); else { await go("test", "boss"); await w.settle(); }
	assert.equal(of("failed")[0]?.undone, "v1");
	await endDeployer("blame");
	assert.deepEqual([at(), view().now?.version, entry(2).state], [commitOf("v3"), "v3", "live"]);
});

test("words on a target that waits for another are asked about only once a version could go there", async () => {
	await open({ test: T, prod: { ...T, after: "test" } }); await ship();
	put("prod", "1.4.1-hotfix"); await w.later(16 * MIN);
	await press({ act: "hold", on: "test" }); await ship(); await w.later(16 * MIN);
	assert.deepEqual([view("prod").hold, view("prod").waits, view("prod").said], [undefined, true, "it names no commit: 1.4.1-hotfix"]);
	await w.later(2 * MIN); put("prod", "1.5.0-other"); await go("test", "boss"); await w.settle(); await w.later(16 * MIN);
	assert.deepEqual([at("prod"), view("prod").hold?.why], ["1.5.0-other", { is: "lacks", raw: "it names no commit: 1.5.0-other" }]);
});

for (const way of ["before the deploy", "while it waits for its turn", "while it runs"]) test(`a fix committed on a version ${way} is no cut of it`, async () => {
	await open({ test: T }); await ship();
	if (way === "while it waits for its turn") mkdirSync(join(w.stateDir, "locks", "lines", "test"), { recursive: true });
	let shut = way === "before the deploy";
	w.play = (c) => (isTurn(c) ? "held" : c !== deployOf("test") || given() !== "v2" ? "real" : way === "while it runs" ? "held" : shut ? { code: 75, out: "closed\n" } : (put("test", fix), { code: 1, out: "error: smoke\n" }));
	await ship(); await w.later(5 * MIN);
	const fix = on("v2", w.now);
	await w.later(5 * MIN); shut = false;
	if (way === "before the deploy") await w.later(6 * MIN);
	else { if (way !== "while it runs") assert.equal(await look(runs("deploy")[1]!.run), 0); put("test", fix); w.release(w.running[0]!, { code: 1 }); await w.settle(); }
	assert.equal(at(), fix);
	assert.deepEqual(view().hold?.why, { is: "by-hand", raw: fix.slice(0, 7), on: "v2" });
});

for (const way of ["the next version", "the way back"]) test(`a fix made between the deploys of its version to two targets is no cut of it: ${way} leaves it there`, async () => {
	await open({ test: T, prod: { ...T, after: "test" } }); await ship();
	const back = way === "the way back"; let shut = true, later = false;
	w.play = (c) => {
		if (c === readOf("prod")) return !back && !later && at("prod") === commitOf("v2") ? { code: 22, out: "502\n" } : "real";
		if (c !== deployOf("prod") || later || !["v1", "v2"].includes(given())) return "real";
		if (given() === "v1" || shut) return { code: 75, out: "closed until the evening\n" };
		put("prod", commitOf("v2")); return back ? { code: 1, out: "error: smoke test\n" } : { code: 0 };
	};
	await ship(); await w.later(2 * HOUR); const fix = on("v2", w.now); await w.later(2 * HOUR);
	shut = false; await w.later(16 * MIN); assert.equal(at("prod"), commitOf("v2"));
	put("prod", fix); later = true; await w.later(20 * SEC); await w.later(16 * MIN);
	if (!back) { await ship(); await w.later(16 * MIN); }
	assert.equal(at("prod"), fix);
	assert.deepEqual(view("prod").hold?.why, { is: "by-hand", raw: fix.slice(0, 7), on: "v2" });
	assert.ok(w.told.some((m) => m.text.includes(fix.slice(0, 7))));
});

for (const way of ["a deploy", "an undo"]) test(`what he puts there in his pause over a hold for other words is told first (${way})`, async () => {
	await open({ test: T }); await ship();
	if (way === "a deploy") put("test", "1.4.1-hotfix");
	else w.play = (c) => (c === deployOf("test") && given() === "v2" ? (put("test", "1.4.1-hotfix"), { code: 1, out: "error\n" }) : "real");
	await ship(); w.play = () => "real";
	assert.match(view().hold!.why.raw!, /1\.4\.1-hotfix/);
	await press({ act: "hold", on: "test" }); put("test", "2.0.0-other"); await w.later(30 * MIN);
	for (let i = 0; i < 2; i++) { await go("test", "boss"); await w.settle(); }
	assert.equal(at(), "2.0.0-other");
	assert.ok(w.told.some((m) => m.text.includes("2.0.0-other")));
	await go(); await w.settle();
	assert.equal(at(), commitOf(way === "a deploy" ? "v2" : "v1"), "told, and let go");
});

for (const way of ["its commit", "its cut"]) test(`no way back goes to a version that failed there, also where the target is down meanwhile (${way})`, async () => {
	const isDeploy = (c: string) => c.endsWith("= v1"), name = (v: string) => (way === "its cut" ? tag(v) : commitOf(v));
	await open({ test: { deploy: `${way === "its cut" ? CUT : DEPLOY}; test "$SHIP_VERSION" = v1`, read: T.read } }); let down = false, full = true;
	w.play = (c) => (c === readOf("test") ? (down ? { code: 22, out: "502\n" } : "real") : isDeploy(c) && full && given() === "v1" && w.state.versions.length > 1 ? { code: 0, out: "nothing done\n" } : "real");
	await ship(); await ship(); for (let i = 0; i < 35; i++) await w.later(20 * SEC);
	assert.deepEqual([at(), view().undoFrom], [name("v2"), "v2"]);
	await endDeployer("blame"); full = false; down = true;
	await ship(); await go("test", "boss"); await w.settle(); for (let i = 0; i < 6; i++) await w.later(20 * SEC);
	assert.deepEqual([w.ran.findLast((r) => isDeploy(r.command))!.env.SHIP_VERSION, at()], ["v1", name("v1")]);
});

test("no version is called live where one stands failed", async () => {
	await open({ test: T }); await ship();
	assert.deepEqual(w.ship.views()[0]!.versions.map((v) => v.live.length), [1]);
	broken({ code: 1, out: "error: disk full\n" }); await ship();
	assert.deepEqual([view().undoFrom, w.ship.views()[0]!.versions.map((v) => v.live.length)], ["v2", [0, 0]]);
});

test("an undo held for words ends with its target, and is told once", async () => {
	await open({ test: T }); await ship();
	w.play = (c) => (c === deployOf("test") && given() === "v2" ? (put("test", "down"), { code: 1, out: "error\n" }) : "real"); await ship();
	w.push({ ".straw-boss/ship.json": JSON.stringify({ gate: ["true"], targets: {} }) }); await ship(); await w.later(HOUR);
	assert.deepEqual([w.told.length, w.state.holds, w.state.targets!.test!.tries, of("failed").length, at()], [1, {}, undefined, 1, "down"]);
});

for (const way of ["a deploy", "an undo"]) test(`a go for words stays while the command says not now (${way})`, async () => {
	await open({ test: T }); await ship();
	let shut = true;
	w.play = (c) => (c !== deployOf("test") ? "real" : way === "an undo" && given() === "v2" ? (put("test", "down"), { code: 1, out: "error\n" }) : shut ? { code: 75, out: "closed\n" } : "real");
	if (way === "a deploy") put("test", "down");
	await ship(); await go(); await w.settle();
	for (let i = 0; i < 3; i++) await w.later(16 * MIN);
	assert.deepEqual([at(), w.told.filter((m) => m.text.includes("names no commit")).length], ["down", 1]);
	shut = false; await w.later(16 * MIN);
	assert.equal(at(), commitOf(way === "an undo" ? "v1" : "v2"));
});

test("without a read there is no way to check an undo", async () => {
	await open({ test: { deploy: T.deploy } });
	await ship(); failing(["v2"]); await ship();
	assert.deepEqual([runs("undo").length, view().hold?.why.is, view().undoFrom, view().now], [0, "deploy", "v2", undefined]);
	assert.match(w.told[0]?.text ?? "", /v2 failed and was not rolled back.*no read/);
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

test("his pause outlives a target that is gone from the settings for a while, and no target takes a name of sb's own", async () => {
	await open({ test: T, demo: T });
	await ship();
	await press({ act: "hold", on: "test" });
	const set = async (targets: Targets) => { w.push({ ".straw-boss/ship.json": JSON.stringify({ gate: ["true"], targets }) }); await ship(); };
	await set({ demo: T });
	await set({ test: T, demo: T });
	assert.deepEqual([view().hold?.his, at(), at("demo")], [true, commitOf("v1"), commitOf("v3")]);
	for (const name of ["lane", "settings"]) assert.match(JSON.stringify(parseSettings(JSON.stringify({ targets: { [name]: T } }))), /is no target/, name);
});

/** A target whose deploys take turns on a line of its own; `play` says what becomes of a turn. */
async function lined(play: (command: string) => Play): Promise<void> {
	await open({ test: T }, { play });
	mkdirSync(join(w.stateDir, "locks", "lines", "test"), { recursive: true });
}
const isTurn = (c: string) => c.includes(" turn run "), turns = (kind: string) => w.ran.filter((r) => isTurn(r.command) && w.state.runs[r.run]?.kind === kind);

/** Its turn comes: 0 where its command begins, which the fixture dates by its own clock. */
const look = (run: string) => runShipLook(["look", "--id", `${basename(w.home)}/${run}`], { stateDir: w.stateDir, env: { PATH: process.env.PATH, HOME: w.dir }, err: () => {} });
for (const kind of ["deploy", "undo"]) test(`his pause stops ${kind} in its turn even with the server away`, async () => {
	await open({ test: T }); await ship();
	mkdirSync(join(w.stateDir, "locks", "lines", "test"), { recursive: true });
	w.play = (c) => isTurn(c) ? "held" : "real";
	await ship();
	if (kind === "undo") {
		assert.equal(await look(runs("deploy").at(-1)!.run), 0);
		w.release(w.running[0]!, { code: 1 }); await w.settle();
	}
	const run = runs(kind).at(-1)!.run;
	w.ship.close();
	appendFileSync(join(w.home, "events.jsonl"), `${JSON.stringify({ v: 1, n: w.state.n + 1, at: w.now, by: "boss", ev: "hold", on: "test", why: { is: "hold" } })}\n`);
	assert.deepEqual([await look(run), existsSync(join(runDir(w.home, run), BEGUN))], [75, false]);
});

test("an undo in its turn reads again and stops for a hotfix", async () => {
	await open({ test: T }); await ship();
	mkdirSync(join(w.stateDir, "locks", "lines", "test"), { recursive: true });
	w.play = (c) => isTurn(c) ? "held" : "real";
	await ship();
	assert.equal(await look(runs("deploy").at(-1)!.run), 0);
	put("test", commitOf("v2")); w.release(w.running[0]!, { code: 1 }); await w.settle();
	const run = runs("undo")[0]!.run, fix = hotfix("v1"); put("test", fix);
	assert.deepEqual([await look(run), existsSync(join(runDir(w.home, run), BEGUN))], [75, false]);
	w.release(w.running[0]!, { code: 75 }); await w.settle();
	assert.deepEqual([view().hold?.why.is, at()], ["by-hand", fix]);
});

test("a turn that never came is no failed deploy: nothing is undone, and sb asks again in 15 minutes", async () => {
	await lined((c) => (isTurn(c) ? { code: 143, out: "sb: stopped while waiting for test\n" } : "real"));
	await ship();
	assert.deepEqual([of("failed").length, runs("undo").length, runs("deploy").length, view().notNow?.line], [0, 0, 1, "sb: stopped while waiting for test"]);
	await w.later(16 * MIN);
	assert.equal(runs("deploy").length, 2);
});

test("his pause takes a deploy off its line while it waits, and lets one end whose command has begun; the way back goes to the front", async () => {
	await lined((c) => (isTurn(c) ? "held" : "real"));
	await ship();
	assert.equal(w.running.length, 1);
	await press({ act: "hold", on: "test" });
	await w.settle();
	assert.deepEqual([w.running.length, of("end").find((e) => e.run === runs("deploy")[0]!.run)!.result, view().running], [0, "stopped", undefined]);
	await press({ act: "go", on: "test", since: view().hold!.since });
	await w.settle();
	await twice();
	assert.equal(w.running.length, 1);
	writeFileSync(join(runDir(w.home, turns("deploy").at(-1)!.run), BEGUN), "");
	await press({ act: "hold", on: "test" });
	await w.settle();
	assert.equal(w.running.length, 1, "it runs, so it ends by itself");
	put("test", commitOf("v1"));
	w.release(w.running[0]!, { code: 0 });
	await w.settle();
	assert.equal(entry(1).state, "live");
	await press({ act: "go", on: "test", since: view().hold!.since });
	await ship();
	writeFileSync(join(runDir(w.home, turns("deploy").at(-1)!.run), BEGUN), "");
	w.release(w.running[0]!, { code: 1, out: "error\n" });
	await w.settle();
	const words = ({ command, env }: { command: string; env: NodeJS.ProcessEnv }) => execFileSync("sh", ["-c", command], { env: { ...env, SHIP_NODE: "/bin/echo" }, encoding: "utf8" });
	assert.deepEqual([/ --urgent .* --est/.test(words(turns("undo")[0]!)), /--urgent/.test(words(turns("deploy")[0]!))], [true, false]);
});

for (const [name, bad, first] of [["deploy", false, 0], ["deploy", false, 1], ["undo", true, 0], ["undo", true, 1]] as const) test(`a server killed after any event of a${bad ? "n" : ""} ${name} goes on rightly, and never runs two at once (${first ? "every other" : "the first, and every other"})`, async () => {
	for (let k = first; k < 14; k += 2) {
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
/** One command at a time, and a read before each, in both directions. */
function alternate(where: string): void {
	let open: string | undefined, read = false;
	for (const e of w.events) {
		if (e.ev === "run" && ["deploy", "undo", "readback"].includes(e.kind)) {
			assert.equal(open, undefined, `two at once, ${where}`);
			open = e.run;
			if (e.kind !== "readback") assert.ok(read, `a ${e.kind} without a read before it, ${where}`);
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
	await twice();
	await twice();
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

test("where git fails for a target for half an hour somebody hears of it, and it ends by itself", async () => {
	await open({ test: { ...T, deploy: `${T.deploy}; mkdir -p cache/m; echo x > cache/m/f; chmod 555 cache/m` } });
	await ship();
	const shut = join(w.ran.at(-1)!.cwd, "cache/m");
	try {
		await w.later(20 * MIN);
		assert.equal(view().hold, undefined);
		await w.later(11 * MIN);
		assert.deepEqual([view().hold?.why.is, view().hold?.next.is, w.told.filter((t) => /test are held/.test(t.text)).length], ["offline", "until", 1]);
		assert.match(view().hold!.why.raw!, /cache\/m/);
		await w.later(HOUR);
		assert.equal(w.told.filter((t) => /test are held/.test(t.text)).length, 1);
	} finally { chmodSync(shut, 0o755); }
	await w.later(MIN);
	assert.deepEqual([view().hold, entry(1).state], [undefined, "live"]);
});

test("an entry with tickets is told when it is live, and one line says where", async () => {
	await open({ test: T });
	w.play = (c) => (c === deployOf("test") ? "held" : "real");
	const { dir } = w.branch("fix/APP-12", { "t.txt": "1\n" });
	await w.review(dir);
	await w.call({ cwd: dir });
	await w.settle();
	await twice();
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
	assert.match(((await w.call({ do: "off", role: "boss" })) as { text: string }).text, /still goes to test.*\/boss ship hold test/s);
	assert.match(((await w.call({ do: "hold", role: "boss", on: "test" })) as { text: string }).text, /test is paused/);
	w.play = () => "real";
	await w.later(16 * MIN);
	assert.deepEqual([at(), deploys().length], [undefined, 1]);
	await w.call({ do: "go", role: "boss", on: "test" });
	await w.settle();
	assert.equal(at(), undefined, "the failed read during the pause is no proof after go");
	await w.later(20 * SEC);
	assert.equal(at(), commitOf("v1"));
});

test("with a real line: a deploy takes its turn there, and what was put there while one waited stays", async () => {
	await open({ test: T }, { real: true });
	put("test", git(w.root, "rev-parse", "main"));
	mkdirSync(join(w.stateDir, "locks", "lines", "test"), { recursive: true });
	const until = async (is: () => boolean) => { for (const end = Date.now() + 25_000; !is() && Date.now() < end;) { await w.ship.look(); await new Promise((r) => setTimeout(r, 100)); } assert.ok(is(), `${w.kinds()}\n${w.log.join("\n")}`); };
	const log = () => { try { return readFileSync(join(runDir(w.home, runs("deploy").at(-1)!.run), "out.log"), "utf8"); } catch { return ""; } };
	await w.entry("fix/real", { "real.txt": "x\n" });
	await until(() => entry(1)?.state === "live");
	assert.match(log(), /test: «ship web v1» runs/);
	const other = spawn(process.execPath, [CLI, "turn", "run", "--line", "test", "--what", "another job", "--est", "1m", "--session", "other", "--", "sleep", "300"], { env: { PATH: process.env.PATH, HOME: w.dir, PI_CODING_AGENT_DIR: join(w.dir, "agent") }, stdio: ["ignore", "ignore", "pipe"] });
	try {
		await new Promise<void>((done) => other.stderr.on("data", (text) => /another job» runs/.test(String(text)) && done()));
		await w.entry("fix/next", { "next.txt": "x\n" });
		await until(() => runs("deploy").length === 2 && /waiting for test/.test(log()));
		const fix = hotfix("v1");
		put("test", fix);
		other.kill();
		await until(() => view().hold !== undefined);
		assert.deepEqual([at(), view().hold?.why.is, of("failed").length, runs("deploy").length], [fix, "by-hand", 0, 2]);
		assert.match(log(), /no longer what was read/);
	} finally { other.kill(); }
});

test("with the real runner: one version gets there, and one that fails is undone", async () => {
	await open({ test: T }, { real: true });
	put("test", git(w.root, "rev-parse", "main"));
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
