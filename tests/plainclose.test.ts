import assert from "node:assert/strict";
import { get } from "node:http";
import { test } from "node:test";
import { createCloser } from "../src/closer.ts";
import { createControl } from "../src/control.ts";
import { type Gui, startGui } from "../src/gui.ts";
import type { HerdrCall, Pane } from "../src/herdr.ts";
import { ROUTES, routeOf, verdictOf } from "../src/operateroutes.ts";
import { createPlainClose } from "../src/plainclose.ts";
import { createPlainPanes } from "../src/plainpanes.ts";
import { parseTtys, type Proc, runningOn, type TtyReading } from "../src/shellidle.ts";
import { bundle } from "./gui-fakes.ts";

// Closing an idle terminal with one press (docs/specs/2026-12-24-ade.md §4): what counts as idle, what the snapshot says of it, and that the server reads it again before it closes anything.

// --- the rule, on readings of real terminals -------------------------------------------------------------------------------------------------------------------------

const TTY = 9, SH = 100;
const proc = (pid: number, name: string, over: Partial<Proc> = {}): Proc => ({ tty: TTY, pid, ppid: SH, pgid: pid, tpgid: SH, name, ...over });
const shell = (over: Partial<Proc> = {}) => proc(SH, "zsh", { ppid: 50, ...over });
const reading = (procs: Proc[], raw = true): TtyReading => ({ procs, raw: new Set(raw ? [TTY] : []) });
const cases: [string, TtyReading | undefined, string | undefined][] = [
	["at its prompt, with or without a text typed and not sent", reading([shell()]), undefined],
	["a program in front", reading([shell({ tpgid: 200 }), proc(200, "sleep", { tpgid: 200 })], false), "sleep"],
	["a job in the background", reading([shell(), proc(200, "sleep")]), "sleep"],
	["a stopped job", reading([shell(), proc(200, "vim")]), "vim"],
	["a disowned job", reading([shell(), proc(200, "node")]), "node"],
	["a job whose subshell ended: it hangs on init, but is no shell", reading([shell(), proc(200, "sleep", { ppid: 1 })]), "sleep"],
	["exec: the shell's pid is another program", reading([proc(SH, "vim", { ppid: 50 })]), "vim"],
	["a shell in the shell", reading([shell({ tpgid: 200 }), proc(200, "sh", { tpgid: 200 })]), "sh"],
	["a loop of the shell's own: nothing else runs, but its line editor is off", reading([shell()], false), "zsh"],
	["another group in front, with nothing in it to see", reading([shell({ tpgid: 300 })]), "zsh"],
	["the prompt's helpers: gitstatusd and copies of the shell, let go", reading([shell(), proc(200, "gitstatusd-darwi", { ppid: 201, pgid: 201 }), proc(201, "zsh", { ppid: 1 }), proc(202, "zsh", { ppid: 1, pgid: 201 })]), undefined],
	["a loop of the shell let go, on a terminal without gitstatusd: only a prompt that has one leaves copies of the shell", reading([shell(), proc(201, "zsh", { ppid: 1 })]), "zsh"],
	["beside gitstatusd such a copy in a group of its own is the prompt's", reading([shell(), proc(200, "gitstatusd-darwi", { ppid: 201, pgid: 201 }), proc(201, "zsh", { ppid: 1 }), proc(210, "zsh", { ppid: 1 })]), undefined],
	["a helper's group with a program in it is none", reading([shell(), proc(201, "zsh", { ppid: 1 }), proc(202, "make", { ppid: 201, pgid: 201 })]), "make"],
	["a copy of the shell that still hangs on it", reading([shell(), proc(200, "zsh")]), "zsh"],
	["the program is named, not the shell that waits for it", reading([shell(), proc(200, "bash"), proc(201, "npm", { ppid: 200, pgid: 200 })]), "npm"],
	["another terminal's programs say nothing", reading([shell(), proc(200, "vim", { tty: 8 })]), undefined],
	["the shell is gone", reading([proc(200, "vim")]), ""],
	["nothing could be read", undefined, ""],
];
for (const [name, seen, want] of cases) test(`runs: ${name}`, () => assert.equal(runningOn(SH, seen), want));
test("runs: a terminal whose shell nobody told", () => assert.equal(runningOn(undefined, reading([shell()])), ""));

test("a reading that was cut short, or holds a line nobody understands, is none", () => {
	const whole = "9 100 50 100 100 zsh\n9 200 100 200 100 my prog\nraw 9\n";
	assert.deepEqual(parseTtys(whole), { procs: [shell(), proc(200, "my prog")], raw: new Set([9]) });
	assert.deepEqual(parseTtys("9 100 50 100 100 zsh\nraw \n")!.raw, new Set());
	assert.equal(parseTtys(whole.slice(0, -6)), undefined);
	assert.equal(parseTtys("9 100 zsh\nraw 9\n"), undefined);
	assert.equal(parseTtys(""), undefined);
});

// --- the snapshot and the press ----------------------------------------------------------------------------------------------------------------------------------------

/** A Herdr with panes, each the terminal of a shell whose pid and tty are its number, and what runs there. */
function world(n = 3, workspace = (_: number) => "wA") {
	const panes: Pane[] = Array.from({ length: n }, (_, i) => ({ pane_id: `p${i + 1}`, tab_id: "t", workspace_id: workspace(i + 1), terminal_id: `term${i + 1}`, cwd: `/work/${i + 1}` }));
	const busy = new Map<number, string>(), calls: string[] = [], asked: number[][] = [], closed: string[] = [], seam: { hold?: () => Promise<unknown>; fails?: boolean; before?: (method: string) => void } = {};
	let now = 0, ids = 0;
	const call: HerdrCall = async (method, params) => {
		seam.before?.(method);
		const id = String(params.pane_id ?? "");
		calls.push(`${method} ${id}`.trim());
		if (method === "pane.list") return { panes: structuredClone(panes) };
		const at = panes.findIndex((p) => p.pane_id === id);
		if (at < 0) throw new Error("pane_not_found");
		if (method === "pane.process_info") return { process_info: { pane_id: id, shell_pid: Number(id.slice(1)) } };
		closed.push(id);
		panes.splice(at, 1);
		return {};
	};
	const read = async (shells: number[]) => {
		asked.push(shells);
		await seam.hold?.();
		if (seam.fails) return undefined;
		return { procs: shells.flatMap((pid) => [{ tty: pid, pid, ppid: 1, pgid: pid, tpgid: pid, name: "zsh" }, ...(busy.has(pid) ? [{ tty: pid, pid: pid + 1000, ppid: pid, pgid: pid + 1000, tpgid: pid, name: busy.get(pid)! }] : [])]), raw: new Set(shells) };
	};
	const plain = createPlainPanes(() => `id${++ids}`, (p) => closer.idle(p));
	const closer = createPlainClose({ call, read, get: (id) => plain.get(id), now: () => now });
	const rows = () => plain.read(panes, new Set(["wA", "wB"]));
	const look = async () => (rows(), await closer.look(plain.refs()), rows());
	return { panes, busy, calls, asked, closed, seam, plain, closer, rows, look, pass: (ms: number) => void (now += ms) };
}
const idle = (rows: { name: string; idle?: true }[]) => rows.filter((r) => r.idle).map((r) => r.name);

test("the snapshot says of an idle terminal that it can be closed, and of any other nothing: not that something runs, nor what", async () => {
	const w = world();
	w.busy.set(2, "vim");
	assert.deepEqual(idle(w.rows()), [], "nothing is said before the first look");
	const rows = await w.look();
	assert.deepEqual(rows, [{ id: "id1", ws: "wA", name: "1", dir: "/work/1", idle: true }, { id: "id2", ws: "wA", name: "2", dir: "/work/2" }, { id: "id3", ws: "wA", name: "3", dir: "/work/3", idle: true }]);
	w.busy.set(1, "node");
	assert.deepEqual(idle(await w.look()), ["3"]);
});

test("90 terminals: one reading for all, and each shell's pid is asked of Herdr once", async () => {
	const w = world(90);
	await w.look();
	await w.look();
	assert.deepEqual(w.asked.map((x) => x.length), [90, 90]);
	assert.equal(w.calls.length, 90, "one question for each terminal, ever");
	w.panes[0]!.terminal_id = "another";
	w.panes.pop();
	await w.look();
	assert.equal(w.calls.length, 91, "a new terminal is asked for, a kept one is not");
	assert.equal(w.asked.at(-1)!.length, 89);
});

test("a look that fails, takes too long or is old says nothing is idle; looks do not pile up", async () => {
	const w = world();
	assert.equal(idle(await w.look()).length, 3);
	w.seam.fails = true;
	assert.deepEqual(idle(await w.look()), []);
	w.seam.fails = false;
	assert.equal(idle(await w.look()).length, 3);
	w.pass(60_000);
	assert.deepEqual(idle(w.rows()), [], "a page that opens later is not told what was so for the last one");
	let open!: () => void;
	w.seam.hold = () => new Promise<void>((done) => (open = done));
	const before = w.asked.length, slow = w.closer.look(w.plain.refs());
	await new Promise((done) => setImmediate(done));
	await w.closer.look(w.plain.refs());
	assert.equal(w.asked.length, before + 1);
	open();
	await slow;
});

test("a shell whose pid is no longer there (Herdr was started again) is asked for anew", async () => {
	const w = world(2);
	await w.look();
	const n = w.calls.length;
	w.seam.fails = false;
	const gone = createPlainClose({ call: async (method, params) => (w.calls.push(method), { process_info: { shell_pid: Number(String(params.pane_id).slice(1)) } }), read: async () => ({ procs: [], raw: new Set() }), get: () => undefined });
	await gone.look(w.plain.refs());
	await gone.look(w.plain.refs());
	assert.equal(w.calls.length, n + 4);
});

test("a shell Herdr could not name once is asked for again", async () => {
	const w = world(2), pids = [undefined, 1];
	let asked = 0;
	const late = createPlainClose({ call: async () => ({ process_info: { shell_pid: pids[Math.min(asked++, 1)] } }), read: async (shells) => ({ procs: shells.map((pid) => proc(pid, "zsh", { tpgid: pid })), raw: new Set([TTY]) }), get: () => undefined });
	w.rows();
	const [first] = w.plain.refs();
	await late.look([first!]);
	assert.equal(late.idle(first!), false);
	await late.look([first!]);
	assert.equal(late.idle(first!), true);
});

test("the last pane of a project is never offered and never closed: Herdr would close the project with it", async () => {
	const w = world(3, (n) => (n === 3 ? "wB" : "wA"));
	assert.deepEqual(idle(await w.look()), ["1", "2"]);
	assert.deepEqual(await w.closer.close(["id3"]), { status: 409, body: { error: "last", reason: "It is the last pane of its project.", closed: [], stayed: [{ id: "id3", error: "last" }] } });
	const [a, b] = await Promise.all([w.closer.close(["id1"]), w.closer.close(["id2"])]);
	assert.deepEqual([a.status, b.status, w.closed], [200, 409, ["p1"]], "two presses at once leave one pane too");
});

test("one press closes one idle terminal, by its id", async () => {
	const w = world();
	await w.look();
	assert.deepEqual(await w.closer.close(["id2"]), { status: 200, body: { closed: ["id2"], stayed: [] } });
	assert.deepEqual(w.closed, ["p2"]);
	assert.equal((await w.closer.close(["p1"])).status, 409, "Herdr's own id closes nothing");
	assert.deepEqual(w.closed, ["p2"]);
});

test("a program that starts between the look and the press is found: refused, with its name", async () => {
	const w = world();
	assert.equal(idle(await w.look()).length, 3);
	w.busy.set(1, "vim");
	const r = await w.closer.close(["id1"]);
	assert.equal(r.status, 409);
	assert.deepEqual(r.body, { error: "running", program: "vim", reason: "vim is running there.", closed: [], stayed: [{ id: "id1", error: "running", program: "vim" }] });
	assert.deepEqual(w.closed, []);
});

test("what cannot be read is not closed", async () => {
	const w = world();
	await w.look();
	w.seam.fails = true;
	const r = await w.closer.close(["id1"]);
	assert.deepEqual([r.status, (r.body as { error: string; program?: string }).error, (r.body as { program?: string }).program], [409, "unread", undefined]);
	w.seam.fails = false;
	w.seam.before = (method) => { if (method === "pane.process_info") throw new Error("timeout"); };
	assert.equal((await w.closer.close(["id1"])).status, 409);
	assert.deepEqual(w.closed, []);
});

test("the terminal must still be the same, with no agent in it and no close under way", async () => {
	for (const [what, change] of [
		["another terminal", (p: Pane) => void (p.terminal_id = "new")], ["an agent", (p: Pane) => void (p.agent = "claude")], ["a pane of the net's own", (p: Pane) => void (p.tokens = { sb_role: "main" })], ["closing", (p: Pane) => void (p.tokens = { sb_closing: "1" })],
	] as const) {
		const w = world();
		await w.look();
		change(w.panes[0]!);
		const r = await w.closer.close(["id1"]);
		assert.deepEqual([r.status, (r.body as { error: string }).error, w.closed], [409, "gone", []], what);
	}
});

test("in bulk each is read again right before it goes, those that pass are closed and the others told", async () => {
	const w = world(5);
	await w.look();
	const before = w.asked.length;
	w.busy.set(4, "node");
	w.seam.before = (method) => { if (method === "pane.close") w.busy.set(2, "make"); }; // it starts while the first is closing
	const r = await w.closer.close(["id1", "id2", "id3", "id4", "id3"]);
	assert.deepEqual(r, { status: 200, body: { closed: ["id1", "id3"], stayed: [{ id: "id2", error: "running", program: "make" }, { id: "id4", error: "running", program: "node" }] } });
	assert.deepEqual(w.asked.slice(before), [[1], [2], [3], [4]]);
	assert.deepEqual(w.closed, ["p1", "p3"]);
});

test("a request that names no terminal, or too many, is refused as it stands", async () => {
	const w = world();
	for (const ids of [undefined, [], "id1", [7], Array.from({ length: 201 }, (_, i) => `id${i}`)]) assert.equal((await w.closer.close(ids)).status, 400);
	assert.deepEqual(w.calls, []);
});

// --- the route ---------------------------------------------------------------------------------------------------------------------------------------------------------

const closing = (w: ReturnType<typeof world>) => createCloser({ run: async () => "{}", sleep: async () => {}, me: () => "gui", sessions: async () => [], ask: async () => undefined, plain: w.closer.close });

test("his page and a paired device close one by close/plain, as they close a session, and the page is drawn anew after it", async () => {
	for (const remote of [false, true]) {
		const w = world(), control = createControl({ lookup: () => undefined, csrf: "x", canonical: () => undefined, close: closing(w) });
		await w.look();
		const flags = { remote, secure: remote };
		assert.equal((await control.run(["close", "plain"], { ids: ["id1"] }, flags)).status, 200);
		w.busy.set(2, "vim");
		assert.equal((await control.run(["close", "plain"], { ids: ["id2"] }, flags)).status, 409);
		assert.deepEqual(w.closed, ["p1"]);
		let drawn = 0;
		await closing(w)("plain", { ids: ["id3"] }, async () => void drawn++);
		assert.equal(drawn, 1);
	}
});

test("an operate session closes no terminal: a row of the table refuses it", () => {
	assert.equal(verdictOf("POST", ["close", "plain"]), "refused");
	assert.ok(routeOf("POST", ["close", "plain"]), "named, not only unknown");
	assert.deepEqual(ROUTES.filter((r) => r.method === "POST" && r.path.startsWith("close/") && r.cross === "request").map((r) => r.path), ["close/unit", "close/tab"], "no other right moved");
});

test("the terminals are looked at only while a page listens: a reading says whether one does", async (t) => {
	const told: boolean[] = [], gui: Gui = await startGui({ read: async (pages) => (told.push(pages), { bases: [] }), dir: bundle, pollMs: 20, close: closing(world()) });
	t.after(() => gui.stop());
	await fetch(`${gui.url}api/close/plain`, { method: "POST", headers: { origin: `http://127.0.0.1:${gui.port}`, "content-type": "application/json", "x-sb-csrf": gui.csrf }, body: "{}" });
	assert.ok(told.length && told.every((x) => !x), "a request reads the net, and nobody watches");
	const stream = get(`${gui.url}events`, { headers: { host: `127.0.0.1:${gui.port}` } }, (res) => res.resume());
	stream.on("error", () => {}); // cut off at the end
	t.after(() => stream.destroy());
	for (let i = 0; i < 500 && !told.at(-1); i++) await new Promise((done) => setTimeout(done, 10));
	assert.equal(told.at(-1), true);
});
