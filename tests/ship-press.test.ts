import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, ftruncateSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { createShipPage } from "../src/server/shippage.ts";
import { EMPTY, fold, trim } from "../src/ship/fold.ts";
import { type Press, readPress } from "../src/ship/press.ts";
import { LOG_BYTES, LOG_LINES, wordOf } from "../src/ship/run.ts";
import { viewOf } from "../src/ship/view.ts";
import { until } from "./fakes.ts";
import { commit, git, HOUR, MIN, ShipWorld, type WorldOptions, write } from "./ship-world.ts";

// His presses on the ship list and what the page reads of it (src/contracts/ship.ts), at the registry: each counts once, names what he saw, and goes by the operations of `/boss ship`. The doors before this: tests/ship-page-api.test.ts.

let w: ShipWorld;
const open = async (o: WorldOptions = {}) => { w = new ShipWorld({ ship: { gate: ["true"] }, ...o }); await w.on(); };
afterEach(() => w?.close());
const id = (): string => randomUUID(), repo = () => w.ship.net()!.repos[0]!.id, lane = () => w.ship.net()!.repos[0]!.lane, mine = () => w.events.filter((e) => e.by === "boss" && (e.ev === "hold" || e.ev === "go"));
const hold = (press = id(), over: object = {}): Press => ({ act: "hold", repo: repo(), press, on: "lane", ...over });
const go = (since: number, press = id(), over: object = {}): Press => ({ act: "go", repo: repo(), press, on: "lane", since, ...over });
const PAUSED = { text: "Paused: a running join ends, and no new one starts." };

test("a pause by the page is the boss's act with its door, and does what /boss ship hold does; go lets it go on", async () => {
	await open();
	const first = hold(undefined, { until: w.now + HOUR });
	assert.deepEqual(await w.ship.press(first, "phone"), PAUSED);
	const { v: _v, n: _n, ...event } = mine()[0]!;
	assert.deepEqual(event, { at: w.now, by: "boss", ev: "hold", on: "lane", why: { is: "hold" }, until: w.now + HOUR, press: first.press, door: "phone" });
	assert.deepEqual(lane().stop, { why: { is: "hold" }, since: w.now, next: { is: "until", at: w.now + HOUR }, his: true });
	const second = go(w.now);
	assert.deepEqual(await w.ship.press(second, "gui"), { text: "The lane goes on, with a new join." });
	assert.deepEqual([mine().length, mine()[1]!.ev, (mine()[1] as { press?: string }).press, (mine()[1] as { door?: string }).door, lane().state], [2, "go", second.press, "gui", "idle"]);
	assert.ok((await w.call({ do: "hold", role: "boss", on: "lane" })).ok);
	assert.deepEqual([(mine()[2] as { press?: string }).press, (mine()[2] as { door?: string }).door], [undefined, undefined], "what he typed has no door");
});

test("the same press answers as the first time and does nothing more: afterwards, at once, and after a restart", async () => {
	await open();
	const p = hold();
	assert.deepEqual(await Promise.all([w.ship.press(p, "gui"), w.ship.press(p, "gui"), w.ship.press({ ...p }, "phone")]), [PAUSED, PAUSED, PAUSED], "three at once");
	assert.equal(mine().length, 1);
	const back = go(lane().stop!.since);
	const went = await w.ship.press(back, "gui");
	w.now += MIN;
	assert.deepEqual(await w.ship.press(p, "gui"), PAUSED, "the lane went on meanwhile: the old press does not stop it again");
	assert.deepEqual([mine().length, lane().state], [2, "idle"]);
	w.restart();
	w.now += 58 * MIN;
	assert.deepEqual([await w.ship.press(p, "gui"), await w.ship.press(back, "gui"), mine().length, lane().state], [PAUSED, went, 2, "idle"]);
});

test("a press that a dying server wrote down but never answered is done, not done again", async () => {
	await open();
	const p = hold();
	w.killAt = (e) => e.ev === "hold";
	assert.equal(((await w.ship.press(p, "gui")) as { error: string }).error, "unavailable");
	w.restart();
	assert.deepEqual(await w.ship.press(p, "gui"), { text: "It was done already." });
	assert.equal(mine().length, 1);
	w.restart();
	await w.call({ do: "go", role: "boss" });
	assert.deepEqual([await w.ship.press(p, "gui"), lane().state], [{ text: "It was done already." }, "idle"], "nor after he let it go on");
});

test("what he named is no longer so: nothing is done", async () => {
	await open();
	const changed = async (p: Press) => { const n = w.events.length, out = await w.ship.press(p, "gui"); assert.deepEqual([(out as { error?: string }).error, w.events.length], ["changed", n]); return out; };
	await changed(go(w.now));
	await w.ship.press(hold(), "gui");
	const since = lane().stop!.since;
	await changed(go(since - 1));
	w.now += MIN;
	await w.ship.press(go(since), "gui");
	w.now += MIN;
	await w.ship.press(hold(), "gui");
	const late = go(since);
	assert.deepEqual(await changed(late), await changed(late), "another pause by now; the same press gets the same answer");
	assert.equal(lane().state, "stopped");
});

test("a list that is off takes no pause and says why; 繼續 ends its stop and promises no new join", async () => {
	await open({ play: () => ({ code: 1, out: "Error: base is red\n" }) });
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	await w.call({ do: "off", role: "boss" });
	const n = w.events.length;
	assert.deepEqual(await w.ship.press(hold(), "gui"), { error: "refused", reason: "ship is not on in web." });
	assert.equal(w.events.length, n);
	assert.deepEqual(await w.ship.press(go(lane().stop!.since), "gui"), { text: "The stop is over. ship is off here, so nothing new is joined." });
	assert.equal(lane().state, "idle");
});

test("on a list that is off no stop says that it goes on by itself, but for the time he gave", async () => {
	await open({ play: () => ({ code: 1, out: "Error: base is red\n" }) });
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	assert.deepEqual(lane().stop!.next, { is: "repair" });
	await w.ship.press(hold(undefined, { until: w.now + HOUR }), "gui");
	await w.call({ do: "off", role: "boss" });
	assert.deepEqual(lane().stop!.next, { is: "until", at: w.now + HOUR });
	w.now += HOUR;
	await w.settle();
	assert.deepEqual([lane().stop!.why.is, lane().stop!.next], ["base-red", { is: "press" }], "his time ended his pause; what sb stopped beneath it waits for him");
	assert.deepEqual(await w.ship.press(go(lane().stop!.since), "gui"), { text: "The stop is over. ship is off here, so nothing new is joined." });
	assert.equal(lane().state, "idle");
});

test("switching it off ends a stop for wrong settings, and it comes again with the list", async () => {
	await open();
	w.push({ ".straw-boss/ship.json": "{ nope" });
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	assert.deepEqual([lane().stop?.why.is, lane().stop?.next.is], ["settings", "repair"]);
	await w.call({ do: "off", role: "boss" });
	assert.equal(lane().state, "idle");
	w.push({ ".straw-boss/ship.json": '{ "gate": "true" }' });
	await w.on();
	w.push({ ".straw-boss/ship.json": "{ nope" });
	await w.entry("fix/b", { "b.txt": "two\n" });
	await w.settle();
	assert.equal(lane().stop?.why.is, "settings");
});

test("the lane that sb stopped goes on by his press; a stop that came during his pause shows first", async () => {
	await open({ play: () => "held" });
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	await w.ship.press(hold(), "gui");
	w.now += MIN;
	w.play = () => ({ code: 1, out: "Error: base is red\n" });
	w.release("true", { code: 1 });
	await w.settle();
	assert.equal(lane().stop!.his, true, "the join under his pause ends, and the base is red");
	const red = { since: w.now };
	assert.match(((await w.ship.press(go(lane().stop!.since), "gui")) as { text: string }).text, /^Your pause is over, but the lane is stopped: The base's own tests fail/);
	assert.deepEqual([lane().stop!.since, lane().stop!.why.is], [red.since, "base-red"]);
	w.play = () => ({ code: 0 });
	assert.match(((await w.ship.press(go(red.since), "gui")) as { text: string }).text, /^The lane goes on/);
});

test("settings that are wrong on the base are let go by their repair alone: his press is refused and says so", async () => {
	w = new ShipWorld({ ship: { gate: "test" } });
	await w.call({ do: "on", role: "boss" });
	w.push({ ".straw-boss/ship.json": "{ nope" });
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	assert.equal(lane().stop?.why.is, "settings");
	const n = mine().length;
	assert.deepEqual(await w.ship.press(go(lane().stop!.since), "gui"), { error: "refused", reason: "Repair .straw-boss/ship.json on main: the lane goes on by itself." });
	assert.equal(mine().length, n);
});

test("targets, allow, plan and answer come later: one plain sentence, and nothing is written", async () => {
	await open({ ship: { gate: [], targets: { test: { deploy: "true", read: "true" } } } });
	const n = w.events.length, press = (p: object) => w.ship.press({ repo: repo(), press: id(), ...p } as Press, "gui");
	for (const p of [{ act: "hold", on: "test" }, { act: "go", on: "test", since: w.now }, { act: "allow", id: "y1" }, { act: "plan", repo: "" }, { act: "answer", repo: "", id: "p1", yes: true }]) assert.deepEqual(await press(p), { error: "refused", reason: "This version of sb does not deploy to targets yet." }, JSON.stringify(p));
	assert.equal(w.events.length, n);
});

test("a repository sb does not know is not found, and an id that another press had is no press", async () => {
	await open();
	for (const repo of ["web", "../web", "__proto__", "constructor", ""]) assert.equal(((await w.ship.press({ ...hold(), repo: repo || "x" } as Press, "gui")) as { error: string }).error, "not_found", repo);
	const p = hold();
	await w.ship.press(p, "gui");
	assert.equal(((await w.ship.press(go(lane().stop!.since, p.press), "gui")) as { error: string }).error, "bad_request");
	assert.equal(mine().length, 1);
});

test("an agent's request over the socket is no press: it names no press and carries no door", async () => {
	await open();
	assert.equal((await w.call({ do: "press", role: "boss", press: id() })).ok, false);
	assert.ok((await w.call({ do: "hold", role: "boss", on: "lane", press: id(), door: "phone", mark: { press: id(), door: "phone" }, home: {} })).ok);
	assert.deepEqual(Object.keys(mine()[0]!).sort(), ["at", "by", "ev", "n", "on", "v", "why"]);
});

test("a press reads only in its own form", () => {
	w = new ShipWorld();
	const now = w.now, press = id(), read = (key: string, action: string, json: object) => readPress(key, action, { press, ...json });
	assert.deepEqual(read("web-1", "hold", { on: "lane", until: now + 1, by: "x" }), { act: "hold", repo: "web-1", press, on: "lane", until: now + 1 });
	assert.deepEqual(read("plan", "", {}), { act: "plan", repo: "", press });
	assert.deepEqual(read("answer", "", { id: "p1", yes: false }), { act: "answer", repo: "", press, id: "p1", yes: false });
	for (const [key, action] of [["web-1", ""], ["web-1", "merge"], ["web-1", "plan"], ["hold", ""], ["", ""], ["web-1", "constructor"]] as const) assert.equal(read(key, action, { on: "lane" }), undefined, `${key}/${action}`);
	const bad: [string, string, object][] = [
		["web-1", "hold", {}], ["web-1", "hold", { on: "" }], ["web-1", "hold", { on: "x".repeat(201) }], ["web-1", "hold", { on: ["lane"] }], ["web-1", "hold", { on: "lane", until: "14:00" }], ["web-1", "hold", { on: "lane", until: null }], ["web-1", "hold", { on: "lane", until: 1.5 }],
		["web-1", "go", { on: "lane" }], ["web-1", "go", { on: "lane", since: "1" }], ["web-1", "go", { since: 1 }], ["web-1", "allow", {}], ["answer", "", { id: "p1" }], ["answer", "", { yes: true }], ["answer", "", { id: "p1", yes: "true" }],
		...[undefined, "short", "x".repeat(65), `${press}\n`, 7, {}].map((p): [string, string, object] => ["plan", "", { press: p }]),
	];
	for (const [key, action, json] of bad) assert.equal(typeof read(key, action, json), "string", `${key}/${action} ${JSON.stringify(json)}`);
});

// ---- an id, and the hour it is kept

test("an old id on another act, another stop or another repository is no press, also after its answer is forgotten; on the same act it is done already", async () => {
	await open();
	const other = join(w.dir, "zeta"), p = hold();
	mkdirSync(other);
	git(other, "init", "-q", "-b", "main");
	for (const [k, v] of [["user.name", "Ann"], ["user.email", "ann@acme.example"], ["commit.gpgsign", "false"]]) git(other, "config", k!, v!);
	commit(other, { ".straw-boss/ship.json": '{ "gate": [] }' });
	assert.ok((await w.call({ do: "on", role: "boss", cwd: other })).ok);
	const zeta = w.ship.net()!.repos.find((r) => r.repo === "zeta")!.id, error = async (x: Press) => ((await w.ship.press(x, "gui")) as { error?: string }).error;
	await w.ship.press(p, "gui");
	const since = lane().stop!.since, back = go(since);
	w.now += MIN;
	await w.ship.press(back, "gui");
	await w.ship.press(hold(), "gui");
	w.now += HOUR;
	const n = mine().length, second = lane().stop!.since;
	assert.equal(await error(go(second, p.press)), "bad_request", "the id of a pause");
	assert.equal(await error(go(second, back.press)), "bad_request", "the id of a go that named another stop");
	assert.equal(await error({ ...p, repo: zeta } as Press), "bad_request", "the id of a press on another list");
	assert.equal(w.ship.net()!.repos.find((r) => r.id === zeta)!.lane.state, "idle");
	assert.deepEqual([mine().length, lane().state], [n, "stopped"], "nothing was done, and the page was not told it was");
	assert.deepEqual([await w.ship.press({ ...p }, "gui"), await w.ship.press(go(since, back.press), "gui")], [{ text: "It was done already." }, { text: "It was done already." }]);
	assert.equal(mine().length, n);
});

test("an answer is kept for an hour: a press that was refused is tried afresh after it", async () => {
	await open();
	const p = hold();
	await w.call({ do: "off", role: "boss" });
	const error = async () => ((await w.ship.press(p, "gui")) as { error?: string }).error;
	assert.equal(await error(), "refused");
	await w.call({ do: "on", role: "boss" });
	w.now += HOUR - 1;
	assert.equal(await error(), "refused");
	w.now += 1;
	assert.deepEqual(await w.ship.press(p, "gui"), PAUSED);
});

test("the ids in the record go after a day", () => {
	const at = Date.UTC(2027, 0, 4), event = (n: number, press: string, ms: number) => ({ v: 1 as const, n, at: ms, by: "boss", ev: "hold" as const, on: "lane", why: { is: "hold" as const }, press, door: "gui" as const });
	const s = fold(fold(EMPTY, event(1, "old", at)), event(2, "new", at + 2 * HOUR));
	assert.deepEqual(Object.keys(trim(s, at + 23 * HOUR).pressed!), ["old", "new"]);
	assert.deepEqual(Object.keys(trim(s, at + 25 * HOUR).pressed!), ["new"]);
});

test("a pause up to a time, sent again once that time is over, gets its first answer; a new one with such a time does not read", async () => {
	await open();
	const page = createShipPage(w.ship, { unattended: () => false }), body = { press: id(), on: "lane", until: w.now + 10 * MIN }, press = (json: object) => page.press(repo(), "hold", { ...json }, false);
	assert.deepEqual(await press(body), { status: 200, body: PAUSED });
	await w.later(11 * MIN);
	assert.equal(lane().state, "idle");
	assert.deepEqual(await press(body), { status: 200, body: PAUSED });
	for (const until of [w.now - 1, w.now, w.now + 400 * 24 * HOUR]) assert.equal((await press({ press: id(), on: "lane", until })).status, 400, String(until - w.now));
	assert.deepEqual([mine().length, lane().state], [1, "idle"]);
});

// ---- a stop of sb, his pause, and what comes between

test("his pause over a stop of sb: the old stop can no longer be named, the press on the pause brings it back as it was, and only a press that names it then lifts it", async () => {
	await open({ play: () => ({ code: 1, out: "Error: base is red\n" }) });
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	const red = lane().stop!, error = async (since: number) => ((await w.ship.press(go(since), "gui")) as { error?: string }).error;
	assert.deepEqual([red.why.is, red.told?.name], ["base-red", "lead-1"]);
	w.now += MIN;
	await w.ship.press(hold(), "gui");
	const pause = lane().stop!;
	assert.deepEqual([pause.his, pause.since, pause.why.is], [true, w.now, "hold"]);
	assert.equal(await error(red.since), "changed", "he names the stop under his pause");
	assert.deepEqual(lane().stop, pause);
	w.now += MIN;
	assert.match(((await w.ship.press(go(pause.since), "phone")) as { text: string }).text, /^Your pause is over, but the lane is stopped: The base's own tests fail/);
	assert.deepEqual(lane().stop, red, "the stop is as it was: its reason, its time and who was told");
	assert.equal(await error(pause.since), "changed", "another press on the pause does not reach the stop");
	assert.deepEqual(lane().stop, red);
	w.play = () => ({ code: 0 });
	assert.match(((await w.ship.press(go(red.since), "gui")) as { text: string }).text, /^The lane goes on/);
});

for (const typed of [false, true]) test(`the lane stops for another reason while git is asked: ${typed ? "a typed go" : "his press"} lifts nothing`, async () => {
	await open({ ship: { gate: ["true"], merge: "merge-it" }, play: (c) => (c === "true" ? { code: 0 } : { code: 75, out: "closed\n" }) });
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	for (let n = 0; n < 9; n++) await w.later(16 * MIN);
	assert.equal(lane().stop?.why.is, "not-now");
	w.play = () => "held";
	await w.later(16 * MIN);
	assert.deepEqual(w.running, ["merge-it"]);
	// The next fetch, which is the one of `go`, waits until the folder `open` is there; those after it do not.
	const at = (name: string) => join(w.dir, name), script = at("upload-pack.sh");
	writeFileSync(script, `if rmdir '${at("armed")}' 2>/dev/null; then mkdir '${at("in")}'; n=0; while [ ! -d '${at("open")}' ] && [ $n -lt 3000 ]; do sleep 0.02; n=$((n + 1)); done; fi\nexec git upload-pack "$@"\n`);
	git(w.root, "config", "remote.origin.uploadpack", `sh '${script}'`);
	mkdirSync(at("armed"));
	const before = lane().stop!.since, going = typed ? w.call({ do: "go", role: "boss" }) : w.ship.press(go(before), "gui");
	await until(() => existsSync(at("in")), "the fetch of go", 60_000);
	w.now += MIN;
	w.release("merge-it", { code: 1, out: "error: no rights\n" });
	await w.settle();
	assert.equal(lane().stop?.why.is, "merge-failed");
	mkdirSync(at("open"));
	const got = await going;
	if (typed) assert.deepEqual(got, { ok: false, error: "The lane has stopped for another reason since: The merge command failed: error: no rights. Another go starts it again." });
	else assert.equal((got as { error?: string }).error, "changed");
	assert.deepEqual([lane().stop?.why.is, mine().length], ["merge-failed", 0]);
});

// ---- what the page reads

test("without a repository that used ship there is no list; one that was asked, is on or was switched off is there", async () => {
	w = new ShipWorld({ ship: { gate: [] } });
	assert.equal(w.ship.net(), undefined);
	const { dir } = w.branch("fix/a", { "a.txt": "two\n" });
	await w.review(dir);
	assert.equal(w.ship.net(), undefined, "a review alone is no use of ship");
	await w.call({ cwd: dir });
	assert.equal(w.ship.net()!.repos[0]!.on, "asked");
	await w.on();
	assert.equal(w.ship.net()!.repos[0]!.on, "on");
	await w.call({ do: "off", role: "boss" });
	assert.equal(w.ship.net()!.repos[0]!.on, "off");
});

test("a repository of a project on trains is in the list only while it is on", async () => {
	await open();
	write(w.root, { ".straw-boss/apps.json": JSON.stringify({ version: 1, apps: [{ name: "shop", dir: ".", integration: { base: "main" } }] }) });
	await w.settle();
	assert.equal(w.ship.net()!.repos[0]!.on, "on");
	await w.call({ do: "off", role: "boss" });
	assert.equal(w.ship.net(), undefined, "it is with the trains again");
	rmSync(join(w.root, ".straw-boss/apps.json"));
	await w.settle();
	assert.equal(w.ship.net()!.repos[0]!.on, "off");
});

test("time alone makes nothing new: the view stays as it is until something happens", async () => {
	await open();
	await w.ship.press(hold(), "gui");
	const first = JSON.stringify(w.ship.net()), at = w.now;
	for (const ms of [2000, MIN, 5 * HOUR]) { w.now += ms; assert.equal(JSON.stringify(w.ship.net()), first, `${ms} ms later`); }
	assert.equal(w.ship.net()!.repos[0]!.readAt, at);
	await w.ship.press(go(at), "gui");
	assert.deepEqual([w.ship.net()!.repos[0]!.readAt, w.ship.net()!.repos[0]!.lane.state], [w.now, "idle"], "a change is a new reading");
	w.live = [];
	await w.entry("fix/a", { "a.txt": "two\n" });
	const gone = JSON.stringify(w.ship.net());
	w.live = ["main-1"];
	assert.notEqual(JSON.stringify(w.ship.net()), gone, "an owner who is there again shows");
});

test("the time sb tries again stands still until it has come", async () => {
	await open({ remote: false });
	write(w.root, { "b.txt": "his own work\n" });
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	await w.later(HOUR);
	await w.later(HOUR + MIN);
	const next = () => { const n = lane().stop!.next; assert.equal(n.is, "until"); return (n as { at: number }).at; }, first = next(), start = w.now;
	assert.equal(first, start + 15 * MIN);
	for (const min of [1, 7, 14]) { w.now = start + min * MIN; assert.equal(next(), first, `${min} min`); }
	w.now = first;
	assert.equal(next(), first + 15 * MIN);
	w.now = first + 50 * MIN;
	assert.equal(next(), first + 60 * MIN);
});

// ---- the end of a log

/** A world with one run that is over; its log is ours to write. */
async function ran() {
	await open();
	await w.entry("fix/a", { "a.txt": "two\n" });
	await w.settle();
	const run = w.ran.at(-1)!.run;
	return { run, file: join(w.home, "runs", run, "out.log"), log: (id = run) => w.ship.log(repo(), id) };
}

test("a log is the end of it, as plain text", async () => {
	const { run, file, log } = await ran();
	writeFileSync(file, "one\r\n\u001b[31mred\u001b[0m \u001b]0;title\u0007two\u0000\u0008\n\n10%\r100%\n\u202etxt.\u2066exe x\n");
	assert.deepEqual(log(), { run, command: "true", lines: ["one", "red two", "10%", "100%", "txt.exe x"] });
	writeFileSync(file, Array.from({ length: 5000 }, (_, i) => `line ${i}`).join("\n"));
	assert.deepEqual([log()!.lines.length, log()!.lines[0], log()!.lines.at(-1)], [LOG_LINES, `line ${5000 - LOG_LINES}`, "line 4999"]);
	writeFileSync(file, `${"界".repeat(400)}\n`.repeat(400));
	const long = log()!.lines;
	assert.ok(long.length > 50 && long.join("\n").length <= LOG_BYTES && Buffer.byteLength(long.join("\n")) <= LOG_BYTES && long.every((l) => l.length <= 300));
});

test("a log of 50 MB is read at its end alone", async () => {
	const { file, log } = await ran(), fd = openSync(file, "w");
	try { ftruncateSync(fd, 50 << 20); writeSync(fd, "\nlast but one\nthe end\n", 50 << 20); } finally { closeSync(fd); }
	const before = process.memoryUsage().arrayBuffers, lines = log()!.lines;
	assert.deepEqual(lines, ["last but one", "the end"]);
	assert.ok(process.memoryUsage().arrayBuffers - before < 2 << 20, "the whole file was never in memory");
});

test("a log that is no longer kept is gone; a run that has written nothing yet is not", async () => {
	const { run, file, log } = await ran();
	rmSync(file);
	assert.deepEqual(log(), { run, command: "true", lines: [], gone: true });
	w.play = () => "held";
	await w.entry("fix/b", { "b.txt": "two\n" });
	await w.settle();
	const last = w.ran.at(-1)!.run;
	assert.notEqual(last, run);
	assert.deepEqual(log(last), { run: last, command: "true", lines: [] });
});

test("repo and run are ids that sb gave: nothing else opens a file", async () => {
	const { run } = await ran(), at = repo(), secret = join(w.home, "runs", "out.log");
	writeFileSync(secret, "secret\n");
	writeFileSync(join(w.home, "out.log"), "secret\n");
	for (const bad of ["", ".", "..", "../runs", `../${at}/runs/${run}`, `${run}/../${run}`, `${run}\u0000`, "__proto__", "constructor", "toString", encodeURIComponent(run + "/"), "x".repeat(5000)]) assert.equal(w.ship.log(at, bad), undefined, bad.slice(0, 40));
	for (const bad of ["", ".", "..", "web", `./${at}`, `${at}/`, `../ship/${at}`, "__proto__", "constructor"]) assert.equal(w.ship.log(bad, run), undefined, bad);
	assert.ok(w.ship.log(at, run));
	assert.ok(existsSync(secret) && readFileSync(secret, "utf8") === "secret\n");
});

test("the end of a log is there whatever its lines are: a line longer than what is read, or a bar that only returns", async () => {
	const { run, file, log } = await ran();
	for (const [what, text, words] of [["a long line", `${"x".repeat(300 << 10)}\n`, /^x+$/], ["a bar", `${"step 7 of 9 failed\r".repeat(20_000)}\n`, /^step 7 of 9 failed$/], ["a long line, then nothing", `${"y".repeat(300 << 10)}\r\n\n`, /^y+$/]] as const) {
		writeFileSync(file, text);
		const lines = log()!.lines;
		assert.ok(lines.length > 0 && lines.every((l) => words.test(l)), `${what}: ${JSON.stringify(lines).slice(0, 80)}`);
		assert.match(wordOf(w.home, run, true)!, words, `${what}: the reason`);
	}
	writeFileSync(file, Array.from({ length: 250 }, (_, i) => `${i}: ${"z".repeat(1500)}`).join("\n"));
	const lines = log()!.lines;
	assert.ok(lines.length > 100 && lines.every((l) => /^\d+: z/.test(l)), "a piece of a line that was cut is no line");
});

test("a credential in a log reaches neither the page nor the reason of a stop; commits and paths stay", async () => {
	const { run, file, log } = await ran(), token = `ghp_${"a1B2".repeat(8)}`, body = Array.from({ length: 3 }, (_, i) => `${i}Ab${"cD3e".repeat(15)}`).join("\n"), sha = "0123456789abcdef".repeat(3).slice(0, 40);
	writeFileSync(file, `commit ${sha} in /srv/web/src/a.ts\nGITHUB_TOKEN=${token}\nlogin\u001b[1m pass\u001b[0mword=hunter2\n-----BEGIN PRIVATE KEY-----\n${body}\nshort==\n-----END PRIVATE KEY-----\n${"-".repeat(290)} ${token}\n${"-".repeat(32)} ${`${token},`.repeat(40)}\nError: 401 for token=${token}\n`);
	const shown = JSON.stringify(log()), word = wordOf(w.home, run, true)!;
	for (const secret of [token, token.slice(0, 9), "hunter2", "cD3ecD3e", "short=="]) assert.ok(!shown.includes(secret), secret);
	assert.deepEqual(log()!.lines.slice(0, 1), [`commit ${sha} in /srv/web/src/a.ts`]);
	assert.match(word, /^Error: 401 for /);
	assert.ok(!word.includes("a1B2"));
});

test("a look reads the runs once, however many entries there are", () => {
	const look = (entries: number) => {
		let reads = 0, s = EMPTY;
		for (let n = 1; n <= entries; n++) s = fold(s, { v: 1, n, at: n, by: "session:main-1", ev: "ready", entry: `e${n}`, branch: `fix/${n}`, head: String(n), base: "b", title: `Change ${n}`, tickets: [], owner: { session: "main-1" }, files: 1, lines: 1, tier: "light", tierWhy: "small", seen: {} });
		s = fold(s, { v: 1, n: entries + 1, at: 0, by: "sb", ev: "run", run: "r1", kind: "guard", of: "e2", head: "2", step: "lint" });
		const v = viewOf({ ...s, runs: new Proxy(s.runs, { ownKeys: (runs) => (reads++, Reflect.ownKeys(runs)) }) }, { id: "web-00000000", name: "web", now: 0, nameOf: () => undefined });
		assert.deepEqual(v.entries.filter((e) => e.guarding).map((e) => e.id), ["e2"]);
		return reads;
	};
	assert.equal(look(200), look(2));
});
