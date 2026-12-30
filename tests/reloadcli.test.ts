import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { armedLoop } from "../src/armedloop.ts";
import { runBossReload } from "../src/bossreload.ts";
import type { Dialogs } from "../src/bridge.ts";
import { REGISTER } from "../src/bridgewire.ts";
import { createHub } from "../src/dialogs.ts";
import { type Net, netSource, type Unit } from "../src/net.ts";
import { run } from "../src/server/cli.ts";
import { writeRecord } from "../src/server/record.ts";
import { durationMs, runReload } from "../src/server/reloadcli.ts";
import { ASK_BUSY_MS } from "../src/server/reloadgate.ts";
import { createReloadPasses, type Seen, TYPED_LOOKS } from "../src/server/reloadpass.ts";
import { loadErrorIn, redNow, reloadReply, seenOf, startReloads, trainsRun, typeInto } from "../src/server/reloadwire.ts";
import { endpointFor, listenControl, newSecret, type Request } from "../src/server/socket.ts";
import type { ServerLook } from "../src/server-look.ts";
import { ServerWorld } from "./server-world.ts";

// The reload pass's ways in (docs/specs/2026-12-09-command-center.md §5): `cli.mjs reload` and its control requests, `/boss reload`, the server's reading of the net, the hub's verb, and the typed reload's two Herdr calls.

const unit = (key: string, over: Partial<Unit> = {}): Unit => ({ id: key, key, control: true, name: key, role: "main", mark: "idle", subs: [], ...over });
const seen = (session: string, over: Partial<Seen> = {}): Seen => ({ session, name: session, role: "main", pane: `p-${session}`, remote: false, status: "idle", focused: false, subagents: 0, monitors: 0, loops: false, bridge: { id: `b-${session}`, reload: true, version: "1.0.0", start: "startup" }, ...over });

test("version changes are logged but never start, extend or enlarge a reload pass", async () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-install-")), requested: string[] = [], events: string[] = [];
	let online = false, busy = true;
	const boot = (version: string) => startReloads({
		dir: join(dir, "reload"), stateDir: dir, root: dir, version, now: () => 12345, log: (event) => events.push(event), lookup: () => undefined, world: async () => ({ panes: [], workspaces: [] }),
		read: async () => {
			if (!online) throw new Error("not connected");
			return { bases: [{ id: "w", label: "w", mark: "idle", tower: null, outposts: [], outside: [], tabs: [{ id: "t", label: "t", units: [unit("api"), unit("chat", { role: "member" }), unit("train", { role: "train", mark: busy ? "working" : "idle" }), unit("child", { role: "subagent" })] }] }] };
		},
		hub: () => ({ bridgeOf: (s) => ({ id: `b${s}`, reload: true, running: 0 }), reload: async (s) => (requested.push(s), { accepted: true }), probe: async () => ({ editor: "empty" }) }),
		run: async () => assert.fail("no typing"),
	});
	for (const version of ["1", "1"]) {
		const first = boot(version);
		await first.step();
		assert.equal(first.status(), undefined);
		first.stop();
	}
	const changed = boot("2");
	await changed.step();
	online = true;
	await changed.step();
	assert.deepEqual(requested, []);
	assert.equal(changed.status(), undefined);
	assert.equal(events.filter(e => e === "reload-install").length, 1);
	const { pass } = await changed.start({ starter: { kind: "boss" }, sessions: ["train"], deadlineMs: 90_000 });
	await changed.step();
	assert.match(String((await reloadReply(changed, { cmd: "reload-status" }))!.line), /train: busy/);
	changed.stop();
	const resumed = boot("3");
	busy = false;
	await resumed.step();
	assert.deepEqual(requested, ["train"]);
	assert.equal(resumed.status()?.deadline, pass.deadline);
	assert.equal(events.filter(e => e === "reload-install").length, 2);
	assert.equal(events.filter((e) => e === "reload-start").length, 1);
	resumed.cancel(pass.id);
	resumed.stop();
	const same = boot("3");
	await same.step();
	assert.equal(same.status()?.outcome, "cancelled");
	same.stop();
});

function passes(world: Seen[] = [seen("api"), seen("web", { status: "working", duty: "standing" }), seen("co", { duty: "coordinator", status: "working" })]) {
	return createReloadPasses({
		dir: mkdtempSync(join(tmpdir(), "sb-reloadcli-")), now: () => 1_000_000_000, log: () => {}, look: async () => world, request: async () => ({ accepted: true }), editor: async () => "empty", type: async () => {},
		red: () => false, trainsRun: () => false, hold: () => false, version: () => "2.0.0", every: () => () => {},
	});
}

test("durationMs reads 30m, 1h, 90s and a bare number of minutes", () => {
	assert.deepEqual(["30m", "1h", "90s", "45", "1.5h", "x", "10d"].map(durationMs), [1_800_000, 3_600_000, 90_000, 2_700_000, 5_400_000, undefined, undefined]);
});

test("the control requests: a start names who asks; status and cancel name a pass; a secondary server runs no pass", async () => {
	const p = passes();
	assert.deepEqual(await reloadReply(undefined, { cmd: "reload-status" }), { ok: false, error: "reload passes run in the primary sb server only (the default Herdr's)" });
	assert.equal(reloadReply(p, { cmd: "status" }), undefined, "not a reload request");
	assert.deepEqual(await reloadReply(p, { cmd: "reload-status" }), { ok: false, error: "no reload pass has run" });
	assert.deepEqual(await reloadReply(p, { cmd: "reload-start" }), { ok: false, error: "reload-start needs by: boss or command" });
	assert.deepEqual(await reloadReply(p, { cmd: "reload-start", by: "command" }), { ok: false, error: "a command main names its session" });
	assert.match(String((await reloadReply(p, { cmd: "reload-start", by: "command", session: "co" }))!.error), /ask the standing main on this computer/, "a coordinator main is refused");
	const started = await reloadReply(p, { cmd: "reload-start", by: "command", session: "web", sessions: ["api", "web", 7, "x\ny"], armed: true, deadlineMs: 5 });
	assert.equal(started!.ok, true);
	const pass = started!.pass as { id: string; starter: unknown; armed: boolean; deadline: number; started: number; targets: { name: string }[] };
	assert.deepEqual([pass.id, pass.starter, pass.armed, pass.deadline - pass.started, pass.targets.map((t) => t.name)], ["r1", { kind: "command", session: "web" }, true, 30 * 60_000, ["api", "web"]], "a deadline under a minute is the default");
	assert.match(String(started!.line), /^reload r1 · 0\/2 done/);
	assert.equal((await reloadReply(p, { cmd: "reload-status", pass: "r1" }))!.ok, true);
	assert.deepEqual(await reloadReply(p, { cmd: "reload-cancel", pass: "r9" }), { ok: false, error: "pass r9 is not running" });
	const cancelled = await reloadReply(p, { cmd: "reload-cancel", pass: "r1" });
	assert.match(String(cancelled!.line), /^reload r1 cancelled/);
});

test("cli.mjs reload asks the running server and never starts one; a main's shell asks as the command main, a plain shell as the boss; --watch prints JSONL until the pass ends", async (t) => {
	const world = new ServerWorld();
	t.after(() => world.close());
	const cli = async (env: NodeJS.ProcessEnv, ...args: string[]) => {
		let stdout = "", stderr = "";
		const code = await run(["reload", ...args], { env: { ...world.env, ...env }, ctx: world.ctx(), out: (s) => { stdout += s; }, err: (s) => { stderr += s; } });
		return { code, stdout, stderr };
	};
	const plain = { PI_INTERCOM_SESSION_ID: "", PI_SUBAGENT_ID: "", LC_ALL: "en_US.UTF-8" };
	const child = await cli({ PI_INTERCOM_SESSION_ID: "kid", PI_SUBAGENT_ID: "kid" });
	assert.equal(child.code, 1);
	assert.match(child.stderr, /a subagent does not start a reload pass/);
	assert.equal((await cli(plain, "--bogus")).code, 2);
	assert.equal((await cli(plain, "cancel")).code, 2);
	assert.equal((await cli(plain, "--deadline", "3d")).code, 2);
	const down = await cli(plain);
	assert.equal(down.code, 1);
	assert.deepEqual(world.spawned, [], "no server is started");
	const p = passes(), asked: Request[] = [], secret = newSecret();
	mkdirSync(world.slot.dir, { recursive: true });
	const socket = endpointFor(world.slot), pid = 7;
	const control = await listenControl({ endpoint: socket, secret, hello: () => ({ pid, ready: true }), handle: async (r) => (asked.push(r), (await reloadReply(p, r)) ?? { ok: false, error: `unknown command ${r.cmd}` }) });
	t.after(() => control.close());
	world.live.add(pid);
	writeRecord(world.slot, { pid, socket, secret, version: "0.156.0", herdr: world.slot.herdr, mode: "detached", desk: false, intercom: { transport: "default" }, log: "/l", intercomId: "sb-server-test" });
	const refused = await cli({ PI_INTERCOM_SESSION_ID: "co" });
	assert.equal(refused.code, 1);
	assert.match(refused.stderr, /ask the standing main on this computer/);
	const started = await cli(plain, "--session", "api,web", "--stale", "--deadline", "10m", "--why", "after the install");
	assert.equal(started.code, 0, started.stderr);
	assert.match(started.stdout, /^started: reload r1 · 0\/2 done/);
	assert.deepEqual(asked[1], { cmd: "reload-start", by: "boss", sessions: ["api", "web"], stale: true, deadlineMs: 600_000, why: "after the install" });
	const refusedJoin = await cli({ PI_INTERCOM_SESSION_ID: "web" }, "--include-armed");
	assert.equal(refusedJoin.code, 1);
	assert.match(refusedJoin.stderr, /r1.*reload status r1.*reload cancel r1/);
	const joined = await cli(plain, "--session", "api,web", "--stale", "--deadline", "10m", "--why", "after the install");
	assert.match(joined.stdout, /^joined.*reload r1/i);
	assert.deepEqual([asked[2]!.by, asked[2]!.session], ["command", "web"]);
	const status = await cli(plain, "status", "--json");
	assert.equal(JSON.parse(status.stdout).pass.id, "r1");
	const cancel = await cli(plain, "cancel", "r1");
	assert.match(cancel.stdout, /^reload r1 cancelled · 0 reloaded · 0 typed · 1 skipped \(web: cancelled\)/, "api was asked already: it may still reload");
	assert.equal((await cli(plain, "--except", ",")).code, 2);
	const excluded = await cli(plain, "--except", "api,co");
	assert.match(excluded.stdout, /api: --except.*co: --except/);
	assert.deepEqual(p.status()?.targets.map(t => t.session), ["web"]);
	// --watch: a pass that ends after two looks.
	const lines: string[] = [];
	let looks = 0;
	const code = await runReload(["status", "--watch"], { env: {}, out: (s) => lines.push(s.trim()), err: () => {}, sleep: async () => {}, ask: async () => ({ ok: true, reply: { line: `look ${++looks}`, pass: { id: "r2", targets: [{ state: "reloaded" }], ...(looks === 3 ? { ended: 1 } : {}) } } }) });
	assert.equal(code, 0);
	assert.deepEqual(lines.map((l) => JSON.parse(l)).map((l) => l.progress?.message ?? l.monitorOutcome), ["look 1", "look 2", { status: "done", message: "look 3" }]);
});

test("/boss reload starts a pass as the boss with this session last, and shows or cancels one", async () => {
	const sent: Record<string, unknown>[] = [], told: string[] = [];
	const server = { ask: async (r: Record<string, unknown>) => (sent.push(r), r.cmd === "reload-start" ? { ok: true, line: "reload r1 · 0/3 done", pass: { unmatched: ["nobody"] }, joined: false } : { ok: true, line: "reload r1 · 1/3 done" }) } as unknown as ServerLook;
	const d = { server, me: () => "me-1", tell: (t: string) => told.push(t) };
	assert.equal(await runBossReload("park all", d), false);
	assert.equal(await runBossReload("reloads", d), false);
	assert.equal(await runBossReload("reload --stale --include-armed --except web,ops api nobody", d), true);
	assert.deepEqual(sent.at(-1), { cmd: "reload-start", by: "boss", session: "me-1", sessions: ["api", "nobody"], except: ["web", "ops"], stale: true, armed: true });
	assert.match(told.at(-1)!, /^Started: reload r1 · 0\/3 done · no session matches nobody\. \/boss reload status/);
	await runBossReload("reload status", d);
	assert.deepEqual(sent.at(-1), { cmd: "reload-status" });
	await runBossReload("reload cancel r1", d);
	assert.deepEqual(sent.at(-1), { cmd: "reload-cancel", pass: "r1" });
	assert.equal(await runBossReload("reload cancel", d), true);
	assert.match(told.at(-1)!, /Name the pass/);
	assert.equal(await runBossReload("reload --now", d), true);
	assert.match(told.at(-1)!, /Unknown option --now/);
	assert.equal(sent.length, 3);
});

test("seenOf: every unit with its role, its pane's focus, its live subagents, and its bridge; monitors unknown without one; a box's units are remote", () => {
	const net: Net = {
		bases: [
			{ id: "wA", label: "A", mark: "idle", tower: { name: "tower", mark: "idle", key: "T", control: true, subs: [] }, outposts: [], outside: [unit("X", { role: "outside" })], tabs: [{ id: "wA:t1", label: "t", units: [unit("M", { duty: "integrator", subs: [unit("K", { role: "subagent" }), unit("E", { role: "subagent", ended: true })] }), unit("C", { role: "member", mark: "working" })] }] },
			{ id: "wB", label: "B", mark: "idle", box: {} as never, tower: null, outposts: [], outside: [], tabs: [{ id: "wB:t1", label: "t", units: [unit("R")] }] },
		],
		head: { key: "H", name: "head", mark: "idle", state: "standing", asks: [] },
	};
	const out = seenOf(net, {
		lookup: (key) => ({ pane: `p${key}` }), loops: (s) => s === "C",
		bridgeOf: (s) => (s === "M" ? { id: "bM", reload: true, running: 1, sb: { version: "1.0.0", start: "reload", reloaded: { pass: "r1", from: "0.9.0" } } } : s === "C" ? { id: "bC", reload: false, running: 0 } : undefined),
		world: { panes: [{ pane_id: "pM", tab_id: "wA:t1", workspace_id: "wA" }, { pane_id: "pC", tab_id: "wA:t2", workspace_id: "wA" }], workspaces: [{ workspace_id: "wA", label: "A", focused: true, active_tab_id: "wA:t1" }] },
	});
	assert.deepEqual(out.map((s) => [s.session, s.role, s.remote, s.focused, s.subagents, s.monitors, s.loops]), [["M", "main", false, true, 1, 1, false], ["K", "subagent", false, false, 0, undefined, false], ["E", "subagent", false, false, 0, undefined, false], ["C", "member", false, false, 0, 0, true], ["X", "outside", false, false, 0, undefined, false], ["T", "tower", false, false, 0, undefined, false], ["R", "main", true, false, 0, undefined, false], ["H", "head", false, false, 0, undefined, false]]);
	assert.deepEqual(out[0], { session: "M", name: "M", role: "main", duty: "integrator", pane: "pM", remote: false, status: "idle", focused: true, subagents: 1, monitors: 1, loops: false, bridge: { id: "bM", reload: true, version: "1.0.0", start: "reload", reloaded: { pass: "r1", from: "0.9.0" } } });
	assert.equal(out[3]!.status, "working");
	const [kept] = seenOf(net, { lookup: (key) => ({ pane: `p${key}` }), loops: () => true, bridgeOf: () => ({ id: "bM", reload: true, running: 3, sb: { version: "1.0.0", start: "startup", keeps: true } }) });
	assert.deepEqual([kept!.monitors, kept!.loops], [0, false], "a session whose monitors go on over a reload has none that hold it");
	const at = 1, background = { a: { kind: "monitor", label: "m", at }, b: { kind: "monitor", label: "m", at, woken: true }, c: { kind: "wake", label: "w", at }, d: undefined, e: undefined } as const;
	const rows = seenOf({ bases: [{ ...net.bases[0]!, tower: null, outside: [], tabs: [{ id: "t", label: "t", units: Object.entries(background).map(([key, b]) => unit(key, { mark: "commanding", ...(b ? { background: b } : {}), ...(key === "e" ? { subs: [unit("kid", { role: "subagent" })] } : {}) })) }] }] },
		{ lookup: () => undefined, bridgeOf: () => undefined, queued: (ids) => ids.includes("d") || ids.includes("kid") });
	assert.deepEqual(rows.filter((s) => s.role === "main").map((s) => [s.session, s.awaits]), [["a", undefined], ["b", true], ["c", true], ["d", true], ["e", true]], "a fired wake, and a place in a queue of its own or a child's; a running monitor alone is neither");
});

// The tab of 2026-12-30 (pass r59): at rest, its own monitors running, and Herdr's mark left on working. The reading, the hub and the pass are the real ones; the session's answer to the ask is given.
test("a pass reloads an idle tab that Herdr calls working: one that watches a monitor at once, one intercom calls busy too after some minutes, and only on the session's yes", async (t) => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "sb-reload-stuck-"))), herdr: string[][] = [], asks: { to: string; reqId: string }[] = [];
	let now = Date.now(), busy = true;
	const events = { emit: (ch: string, r: never) => void (ch === REGISTER && (r as { onReady(c: unknown): void }).onReady({ snapshot: () => ({ connected: true, owner: { sessionId: "G", epoch: "e1" } }), publish: (p: { type: string; to: string; reqId: string }) => void (p.type === "reload" && asks.push(p) && queueMicrotask(() => hub.receive(p.to.slice(2), { version: 1, type: "reload-result", bridgeId: p.to, reqId: p.reqId, ...(p.to === "B-turn" && busy ? { accepted: false, reason: "busy" } : { accepted: true }) }))) })), on: () => () => {} };
	const hub = createHub({ events } as unknown as ExtensionAPI, "G", { sync() {} } as never);
	hub.track();
	const tabs = [["watch", "idle"], ["turn", "thinking"], ["old", "thinking"]] as const, file = (id: string) => join(root, `1_${id}.jsonl`);
	for (const [id] of tabs) {
		writeFileSync(file(id), "");
		hub.receive(id, { version: 1, type: "dialogs", bridgeId: `B-${id}`, pane: `w:${id}`, file: file(id), dialogs: [], closed: [], ...(id === "old" ? {} : { can: ["reload"] }), sb: { version: "1.0.0", start: "startup", keeps: true }, ...(id === "watch" ? { monitors: [{ id: "464", what: "quota", status: "running", lines: 1, at: 1 }], background: { kind: "monitor", label: "quota", at: 1 } } : {}) } as Dialogs);
	}
	const at = (id: string) => ({ status: "current" as const, paneId: `w:${id}`, workspace: { id: "w", label: "W" }, tab: { id: `w:t-${id}`, label: id } });
	const source = netSource({
		run: async () => { throw new Error("the world supplies the panes"); }, hub, sessionDir: root,
		world: async () => ({ workspaces: [{ workspace_id: "w", label: "W" }], tabs: [], panes: tabs.map(([id]) => ({ pane_id: `w:${id}`, tab_id: `w:t-${id}`, workspace_id: "w", tokens: { sb_role: "main" }, agent: "pi", agent_status: "working", agent_session: { value: file(id) } })) }),
		sessions: async () => tabs.map(([id, status]) => ({ id, name: id, status, herdrLocation: at(id) })),
	});
	const p = startReloads({ dir: join(root, "reload"), stateDir: root, root, loopsDir: root, version: "2.0.0", now: () => now, log() {}, lookup: (key) => source.lookup(key), world: async () => ({ panes: [], workspaces: [] }), read: () => source.read(), hub: () => hub, run: async (args) => (herdr.push(args), "") });
	t.after(p.stop);
	const marks = (await source.read()).bases[0]!.tabs.flatMap((x) => x.units).map((u) => [u.key, u.mark]);
	assert.deepEqual(marks, [["watch", "commanding"], ["turn", "working"], ["old", "working"]], "what the net says of each");
	const { pass } = await p.start({ starter: { kind: "boss" } }), states = () => p.status(pass.id)!.targets.map((x) => [x.name, x.state, x.why]);
	await p.step();
	assert.deepEqual(states(), [["watch", "requested", undefined], ["turn", "waiting", "busy"], ["old", "waiting", "busy"]]);
	now += ASK_BUSY_MS;
	await p.step();
	assert.deepEqual([asks.map((a) => a.to), states()[1]], [["B-watch", "B-turn"], ["turn", "waiting", "busy"]], "its turn does run");
	busy = false;
	now += ASK_BUSY_MS;
	await p.step();
	assert.deepEqual(states(), [["watch", "requested", undefined], ["turn", "requested", undefined], ["old", "waiting", "busy"]], "an sb without the ask stays busy");
	assert.deepEqual(herdr, [], "nothing is typed");
});

test("loadErrorIn: the failed extension as pi shows it after a reload, joined over its wrapped rows, and no other text of the pane", () => {
	const issues = (rows: string[]) => ["[Extension issues]", ...rows].join("\n");
	const pane = (text: string, width = 60) => [...new Text(text, 0, 0).render(width), "", " private words of the transcript", ` Failed to load extension: words the model wrote`, "", "────"].join("\n");
	const own = ["  npm:pi-straw-boss@0.208.0 src/index.ts", "    Failed to load extension: Cannot find module '../gone.ts'", "Require stack:", "- /Users/x/private/index.ts"], other = ["  ~/.pi/agent/extensions/other.ts", "    Failed to load extension: Unexpected token"];
	assert.equal(loadErrorIn(pane(issues(own))), "Failed to load extension: Cannot find module '../gone.ts'");
	assert.equal(loadErrorIn(pane(issues(own), 34)), "Failed to load extension: Cannot find module '../gone.ts'", "wrapped");
	assert.equal(loadErrorIn(pane(issues([...other, ...own]))), "Failed to load extension: Cannot find module '../gone.ts'", "sb's own among others");
	assert.equal(loadErrorIn(pane(issues(other))), undefined, "another extension's error is not why sb did not come back");
	assert.equal(loadErrorIn(`${pane(issues(own))}\n${issues(["  npm:pi-straw-boss", "    Failed to load extension: words of the chat"])}`), "Failed to load extension: Cannot find module '../gone.ts'", "a later quote at the row's start");
	assert.equal(loadErrorIn(pane(issues(["  ~/straw-boss.ts", "    Extension does not export a valid factory function: ~/x.ts"]))), "Extension does not export a valid factory function: ~/x.ts");
	assert.equal(loadErrorIn(pane(issues(["  ~/straw-boss.ts", `    Failed to load extension: ${"y".repeat(400)}`])))!.length, 160);
	assert.equal(loadErrorIn(pane(issues(["  /name conflicts with a built-in command"]))), undefined, "an issue that is no load error");
	assert.equal(loadErrorIn(pane("hello")), undefined, "the words alone, in the transcript");
	assert.equal(loadErrorIn(` [Extension issues]\n  a\n    Failed to load extension: quoted`), undefined, "a quote in the transcript, which pi indents");
	assert.equal(loadErrorIn(""), undefined);
});

test("a typed reload that was not seen reads its pane once, over Herdr's socket, and names the load error it shows", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "sb-reload-")), calls: [string, unknown][] = [];
	const p = startReloads({ dir: join(dir, "reload"), stateDir: dir, root: dir, loopsDir: dir, version: "2.0.0", now: () => 1_000_000_000, log() {}, lookup: (key) => ({ pane: `p${key}` }), world: async () => ({ panes: [], workspaces: [] }),
		read: async () => ({ bases: [{ id: "w", label: "w", mark: "idle", tower: null, outposts: [], outside: [], tabs: [{ id: "t", label: "t", units: [unit("A")] }] }] }),
		hub: () => ({ bridgeOf: () => ({ id: "b", reload: false, running: 0 }), reload: async () => undefined, probe: async () => ({ editor: "empty" }) }), run: async () => "",
		call: async (method, params) => (calls.push([method, params]), { read: { text: "[Extension issues]\n  npm:pi-straw-boss\n    Failed to load extension: boom\n\n the conversation" } }) });
	t.after(p.stop);
	const { pass } = await p.start({ starter: { kind: "boss" } });
	for (let i = 0; i <= TYPED_LOOKS + 1; i++) await p.step();
	assert.deepEqual(p.status(pass.id)!.targets.map((x) => [x.state, x.why]), [["failed", "no reload seen; its pane shows: Failed to load extension: boom"]]);
	assert.deepEqual(calls, [["pane.read", { pane_id: "pA", source: "recent", lines: 5_000, format: "text" }]]);
});

test("the hub: a bridge's sb and reload verb are kept, a reload goes to the bridge the session relays from now, and its answer comes back", async () => {
	const published: Record<string, unknown>[] = [];
	const events = { emit: (ch: string, r: never) => void (ch === REGISTER && (r as { onReady(c: unknown): void }).onReady({ snapshot: () => ({ connected: true, owner: { sessionId: "G", epoch: "e1" } }), publish: (payload: never) => void published.push(payload) })), on: () => () => {} };
	const none = { deliver() {}, sync() {}, probe: () => ({ editor: "empty" as const }), commands: () => [], close: () => ({ accepted: true }), closeCheck: () => undefined, pull: async () => ({ reason: "no_editor" as const }), form() {} };
	const hub = createHub({ events } as unknown as ExtensionAPI, "G", none);
	hub.track();
	const list = (bridgeId: string, extra: Partial<Dialogs>) => hub.receive("S", { version: 1, type: "dialogs", bridgeId, pane: "p", file: "/f.jsonl", dialogs: [], closed: [], ...extra } as Dialogs);
	list("B1", { can: ["park", "reload", "bogus" as never], sb: { version: "1.0.0", start: "startup" }, monitors: [{ id: "m", what: "w", status: "running", lines: 0, at: 1 }, { id: "n", what: "w", status: "done", lines: 0, at: 1 }] });
	assert.deepEqual(hub.bridgeOf("S"), { id: "B1", reload: true, running: 1, sb: { version: "1.0.0", start: "startup" } });
	assert.equal(hub.bridgeOf("nobody"), undefined);
	list("B2", { sb: { version: "x".repeat(41), start: "reload" } });
	assert.deepEqual(hub.bridgeOf("S"), { id: "B2", reload: false, running: 0 }, "an older bridge, and an sb word out of shape is dropped");
	list("B2", { can: ["reload"], sb: { version: "1.1.0", start: "startup", keeps: true } });
	assert.equal(hub.bridgeOf("S")!.sb!.keeps, true);
	list("B3", { can: ["reload"], sb: { version: "1.1.0", start: "reload", reloaded: { pass: "r2", from: "1.0.0" } } });
	const answer = hub.reload("S", { pass: "r2", armed: false, note: "n" });
	await new Promise((r) => setImmediate(r));
	const ask = published.find((p) => p.type === "reload")!;
	assert.deepEqual({ ...ask, reqId: "-" }, { version: 1, to: "B3", type: "reload", reqId: "-", pass: "r2", armed: false, note: "n" });
	hub.receive("S", { version: 1, type: "reload-result", bridgeId: "B3", reqId: ask.reqId as string, accepted: false, reason: "busy" });
	assert.deepEqual(await answer, { accepted: false, reason: "busy" });
	assert.equal(await hub.reload("nobody", { pass: "r2", armed: false }), undefined);
});

test("a typed reload whose Enter failed says `/reload` was left in the editor; one whose text failed does not", async () => {
	const failing = (which: string) => async (args: string[]) => { if (args[1] === which) throw new Error("herdr timed out"); return ""; };
	await assert.rejects(typeInto(failing("send-keys"))("wA:p3"), /^Error: Enter was not pressed, so `\/reload` is left in its editor: herdr timed out$/);
	await assert.rejects(typeInto(failing("send-text"))("wA:p3"), /^Error: herdr timed out$/);
	const p = createReloadPasses({
		dir: mkdtempSync(join(tmpdir(), "sb-reloadcli-")), now: () => 1, log: () => {}, look: async () => [seen("old", { bridge: { id: "o", reload: false } })], request: async () => ({ accepted: true }), editor: async () => "empty", type: typeInto(failing("send-keys")),
		red: () => false, trainsRun: () => false, hold: () => false, version: () => "2.0.0", every: () => () => {},
	});
	const { pass } = await p.start({ starter: { kind: "boss" } });
	await p.step();
	assert.deepEqual(p.status(pass.id)!.targets.map((t) => [t.state, t.why]), [["failed", "typing failed: Enter was not pressed, so `/reload` is left in its editor: herdr timed out"]]);
});

test("a pending delayed wake survives only on a monitor that keeps its clocks", () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-reload-")), now = new Date(2026, 11, 28, 9, 1).getTime();
	const loop = { id: "wake", status: "active", trigger: { type: "cron", schedule: "0 9 * * *" }, recurring: true, expiresAt: now + 86_400_000 };
	writeFileSync(join(dir, "loops-main.json"), JSON.stringify({ loops: [loop] }));
	// The 09:00 wake fires at 09:02:38.760. Re-arming at 09:01 would miss it even though the pass ends at 09:02.
	const pass = { deadline: now + 60_000, keeps: false, monitors: 0 };
	assert.equal(armedLoop(dir, "main", now, pass), true);
	assert.equal(armedLoop(dir, "main", now - 120_000, pass), true, "protect the next minute too");
	assert.equal(armedLoop(dir, "main", now, { ...pass, keeps: true, deadline: Infinity }), false);
});

test("the net's train and integrator and all current acceptance holders stay out unless named; a distant cron can reload", async t => {
	const dir = mkdtempSync(join(tmpdir(), "sb-reload-")), now = new Date(2026, 11, 28, 12, 0).getTime();
	writeFileSync(join(dir, "config.json"), JSON.stringify({ locale: "en" }));
	const units = [unit("car", { role: "train" }), unit("driver", { duty: "integrator" }), ...["tester", "past", "soon", "later", "event"].map(s => unit(s))];
	for (const [name, schedule] of [["soon", "1 12 * * *"], ["later", "10 12 * * *"], ["event", ""]]) {
		const trigger = schedule ? { type: "cron", schedule } : { type: "event", source: "monitor" };
		writeFileSync(join(dir, `loops-${name}.json`), JSON.stringify({ loops: [{ id: "a", status: "active", trigger, recurring: false, expiresAt: now + 86_400_000 }] }));
	}
	const p = startReloads({ dir, stateDir: dir, root: dir, loopsDir: dir, version: "2", now: () => now, log() {}, lookup: () => undefined, world: async () => ({ panes: [], workspaces: [] }),
		acceptances: () => [{ state: "checking", by: "tester" }, { state: "accepted", by: "past" }],
		read: async () => ({ bases: [{ id: "w", label: "w", mark: "idle", tower: null, outposts: [], outside: [], tabs: [{ id: "t", label: "t", units }] }] }),
		hub: () => ({ bridgeOf: s => ({ id: s, reload: true, running: s === "event" ? 1 : 0 }), reload: async () => ({ accepted: true }), probe: async () => ({ editor: "empty" }) }), run: async () => assert.fail("no typing") });
	t.after(p.stop);
	const start = await reloadReply(p, { cmd: "reload-start", by: "boss", deadlineMs: 120_000 });
	await p.step();
	assert.match(String(start?.line), /car: train.*driver: integrator.*tester: acceptance/);
	assert.deepEqual(p.status()?.targets.map(t => [t.name, t.state, t.why]), [["past", "requested", undefined], ["soon", "waiting", "loop"], ["later", "requested", undefined], ["event", "waiting", "monitor"]]);
	p.cancel("r1");
	const explicit = await p.start({ starter: { kind: "boss" }, sessions: ["driver", "car", "tester"], except: ["driver"] });
	assert.deepEqual(explicit.pass.targets.map(t => t.name), ["car", "tester"]);
});

test("the typed reload is exactly two Herdr calls with their timeouts; the server's reads spawn nothing", async () => {
	const calls: [string[], number | undefined][] = [];
	await typeInto(async (args, ms) => (calls.push([args, ms]), ""))("wA:p3");
	assert.deepEqual(calls, [[["pane", "send-text", "wA:p3", "/reload"], 5000], [["pane", "send-keys", "wA:p3", "enter"], 5000]]);
	const dir = mkdtempSync(join(tmpdir(), "sb-reloadwire-"));
	mkdirSync(join(dir, "capacity", "load"), { recursive: true });
	const now = Date.now(), pressure = (level: string, at = now) => writeFileSync(join(dir, "capacity", "load", "pressure.json"), JSON.stringify({ v: 1, at, state: { level, since: at, hot: 0 } }));
	const cp = createRequire(import.meta.url)("node:child_process") as Record<string, (...a: unknown[]) => unknown>;
	const names = ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync", "fork"], real = Object.fromEntries(names.map((n) => [n, cp[n]!]));
	let spawned = 0;
	for (const n of names) cp[n] = (...a: unknown[]) => (spawned++, real[n]!(...a));
	syncBuiltinESMExports();
	try {
		assert.equal(redNow(dir, now), false, "no sample");
		pressure("red");
		assert.equal(redNow(dir, now), true);
		pressure("red", now - 11 * 60_000);
		assert.equal(redNow(dir, now), false, "a stale sample");
		assert.equal(trainsRun(dir, () => now), false);
		mkdirSync(join(dir, "loops"), { recursive: true });
		writeFileSync(join(dir, "loops", "loops-C.json"), JSON.stringify({ loops: [{ status: "active", expiresAt: now + 60_000 }] }));
		const run: [string[], number | undefined][] = [];
		const reloads = startReloads({
			dir: join(dir, "reload"), stateDir: dir, root: dir, loopsDir: join(dir, "loops"), version: "2.0.0", now: () => now, log: () => {}, lookup: (key) => ({ pane: `p${key}` }), world: async () => ({ panes: [], workspaces: [] }),
			read: async () => ({ bases: [{ id: "w", label: "w", mark: "idle", tower: null, outposts: [], outside: [], tabs: [{ id: "t", label: "t", units: [unit("A"), unit("B"), unit("C")] }] }] }),
			hub: () => ({ bridgeOf: (s) => ({ id: `b${s}`, reload: s === "A", running: 0 }), reload: async () => ({ accepted: true }), probe: async () => ({ editor: "empty" }) }),
			run: async (args, ms) => (run.push([args, ms]), ""),
		});
		const { pass } = await reloads.start({ starter: { kind: "boss" } });
		await reloads.step();
		reloads.stop();
		assert.deepEqual(pass.targets.map((t) => [t.name, t.state, t.why]), [["A", "requested", undefined], ["B", "typed", undefined], ["C", "waiting", "loop"]], "C's active loop holds it");
		assert.deepEqual(run.map(([a]) => a.slice(0, 2).join(" ")), ["pane send-text", "pane send-keys"], "the typed reload's two calls, and no other");
		assert.equal(spawned, 0, "nothing of the server's own spawns");
	} finally {
		Object.assign(cp, real);
		syncBuiltinESMExports();
	}
});
