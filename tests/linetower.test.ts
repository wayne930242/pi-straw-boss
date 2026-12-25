import assert from "node:assert/strict";
import { mkdtempSync, readdirSync } from "node:fs";
import { join as path } from "node:path";
import { test } from "node:test";
import { header } from "../src/header.ts";
import type { Pane, Session } from "../src/herdr.ts";
import { boardResult } from "../src/boardlevels.ts";
import { briefLines, type LineReading, linesIn, readLines } from "../src/lineboard.ts";
import { askClosed, attach, join, start } from "../src/lineops.ts";
import { lineOf, type Table, type TurnRequest } from "../src/lines.ts";
import { runTool, type ToolHost } from "../src/server/runtools.ts";
import { towerLine, type TowerLineArgs } from "../src/linetool.ts";
import { BRIEF_MAX, type BriefInput, buildBrief, LOCAL_TOOLS } from "../src/server/towerbrief.ts";
import { createGate, type Intake } from "../src/server/towergate.ts";
import { readBook } from "../src/server/logbook.ts";
import type { Slot } from "../src/server/record.ts";
import { turnMark } from "../src/turnmark.ts";

// What a tower sees of the resource lines and does with them: `tower_line`, `board_read {only: "lines"}`, its brief, and the answer to a heads-up that names a line (docs/specs/2026-12-23-baton.md, stage 2). On real files.

const MIN = 60_000;
function world() {
	const state = mkdtempSync(path(process.env.SB_TEST_ROOT!, "linetower-")), line = (name = "box2") => lineOf(state, name, {}), change = <T>(work: (t: Table) => T, name?: string) => line(name).change(work)!.done;
	const add = (what: string, over: Partial<TurnRequest> = {}, name = "box2") => {
		const session = over.session ?? `s-${what}`, by = { session, pid: process.pid, owns: (h: string) => h === session };
		return change((t) => join(t, name, { what, key: what, session, name: session, est: { low: 10 * MIN, high: 20 * MIN }, cap: 30 * MIN, tier: "normal", head: "", ...over }, by, Date.now()), name).id;
	};
	const begin = (session: string, id: string) => change((t) => start(t, "box2", { session, pid: process.pid, owns: (h) => h === session }, id, Date.now()));
	const entry = (id: string) => change((t) => t.find(id)?.entry);
	return { state, line, change, add, begin, entry, names: () => line().look().waiters.map((x) => x.entry.what), rows: () => readLines(state, {}), tool: (args: TowerLineArgs) => towerLine({ open: line, names: () => readLines(state, {}).map((r) => r.look.line), now: Date.now, workspace: "wA" }, args) };
}

test("tower_line does each of its ops on an existing line, and says what is missing; it makes no line", async () => {
	const w = world(), held = w.add("hold");
	w.begin("s-hold", held);
	assert.equal((await w.tool({ line: "box2", op: "width", width: 2 })).text, "2 turns at once on box2.");
	assert.equal(w.line().look().width, 2);
	await w.tool({ line: "box2", op: "width", width: 1 });
	const a = w.add("a"), b = w.add("b");
	assert.match((await w.tool({ line: "box2", op: "order", entry: b, before: a })).text, /«b» goes before «a» on box2: «b», «a»\.$/);
	assert.deepEqual(w.names(), ["b", "a"]);
	await w.tool({ line: "box2", op: "pause", why: "release of 1.68", until: "45m" });
	const p = w.line().look().pause!;
	assert.deepEqual([p.why, p.by, Math.round((p.until! - Date.now()) / MIN)], ["release of 1.68", "wA", 45]);
	assert.match((await w.tool({ line: "box2", op: "pause", why: "until the disk is replaced" })).text, /without an until you are asked again in 30 minutes/);
	assert.equal(w.line().look().pause!.until, undefined);
	assert.equal((await w.tool({ line: "box2", op: "resume" })).text, "box2 goes on.");
	await w.tool({ line: "box2", op: "cap", entry: held, cap: "2h" });
	assert.equal(w.entry(held)!.cap, 120 * MIN);
	await w.tool({ line: "box2", op: "yield", why: "ws02 is down" });
	assert.match(w.entry(held)!.news!, /asks «hold»/);
	await w.tool({ line: "box2", op: "suggest", entries: [a, b], why: "both gate MP-1" });
	assert.match(w.entry(b)!.news!, new RegExp(`turn attach ${b} --to ${a}`));
	await w.tool({ line: "box2", op: "drop", entry: a, why: "the branch is gone" });
	assert.ok(!w.names().includes("a"));
	for (const [args, why] of [[{ line: "box9", op: "resume" }, /No line "box9"\. The lines: box2/], [{ line: "box2", op: "stop" }, /^Error: op: order, pause/], [{ line: "box2", op: "pause" }, /pause needs why/], [{ line: "box2", op: "pause", why: "x", until: "soon" }, /until soon is no time ahead/], [{ line: "box2", op: "drop", entry: b }, /drop needs why/], [{ line: "box2", op: "width", width: 0 }, /1 to 64/], [{ line: "box2", op: "cap", entry: held, cap: "long" }, /cap needs a time/]] as const) await assert.rejects(w.tool(args as TowerLineArgs), why);
});

test("board_read only lines shows every line as turn list does, with ids and related entries; a remote turn and a teammate's board show none", async () => {
	const w = world(), held = w.add("hold", {}, "db-main");
	w.add("gate 1", { project: "web", key: "gate" }); w.add("gate 2", { project: "web", key: "gate" }); w.add("gate 3", { project: "web", key: "gate" });
	const read = async (over: object = {}, scope: "all" | "remote" = "all") => (await boardResult({ dir: path(w.state, "board"), now: Date.now(), net: { sessions: [], ps: [] }, link: { boards: async () => [], remoteScope: () => undefined }, scope, lines: w.rows, ...over }, { only: "lines" }, { towers: async () => [] })).details as { lines?: string[]; related?: string[] };
	const { lines, related } = await read();
	assert.deepEqual(lines!.filter((l) => !l.startsWith(" ")), ["box2: 2 in line", "db-main: in use"]);
	assert.ok(lines!.some((l) => l.includes(held)));
	assert.match(related!.join("\n"), /^box2: «gate 2» \([0-9a-f]+, s-gate 2\) and «gate 3» \([0-9a-f]+, s-gate 3\) both run gate of web$/);
	assert.equal((await read({ link: { boards: async () => [], remoteScope: () => ({ teams: ["t"] }) } })).lines, undefined);
	assert.equal((await read({}, "remote")).lines, undefined);
});

test("a tower run's board_read shows a line as its own tower_line just left it, not as the server's last look had it", async () => {
	const w = world(), held = w.add("hold"), [a, b] = [w.add("a"), w.add("b")];
	w.begin("s-hold", held);
	const host = { boardDir: path(w.state, "board"), now: Date.now, identity: "sb-tower-wa", who: { id: "r1", workspace: "wA", kind: "local" }, reach: { read: async () => ({ sessions: [], ps: [] }) }, requests: new Map(), lines: ((stale) => () => stale)(w.rows()) } as unknown as ToolHost;
	const shown = async () => (JSON.parse((await runTool(host, "local", "board_read", { only: "lines", scope: "local" })).text) as { lines: string[] }).lines.filter((l) => /^ +\d\./.test(l)).map((l) => /«(.)»/.exec(l)![1]).join(" ");
	assert.equal(await shown(), "a b");
	await w.tool({ line: "box2", op: "order", entry: b, before: a });
	assert.equal(await shown(), "b a");
});

test("the tower's brief names the lines in use and the pairs one run could serve, and leaves out the idle ones", () => {
	const w = world(), base: BriefInput = { label: "Alpha", workspace: "wA", head: "Alpha", woken: "09:41", counts: {}, identity: "sb-tower-wa", mains: [], obligations: [], digest: [], flags: [], tools: LOCAL_TOOLS };
	w.change((t) => t.configure({ width: 1 }), "idle");
	const held = w.add("hold");
	w.begin("s-hold", held);
	const one = w.add("gate 1", { project: "web", key: "gate" }), two = w.add("gate 2", { project: "web", key: "gate" });
	const text = buildBrief({ ...base, lines: briefLines(w.rows(), Date.now()) });
	assert.match(text, /Resource lines in use \(you own them, tower_line; [^\n]*\n- box2: «hold», 0 s of 10–20 min, cap 30 min; waiting: «gate 1» in 10–20 min, «gate 2» in 20–40 min\n- one run may serve both on box2: «gate 1» [^\n]* both run gate of web \(tower_line suggest; they decide\)\n/);
	assert.doesNotMatch(text, /idle/);
	assert.doesNotMatch(buildBrief({ ...base, lines: briefLines([], Date.now()) }), /Resource lines/);
	w.change((t) => attach(t, "box2", { session: "s-gate 2", pid: process.pid, owns: () => true }, two, one, Date.now()));
	assert.doesNotMatch(briefLines(w.rows(), Date.now()).join("\n"), /one run may serve/, "they agreed already");
	assert.ok(buildBrief({ ...base, lines: Array.from({ length: 30 }, (_, n) => `line${n}: ${"x".repeat(900)}`), note: { text: "n".repeat(5000), age: "1m" }, memory: "m".repeat(6000) }).length <= BRIEF_MAX);
});

// ---- the heads-up

const at = (id: string, ws = "wA", pane = `${ws}:p-${id}`): Session => ({ id, name: `${id}-main`, herdrLocation: { status: "idle", workspace: { id: ws, label: ws }, tab: { id: `${ws}:t1`, label: "work" }, paneId: pane } });
function gate(state: string, lines: () => LineReading[]) {
	const slot: Slot = { stateDir: state, herdr: "/default.sock", primary: true, hash: "0".repeat(16), slot8: "00000000", dir: state }, sent: string[] = [], notes: string[] = [], g = createGate({ slot, now: Date.now, log: () => {}, notice: () => true, lines });
	let n = 0;
	const people = ["a", "b"].map((x) => at(x));
	/** One `call_tower` with `why: shared`: whether it woke a run, the note the run got, and the answer the sender got. */
	return async (from: Session, body: string) => {
		const before = { sent: sent.length, notes: notes.length };
		let queued = 0;
		const i = { record: { workspace: "wA", label: "Alpha", name: "tower", id: "sb-tower-wa", pane: "", tab: "", seq: 0 }, client: { send: async (_to: string, o: { text: string }) => (sent.push(o.text), { id: "x", delivered: true }) }, read: async () => ({ sessions: people, ps: people.map((p) => ({ pane_id: p.herdrLocation!.paneId!, tab_id: "wA:t1", agent: "pi", tokens: { sb_role: "main" } }) as unknown as Pane) }), queue: (note?: string) => { queued++; if (note) notes.push(note); }, seen: () => {} } as unknown as Intake;
		const text = `${header({ from: { name: from.name!, id: from.id, role: "main" }, kind: "call_tower", scope: "workspace", to: [], reply: false, why: "shared" })} ${body}`;
		await g.take(i, from, { id: `m${++n}`, content: { text } } as never);
		await new Promise((r) => setImmediate(r));
		return { woke: queued > 0, note: notes.slice(before.notes).join("\n"), answer: sent.slice(before.sent).join("\n").replace(/^\[[^\]]*\] /, "") };
	};
}

test("a heads-up on a resource that has a line is answered with the line and how to join it, wakes no tower even beside another heads-up on it, and is refused nothing", async () => {
	const w = world(), call = gate(w.state, w.rows), held = w.add("hold");
	w.begin("s-hold", held);
	const first = await call(at("a"), "restoring the dump on box2 until 14:30, ~20 min");
	assert.equal(first.woke, false);
	assert.match(first.answer, /^sb: box2 has a line: whoever is next goes when the one before ends, so join it instead of naming a time\. A command: `[^`]*turn run --line box2 --what "…" --est 10-20m -- PROGRAM` in MonitorCreate; other work: `[^`]*turn join --line box2 [^`]*`, and sb wakes you at your turn\. Now: box2: «hold», 0 s of 10–20 min, cap 30 min\. Your heads-up is recorded and nothing is refused\.$/);
	const second = await call(at("b"), "gating MP-1 on box2 for 1h");
	assert.deepEqual([second.woke, second.answer.startsWith("sb: box2 has a line")], [false, true], "the line keeps the two apart, not the tower");
	assert.deepEqual(readBook(w.state, Date.now()).entries.map((e) => e.kind), ["heads-up", "heads-up"]);
	assert.equal((await call(at("a"), "migrating db-main1 for 1h")).answer.includes("line"), false, "no line, the answer as before");
	const clash = await call(at("b"), "db-main1 restore on box2 for 1h");
	assert.equal(clash.woke, true, "another resource still clashes");
	assert.match(clash.answer, /^sb: box2 has a line/);
	w.add("uat", { session: "a" });
	assert.doesNotMatch((await call(at("a"), "using box2 for the UAT for 1h")).answer, /has a line/, "it is in the line already");
});

test("a session that is in the line already is told its place or its turn, never to go ahead; a subagent too", async () => {
	const w = world(), call = gate(w.state, w.rows), held = w.add("hold");
	w.begin("s-hold", held);
	const mine = w.add("uat", { session: "a" });
	const waits = await call(at("a"), "I start the UAT on box2 now, ~1h");
	assert.equal(waits.answer, `sb: you are in the line box2 already: «uat» (${mine}) is 1st in line, forecast: in 10–20 min. Your heads-up is recorded and nothing is refused.`);
	w.add("child", { session: "run-1", to: "b" });
	assert.match((await call(at("b"), "gating on box2 for 1h")).answer, /^sb: you are in the line box2 already: «child» \([0-9a-f]+\) is 2nd in line/);
	w.change((t) => void t.out(t.find(held)!.entry, 1));
	w.change(() => {});
	assert.match((await call(at("a"), "using box2 for 2h")).answer, new RegExp(`^sb: your turn on box2 is here: «uat», \`[^\`]*turn start ${mine}\` takes it\\.`));
	w.begin("a", mine);
	assert.match((await call(at("a"), "using box2 for 3h")).answer, new RegExp(`^sb: you have the turn on box2: «uat» \\(${mine}\\)\\.`));
});

test("a heads-up names a line as a host, a database, a port or `line: name`; a word that happens to be a line's name does not", () => {
	const w = world();
	for (const name of ["test", "5432", "db-main", "staging"]) w.add(`x ${name}`, {}, name);
	const named = (text: string) => linesIn(text, w.rows()).map((r) => r.look.line);
	for (const text of ["I test the import on my branch until 14:30", "deploying to staging for 1h", "the test database is slow", "inline test of the parser"]) assert.deepEqual(named(text), [], text);
	for (const [text, line] of [["restoring db-main", "db-main"], ["dump of localhost:5432", "5432"], ["migrating on db-main:1433", "db-main"], ["line: test\nI need it", "test"], ["the line staging for 1h", "staging"], ["restore of database test", "test"], ["on host staging", "staging"]] as const) assert.deepEqual(named(text), [line], text);
});

test("tower_line removes a line nobody is in, with its times, and no other", async () => {
	const w = world(), id = w.add("uat"), left = w.change((t) => t.find(id)!.entry);
	await assert.rejects(w.tool({ line: "box2", op: "remove" }), /«uat» .*is on box2/);
	w.begin("s-uat", id);
	w.change((t) => { t.keep(left, "done", MIN); t.out(left, 1); });
	assert.equal(w.line().past().length, 1);
	assert.equal((await w.tool({ line: "box2", op: "remove" })).text, "The line box2 is gone; the next turn on it makes it anew.");
	assert.deepEqual([w.rows(), readdirSync(path(w.state, "locks", "lines"))], [[], []]);
	w.add("again");
	assert.deepEqual([w.line().past(), w.rows().length], [[], 1]);
});

test("a request about a line, named in the first line, wakes the tower with the line as it is; a line that is only mentioned does not", async () => {
	const w = world(), call = gate(w.state, w.rows), id = w.add("hold"), asked = await call(at("a"), "line: box2\nplease put MP-7 first, the boss waits for it");
	assert.equal(asked.woke, true);
	assert.match(asked.note, new RegExp(`^A request about a resource line, yours to decide with tower_line; answer its sender\\. Now:\\nbox2: [^]*«hold»[^]*${id}`));
	assert.equal(asked.answer, "", "the tower answers");
	assert.equal((await call(at("a"), "the line box2 is long today")).woke, false);
	assert.equal((await call(at("a"), "line: box9\nplease")).woke, false, "no such line");
	assert.deepEqual(linesIn("push to box2-old and mybox2", w.rows()), [], "whole words only");
});

test("a todo that is closed while its entry waits: its session is asked once whether to drop the entry; the todo is only read, and a moved one is not closed", async () => {
	const w = world(), held = w.add("hold"), events = new Map<string, (data: unknown) => void>();
	w.begin("s-hold", held);
	const one = w.add("one", { todo: "t_aaaaaaaaaa", title: "MP-1" }), two = w.add("two", { todo: "t_bbbbbbbbbb" }), seen: string[][] = [];
	turnMark({ on: () => {}, events: { on: (name: string, h: (data: unknown) => void) => void events.set(name, h) } } as never, { env: {}, bossTurn: () => false, closed: (uids) => void seen.push([...uids]) });
	const tasks = [{ uid: "t_aaaaaaaaaa", status: "completed" }, { uid: "t_bbbbbbbbbb", status: "deleted", moved: { to: "x" } }, { uid: "t_cccccccccc", status: "in_progress" }], before = JSON.stringify(tasks);
	for (let i = 0; i < 2; i++) events.get("todo:changed")!({ v: 1, tasks });
	assert.deepEqual(seen, [["t_aaaaaaaaaa"]]);
	for (let i = 0; i < 2; i++) await askClosed([w.line()], new Set(seen[0]));
	assert.equal(w.entry(one)!.news, `the todo «MP-1» of your «one» (${one}) is closed, and the entry still waits on box2. Not needed any more? \`cli.mjs turn end ${one}\` drops it. No answer keeps its place.`);
	assert.deepEqual([w.entry(two)!.news, w.names(), JSON.stringify(tasks)], [undefined, ["one", "two"], before]);
});
