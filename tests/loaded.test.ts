import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { REGISTER, startBridge, type Dialogs, type ToHub } from "../src/bridge.ts";
import { createControl } from "../src/control.ts";
import { createHub } from "../src/dialogs.ts";
import { routeOf } from "../src/operateroutes.ts";
import type { LoadedList } from "../src/contracts/loaded.ts";

const rule = 'Always read this.\n<team_work>\nnot an extension\n</team_work>\n' + '字'.repeat(70000);
const prompt = ['Forced preface', '<tools>\npi\n</tools>', `<project_context>\n<project_instructions path="/work/AGENTS.md">\n${rule}\n</project_instructions>\n</project_context>`,
	'<skills>\n<available_skills>\n  <skill>\n    <name>lookup</name>\n    <description>A &amp; B</description>\n    <location>/work/SKILL.md</location>\n  </skill>\n</available_skills>\n</skills>', '<team_work>\nreal extension\n</team_work>', '<cwd>\n/work\n</cwd>'].join('\n\n');
function world(t: TestContext, sources?: { source: string; path: string }[]) {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), 'loaded-'))), file = join(dir, 'agent.jsonl');
	writeFileSync(join(dir, 'gui.json'), JSON.stringify({ ownerSession: 'G', pid: process.pid }));
	writeFileSync(file, '');
	const owner = { sessionId: 'G', epoch: 'e' }, snapshot = () => ({ connected: true, owner });
	type Receive = (e: object) => void;
	let receive: Receive, ask: Receive, reads = 0;
	const messages: ToHub[] = [], handlers = new Map<string, ((e: object, ctx: object) => void)[]>();
	const api = (gui: boolean) => ({ events: { on: () => () => {}, emit(name: string, r: { onReady(c: object): void; onEvent: Receive }) {
		if (name !== REGISTER) return;
		if (gui) receive = r.onEvent; else ask = r.onEvent;
		r.onReady({ snapshot, publish(payload: ToHub, opts: { audience: string }) {
			if (!gui) { messages.push(payload); assert.equal(opts.audience, 'owner'); }
			(gui ? ask : receive)({ type: 'message', owner, fromSessionId: gui ? 'G' : 'S', payload });
		} });
	} }, on: (name: string, h: (e: object, ctx: object) => void) => handlers.set(name, [...(handlers.get(name) ?? []), h]),
	getActiveTools: () => sources?.map(s => s.path) ?? ['a', 'b'], getAllTools: () => (sources?.map(s => s.path) ?? ['a', 'b', 'disabled']).map((name, i) => ({ name, description: name + ' description', parameters: { type: 'object' }, sourceInfo: sources?.[i] ?? { source: 'npm:@a/pkg@7.2.1' } })) }) as unknown as ExtensionAPI;
	const ctx = { cwd: '/work', getContextUsage: () => ({ tokens: 30000 as number | null, contextWindow: 50000 }), getSystemPrompt: () => (++reads, prompt), sessionManager: { getSessionFile: () => file, getBranch: (): object[] => [{ id: '1', type: 'message', parentId: null, message: { role: 'user', content: 'hello' } }] } };
	const fire = (name: string) => handlers.get(name)?.forEach(h => h({}, ctx));
	const bridge = startBridge(api(false), { dir, env: { HERDR_PANE_ID: 'p', PI_INTERCOM_SESSION_ID: 'S' }, local: () => undefined, close: () => undefined });
	const hub = createHub(api(true), 'G', bridge);
	t.after(() => { fire('session_shutdown'); hub.stop(); rmSync(dir, { recursive: true, force: true }); });
	hub.start(() => {}); fire('session_start');
	const ref = { key: 'one', base: 'b', name: 'worker', role: 'main', pane: 'p', file, live: true };
	const bind = () => hub.relayed([{ id: 'S', herdrLocation: { paneId: 'p' } }] as never, new Map([['one', ref]]));
	bind();
	const control = createControl({ csrf: 'x', lookup: () => ref, canonical: s => s, loaded: hub.loaded });
	const send = (body = {}, remote = false, operate = false) => control.run(['loaded', 'one'], body, { remote, secure: true, ...(operate && { operate: true }) });
	const list = async () => { const r = await send(); assert.equal(r.status, 200); return r.body as LoadedList; };
	return { send, list, messages, dir, bind, hub, ctx, bridge, reads: () => reads };
}

test('only the local page and owner’s paired device reach the bridge, never operate (including teammates)', async t => {
	const w = world(t);
	for (const body of [{}, { id: 'a'.repeat(64) }]) assert.equal((await w.send(body, true, true)).status, 403);
	assert.equal(routeOf('POST', ['loaded', 'one'])?.cross, 'refused');
	assert.equal(w.reads(), 0);
	for (const remote of [false, true]) assert.equal((await w.send({}, remote)).status, 200);
	assert.equal(w.reads(), 2);
});

test('nested prompt tags count only inside the rule; only active schemas; bounded previews and full text over the broker', async t => {
	const w = world(t), a = await w.list(), rows = a.groups.flatMap(g => g.rows);
	assert.equal(a.groups.reduce((n, x) => n + x.tokens, 0), 30000);
	assert.deepEqual(a.groups.map(g => g.tokens), a.groups.map(g => g.tokens).sort((x, y) => y - x));
	const r = rows.find(x => x.kind === 'rule')!;
	assert.equal(r.preview, rule.slice(0, 400));
	assert.equal(rows.find(x => x.kind === 'skill')?.preview, 'A & B');
	assert.deepEqual(rows.filter(x => x.kind === 'extension').map(x => x.preview), ['real extension']);
	const [pkg] = rows.filter(x => x.kind === 'package');
	assert.equal(pkg.name, '@a/pkg'); assert.match(pkg.preview!, /a description.*object.*b description/s); assert.doesNotMatch(pkg.preview!, /disabled/);
	const full = await w.send({ id: r.id }, true);
	assert.deepEqual(full.body, { text: rule.slice(0, 64000), cut: true });
	assert.ok(w.messages.every(x => Buffer.byteLength(JSON.stringify(x)) < 15 * 1024));
	assert.ok(w.messages.filter(x => x.type === 'loaded-result').length > 3);
	assert.deepEqual(readdirSync(w.dir).sort(), ['agent.jsonl', 'gui.json']);
});

test('compaction keeps the tail, one summary, and custom messages apart by type; null uses the estimate', async t => {
	const w = world(t); w.ctx.getContextUsage = () => ({ tokens: null, contextWindow: 10000 }); w.ctx.getSystemPrompt = () => '';
	const user = (content: string) => ({ type: 'message', message: { role: 'user', content } });
	w.ctx.sessionManager.getBranch = () => [user('gone'.repeat(800)), user('here'), { type: 'compaction', firstKeptEntryId: '1', summary: 'abcd'.repeat(12), tokensBefore: 800 },
		{ type: 'custom_message', customType: 'one', content: '1234' }, { type: 'custom_message', customType: 'one', content: '5678' }, { type: 'custom_message', customType: 'two', content: 'other' }, user('post')]
		.map((e, i) => ({ ...e, id: String(i), parentId: i ? String(i - 1) : null, timestamp: '2026-10-11T10:10:10Z' }));
	const a = await w.list(); assert.equal(a.estimated, true); assert.equal(a.groups.reduce((n, g) => n + g.tokens, 0), a.total);
	assert.deepEqual(a.groups.find(g => g.kind === 'talk')?.rows.map(r => [r.kind, r.tokens]), [['summary', 12], ['user', 2]]);
	assert.deepEqual(a.groups.find(g => g.kind === 'extensions')?.rows.map(r => r.tokens), [2, 2]);
});

test('before a first message and at zero usage, count the opening material and say this is not a compaction', async t => {
	const w = world(t);
	for (const tokens of [0, 50]) {
		if (tokens) w.ctx.sessionManager.getBranch = () => [];
		w.ctx.getContextUsage = () => ({ tokens, contextWindow: 50000 });
		const a = await w.list(); assert.ok(a.total > 500); assert.equal(a.estimated, true); assert.equal(a.opening, true);
		assert.equal(a.groups.reduce((n, g) => n + g.tokens, 0), a.total);
	}
});

test('opaque forced prompts and bare text stay unattributed; positive estimates scale down', async t => {
	const w = world(t);
	for (const text of ['forced <skill>xxx</skill>', 'bare text', '']) {
		w.ctx.getSystemPrompt = () => text;
		assert.deepEqual((await w.list()).groups.map(g => g.kind).sort(), ['rest', 'talk', 'tools']);
	}
	w.ctx.getSystemPrompt = () => prompt;
	for (const tokens of [1, 97, 15000]) {
		w.ctx.getContextUsage = () => ({ tokens, contextWindow: 50000 }); const a = await w.list();
		assert.equal(a.total, tokens); assert.equal(a.groups.reduce((n, g) => n + g.tokens, 0), tokens);
		for (const g of a.groups) { assert.ok(g.tokens >= 0); if (g.kind !== 'rest') assert.equal(g.rows.reduce((n, r) => n + r.tokens, 0), g.tokens); }
	}
});

test('a closing section tag quoted inside a rule is still part of that file', async t => {
	const w = world(t), body = 'Before\n</project_context>\nAfter';
	w.ctx.getSystemPrompt = () => prompt.replace(rule, body);
	const rows = (await w.list()).groups.flatMap(g => g.rows);
	assert.equal(rows.find(r => r.kind === 'rule')?.preview, body);
	assert.equal(rows.find(r => r.kind === 'extension')?.preview, 'real extension');
});

test('appended plain prose does not hide the last section, and a rule may quote its own closer', async t => {
	const w = world(t);
	w.ctx.getSystemPrompt = () => '<team_work>\nUseful info\n</team_work>\n\nExtra instructions.';
	assert.equal((await w.list()).groups.find(g => g.kind === 'extensions')?.rows[0].preview, 'Useful info');
	const body = 'Before\n</project_instructions>\nAfter';
	w.ctx.getSystemPrompt = () => prompt.replace(rule, body);
	assert.equal((await w.list()).groups.find(g => g.kind === 'rules')?.rows[0].preview, body);
});

test('tools name the actual file, folder or Git repository, not the transport', async t => {
	const w = world(t, [{ source: 'auto', path: '/mine/one.ts' }, { source: 'auto', path: '/mine/two.ts' },
		{ source: 'local', path: '/mine/calendar/src/index.ts' }, { source: 'cli', path: '/mine/extra.js' }, { source: 'git:github.com/org/clock.git@feature/session', path: '/src/index.ts' }]);
	const rows = (await w.list()).groups.find(g => g.kind === 'tools')!.rows;
	assert.deepEqual(rows.map(r => r.name).sort(), ['calendar', 'clock', 'extra.js', 'one.ts', 'two.ts']);
});

test('before reload, missing APIs and failures stay distinct; no text in errors, notices or logs', async t => {
	const w = world(t), log = ['warn', 'log', 'error'].map(k => t.mock.method(console, k as 'warn', () => {}));
	w.ctx.getSystemPrompt = () => { throw new Error('PRIVATE'); };
	for (const body of [{}, { id: 'PRIVATE' }]) { const r = await w.send(body); assert.ok(r.status >= 400); assert.doesNotMatch(JSON.stringify(r), /PRIVATE/); }
	assert.doesNotMatch(JSON.stringify(w.messages), /PRIVATE/); assert.ok(log.every(l => !l.mock.callCount()));
	Reflect.deleteProperty(w.ctx, 'getSystemPrompt'); assert.deepEqual((await w.send()).body, { old: 'pi', total: 30000, window: 50000 });
	Reflect.deleteProperty(w.ctx, 'getContextUsage'); assert.deepEqual((await w.send()).body, { old: 'pi' });
	const report = w.messages.find((x): x is Dialogs => x.type === 'dialogs' && !!x.loaded)!;
	w.hub.receive('S', { ...report, loaded: undefined }); w.bind(); assert.deepEqual((await w.send()).body, { old: 'bridge' });
});
