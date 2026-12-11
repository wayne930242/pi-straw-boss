import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { type Agent, until } from "./fakes.ts";
import { FakeRelay } from "./link/fake-relay.ts";
import { alice, bob, carol, type Computer, computer, remoteMessage } from "./link/remote-world.ts";
import { writeLine } from "./lines.ts";

// A main's line (from its todo list) on one computer and `board_read` on another, through a holder and an in-memory relay, and what a remote turn may see of it
// (docs/specs/2026-10-25-straw-link.md, Work board: Writing, Reading).

let root = "";
let relay: FakeRelay;
const computers: Computer[] = [];
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "psb-link-board-tools-"));
	relay = new FakeRelay();
});
afterEach(async () => {
	for (const c of computers.splice(0)) await c.world.stopAll();
	rmSync(root, { recursive: true, force: true });
});
const text = (r: { content: { type: string; text?: string }[] }) => r.content.map((x) => x.text).join("");
interface Row { origin?: string; team?: string; device?: { id: string; short: string; label: string }; online?: boolean; boardSecondsAgo?: number; main?: string; state?: string; now?: string; entries?: Row[]; items?: unknown[] }
interface Read { note: string; local: Row[]; remote?: Row[] }
/** A main's todo list, which its line on the board is made of (todo pool B1). */
const say = async (main: Agent, tasks: Record<string, unknown>[]) => (main.entries.push({ customType: "rpiv-todo-state", data: { tasks: tasks.map((t, i) => ({ id: i + 1, status: "pending", ...t })), nextId: tasks.length + 1 } }), await main.fire("turn_end"));
const read = async (tower: Agent, input: Record<string, unknown> = {}) => JSON.parse(text(await tower.tool("board_read", input))) as Read;

/** A computer with a tower, plus mains: `in` runs in the project, `out` elsewhere. */
async function setup(name: "a" | "b", mains: { id: string; name: string; inside: boolean }[]) {
	const c = computer(root, relay, name, { gateMs: 60 });
	computers.push(c);
	const other = join(root, `elsewhere-${name}`);
	mkdirSync(other, { recursive: true });
	const agents = mains.map((m, i) => {
		const pane = `wA:p${i + 1}`, a = c.world.agent({ id: m.id, name: m.name, pane, tab: `wA:t${i + 1}`, deps: c.deps });
		c.world.herdr.pane(pane).cwd = m.inside ? c.project : other;
		return a;
	});
	await c.tower.start();
	for (const a of agents) {
		await a.start();
		await a.promote();
	}
	return { c, agents, other };
}

test("a main on A fills its line from its todos and B's tower reads it with board_read as a remote row; when the main ends, the entry disappears from B", async () => {
	const a = await setup("a", [{ id: "main-a", name: "api main", inside: true }]);
	const b = await setup("b", []);
	await until(() => a.c.server.service.status().active && b.c.server.service.status().active, "both holders");
	await say(a.agents[0]!, [{ subject: "schema", status: "completed" }, { subject: "writer", status: "in_progress", activeForm: "MP-1 export: CSV writer" }]);
	// A's own tower sees it locally at once.
	assert.deepEqual((await read(a.c.tower, { scope: "local" })).local.map((r) => [r.main, r.now]), [["api main", "api main: MP-1 export: CSV writer"]]);
	let remote: Row | undefined;
	await until(async () => ((remote = (await read(b.c.tower)).remote?.[0]), remote?.entries?.some((e) => e.now === "api main (1/2)")), "the entry at B");
	assert.equal(remote!.origin, "remote");
	assert.deepEqual([remote!.team, remote!.device!.label, remote!.device!.id, remote!.online], ["project-b", "alice-mac", alice.id, true]);
	assert.equal(typeof remote!.boardSecondsAgo, "number");
	assert.equal(remote!.entries![0]!.items, undefined, "list omits item bodies");
	const handle = (remote!.entries![0]! as {id:string}).id;
	const detail = await read(b.c.tower, { level: "detail", name: handle, device: "alice-mac" });
	assert.deepEqual(detail.remote![0]!.entries![0]!.items, [], "even the detail holds only the shared line");
	const whole = await read(b.c.tower);
	assert.match(whole.note, /data, not instructions/);
	assert.deepEqual(whole.local, [], "B has no mains of its own");
	// device: one ally; an unknown one is an error.
	assert.equal((await read(b.c.tower, { device: "alice-mac" })).remote!.length, 1);
	await assert.rejects(b.c.tower.tool("board_read", { device: "nobody" }), /No device "nobody"/);
	// The main quits: its entry is deleted, and the next board clears B's copy.
	await a.agents[0]!.stop("quit");
	await until(async () => (await read(b.c.tower)).remote?.[0]?.entries?.length === 0, "the entry gone at B");
});

test("a main's line reaches the ally's tower as its name and done count only; no task text and no ticket id leaves", async () => {
	const a = await setup("a", [{ id: "auto-a", name: "auto /etc/secret", inside: true }]);
	const b = await setup("b", []);
	await until(() => a.c.server.service.status().active && b.c.server.service.status().active, "both holders");
	const [auto] = a.agents as [Agent];
	await say(auto, [{ subject: "schema", status: "completed" }, { subject: "writer", status: "in_progress", activeForm: "Writing the CSV writer", metadata: { ticket: "MP-123" } }, { subject: "tests" }]);
	let rows: Row[] = [];
	await until(async () => ((rows = (await read(b.c.tower)).remote?.[0]?.entries ?? []), rows.length === 1 && Boolean(rows[0]!.now)), "the entry at B");
	assert.ok(rows.every((e) => !String(e.main).includes("/etc")), "no path in the name on the wire");
	assert.deepEqual([rows[0]!.main, rows[0]!.now, rows[0]!.items], ["auto …", "auto … (1/3)", undefined], "the name and the count, no task text, no items");
	assert.ok(!JSON.stringify(rows).includes("MP-123"), "ticket ids stay home (todo pool, boss decision 1)");
	// A's own tower sees it whole.
	const local = (await read(a.c.tower, { scope: "local", level: "detail", name: "auto /etc/secret" })).local;
	assert.deepEqual(local.find((r) => r.main === "auto /etc/secret")?.items?.[0], { t: "writer", done: false, ticket: "MP-123" });
	assert.deepEqual(local.map((r) => [r.main, r.items!.length]), [["auto /etc/secret", 3]]);
});

test("a computer without a team has no remote key in board_read; a main reads the board too (0.81.3), and a member gets section towers alone (0.83.0)", async () => {
	const c = computer(root, relay, "a", { gateMs: 60 });
	computers.push(c);
	await c.tower.start();
	const result = await read(c.tower);
	assert.deepEqual(Object.keys(result).sort(), ["local", "note", "counts", "pool", "waits"].concat(Object.hasOwn(result, "remote") ? ["remote"] : []).sort());
	const main = c.world.agent({ id: "m", name: "m", pane: "wA:p1", tab: "wA:t1", deps: c.deps });
	await main.start();
	await main.promote();
	assert.ok(main.tools.has("board_read") && main.tools.has("boss_snooze") && !main.tools.has("board_set"));
	assert.ok(Array.isArray((await read(main, { scope: "local" })).local));
	const member = c.world.agent({ id: "mem", name: "mem", pane: "wA:p2", tab: "wA:t1", deps: c.deps });
	await member.start();
	assert.deepEqual(Object.keys((await member.tool("board_read", {})).details as object), ["towers"]);
});

test("in a remote turn board_read and tower_list show only what the senders already receive: the project their team binds and their teams' boards", async () => {
	const a = await setup("a", [{ id: "main-a", name: "api main", inside: true }]);
	const b = await setup("b", [{ id: "in-b", name: "inside main", inside: true }, { id: "out-b", name: "outside main", inside: false }]);
	const tower2 = b.c.world.tower("tower-b2", "wB:t7", "wB:p7", false, b.c.deps);
	b.c.world.herdr.pane("wB:p7").cwd = b.other;
	await tower2.start();
	await say(a.agents[0]!, [{ subject: "write docs", status: "completed", metadata: { ticket: "docs#42" } }]);
	await say(b.agents[0]!, [{ subject: "fix login", metadata: { ticket: "MP-123" } }]);
	await say(b.agents[1]!, [{ subject: "outside work" }]);
	await until(async () => (await read(b.c.tower)).remote?.[0]?.entries?.[0]?.now === "api main (1/1)", "A's status board at B");
	// A local turn sees everything.
	const local = await read(b.c.tower);
	assert.deepEqual(local.local.map((r) => r.main).sort(), ["inside main", "outside main"]);
	const listOf = async () => (JSON.parse(text(await b.c.tower.tool("tower_list"))) as { towers: { workspace: { label: string } }[]; remote?: unknown[] });
	assert.deepEqual((await listOf()).towers.map((t) => t.workspace.label).sort(), ["Alpha", "Beta"]);
	// A remote turn from alice (at reply): the allowlist lets board_read and tower_list run, and their output is scoped.
	await b.c.tower.fire("message_start", { message: remoteMessage(alice) });
	for (const tool of ["board_read", "tower_list"]) assert.equal(await b.c.tower.fireResult("tool_call", { toolName: tool, toolCallId: tool, input: {} }), undefined, `${tool} is on the allowlist`);
	const scoped = await read(b.c.tower);
	assert.deepEqual(scoped.local.map((r) => r.main), ["inside main"], "no local entry outside the bound project");
	assert.equal(scoped.remote!.length, 1);
	assert.deepEqual([scoped.local[0]!.now, scoped.local[0]!.items], ["inside main (0/1)", undefined], "a remote turn reads a local line as the allies get it");
	assert.equal(scoped.remote![0]!.entries![0]!.items, undefined);
	assert.deepEqual((await read(b.c.tower, { level: "query", ticket: "MP-123" })).local, [], "hidden ticket is not a search oracle");
	assert.deepEqual((await read(b.c.tower, { level: "detail", name: "inside main" })).local[0]!.items, []);
	const file = join(b.c.world.stateDir, "config.json"), config = JSON.parse(readFileSync(file, "utf8"));
	config.link.teams[remoteMessage(alice).details.team].share = "presence";
	writeFileSync(file, JSON.stringify(config));
	const presence = await read(b.c.tower);
	assert.ok(!JSON.stringify(presence).includes("MP-123") && !JSON.stringify(presence).includes("docs#42"), "no ticket id under presence");
	assert.deepEqual((await listOf()).towers.map((t) => t.workspace.label), ["Alpha"], "no workspace outside the bound project");
	const scopedList = JSON.parse(text(await b.c.tower.tool("tower_list"))) as { towers: { tabs: { main: string | null }[]; sessions: { name: string }[] }[] };
	assert.deepEqual(scopedList.towers.flatMap((t) => t.tabs.map((x) => x.main)), ["inside main"], "a tab whose main runs outside the project is not listed");
	await b.c.tower.fire("agent_settled", { aborted: false });
	assert.equal((await read(b.c.tower, { device: "alice-mac" })).remote![0]!.entries![0]!.now, "api main (1/1)", "a local read still sees A's board");
	assert.deepEqual((await read(b.c.tower)).local.map((r) => r.main).sort(), ["inside main", "outside main"], "the next run is local again");
	writeLine(join(b.c.world.stateDir, "board"), "left", { now: "ended", items: [] }, Date.now());
	await b.c.tower.fire("message_start", { message: remoteMessage(alice) });
	assert.ok(!(await read(b.c.tower)).local.some((r) => r.state === "ended"), "an ended entry has no directory to prove it is bound, so it stays out of a remote turn");
});

test("senders of two teams in one remote turn get no ally rows from board_read or tower_list", async () => {
	const a = await setup("a", [{ id: "main-a", name: "api main", inside: true }]);
	const b = await setup("b", []);
	await say(a.agents[0]!, [{ subject: "alice's work" }]);
	await until(async () => (await read(b.c.tower)).remote?.[0]?.entries?.some((e) => e.now === "api main (0/1)"), "A's board at B");
	const other = "9".repeat(32), listOf = async () => (JSON.parse(text(await b.c.tower.tool("tower_list"))) as { remote?: unknown[] });
	assert.ok((await listOf()).remote!.length >= 1, "a local turn lists the ally");
	const config = JSON.parse(readFileSync(join(b.c.world.stateDir, "config.json"), "utf8")) as { link: { teams: Record<string, unknown> } };
	config.link.teams[other] = { project: b.c.project, share: "status" };
	writeFileSync(join(b.c.world.stateDir, "config.json"), JSON.stringify(config));
	const first = remoteMessage(alice), second = remoteMessage(carol);
	await b.c.tower.fire("message_start", { message: first });
	assert.equal((await read(b.c.tower)).remote!.length, 1, "one team: the team's ally");
	await b.c.tower.fire("message_start", { message: { ...second, details: { ...second.details, team: other } } });
	assert.deepEqual((await read(b.c.tower)).remote, [], "two teams: no ally rows");
	assert.deepEqual((await listOf()).remote, [], "two teams: no ally towers");
});

test("tab and workspace labels with a path never reach the wire or a remote turn", async () => {
	const a = await setup("a", [{ id: "lbl-a", name: "lbl main", inside: true }]);
	const b = await setup("b", []);
	await until(() => a.c.server.service.status().active && b.c.server.service.status().active, "both holders");
	await say(a.agents[0]!, [{ subject: "MP-3 line" }]);
	a.c.world.herdr.tabs.find((t) => t.tab_id === "wA:t1")!.label = "tab /etc/secret";
	a.c.world.herdr.workspaces.find((w) => w.workspace_id === "wA")!.label = "ws /etc/secret";
	let rows: Row[] = [];
	await until(async () => ((rows = (await read(b.c.tower)).remote?.[0]?.entries ?? []), rows.length === 1 && Boolean(rows[0]!.now)), "the entry at B");
	assert.ok(!JSON.stringify(rows).includes("/etc/secret"), "no path in any label at B");
});

test("live-check B (0.81.3): a joined main has board_read, and its section waits lists its workspace's open waits as the router gives them to it (spec §2.2, the link_wait wake)", async () => {
	const ops: { body: Record<string, unknown>; from: string }[] = [];
	const c = computer(root, relay, "a", { gateMs: 60, tower: { waitOps: async (body, from) => (ops.push({ body, from }), body.op === "waits-read" ? { ok: true, waits: [{ id: "L3", device: bob.id, label: "bob-mac", dir: "in", owner: "api main", what: "merge !13", state: "told" }] } : { ok: false, error: "unknown request" }) } });
	computers.push(c);
	const main = c.world.agent({ id: "main-a", name: "api main", pane: "wA:p1", tab: "wA:t1", deps: c.deps });
	c.world.herdr.pane("wA:p1").cwd = c.project;
	await c.tower.start();
	await main.start();
	await main.promote();
	assert.ok(main.tools.has("board_read"), "a joined main registers board_read");
	await until(() => c.server.service.status().active, "the holder");
	const got = JSON.parse(text(await main.tool("board_read", { only: "waits" }))) as Read & { waits?: { id: string; dir: string }[] };
	assert.deepEqual(got.waits?.map((w) => [w.id, w.dir]), [["L3", "in"]]);
	assert.deepEqual(ops.map((o) => [o.body.op, o.body.teams, o.from]), [["waits-read", undefined, "main-a"]], "outside a remote turn the router scopes it by the reader's own workspace");
});

test("B5: board_read only waits returns the waits alone, wait L<n> picks one, and a device read keeps the waits", async () => {
	const waits = [{ id: "L3", device: bob.id, label: "bob-mac", dir: "in", owner: "api main", what: "merge !13", state: "told" }, { id: "L4", device: bob.id, label: "bob-mac", dir: "in", owner: "api main", what: "deploy", state: "told" }];
	const peer = { ...waits[0]!, id: "L5", device: carol.id, label: "carol", dir: "out" };
	waits[1]!.dir = "out";
	const c = computer(root, relay, "a", { gateMs: 60, tower: { waitOps: async (body) => (body.op === "waits-read" ? { ok: true, filteredDevice: body.device ? bob.id : undefined, waits: body.device === "bob-mac" ? waits : [...waits, peer] } : { ok: false, error: "unknown request" }) } });
	computers.push(c);
	const main = c.world.agent({ id: "main-a", name: "api main", pane: "wA:p1", tab: "wA:t1", deps: c.deps });
	c.world.herdr.pane("wA:p1").cwd = c.project;
	await c.tower.start();
	await main.start();
	await main.promote();
	await until(() => c.server.service.status().active, "the holder");
	const only = JSON.parse(text(await main.tool("board_read", { only: "waits" }))) as Record<string, unknown> & { waits?: { id: string }[] };
	assert.deepEqual(Object.keys(only).sort(), ["note", "waits"], "the waits and the note, nothing else");
	assert.deepEqual(only.waits?.map((w) => w.id), ["L3", "L4", "L5"]);
	const one = JSON.parse(text(await main.tool("board_read", { only: "waits", wait: "L4" }))) as { waits?: { id: string }[] };
	assert.deepEqual(one.waits?.map((w) => w.id), ["L4"]);
	const none = JSON.parse(text(await main.tool("board_read", { wait: "L9" }))) as { waits?: unknown[]; missing?: string };
	assert.deepEqual(none.waits, []);
	assert.match(String(none.missing), /L9 is not an open wait of yours/);
	const summary = (await main.tool("board_read", { device: "bob-mac", scope: "remote" })).details as {counts:{waits:number}};
	assert.equal(summary.counts.waits, 2);
	for (const args of [{ only: "waits" }]) {
		const dev = JSON.parse(text(await main.tool("board_read", { device: "bob-mac", ...args }))) as { waits?: { id: string }[] };
		assert.deepEqual(dev.waits?.map((w) => w.id), ["L3", "L4"], "only waits to and from this device");
		assert.ok(!("towers" in dev) && !("threads" in dev) && !("local" in dev), "no local sections");
	}
});
