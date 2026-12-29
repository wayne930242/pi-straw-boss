import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createTab, HerdrError, panes, report, startPi, type Session } from "../src/herdr.ts";
import { ledgerPath, takeLock } from "../src/revive.ts";
import { loadRecord, recordPath } from "../src/roles.ts";
import { slotOf } from "../src/server/record.ts";
import { readQueue } from "../src/server/towerstore.ts";
import { moveHost, moveNotice, recoverMoves, type MoveDeps } from "../src/server/movehost.ts";
import { fixture } from "./core-contract.ts";
import { fakeCore } from "./fake-core.ts";
import { World } from "./fakes.ts";
import { fakeClock } from "./fake-clock.ts";
import { located } from "../src/sbcore/location.ts";

const id = "a1b2c3d4-0000-4000-8000-00000000d1ad", source = "wA:p1";
const claimsOff = '{"type":"custom","customType":"straw-boss-claims","data":{"off":true},"id":"1","parentId":null,"timestamp":"2026-12-01T00:00:00.000Z"}\n';
async function world(t: TestContext) {
	const f = await fixture(t, fakeCore), { cwd: dir, h } = f, { run } = f.host();
	mkdirSync(join(dir, "roles")); h.shellPids = true; h.workspace("wA").worktree = { checkout_path: dir };
	const file = join(dir, `2026-12-01T00-00-00-000Z_${id}.jsonl`), path = recordPath(dir, file);
	const contents = JSON.stringify({ type: "session", id, cwd: dir }) + '\n{"type":"custom","data":{"todos":[1],"wait":"work","topic":"Build"}}\n';
	writeFileSync(file, contents);
	const here = h.addPane(source, "wA:t1"), peers: Session[] = [], signals: number[] = [];
	function peer(paneId: string, pid: number) {
		peers.push({ id, pid, status: "idle", herdrLocation: { status: "current", paneId } });
	}
	function joinHerdr(p: typeof here) {
		const pid = 1000 + signals.length;
		p.agent_session = { value: file }; p.agent_status = "idle"; p.tokens.sb_role = "main";
		p.processes = [{ pid, name: "pi" }]; peer(p.pane_id, pid);
	}
	joinHerdr(here);
	writeFileSync(path, JSON.stringify({ role: "main", pane: source, tab: here.tab_id, terminal: here.terminal_id, workspace: "wA", file, openedBy: "tower", duty: "coordinator", at: Date.now() }));
	h.onAgentStart = (p, args) => { assert.equal(args.at(-1), file); joinHerdr(p); };
	const clock = fakeClock(), lag = { ms: 300 };
	const logs: string[] = [], notices: { workspace: string; text: string; key: string }[] = [];
	const d: MoveDeps = { run, stateDir: dir, root: dir, sessions: async () => peers.slice(), now: clock.now,
		log: (event, facts) => logs.push(JSON.stringify({ event, ...facts })),
		notice: (workspace, text, key) => { notices.push({ workspace, text, key }); },
		served: () => true, check: async () => ({ accepted: true }), alive: pid => peers.some(p => p.pid === pid),
		signal(pid) {
			const p = h.panes.find(p => p.processes?.[0]?.pid === pid)!;
			assert.ok(p); signals.push(pid); p.processes = [];
			clock.at(clock.elapsed() + lag.ms, () => { p.agent = "shell"; delete p.agent_session; });
			peers.splice(peers.findIndex(s => s.pid === pid), 1);
			appendFileSync(file, claimsOff); // sb's own shutdown (claimlook.ts)
		},
		async sleep(ms) {
			clock.advance(ms);
			for (const row of f.server.rows.values()) {
				const pane = `core:${row.id}`, index = peers.findIndex(p => p.herdrLocation?.paneId === pane);
				if (row.state === "ended" && index >= 0) peers.splice(index, 1);
				if (row.state !== "running" || index >= 0) continue;
				assert.equal(row.argv.at(-1), file); assert.equal(row.resume?.argv.at(-1), id);
				assert.equal(peers.length, 0); peer(pane, row.pid); row.labels.file = file;
				await report(run, "pane", pane, { sb_role: "main" });
			}
		},
	};
	return { ...f, d, peers, path, file, contents, here, signals, clock, lag, logs, notices, read: () => loadRecord(path)! };
}

test("Herdr's 300 ms look vs the move's 250 ms poll: 150 exits at each broker speed", async t => {
	let seed = 7;
	const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
	const failures = [];
	for (const net of [20, 60, 150]) for (let i = 0; i < 150; i++) {
		const { d, clock, lag, peers, away } = await world(t), { signal, sessions, alive } = d;
		let exit = 0; const phase = rnd() * 300;
		d.signal = pid => {
			exit = clock.elapsed() + 100 + rnd() * 1000;
			lag.ms = phase + Math.ceil((exit + 5 - phase) / 300) * 300 - clock.elapsed();
			signal(pid);
		};
		d.alive = pid => pid === 1000 && exit ? clock.elapsed() < exit : alive(pid);
		d.sessions = async () => { clock.advance(net); return sessions(); };
		const result = await moveHost(d, id).catch(() => undefined);
		if (!result?.pane.startsWith("core:") || peers.length !== 1) failures.push({ net, i });
		await away();
	}
	assert.deepEqual(failures, []);
});

test("one idle main there and back, without a revive or any change to the conversation", async t => {
	const f = await world(t);
	for (const expected of [/^core:/, /^wA:/]) {
		const result = await moveHost(f.d, id); assert.match(result.pane, expected);
		const record = f.read(); assert.equal(record.pane, result.pane); assert.equal(record.moving, undefined);
		assert.equal(record.terminal, (await panes(f.d.run)).find(p => p.pane_id === result.pane)?.terminal_id);
		assert.equal(record.openedBy, "tower"); assert.equal(record.duty, "coordinator");
		assert.equal(readFileSync(f.file, "utf8"), f.contents + claimsOff); assert.equal(f.peers.length, 1);
		assert.throws(() => readFileSync(ledgerPath(f.cwd, f.file)), /ENOENT/);
	}
	assert.deepEqual(f.signals, [1000]); assert.deepEqual(f.h.closed, [source]);
	assert.equal([...f.server.rows.values()][0]?.state, "ended");
});

for (const cut of [true, false]) test(`only a turn cut after the idle check wakes the moved main: ${cut}`, async t => {
	const f = await world(t), w = new World(); t.after(() => w.stopAll());
	await moveHost(f.d, id);
	const { run } = f.d; let launch: ReturnType<typeof f.read> | undefined;
	f.d.run = Object.assign(async (args: string[]) => {
		if (args[1] === "process-info") appendFileSync(f.file, cut ? '{"type":"message","message":{"role":"user","content":"private text"}}\n' : claimsOff);
		if (args[1] === "start") launch = f.read();
		return run(args);
	}, { core: run.core, herdr: run.herdr });
	await moveHost(f.d, id); assert.ok(launch);
	writeFileSync(f.path, JSON.stringify(launch));
	const a = w.agent({ id, pane: launch.pane, tab: launch.tab, ui: true, deps: { stateDir: f.cwd, server: null } });
	a.file = f.file; a.terminalEditor(); await a.start();
	assert.equal(a.tokens.sb_role, "main");
	assert.equal(a.sent.filter(m => m.triggerTurn && /Check what finished|確認中斷前/.test(m.content)).length, Number(cut));
});

for (const state of ["running", "different", "conflicting label", "conflicting resume", "partial", "ended", "offline", "disabled"]) test(`Herdr startup against a core role: ${state}`, async t => {
	const f = await world(t), w = new World(); t.after(() => w.stopAll());
	const { pane } = await moveHost(f.d, id), row = f.server.rows.get(pane.slice(5))!;
	if (state !== "disabled") writeFileSync(join(f.cwd, "config.json"), JSON.stringify({ core: { home: f.cwd } }));
	if (state === "different") { row.labels.file = "other"; row.resume!.argv = ["pi", "--session", "other"]; }
	if (state === "conflicting label") row.labels.file = "other";
	if (state === "conflicting resume") row.resume!.argv = ["pi", "--session", "other"];
	if (state === "partial") await f.server.silence(row);
	if (state === "ended") row.state = "ended";
	if (state === "offline") await f.away();
	const a = w.agent({ id, pane: source, tab: "wA:t1", ui: true, deps: { stateDir: f.cwd, server: null } });
	a.file = f.file; a.terminalEditor(); await a.start();
	assert.equal(a.stopped, state === "running");
	if (state === "running") {
		assert.ok(a.notices.some(n => n.text.includes(pane))); assert.equal(w.broker.registrations.length, 0);
		assert.equal(a.tokens.sb_role, undefined); assert.equal(f.read().pane, pane);
	} else assert.ok(w.broker.registrations.length);
});

for (const [late, end] of [["offline", "back"], ["lost", "back"], ["starting", "back"], ["offline", "taken"], ["offline", "never"]] as const) test(`an older copy in Herdr joins nothing until core has settled the row: ${late}, ${end}`, async t => {
	const f = await world(t), w = new World(); t.after(() => w.stopAll());
	const { pane } = await moveHost(f.d, id);
	writeFileSync(join(f.cwd, "config.json"), JSON.stringify({ core: { home: f.cwd } }));
	const row = f.server.rows.get(pane.slice(5))!, clock = fakeClock(); let asked = 0;
	if (late === "offline") await f.away(); else row.state = late;
	const a = w.agent({ id, pane: source, tab: "wA:t1", ui: true, deps: { stateDir: f.cwd, server: null, now: clock.now, sleep: async (ms: number) => {
		clock.advance(ms); if (ms !== 1000 || ++asked !== 5) return;
		assert.equal(w.broker.registrations.length, 0); assert.equal(a.tokens.sb_role, undefined);
		assert.ok(a.notices.some(n => /core|核心/.test(n.text)));
		if (end === "taken") writeFileSync(f.path, JSON.stringify({ ...f.read(), pane: source }));
		if (end === "back") { if (late === "offline") await f.back(); else row.state = "running"; }
	} } });
	a.file = f.file; a.terminalEditor(); await a.start();
	assert.ok(asked >= 5); assert.equal(a.stopped, end === "back");
	if (end === "back") { assert.equal(f.read().pane, pane); assert.equal(w.broker.registrations.length, 0); assert.equal(a.tokens.sb_role, undefined); }
	else assert.ok(w.broker.registrations.length);
	if (end === "never") assert.ok(asked <= 61);
});

test("a start whose handlers each get a context of their own still joins", async t => {
	const f = await world(t), w = new World(); t.after(() => w.stopAll());
	writeFileSync(join(f.cwd, "config.json"), JSON.stringify({ core: { home: f.cwd } }));
	const a = w.agent({ id, pane: source, tab: "wA:t1", ui: true, deps: { stateDir: f.cwd, server: null }, extensions: pi => {
		const on = pi.on as (type: string, handler: (event: unknown, ctx: object) => unknown) => void;
		Object.assign(pi, { on: (type: string, handler: (event: unknown, ctx: object) => unknown) => on(type, (event, ctx) => handler(event, Object.create(ctx) as object)) });
	} });
	a.file = f.file; a.terminalEditor(); await a.start();
	assert.ok(!a.stopped); assert.ok(w.broker.registrations.length);
});

for (const reason of ["new", "resume", "reload"]) test(`/${reason} during the core wait leaves no late start handlers or join`, async t => {
	const f = await world(t), w = new World(); t.after(() => w.stopAll());
	const { pane } = await moveHost(f.d, id), row = f.server.rows.get(pane.slice(5))!;
	writeFileSync(join(f.cwd, "config.json"), JSON.stringify({ core: { home: f.cwd }, towerRuns: { enabled: false } }));
	row.state = "lost";
	const deps = { stateDir: f.cwd, server: null }, nextId = reason === "reload" ? id : "next";
	let context: object, switched = false;
	const old = w.agent({ id, pane: source, tab: "wA:t1", ui: true, extensions: pi => pi.on("session_start", (_, ctx) => { context = ctx; }),
		deps: { ...deps, sleep: async ms => {
			if (ms !== 1000 || switched) return;
			switched = true;
			await old.stop(reason);
			// Pi invalidates the old context after shutdown. Also exercise the gap before invalidation.
			if (reason !== "resume") for (const key of Object.keys(context)) Object.defineProperty(context, key, { get() { throw new Error(`ended context: ${key}`); } });
			row.state = "ended";
			w.herdr.pane(source).tokens.sb_open_main = "1";
			const next = w.agent({ id: nextId, pane: source, env: { STRAW_BOSS_ROLE: "main" }, ui: true, deps });
			if (reason === "reload") next.file = f.file;
			next.terminalEditor(); await next.fire("session_start", { reason }); await w.quiet();
		} } });
	old.file = f.file; old.terminalEditor(); await old.start();
	assert.ok(switched);
	assert.deepEqual(w.broker.registrations.filter(r => r.namespace.startsWith("straw-boss/tab/")).map(r => r.id), [nextId]);
	assert.equal(w.herdr.pane(source).tokens.sb_role, "main");
	if (reason !== "reload") assert.equal(f.read().pane, pane);
});

test("a power loss that undoes end cannot let the old core main join or replace its Herdr successor", async t => {
	const f = await world(t), w = new World(); t.after(() => w.stopAll());
	const { pane } = await moveHost(f.d, id), original = await f.row(pane);
	const old = structuredClone(original), result = await moveHost(f.d, id);
	old.pid = process.pid; old.started++; old.life.restored = true; old.life.losses.push(1);
	f.server.rows.set(old.id, old);
	const agent = w.agent({ id, pane: "nowhere", outsideHerdr: true, env: { SBCORE_HOME: f.cwd, SBCORE_ID: old.id }, deps: { stateDir: f.cwd, server: null } });
	agent.file = f.file; agent.terminalEditor(); await agent.fire("session_start", { reason: "startup" });
	assert.equal(f.server.rows.get(old.id)?.state, "ended");
	assert.equal(agent.sent.length, 0); assert.equal(f.read().pane, result.pane);
	assert.equal(f.peers.length, 1); assert.equal(f.peers[0]?.herdrLocation?.paneId, result.pane);
});

for (const cut of ["before end", "after end", "reserved", "started", "joined"]) test(`restart: ${cut}`, async t => {
	const f = await world(t), { d, file, path, here } = f;
	const moving = { stopping: true, bytes: statSync(file).size, from: source, to: "core", at: d.now(), pid: 1000, terminal: here.terminal_id, tab: here.tab_id };
	writeFileSync(path, JSON.stringify({ ...f.read(), moving }));
	takeLock(f.cwd, file, d.now()); writeFileSync(`${ledgerPath(f.cwd, file)}.lock`, "98765432");
	if (cut !== "before end") d.signal(1000);
	if (["reserved", "started", "joined"].includes(cut)) {
		const tab = await createTab(d.run, "wA", f.cwd, ["STRAW_BOSS_ROLE=main"], "Build", id);
		writeFileSync(path, JSON.stringify({ ...f.read(), pane: tab.paneId, tab: tab.tabId, moving: { ...moving, sent: d.now() } }));
		if (cut !== "reserved") await startPi(d.run, d.sleep, "move", tab.paneId, ["--session", file]);
		if (cut === "joined") await d.sleep(1);
	}
	for (let i = 0; i < 2; i++) await recoverMoves({ ...d, run: f.host().run });
	if (cut === "before end") { // still alive: settled quietly once the move has run out
		assert.ok(f.read().moving); assert.equal(f.peers.length, 1);
		f.clock.advance(300_000); await recoverMoves(d); assert.deepEqual(f.notices, []);
	}
	assert.equal(f.read().moving, undefined); assert.equal(f.peers.length, 1);
	assert.equal(f.read().pane, f.peers[0]!.herdrLocation!.paneId);
	assert.equal(f.server.opened.length + f.h.calls.filter(c => c[1] === "start").length, cut === "before end" ? 0 : 1);
});

test("one missed broker-side core list during join does not withdraw the new pi", async t => {
	const f = await world(t), core = f.d.run.core!; let missed = false;
	f.d.sessions = located({ listSessions: async () => f.peers.map(p => p.herdrLocation?.paneId?.startsWith("core:")
		? { ...p, herdrLocation: { status: "not_hosted" } } as Session : p) }, { ...core, list: async ms => {
		if (!missed) { missed = true; throw new HerdrError("timeout", "list timed out"); }
		return core.list(ms);
	} });
	const result = await moveHost(f.d, id);
	assert.ok(missed); assert.equal((await f.row(result.pane)).state, "running"); assert.equal(f.server.opened.length, 1);
});

test("a new terminal after a live Herdr update still holds the same foreground main", async t => {
	const f = await world(t); f.here.terminal_id += "-new";
	assert.match((await moveHost(f.d, id)).pane, /^core:/); assert.deepEqual(f.h.closed, [source]);
});

test("a second pi taking the file between exit and broker disconnect wins", async t => {
	const f = await world(t), signal = f.d.signal;
	f.d.signal = pid => { signal(pid); f.peers.push({ id, pid: 2000, herdrLocation: { status: "current", paneId: "wB:p1" } }); };
	await assert.rejects(moveHost(f.d, id), /twin/);
	assert.equal(f.read().moving, undefined); assert.equal(f.server.opened.length, 0);
});

test("a lost worker on a complete list no longer holds the file during recovery", async t => {
	const f = await world(t), { d, path, here } = f;
	writeFileSync(path, JSON.stringify({ ...f.read(), moving: { from: source, to: "core", at: d.now(), pid: 1000, terminal: here.terminal_id, tab: here.tab_id } }));
	d.signal(1000);
	await f.core.request({ op: "open", key: "worker", id: "worker", argv: ["script"], cwd: f.cwd, labels: { file: f.file }, on_loss: "tell" });
	f.server.rows.get("worker")!.state = "lost";
	await recoverMoves(d); assert.equal(f.peers.length, 1); assert.match(f.read().pane, /^core:/); assert.deepEqual(f.notices, []);
});

test("a peer without a place before launch holds the move without proving a rival", async t => {
	const f = await world(t), { signal } = f.d;
	f.d.signal = pid => { signal(pid); f.peers.push({ id, pid: 2000 }); };
	await assert.rejects(moveHost(f.d, id), /waiting/);
	assert.ok(f.read().moving); assert.equal(f.server.opened.length, 0); assert.deepEqual(f.notices, []);
	f.peers.pop(); await recoverMoves(f.d);
	assert.equal(f.server.opened.length, 1); assert.equal(f.peers.length, 1);
});

test("a new owner arriving just after launch keeps the file and the move withdraws only its own pi", async t => {
	const f = await world(t), sleep = f.d.sleep;
	f.d.sleep = async ms => {
		await sleep(ms);
		if (f.peers.length && f.peers[0]?.herdrLocation?.paneId?.startsWith("core:")) {
			f.h.addPane("wB:p1", "wB:t1").agent_session = { value: f.file };
		}
	};
	await assert.rejects(moveHost(f.d, id), /twin/);
	assert.equal(f.read().moving, undefined); assert.equal(f.server.opened.length, 1);
	assert.equal([...f.server.rows.values()][0]?.state, "ended");
	assert.equal(f.h.pane("wB:p1").agent_session?.value, f.file);
});

test("losing the role during the idle probe cancels before sending a signal", async t => {
	const f = await world(t);
	f.d.check = async () => { writeFileSync(f.path, JSON.stringify({ ...f.read(), role: "tower" })); return { accepted: true }; };
	await assert.rejects(moveHost(f.d, id), /changed/);
	assert.deepEqual(f.signals, []); assert.equal(f.read().role, "tower");
});

test("the move log pairs each start with a safe outcome and reason, even before stop", async t => {
	const f = await world(t);
	await assert.rejects(moveHost(f.d, "private text --session"), /main/);
	await moveHost(f.d, id);
	assert.equal(f.logs.filter(x => x.includes("move-start")).length, 2);
	assert.ok(f.logs.some(x => /refused/.test(x) && /main/.test(x)));
	assert.ok(f.logs.some(x => /moved/.test(x) && /joined/.test(x)));
	assert.doesNotMatch(f.logs.join(""), /private text|--session|\.jsonl/);
	assert.deepEqual(f.notices, []);
});

for (const failure of ["expired", "file", "gone", "offline"]) test(`a restart tells the tower once when recovery ends without the main: ${failure}`, async t => {
	const f = await world(t), { d, path, here, clock } = f;
	const moving = { from: source, to: "core", at: d.now(), pid: 1000, terminal: here.terminal_id, tab: here.tab_id,
		...(failure === "offline" ? { sent: d.now() } : {}) };
	const record = JSON.stringify({ ...f.read(), moving });
	writeFileSync(path, record); d.signal(1000); clock.advance(300);
	if (failure === "expired") clock.advance(300_000);
	if (failure === "file") writeFileSync(f.file, "private text");
	if (failure === "offline") await f.away();
	if (failure === "gone") {
		const { sessions } = d;
		d.sessions = async () => { writeFileSync(path, JSON.stringify({ ...f.read(), moving: undefined })); return sessions(); };
	}
	await recoverMoves(d); clock.advance(310_000); await recoverMoves(d);
	assert.equal(f.read().moving, undefined); assert.equal(f.notices.length, 1);
	assert.equal(f.notices[0]!.workspace, "wA"); assert.ok(f.notices[0]!.text.includes(id.slice(0, 8)));
	if (failure === "offline") assert.match(f.notices[0]!.text, /stopped.*timed out|已停止.*逾時/);
	assert.doesNotMatch(f.logs.join("") + f.notices[0]!.text, /private text|--session|\.jsonl/);
	assert.ok(f.logs.some(x => /down|unconfirmed/.test(x)));
	writeFileSync(path, record); await recoverMoves({ ...d }); assert.equal(f.notices.length, 1);
});

test("a workspace without a serving tower keeps one move notice for its next run", async t => {
	const f = await world(t), slot = slotOf(f.cwd, {}), { signal } = f.d;
	f.d.notice = moveNotice(slot, f.clock.now, () => false);
	f.d.signal = pid => { signal(pid); f.h.addPane("wB:p2", "wB:t2").agent_session = { value: f.file }; };
	await assert.rejects(moveHost(f.d, id), /down_twin/); await recoverMoves(f.d);
	const queue = readQueue(slot, "wA"); assert.equal(queue.length, 1);
	assert.equal(queue[0]!.quiet, true); assert.match(queue[0]!.text, /Another pi|另一個 pi/);
	assert.deepEqual(readQueue(slot, "wB"), []);
});

test("failed notice delivery retries just the notice, never the start", async t => {
	const f = await world(t), { d, path, here } = f;
	writeFileSync(path, JSON.stringify({ ...f.read(), moving: { from: source, to: "core", at: d.now(), pid: 1000, terminal: here.terminal_id, tab: here.tab_id } }));
	d.signal(1000); f.h.addPane("wB:p2", "wB:t2").agent_session = { value: f.file };
	assert.equal(await recoverMoves({ ...d, notice: () => { throw new Error("queue full"); } }), true);
	delete f.h.pane("wB:p2").agent_session;
	await recoverMoves(d); assert.equal(f.server.opened.length, 0); assert.equal(f.notices.length, 1); assert.equal(f.read().moving, undefined);
});

test("an expired recovery with a joined main does not report it down", async t => {
	const f = await world(t), old = f.read();
	await moveHost(f.d, id);
	const moving = { from: source, to: "core", at: f.clock.now(), pid: 1000, terminal: old.terminal, tab: old.tab, sent: f.clock.now() };
	writeFileSync(f.path, JSON.stringify({ ...f.read(), moving })); f.clock.advance(301_000);
	await recoverMoves(f.d); assert.deepEqual(f.notices, []); assert.equal(f.read().moving, undefined);
	assert.ok(f.logs.some(x => /recover/.test(x) && /joined/.test(x)));
});

test("a slow shutdown stays pending across a restart, even with the old peer still listed", async t => {
	const f = await world(t), { signal } = f.d;
	f.d.signal = () => {};
	await assert.rejects(moveHost(f.d, id), /waiting/);
	assert.equal(await recoverMoves(f.d), true); assert.ok(f.read().moving);
	signal(1000); await recoverMoves(f.d);
	assert.equal(f.read().moving, undefined); assert.equal(f.peers.length, 1); assert.equal(f.server.opened.length, 1);
});

for (const why of ["expired", "read"]) test(`a tab opened for a start that never went out is closed again: ${why}`, async t => {
	const f = await world(t); await moveHost(f.d, id);
	const { run } = f.d; let created: string | undefined, fail = false;
	f.d.run = Object.assign(run.bind(null), { core: run.core, herdr: async (args: string[], ms?: number) => {
		if (args[0] === "tab" && args[1] === "create" && !created) {
			const r = await run.herdr!(args, ms); created = f.h.panes.at(-1)!.pane_id;
			if (why === "expired") f.clock.advance(240_000); else fail = true;
			return r;
		}
		return run.herdr!(args, ms);
	} }) as never;
	const { sessions } = f.d;
	f.d.sessions = async () => { if (fail) { fail = false; throw new HerdrError("timeout", "one lost read"); } return sessions(); };
	await moveHost(f.d, id).catch(() => {});
	assert.ok(created); assert.ok(f.h.closed.includes(created), "the unused tab is gone");
	if (why === "read") { assert.equal(f.peers.length, 1); assert.equal(f.read().moving, undefined); }
	else assert.equal(f.h.commands("agent", "start").length, 0);
});

test("a pi of ours still starting when the move runs out is not called stopped on both hosts", async t => {
	const f = await world(t); await moveHost(f.d, id);
	f.h.onAgentStart = p => { p.processes = [{ pid: 4242, name: "pi" }]; };
	await assert.rejects(moveHost(f.d, id), /waiting/);
	f.clock.advance(300_000); await recoverMoves(f.d);
	assert.equal(f.notices.length, 1); assert.doesNotMatch(f.notices[0]!.text, /not running|沒有執行/);
	assert.match(f.notices[0]!.text, /before sb could confirm|無法確認是否已重啟/);
});

test("core disappearing before any start goes straight back to Herdr", async t => {
	const f = await world(t), { sessions } = f.d; let cut = false;
	f.d.sessions = async () => {
		if (!cut && f.signals.length) { cut = true; await f.away(); }
		return sessions();
	};
	const result = await moveHost(f.d, id);
	assert.ok(result.back); assert.match(result.pane, /^wA:/);
	assert.equal(f.server.opened.length, 0); assert.equal(f.peers.length, 1); assert.equal(f.read().moving, undefined);
	assert.ok(f.logs.some(x => /back/.test(x) && /offline/.test(x)));
});

test("a lost open answer still requires a complete core list before fallback", async t => {
	const f = await world(t), { run, sleep } = f.d;
	f.d.sleep = ms => f.server.opened.length ? f.clock.sleep(ms) : sleep(ms);
	f.d.run = Object.assign(async (args: string[]) => {
		if (args[1] !== "start") return run(args);
		await run(args); await f.away(); throw new HerdrError("open_unknown", "lost");
	}, { core: run.core, herdr: run.herdr });
	await assert.rejects(moveHost(f.d, id), /offline|waiting/);
	assert.ok(f.read().moving?.sent); assert.equal(f.h.commands("agent", "start").length, 0);
	await f.back(); f.d.sleep = sleep; f.d.run = f.host().run; await recoverMoves(f.d);
	assert.equal(f.server.opened.length, 1); assert.equal(f.read().moving, undefined);
});

test("slow reads count toward the four-minute limit, also on recovery", async t => {
	const f = await world(t), { sessions, run } = f.d; const starts: number[] = [];
	f.d.sessions = async () => { f.clock.advance(2000); return sessions(); };
	f.d.run = Object.assign(async (args: string[]) => {
		if (args[1] === "start") {
			starts.push(f.clock.now() - f.read().moving!.at);
			if (starts.length === 1) { f.clock.advance(15_000); throw new HerdrError("open_unknown", "lost"); }
		}
		return run(args);
	}, { core: run.core, herdr: run.herdr });
	await moveHost(f.d, id).catch(() => {}); await recoverMoves(f.d);
	assert.equal(starts.length, 1, JSON.stringify(starts)); assert.ok(f.clock.elapsed() >= 240_000);
});

for (const result of ["late", "absent", "refused", "both failed"]) test(`move to core: ${result}`, async t => {
	const f = await world(t), { d } = f, run = d.run, sleep = d.sleep;
	let late: (() => Promise<string>) | undefined, waited = 0;
	d.run = Object.assign(async (args: string[]) => {
		if (args[1] !== "start") return run(args);
		if (!args.includes("--pane") || !args[args.indexOf("--pane") + 1]?.startsWith("core:")) {
			if (result === "both failed") throw new HerdrError("not_sent", "failed again");
			return run(args);
		}
		if (result === "refused" || result === "both failed") throw new HerdrError("core_error", "disk full");
		if (result === "late") late = () => run(args);
		throw new HerdrError("open_unknown", "lost reply");
	}, { core: run.core, herdr: run.herdr });
	d.sleep = async ms => { waited += ms; if (late && waited >= 15_000) { await late(); late = undefined; } await sleep(ms); };
	if (result === "both failed") {
		await assert.rejects(moveHost(d, id), /failed/); await recoverMoves(d);
		assert.equal(f.notices.length, 1); assert.match(f.notices[0]!.text, /stopped|停止/);
		assert.doesNotMatch(f.logs.join(""), /disk full|failed again/);
	}
	else {
		const moved = await moveHost(d, id);
		assert.match(moved.pane, result === "late" ? /^core:/ : /^wA:/);
		assert.equal(f.peers.length, 1); assert.equal(f.read().pane, moved.pane);
		assert.equal(!!moved.back, result !== "late");
	}
	assert.equal(f.read().moving, undefined);
	if (result === "absent") assert.ok(waited >= 15_000);
});

for (const reason of ["busy", "question", "monitor", "loop", "subagents", "editor", "train", "tower", "worker", "parked", "locked", "offline", "twin", "changed", "unserved"]) test(`no end or open for ${reason}`, async t => {
	const f = await world(t);
	if (reason === "unserved") f.d.served = () => false;
	else if (reason === "locked") t.after(takeLock(f.cwd, f.file, Date.now()));
	else if (reason === "offline") await f.away();
	else if (reason === "twin") f.h.addPane("wB:p1", "wB:t1").agent_session = { value: f.file };
	else if (reason === "changed") { f.here.terminal_id += "-new"; f.here.processes = [{ pid: 2000, name: "pi" }]; }
	else if (reason === "busy") f.peers[0]!.status = "thinking";
	else if (reason === "parked") writeFileSync(f.path, JSON.stringify({ ...f.read(), ended: { reason: "parked", at: Date.now() } }));
	else if (reason === "worker") writeFileSync(f.path, JSON.stringify({ ...f.read(), duty: "worker" }));
	else if (reason === "train" || reason === "tower") f.here.tokens.sb_role = reason;
	else f.d.check = async () => ({ accepted: false, reason });
	await assert.rejects(moveHost(f.d, id), /busy|question|monitor|loop|subagents|editor|main|locked|offline|twin|changed|unserved/);
	assert.deepEqual(f.signals, []); assert.equal(f.server.opened.length, 0); assert.equal(f.read().moving, undefined);
});
