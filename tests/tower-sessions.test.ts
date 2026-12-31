import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, linkSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { openReader, readers, type Reader } from "../src/history.ts";
import { buildNet, netSource, type Ref } from "../src/net.ts";
import { createOperate } from "../src/operateseam.ts";
import { idOf, transcriptKey } from "../src/server/operateledger.ts";
import { operateRecord } from "../src/server/operatewire.ts";
import { slotOf } from "../src/server/record.ts";
import { api, type Hub, image, watchSession, watchWorkspace } from "../src/watch.ts";
import { A, alice, world as boxWorld } from "./operate-box-world.ts";
import { assistant, header, lines, message, text } from "./sessions.ts";
import { run } from "../src/server/cli.ts";
import { callControl } from "../src/server/socket.ts";
import { KEEP_RUNS, listRuns, pruneRuns, readRun, type RunRecord, writeRun } from "../src/server/towerrunstore.ts";
import { towerDir } from "../src/server/towerstore.ts";
import { until } from "./server-world.ts";
import { TowerWorld } from "./tower-world.ts";

let world: TowerWorld;
beforeEach(() => { world = new TowerWorld(); });
afterEach(() => world.close());
const workspace = "wA", tower = "sb-tower-wa";
const defaultRoot = () => join(world.env.PI_CODING_AGENT_DIR!, "sessions");
const option = (args: string[], flag: string) => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
async function launch(headless = false) {
	world.setFlag(true, undefined, headless);
	const s = await world.start();
	await s.handle.ready;
	const ask = async (cmd: string, more: Record<string, unknown>) => {
		const { reply } = await callControl(s.handle.endpoint, world.record()!.secret, { cmd, ...more });
		assert.equal(reply?.ok, true, JSON.stringify(reply));
		return reply as Record<string, unknown>;
	};
	await ask("ensure-tower", { workspace });
	world.client(tower)!.incoming({ id: "main", name: "docs" }, { id: "m1", content: { text: "check" } });
	await until(() => listRuns(world.slot, workspace)[0]?.pid, "tower pi");
	const rec = listRuns(world.slot, workspace)[0]!, id = rec.id;
	const kid = [...world.kids.values()].find(k => k.run === id), args = kid?.args ?? world.pis.get(id)!.args;
	const dir = join(realpathSync(world.slot.dir), "tower-sessions", workspace, id);
	return { id, dir, args, rec, ask, kid };
}
for (const headless of [false, true]) test(`only this workspace event has its own session directory (${headless ? "child" : "pane"})`, async () => {
	const { id, args, dir } = await launch(headless);
	assert.equal(option(args, "--name"), `tower run · Alpha · ${id.slice(0, 8)}`);
	assert.equal(option(args, "--session-dir"), dir);
	assert.ok(existsSync(dir));
	assert.match(option(args, "--session-id")!, /^[a-f0-9-]{36}$/);
	assert.equal(args.includes("--session"), false);
});

// pi reports the name first, and makes the file at its first assistant message.
async function transcript() {
	const { id, rec, args, ask, dir } = await launch();
	const { token } = await ask("claim", { runId: id, pane: rec.pane, pid: rec.pid, started: `T-${rec.pid}` });
	const sm = SessionManager.create(world.root, dir, { id: option(args, "--session-id") });
	const file = sm.getSessionFile()!, session = sm.getSessionId();
	await ask("run-file", { token, file, session });
	const refs = (ws = workspace) => {
		const view = world.expose!.runs.view(workspace)!, keys = new Map<string, Ref>();
		const net = buildNet({ sessions: [{ id: tower }], workspaces: [{ workspace_id: ws, label: "Alpha", tokens: { tower } }],
			panes: [{ pane_id: "outside", tab_id: "other", workspace_id: ws, agent: "pi", agent_session: { value: file } }],
			children: () => [], sessionDir: defaultRoot(), services: () => view }, keys);
		assert.ok(!JSON.stringify(net).includes(dir));
		return keys;
	};
	assert.equal(refs().get(`run-${id}`)?.file, undefined);
	const event = (await ask("run-poll", { token, idle: true })).event as { id: string; kind: string };
	sm.appendCustomMessageEntry("straw-tower", "check", true, { id: event.id, kind: event.kind });
	sm.appendMessage(fauxAssistantMessage("handled"));
	await ask("run-taken", { token, id: event.id });
	const finish = async (boss = false) => {
		if (boss) await ask("run-boss", { token });
		await ask("run-done", { token, note: "handled", left: boss });
		world.live.delete(rec.pid!);
		await until(() => readRun(world.slot, workspace, id)?.outcome === "done", "completed run");
		return readRun(world.slot, workspace, id)!;
	};
	return { id, token, ask, session, refs, finish, file, dir };
}

test("only the owning event and tower fallback see pi's file, live and after the run; a link to a regular pi session never opens", async () => {
	const { id, file, session, refs, finish } = await transcript();
	assert.equal(refs().get(`run-${id}`)?.file, file);
	assert.equal(refs().get(tower)?.file, file);
	assert.equal(refs().get(session)?.file, undefined);
	assert.equal(refs("wB").get(`run-${id}`)?.file, undefined);
	assert.equal(refs("wB").get(tower)?.file, undefined);
	await finish();
	const held = refs();
	assert.equal(held.get(`run-${id}`)?.file, file);
	assert.equal((await SessionManager.list(world.root, dirname(file))).length, 1);
	assert.equal((await SessionManager.list(world.root, defaultRoot())).length, 0);
	mkdirSync(defaultRoot(), { recursive: true });
	const human = join(defaultRoot(), basename(file));
	renameSync(file, human);
	symlinkSync(human, file);
	assert.equal(refs().get(`run-${id}`)?.file, undefined);
	assert.equal(held.get(tower)?.file, undefined);
});

test("a later report cannot point the managed run at another session, even under the default root", async () => {
	const { id, token, ask, session, refs, file } = await transcript();
	mkdirSync(defaultRoot(), { recursive: true });
	const human = join(defaultRoot(), basename(file));
	writeFileSync(human, readFileSync(file));
	await ask("run-file", { token, session, file: human });
	assert.notEqual(refs().get(`run-${id}`)?.file, realpathSync(human));
	assert.notEqual(refs().get(tower)?.file, realpathSync(human));
});

const old = (id: string, file?: string): RunRecord => ({ id, workspace, kind: "local", pane: "p", agent: "tower", startedAt: "2029-01-01T00:00:00Z", events: [], outcome: "done", file });
function fill() {
	for (let i = 0; i < KEEP_RUNS; i++) writeRun(world.slot, old(`new-${i}`));
}
const idle = { live: async () => [] as string[], alive: () => false };
test("the 51st record retires only the unchanged, unshared automatic transcript, not its siblings", async () => {
	const { id, file, finish, dir } = await transcript();
	await finish();
	const sibling = join(dir, "notes.txt");
	writeFileSync(sibling, "keep");
	await pruneRuns(world.slot, workspace, idle);
	assert.ok(existsSync(file));
	fill();
	await pruneRuns(world.slot, workspace, idle);
	assert.equal(readRun(world.slot, workspace, id), undefined);
	assert.equal(existsSync(file), false);
	assert.ok(existsSync(sibling));
});

for (const retire of [false, true]) test(`expiry held across a live listing: ${retire ? "a retired server leaves the file" : "the owner can still expire it"}`, async () => {
	world.runTimers.watch = 60_000; // drive the exit tick ourselves
	const { id, token, ask, file } = await transcript(), runs = world.expose!.runs;
	fill();
	await ask("run-done", { token, note: "handled" });
	world.live.delete(world.pis.get(id)!.pid);
	const listed = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
	world.client(tower)!.listSessions = async () => { listed.resolve(); await release.promise; return []; };
	const tick = runs.tick();
	try {
		assert.ok(await Promise.race([listed.promise.then(() => true), tick.then(() => false)]), "expiry never checked for live sessions");
		assert.equal(readRun(world.slot, workspace, id), undefined);
		assert.ok(existsSync(file));
		if (retire) await runs.stop();
	} finally { release.resolve(); await tick; }
	assert.equal(existsSync(file), retire);
});

for (const reason of ["shared", "other workspace", "late reference", "duplicate", "boss", "user entry", "queued boss", "live", "pid", "no listing", "changed", "hard link", "symlink parent", "bad record", "no proof", "not ended"]) test(`keep a transcript on prune: ${reason}`, async () => {
	const { id, file, finish, dir } = await transcript();
	if (reason === "user entry") appendFileSync(file, '{"type":"message","message":{"role":"user"}}\n');
	if (reason === "queued boss") appendFileSync(file, '{"type":"custom_message","customType":"straw-tower","details":{"kind":"boss"}}\n');
	const r = await finish(reason === "boss");
	fill();
	if (reason === "shared") writeRun(world.slot, old("new-0", file));
	if (reason === "other workspace") writeRun(world.slot, { ...old("other", file), workspace: "wB" });
	if (reason === "changed") appendFileSync(file, '{"type":"custom"}\n');
	if (reason === "duplicate") writeFileSync(join(dir, "another.jsonl"), readFileSync(file));
	if (reason === "hard link") linkSync(file, join(world.root, "alias"));
	if (reason === "symlink parent") { renameSync(dir, `${dir}-moved`); symlinkSync(`${dir}-moved`, dir, "dir"); }
	if (reason === "bad record") writeFileSync(join(towerDir(world.slot, workspace), "runs", "oops.json"), "{");
	if (reason === "no proof") writeRun(world.slot, { ...old(id, file), startedAt: r.startedAt, endedAt: r.endedAt });
	if (reason === "not ended") writeRun(world.slot, { ...r, outcome: undefined, endedAt: undefined });
	await pruneRuns(world.slot, workspace, { alive: () => reason === "pid", live: async () => {
		if (reason === "no listing") throw new Error("offline");
		if (reason === "late reference") writeRun(world.slot, old("new-1", file));
		return reason === "live" ? [file] : [];
	} });
	assert.equal(!!readRun(world.slot, workspace, id), reason === "not ended");
	assert.ok(existsSync(file));
});

for (const change of ["conflict", "seal", "prune"]) test(`a cached live or recent reference obeys a later ${change} without rebuilding the net`, async () => {
	const { id, refs, ask, token, finish, file } = await transcript();
	const held = refs(), key = `run-${id}`;
	let visible = true;
	const net = netSource({ run: async () => "", sessions: async () => visible ? [{ id: tower }] : [],
		world: async () => ({ tabs: [], panes: [], workspaces: [{ workspace_id: workspace, label: "Alpha", tokens: { tower } }] }),
		services: () => world.expose!.runs.view(workspace), sessionDir: defaultRoot() });
	await net.read();
	assert.equal(net.lookup(key)?.file, file);
	visible = false;
	await net.read();
	assert.equal(net.lookup(key)?.live, false);
	if (change === "conflict") await ask("run-file", { token, session: "wrong", file });
	else {
		const done = await finish();
		assert.ok(done.eventSession?.seal);
		assert.equal(net.lookup(key)?.file, file);
		if (change === "seal") appendFileSync(file, lines([assistant("extra", null, [text("private")])]));
		else { fill(); await pruneRuns(world.slot, workspace); }
	}
	for (const k of [key, tower]) assert.deepEqual([held.get(k)?.file, net.lookup(k)?.file], [undefined, undefined]);
});

const privateText = lines([header("elsewhere"), message("pic", null, { role: "user", content: [{ type: "image", mimeType: "image/png", data: "eA==" }] }), assistant("new", "pic", [text("private")])]);
const heldHub = (refs: Map<string, Ref>): Hub => ({
	readers: readers(), workspace: () => [...refs.values()],
	lookup: key => { const r = refs.get(key); return r && { ...r, live: true }; },
});

test("a real watcher rechecks a managed run before a replacement can reset its stream, even before the next net refresh", async () => {
	const { id, refs, file } = await transcript(), hub = heldHub(refs()), key = `run-${id}`;
	const pool = hub.readers, out: unknown[] = [];
	let reader: Reader | undefined;
	hub.readers = { ...pool, acquire: (...args) => (reader = pool.acquire(...args)) };
	const watch = watchSession(hub, key, (_, data) => out.push(data));
	try {
		await watch.refresh();
		assert.match(JSON.stringify(out), /handled/);
		renameSync(file, `${file}.original`);
		writeFileSync(file, privateText);
		const page = await reader!.page().catch(() => undefined); // queue behind any in-flight file events
		assert.doesNotMatch(JSON.stringify({ out, page }), /private|elsewhere/);
	} finally { watch.stop(); }
});

for (const surface of ["history", "entry", "image", "cards"]) test(`a managed ${surface} read checks the file after lookup, even when an ordinary reader has cached that path`, async () => {
	const { id, refs, file } = await transcript(), key = `run-${id}`;
	const ref = { ...refs().get(key)! }, hub = heldHub(new Map([[key, ref]])); // a lookup that already returned
	renameSync(file, `${file}.original`);
	writeFileSync(file, privateText);
	const ordinary = hub.readers.acquire(file);
	try { assert.match(JSON.stringify(await ordinary.page()), /private/); } finally { hub.readers.release(file); }
	if (surface === "cards") {
		const out: unknown[] = [], w = watchWorkspace(hub, workspace, (_, data) => out.push(data));
		try { await w.refresh(); assert.doesNotMatch(JSON.stringify(out), /private/); } finally { w.stop(); }
	} else if (surface === "image") assert.equal(await image(hub, [key, "pic", "0"]).catch(() => undefined), undefined);
	else assert.equal((await api(hub, [surface, key, "new"], new URLSearchParams()).catch(() => ({ status: 404 }))).status, 404);
});

const readSeam = (files: Hub) => createOperate({ files, net: async () => ({ bases: [] }), active() {}, mirrors: { open() {}, close() {} }, control: { run: async () => { throw new Error("read only"); } } });

for (const surface of ["history", "entry", "image"]) test(`operate rechecks a live ${surface} read held across a box-to-team rescope`, async () => {
	const { id, refs, file } = await transcript(), files = heldHub(refs());
	appendFileSync(file, lines([message("pic", null, { role: "user", content: [text("box-only"), { type: "image", mimeType: "image/png", data: "eA==" }] })]));
	const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
	let hold = false;
	const wait = async <T>(read: Promise<T>) => {
		const value = await read;
		if (hold) { entered.resolve(); await release.promise; }
		return value;
	};
	files.readers = readers(1, (...args) => {
		const r = openReader(...args);
		return { ...r, page: (...a) => wait(r.page(...a)), entry: key => wait(r.entry(key)) };
	});
	const seam = readSeam(files), s = seam.api.open(() => {}), key = surface === "entry" ? tower : `run-${id}`;
	const parts = [surface, key, "pic", "0"].slice(0, surface === "history" ? 2 : surface === "entry" ? 3 : 4);
	const read = () => s.request("GET", parts, new URLSearchParams(), {}, { box: true, has: () => true });
	try {
		const allowed = await read();
		assert.equal(allowed.status, 200);
		assert.match(JSON.stringify(allowed.body), /box-only|eA==/);
		hold = true;
		const pending = read();
		await entered.promise;
		await s.rescope({ box: false, has: k => k === "a-main" });
		release.resolve();
		const refused = await pending;
		assert.notEqual(refused.status, 200);
		assert.doesNotMatch(JSON.stringify(refused.body), /box-only|eA==/);
	} finally { release.resolve(); seam.stop(); }
});

test("an operate watch that is still loading holds up no net reading, and sends nothing once its scope has narrowed", { timeout: 60_000 }, async () => {
	const { id, refs, file } = await transcript(), files = heldHub(refs()), key = `run-${id}`;
	appendFileSync(file, lines([message("late", null, { role: "user", content: [text("box-only")] })]));
	const failed = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), read = Promise.withResolvers<void>();
	let pages = 0;
	files.readers = readers(1, (...args) => {
		const r = openReader(...args);
		return { ...r, page: async (...a) => {
			if (pages++ === 0) { failed.resolve(); throw new Error("not yet"); } // so that a net reading starts the load
			entered.resolve();
			await release.promise;
			try { return await r.page(...a); } finally { read.resolve(); }
		} };
	});
	const out: unknown[] = [], seam = readSeam(files), s = seam.api.open((...args) => out.push(args));
	try {
		assert.equal((await s.watch("w1", key, true, { box: true, has: () => true })).status, 200);
		await failed.promise;
		while (pages < 2) { await seam.refresh(); await new Promise((r) => setImmediate(r)); }
		await entered.promise;
		await seam.refresh(); // a later reading ends too, while the load is held
		assert.equal(pages, 2, "one load at a time");
		await s.rescope({ box: false, has: (k) => k === "a-main" });
		release.resolve();
		await read.promise;
		await new Promise((r) => setImmediate(r));
		assert.doesNotMatch(JSON.stringify(out), /box-only/);
	} finally { release.resolve(); seam.stop(); }
});

test("a queued managed watch cannot send a revoked run when the relay drains", async () => {
	const { refs, ask, token, file } = await transcript(), w = boxWorld(), c = await w.open(alice, A, "box");
	const files = heldHub(new Map([["tower", { ...refs().get(tower)!, key: "tower" }]])), seam = readSeam(files);
	const sink = w.fo.sessions[0]!.sink, queued = Promise.withResolvers<void>();
	const s = seam.api.open((...args) => {
		for (let n = 0; n < 32; n++) sink("allowed", "history", { key: "a-main", items: [] });
		sink(...args);
		queued.resolve();
	});
	try {
		assert.equal((await s.watch("queued", "tower", true, { box: true, has: () => true })).status, 200);
		await queued.promise;
		assert.equal(w.out.length, 32);
		await ask("run-file", { token, session: "wrong", file });
		await w.run(500);
		assert.doesNotMatch(JSON.stringify(c.inner), /handled/);
	} finally { seam.stop(); w.box.stop(); }
});

for (const role of ["tower", "run"]) for (const swapped of [false, true]) test(`operate keeps ${role} provenance after restart: ${swapped ? "a link into pi's folder is refused" : "the verified transcript still reads"}`, async () => {
	const { id, file, refs, finish, dir } = await transcript();
	await finish();
	const key = role === "tower" ? tower : `run-${id}`, active = new Map([[key, refs().get(key)!]]), files = heldHub(active);
	const seam = readSeam(files);
	const gui = () => ({ api: seam.api, refs: () => [...active.values()], lookup: files.lookup });
	const open = () => operateRecord({ slot: world.slot, now: Date.now, gui, link: () => undefined, sessionDir: defaultRoot() }, { refresh: async () => {}, settled: () => ({ box: true }), device: () => undefined });
	try {
		const record = open();
		await record.observe();
		active.clear();
		await record.observe();
		assert.equal(record.ledger.rows()[0]?.ended, true);
		if (swapped) {
			mkdirSync(defaultRoot(), { recursive: true });
			const human = join(defaultRoot(), "human.jsonl");
			writeFileSync(human, privateText);
			renameSync(file, `${file}.original`);
			symlinkSync(human, file);
		}
		const book = open(), t = transcriptKey(idOf(file)), scope = { box: true, has: () => false };
		assert.equal(book.transcripts(() => ({ teams: ["team"], box: false })).has(t), false);
		const session = seam.api.open(() => {}, book.transcripts(() => ({ teams: [], box: true })));
		const request = (...parts: string[]) => session.request("GET", parts, new URLSearchParams(), {}, scope);
		const list = (await request("transcripts")).body as { rows: { id: string }[] }, history = await request("history", t);
		assert.deepEqual(list.rows.map(r => r.id), swapped ? [] : [idOf(file)]);
		assert.ok(!JSON.stringify(list).includes(dir));
		if (!swapped) {
			assert.equal(history.status, 200);
			assert.match(JSON.stringify(history.body), /handled/);
			fill(); await pruneRuns(world.slot, workspace);
		}
		assert.notEqual((await request("history", t)).status, 200);
		assert.notEqual((await request("entry", t, "new")).status, 200);
		assert.notEqual((await request("image", t, "pic", "0")).status, 200);
	} finally { seam.stop(); }
});

for (const target of ["run", "pointer", "chapter"]) test(`another server process publishes a ${target} reference in a different slot while expiry checks liveness`, async () => {
	const { file, finish } = await transcript();
	await finish(); fill();
	const other = slotOf(world.stateDir, { HERDR_SOCKET_PATH: join(world.root, "other.sock") });
	assert.notEqual(other.dir, world.slot.dir);
	const publish = `import {writeRun} from './src/server/towerrunstore.ts'; import {writePointer} from './src/server/bossconv.ts'; import {appendChapter} from './src/server/headchapters.ts';
		const [slot,record,target] = JSON.parse(process.argv[1]);
		if (target==='run') writeRun(slot,record);
		else if (target==='chapter') appendChapter(slot,Date.now(),record.file,'test');
		else writePointer(slot,record.workspace,{file:record.file,run:record.id,startedAt:record.startedAt,lastAt:record.startedAt,turns:1});`;
	let published = false;
	await pruneRuns(world.slot, workspace, { ...idle, live: async () => {
		execFileSync(process.execPath, ["--input-type=module", "--eval", publish, JSON.stringify([other, old("other", file), target])]);
		published = true;
		return [];
	} });
	assert.equal(published, true);
	assert.equal(existsSync(file), true, `shared via ${target}`);
});

test("offline inventory groups the retained legacy references without exposing contents or changing the files", async () => {
	const dir = join(defaultRoot(), "--project--"), file = join(dir, "time_id.jsonl");
	mkdirSync(dir, { recursive: true });
	writeFileSync(file, "private words");
	writeRun(world.slot, old("legacy", file));
	writeRun(world.slot, { ...old("joined", file), bossIn: "then" });
	let out = "";
	const deps = { env: world.env, stateDir: world.stateDir, out: (s: string) => { out += s; }, err: () => {} };
	assert.equal(await run(["tower-inventory"], deps), 0);
	assert.equal(out.includes("private words"), false);
	const inventory = JSON.parse(out);
	assert.equal(inventory.length, 1);
	assert.equal(inventory[0].file, realpathSync(file));
	assert.deepEqual(inventory[0].runs.map((r: RunRecord) => r.id).sort(), ["joined", "legacy"]);
	assert.equal(await run(["tower-inventory", "--apply"], deps), 2);
	assert.equal(readFileSync(file, "utf8"), "private words");
	assert.equal(listRuns(world.slot, workspace).length, 2);
});
