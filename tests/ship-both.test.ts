import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { type Entry, repairs, type State } from "../src/ship/fold.ts";
import { printShip } from "../src/shipprint.ts";
import { over } from "./ship-bar.ts";
import { commit, git, HOUR, MIN, type Play, ShipWorld } from "./ship-world.ts";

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
async function api(dir = join(w.dir, "api")): Promise<string> {
	const origin = `${dir}.git`;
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

/** What a main was told since a message. */
const heard = (who: string, from: number, what: RegExp) => w.told.slice(from).filter((t) => t.to === who && what.test(t.text)).map((t) => t.text);
const off = async () => said(await w.call({ do: "off", role: "boss" }));
const list = (repo: string) => printShip(w.ship.views().find((v) => v.repo === repo)!, "en");
const todos = async (place: number) => { const r = await w.call({ do: "todos", held: [{ uid: "u7", rides: [`car:${entry(place).head}`] }] }) as { moves?: { event: string }[]; rows?: { wait?: string }[] }; return [r.moves!.map((x) => x.event).join(), r.rows!.map((x) => x.wait).join()]; };
const TODO = { todos: [{ id: 7, uid: "u7", subject: "b" }] };

test("who needs one that stays merged and not live, as ship went off there, hears it once; switched on again the wait goes on by itself", async () => {
	await open();
	await w.entry("fix/a", { "a.txt": "two\n" });
	await out();
	deploys = "held";
	await w.entry("fix/b", { "b.txt": "two\n" });
	const dir = await api();
	await w.call({ cwd: dir, session: "main-2", needs: ["web #2"] });
	await out();
	const n = w.told.length;
	await off();
	await out();
	assert.deepEqual(heard("main-2", n, /web #2/), [], "its deploy still runs");
	await w.call({ do: "hold", role: "boss", on: "test" });
	w.release(DEPLOY, { code: 75, out: "closed\n" });
	for (let i = 0; i < 4; i++) await w.later(8 * HOUR);
	assert.match(heard("main-2", n, /web #2/).join("|"), /^[^|]*web #2 is merged but not live, and sb no longer ships web: take the need off, or switch ship on there again\.[^|]*$/);
	assert.match(list("api"), /waits for web #2 \(merged but not live, and sb no longer ships it\)/);
	deploys = "real";
	await w.call({ do: "go", role: "boss", on: "test" });
	await w.call({ do: "on", role: "boss" });
	await out();
	await w.later(16 * MIN);
	assert.equal(there(), "#1 merged");
});

test("who needs one whose deploy is being looked at, as ship went off there, hears nothing while it may still go live", async () => {
	await open();
	await w.entry("fix/a", { "a.txt": "two\n" });
	await out();
	deploys = "held";
	await w.entry("fix/b", { "b.txt": "two\n" });
	const dir = await api();
	await w.call({ cwd: dir, session: "main-2", needs: ["web #2"] });
	await out();
	const n = w.told.length;
	await off();
	w.agent = ({ kind }) => (kind === "deployer" ? "held" : { do: "verdict", ok: true }); // it looks, and has not answered yet
	w.release(DEPLOY, { code: 1, out: "error\n" });
	deploys = "real"; // the way back to v1
	for (let i = 0; i < 3; i++) await out();
	assert.ok(w.state.targets!.test!.look, w.kinds());
	assert.deepEqual(heard("main-2", n, /no longer ships/), []);
});

test("who needs one that nobody undid, and whose deployer broke off twice as ship went off there, hears it once", async () => {
	await open();
	await w.entry("fix/a", { "a.txt": "two\n" });
	await out();
	deploys = "held";
	await w.entry("fix/b", { "b.txt": "two\n" });
	const dir = await api();
	await w.call({ cwd: dir, session: "main-2", needs: ["web #2"] });
	await out();
	const n = w.told.length;
	await off();
	w.agent = ({ kind }) => (kind === "deployer" ? "gone" : { do: "verdict", ok: true });
	w.release(DEPLOY, { code: 1, out: "error\n" });
	deploys = { code: 1, out: "error\n" }; // the way back fails too
	for (let i = 0; i < 6; i++) await out();
	for (let i = 0; i < 4; i++) await w.later(8 * HOUR);
	assert.ok(w.state.targets!.test!.look, "nobody answered on it");
	assert.equal(heard("main-2", n, /no longer ships web/).length, 1);
});

test("a join that was open as ship went off finds the base red: the word names no way that is shut", async () => {
	let check: Play = "held";
	w = new ShipWorld({ ship: { gate: ["check"] }, play: () => check });
	await w.on();
	await w.entry("fix/a", { "a.txt": "two\n" });
	await out();
	const n = w.told.length;
	await off();
	check = { code: 1, out: "error\n" };
	w.release("check", check);
	for (let i = 0; i < 4; i++) await out();
	const told = w.told.slice(n).map((t) => t.text).join("|");
	assert.match(told, /repair main's tests on main itself, or the boss switches it on with \/boss ship on/);
});

test("the answer to `off` names what still waits for his yes, and both answers name his pause", async () => {
	w = new ShipWorld({ ship: { gate: ["check"], targets: { test: { deploy: DEPLOY, read: READ } } }, play: (c) => (c === "check" ? { code: 0 } : "real") });
	const a = await w.entry("fix/a", { "a.txt": "two\n" });
	await w.call({ cwd: a.dir }); // the second call is the one that switches it on, without a yes of his
	await out();
	assert.match(await off(), /Still waits for your yes: v1 → test\./);
	await w.call({ do: "on", role: "boss" });
	assert.doesNotMatch(await off(), /your yes|Your pause/);
	await w.call({ do: "on", role: "boss" });
	await w.call({ do: "hold", role: "boss" });
	assert.match(await off(), /Your pause still stands, also once ship is on again/);
	assert.match(said(await w.call({ do: "on", role: "boss" })), /Your pause still stands/);
});

test("`off` names the version his yes would start, not a newer one that is not tested", async () => {
	gate = { code: 0 };
	w = new ShipWorld({ ship: { gate: ["check"], targets: { test: { deploy: DEPLOY, read: READ } } }, play: (c) => (c === "check" ? gate : "real") });
	const a = await w.entry("fix/a", { "a.txt": "two\n" });
	await w.call({ cwd: a.dir });
	await out();
	gate = { code: 1, out: "red\n" };
	const b = await w.entry("fix/b", { "b.txt": "two\n" });
	assert.ok(w.hand(b.head));
	git(w.root, "fetch", "-q");
	await w.later(16 * MIN);
	await out();
	assert.match(await off(), /not tested: v2[^]*Still waits for your yes: v1 → test\./);
});

test("who needs one that is blamed for its deploy hears it once", async () => {
	await open();
	await w.entry("fix/a", { "a.txt": "two\n" });
	await out();
	w.agent = ({ kind }) => (kind === "read" ? { do: "verdict", ok: true } : { do: "blame", entry: "#2", why: "its setting is missing" });
	w.play = (c) => (c === "check" ? gate : c === DEPLOY && w.ran.at(-1)!.env.SHIP_VERSION === "v2" ? { code: 1, out: "error\n" } : "real");
	await w.entry("fix/b", { "b.txt": "two\n" });
	const dir = await api();
	await w.call({ cwd: dir, session: "main-2", needs: ["web #2"] });
	for (let i = 0; i < 5; i++) await out();
	assert.ok(entry(2).blamed);
	assert.match(heard("main-2", 0, /web #2/).join("|"), /^[^|]*web #2, which came back: The deploy command failed: its setting is missing[^|]*$/);
});

test("what nobody tested when ship went off stays so, and the answer, the list and the todo say it; switched on again it is tested", async () => {
	await open();
	await w.call({ do: "hold", role: "boss" });
	const a = await w.entry("fix/a", { "a.txt": "two\n" }, TODO);
	assert.ok(w.hand(a.head));
	gate = { code: 1, out: "red\n" };
	await w.call({ do: "go", role: "boss" });
	await out();
	assert.equal(w.state.holds.lane?.why.is, "base-red");
	assert.match(list("web"), /v1 #1, Merged, Being tested again/);
	assert.match(await off(), /On main and not tested: v1\. With ship off sb neither tests nor deploys that; switched on again, it does\./);
	await w.call({ do: "go", role: "boss" });
	gate = { code: 0 };
	await w.later(8 * HOUR);
	assert.match(list("web"), /v1 #1, Merged, Not tested: ship is off/);
	assert.deepEqual(await todos(1), ["", "Not tested: ship is off"]);
	await w.call({ do: "on", role: "boss" });
	await out();
	assert.ok(entry(1).done, w.kinds());
});

test("one that somebody merged by hand is merged when ship goes off, also while another is joined; what waits goes home", async () => {
	await open();
	await w.entry("fix/a", { "a.txt": "two\n" });
	await out();
	for (const [i, joined] of [false, true].entries()) {
		if (joined) { gate = "held"; await w.entry("fix/joined", { "j.txt": "two\n" }); await w.settle(); }
		await w.call({ do: "hold", role: "boss" });
		const b = await w.entry(`fix/b${i}`, { [`b${i}.txt`]: "two\n" }, TODO), c = await w.entry(`fix/c${i}`, { [`c${i}.txt`]: "two\n" });
		assert.ok(c.reply.ok && w.hand(b.head));
		const n = w.told.length, [x, y] = Object.values(w.state.entries).slice(-2) as [Entry, Entry];
		assert.equal(/On main and not tested: (.*?)\./.exec(await off())?.[1], joined ? undefined : `#${x.place}`, "the open join may test it");
		if (joined) { gate = { code: 0 }; w.release("check", { code: 0 }); }
		await out();
		assert.deepEqual([entry(x.place).state, entry(y.place).state], ["merged", "gone"], w.kinds());
		assert.deepEqual(w.told.slice(n).filter((t) => /was not merged/.test(t.text)).map((t) => /#\d+ fix\/\w+/.exec(t.text)![0]), [`#${y.place} fix/c${i}`]);
		assert.equal(w.state.versions.at(-1)!.unchecked, joined ? undefined : true, "the join that ran ends, and tests it");
		gate = { code: 0 };
		await w.call({ do: "go", role: "boss" });
		await w.call({ do: "on", role: "boss" });
		await out();
		assert.equal(w.state.versions.at(-1)!.unchecked, undefined, w.kinds());
	}
});

/** #2 goes live on `one` and fails on `two`, where a deployer blames it. */
async function blamedOnTwo(): Promise<string> {
	const at = { deploy: "deploy $SHIP_TARGET", read: 'cat "$HOME/$SHIP_TARGET"' };
	w = new ShipWorld({
		ship: { gate: ["check"], targets: { one: at, two: { ...at, after: "one" } } },
		agent: ({ kind }) => (kind === "read" ? { do: "verdict", ok: true } : { do: "blame", entry: "#2", why: "its setting is missing" }),
		play: (c) => {
			const { env, run } = w.ran.at(-1)!;
			if (c === "check") return gate;
			if (!c.startsWith("deploy")) return "real";
			if (c === "deploy two" && deploys !== "real" && env.SHIP_VERSION !== "v1" && w.state.runs[run]!.kind === "deploy") return deploys;
			writeFileSync(join(w.dir, env.SHIP_TARGET!), `${env.SHIP_COMMIT}\n`);
			return { code: 0 };
		},
	});
	[gate, deploys] = [{ code: 0 }, { code: 1, out: "error\n" }];
	await w.on();
	await w.entry("fix/a", { "a.txt": "two\n" });
	for (let i = 0; i < 2; i++) await out();
	const { dir } = await w.entry("fix/b", { "b.txt": "two\n" }, TODO);
	for (let i = 0; i < 3; i++) await out();
	assert.ok(entry(2).done && entry(2).blamed, w.kinds());
	return dir;
}

test("a blame for a later target goes once the version is live there, and its message opens no todo that had its end", async () => {
	await blamedOnTwo();
	deploys = "real";
	await w.entry("fix/c", { "c.txt": "two\n" });
	for (let i = 0; i < 3; i++) await out();
	over(w, "#3 took it to both");
	assert.deepEqual([entry(2).blamed, entry(2).why], [undefined, undefined]);
	assert.deepEqual(heard("main-1", 0, /its deploy failed/).map((t) => /opens again/.test(t)), [false]);
});

test("while its repair is on its way the same fault asks for no second one", async () => {
	const dir = await blamedOnTwo();
	deploys = "held";
	await w.entry("fix/c", { "c.txt": "two\n" });
	for (let i = 0; i < 2; i++) await out();
	assert.deepEqual(w.running, ["deploy two"], "#3 goes there without the repair");
	await w.call({ do: "hold", role: "boss" });
	w.now += MIN;
	commit(dir, { "b.txt": "three\n" });
	await w.review(dir);
	assert.ok((await w.call({ cwd: dir, ...TODO })).ok);
	deploys = { code: 1, out: "error\n" };
	w.release("deploy two", deploys);
	for (let i = 0; i < 4; i++) await out();
	assert.equal(w.events.filter((e) => e.ev === "blame").length, 2, w.kinds());
	assert.equal(heard("main-1", 0, /its deploy failed/).length, 1);
	assert.deepEqual((await todos(2))[0], "todo:hand-over", "the todo stays with the repair");
});

test("`withdraw` and `go` with `repo` are for that repository's list", async () => {
	await open();
	await w.call({ do: "hold", role: "boss" });
	await w.entry("fix/a", { "a.txt": "two\n" });
	const dir = await api();
	await w.call({ do: "hold", role: "boss", cwd: dir });
	assert.match(said(await w.call({ cwd: dir })), /^#1 /);
	assert.match(said(await w.call({ do: "withdraw", cwd: dir, repo: "web", entry: "#1" })), /#1 is withdrawn/);
	assert.deepEqual([entry(1).state, there()], ["gone", "#1 ready"]);
	await w.call({ do: "go", cwd: dir, repo: "web", on: "lane", role: "boss" });
	assert.equal(w.state.holds.lane, undefined);
	assert.match(said(await w.call({ do: "withdraw", cwd: dir, repo: "/no/such", entry: "#1" })), /Give repo as the full path/);
});

test("two lists of one name are never told apart by guessing: each verb and `needs` ask which", async () => {
	await open();
	await w.call({ do: "hold", role: "boss" });
	await w.entry("fix/a", { "a.txt": "two\n" });
	const dir = await api(join(w.dir, "two", "web")), third = await api(), ids = w.ship.views().filter((v) => v.repo === "web").length;
	assert.equal(ids, 2);
	for (const ask of [{ repo: "web" }, { do: "withdraw", repo: "web", entry: "#1" }, { do: "go", repo: "web", role: "boss", on: "lane" }]) assert.match(said(await w.call({ cwd: third, ...ask })), /^2 repositories are named web\. Give repo as the full path/);
	const asked = said(await w.call({ cwd: third, needs: ["web"] }));
	assert.match(asked, /^2 ship lists are named web\. In needs write one of web-[0-9a-f]{8}, web-[0-9a-f]{8}\./);
	assert.match(said(await w.call({ cwd: dir, repo: w.root, do: "withdraw", entry: "#1" })), /#1 is withdrawn/);
	assert.match(said(await w.call({ cwd: dir, do: "withdraw", entry: "#1" })), /There is no #1/, "the other list of that name never had one");
});
