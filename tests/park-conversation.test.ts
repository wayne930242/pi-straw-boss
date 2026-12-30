import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
import { type AgentSession, type ExtensionUIContext, createAgentSession, DefaultResourceLoader, ModelRuntime, SettingsManager, SessionManager } from '@earendil-works/pi-coding-agent';
import { opener } from '../src/opener.ts';
import { createStrawBoss } from '../src/panefull.ts';
import { noteMissed, readLedger } from '../src/revive.ts';
import { loadRecord, recordPath } from '../src/roles.ts';
import { createDeadWatch } from '../src/server/deadwatch.ts';
import { ledgerOfBranch } from '../src/todo/replay.ts';
import { World, PROMPT_DIR, type Peer, until } from './fakes.ts';

// Real pi AgentSession, extension, transcript, watchdog process and opener. Only the model and the Herdr and broker transports stay offline.
for (const mode of ['wrap', 'save', 'leave', 'failed wrap', 'interrupted', 'check', 'sender cap', 'by hand', 'server restart after join', 'late input', 'late saved message', 'old wakes', 'old wakes, pause'] as const) test(`real pi: close after the answer or resume once with all messages: ${mode}`, async t => {
	const world = new World(), { herdr, broker, stateDir } = world;
	const agentDir = realpathSync(mkdtempSync(join(tmpdir(), 'pi-park-rehearsal-'))), cwd = join(agentDir, 'project'), root = join(agentDir, 'sessions');
	mkdirSync(cwd); mkdirSync(root);
	herdr.workspaces[0]!.worktree = { checkout_path: cwd };
	const opened: { pair: Peer; session: AgentSession }[] = [];
	let now = Date.now();
	const wakes: string[] = []; // of monitors that ended long ago: pi-loop-monitor sends one each time the agent settles
	const tower = world.tower('tower-wA', 'wA:t7', 'wA:p7');
	await tower.start();
	herdr.addPane('wA:p1', 'wA:t1');
	herdr.pane('wA:p1').tokens.sb_open_main = '1';
	const quit = async () => {
		const current = opened.pop(); if (!current) return;
		await current.session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' });
		broker.disconnect(current.pair); current.session.dispose();
	};
	t.after(async () => { await quit(); await world.stopAll(); rmSync(agentDir, { recursive: true, force: true }); });
	const start = async (pane: string, file?: string) => {
		const manager = file ? SessionManager.open(file) : SessionManager.create(cwd, root), id = manager.getSessionId();
		const pair: Peer = { id, name: 'Release watch', pane, regs: new Map() };
		broker.connect(pair);
		const here = herdr.pane(pane), env = { HERDR_PANE_ID: pane, HERDR_TAB_ID: here.tab_id, HERDR_WORKSPACE_ID: 'wA', PI_INTERCOM_SESSION_ID: id, PI_CODING_AGENT_DIR: agentDir, ...(file && mode === 'by hand' ? {} : { STRAW_BOSS_ROLE: 'main' }) };
		const faux = createFauxCore({ models: [{ id: 'faux-1' }] });
		const runtime = await ModelRuntime.create({ authPath: join(agentDir, 'auth.json'), modelsPath: null, refreshOnCreate: false });
		runtime.registerProvider('faux', { api: faux.api as never, baseUrl: 'http://faux.invalid', apiKey: 'x', streamSimple: faux.streamSimple as never, models: [{ id: 'faux-1', name: 'faux', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 4000 }] });
		let shutdown = false;
		const loader = new DefaultResourceLoader({ cwd, agentDir, noExtensions: true, noContextFiles: true, noSkills: true, noPromptTemplates: true, noThemes: true, extensionFactories: [pi => {
			pi.on('agent_settled', () => { const content = wakes.shift(); if (content) pi.sendMessage({ customType: 'pi-loop-monitor', content, display: false, details: { loopId: '1' } }, { deliverAs: 'steer', triggerTurn: true }); });
			pi.events.on('intercom:extension-register', value => broker.register(pair, value as never));
			pi.events.on('intercom:outbox-request', value => broker.outbox({ ...pair, emit: (key: string, data: unknown) => pi.events.emit(key, data) } as never, value as never));
			createStrawBoss({ env, stateDir, promptDir: PROMPT_DIR, run: herdr.runFor(pane), api: herdr.api, watch: world.watch, events: herdr.events,
				autoTower: false, cwd: () => cwd, now: () => now, sleep: async () => {}, later: (_pid, args) => void herdr.runFor(pane)(args),
				ask: async r => r.cmd === 'gui-lan-face' ? { ok: true, face: 'test-terminal' } : { ok: true, rows: [], towers: [], watches: [] },
			})(pi);
		}] });
		await loader.reload();
		const { session } = await createAgentSession({ cwd, agentDir, modelRuntime: runtime, model: runtime.getModel('faux', 'faux-1')!, resourceLoader: loader, sessionManager: manager, settingsManager: SettingsManager.inMemory({}) });
		opened.push({ pair, session });
		const uiContext = { confirm: async () => true, custom: async () => true, getEditorText: () => '', notify() {}, setStatus() {}, setWidget() {}, setEditorText() {} } as unknown as ExtensionUIContext;
		await session.bindExtensions({ mode: 'tui', uiContext, shutdownHandler: () => { shutdown = true; } });
		await world.quiet();
		return { session, faux, manager, id, shutdown: () => shutdown };
	};
	const first = await start('wA:p1');
	writeFileSync(join(stateDir, 'config.json'), '{}');
	const due = new Date(now + 24 * 3600000).toISOString();
	first.faux.setResponses([fauxAssistantMessage('Noted.')]);
	await first.session.prompt('The crate number is ORCHID-781. Remember it for the next shift.');
	const call = (args: Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage([fauxToolCall('boss_wrap', args)], { stopReason: 'toolUse' });
	const failed = fauxAssistantMessage([], { stopReason: 'error', errorMessage: 'provider failed' });
	const old = ['one', 'two', 'three'].map(n => `Loop ${n} fired`), late = old.map(() => fauxAssistantMessage('An old wake.')), woken = () => first.session.messages.filter(m => m.role === 'custom' && m.customType === 'pi-loop-monitor').length;
	const dropped = () => first.session.messages.some(m => m.role === 'custom' && /Not (parked|closed|wrapped)/i.test(JSON.stringify(m.content)));
	if (['wrap', 'save', 'leave', 'failed wrap', 'interrupted', 'old wakes'].includes(mode)) {
		first.manager.appendCustomEntry('todo/v1', { v: 1, sessionId: first.id, nextId: 1, tasks: [] });
		const count = () => broker.delivered.filter(m => m.message.includes('wrapped up')).length;
		let early = false;
		first.faux.setResponses([call({ summary: 'Done.', ...((mode === 'save' || mode === 'leave') && { mode }) }), async () => {
			early = first.shutdown() || count() > 0;
			if (mode === 'interrupted') await first.session.extensionRunner.emitInput('Wait, fix the footer.', undefined, 'interactive');
			return mode === 'failed wrap' ? failed : fauxAssistantMessage([]);
		}, ...(mode === 'old wakes' ? late : [])]);
		if (mode === 'old wakes') wakes.push(...old);
		await first.session.prompt('Wrap up now.');
		assert.match(JSON.stringify(first.session.messages.filter(m => m.role === 'toolResult')), /after.*answer/i);
		assert.equal(early, false);
		if (mode === 'interrupted' || mode === 'failed wrap') {
			if (mode === 'failed wrap') await until(dropped, 'model sees the cancellation');
			await world.quiet(); assert.equal(count(), 0); assert.equal(first.shutdown(), false);
		} else { await until(() => first.shutdown() || dropped(), 'quit after the normal stop'); assert.equal(dropped(), false); assert.equal(first.shutdown(), true); assert.equal(count(), 1); }
		if (mode === 'old wakes') assert.equal(woken(), 3);
		return;
	}
	first.manager.appendCustomEntry('todo/v1', { v: 1, sessionId: first.id, nextId: 2, tasks: [{ id: 1, subject: 'Build window', status: 'pending', metadata: { until: due } }] });
	const park = { until: due, why: 'CI', watch: { command: 'if [ -e flag ]; then echo done; exit 0; fi; touch flag; exit 75', cwd, minutes: 5 } };
	if (mode === 'check') {
		first.faux.setResponses([call({ park }), failed]);
		await first.session.prompt('Pause but answer before closing.');
		await until(dropped, 'model sees that the park failed');
		assert.equal(first.shutdown(), false);
		assert.equal(loadRecord(recordPath(stateDir, first.manager.getSessionFile()!))?.park, undefined);
	}
	first.faux.setResponses([call({ park }), fauxAssistantMessage(mode === 'sender cap' ? [] : 'Waiting.'), ...(mode === 'old wakes, pause' ? late : [])]);
	if (mode === 'old wakes, pause') wakes.push(...old);
	await first.session.prompt('Pause for CI.');
	const result = JSON.stringify(first.session.messages.filter(m => m.role === 'toolResult'));
	assert.match(result, /Parking accepted/);
	if (mode === 'old wakes, pause') { await until(() => first.shutdown() || dropped(), 'parked or refused'); assert.equal(dropped(), false); assert.equal(woken(), 3); }
	await until(first.shutdown, 'pi shutdown after settle');
	const file = first.manager.getSessionFile()!, role = recordPath(stateDir, file);
	if (mode === 'late input') await first.session.extensionRunner.emitInput('Please verify box LARCH.', undefined, 'interactive');
	if (mode === 'late saved message') {
		first.faux.setResponses([fauxAssistantMessage('Noted.')]);
		await first.session.sendCustomMessage({ customType: 'intercom_message', content: 'Please verify box LARCH.', display: true }, { triggerTurn: true });
	}
	await quit(); await world.quiet();
	assert.equal(herdr.panes.some(p => p.pane_id === 'wA:p1'), false);
	assert.equal(loadRecord(role)?.ended?.reason, 'parked');
	let next: Promise<Awaited<ReturnType<typeof start>>> | undefined, launches = 0, message = '', deliveries = 0;
	const manual = mode === 'by hand' || mode === 'server restart after join';
	if (mode === 'sender cap') {
		writeFileSync(role, JSON.stringify({ ...loadRecord(role), openedBy: 'sender-1' }));
		herdr.pane(tower.pane).tokens.sb_opened_by = 'sender-1'; herdr.pane(tower.pane).agent = 'pi';
	}
	if (manual) {
		noteMissed(stateDir, file, now, 'tower', 'Please verify box LARCH.');
		if (mode !== 'by hand') writeFileSync(role, JSON.stringify({ ...loadRecord(role), park: { ...loadRecord(role)!.park, wake: 'A message arrived.' } }));
		now += 1000; herdr.addPane('wA:p2', 'wA:t2');
		if (mode !== 'by hand') herdr.pane('wA:p2').tokens.sb_open_main = '1';
		next = start('wA:p2', file); await next;
	}
	herdr.onAgentStart = (pane, args) => { launches++; assert.equal(args[args.indexOf('--session') + 1], file); next = start(pane.pane_id, file); };
	const run = herdr.runFor(tower.pane), sessions = () => broker.sessionList();
	const send = async (to: string, text: string) => { assert.equal(to, first.id); message = text; deliveries++; return { status: 'sent' }; };
	const open = opener({ run, sessions, sessionsRoot: root, cwd, stateDir, workspaceId: 'wA', tower: () => ({ id: tower.id, name: tower.name }), sleep: async () => { await next; }, send });
	const server = () => createDeadWatch({ stateDir, run, sessions, root, now: () => now, recovering: () => false, workspaces: async () => [{ workspace: 'wA' }],
		log() {}, notice: () => false, parking: { red: () => false, answered: () => false, deliver: (_ws: string, to: string, text: string) => send(to, text), revive: (_ws, r) => open.revive(r) } });
	const look = async () => { const s = server(); await s.sweep(); await s.checksSettled(); };
	await look(); if (!manual && !mode.startsWith('late')) assert.equal(launches, 0);
	now += 5 * 60000; await look(); await look();
	assert.equal(launches, manual ? 0 : 1, JSON.stringify(loadRecord(role)?.park));
	assert.equal(deliveries, 1); assert.deepEqual(readLedger(stateDir, file).missed, []);
	assert.equal(herdr.pane(opened.at(-1)!.pair.pane!).tokens.sb_role, 'main');
	const second = await next!;
	assert.equal(second.id, first.id); assert.equal(loadRecord(role)?.role, 'main'); assert.equal(loadRecord(role)?.park, undefined);
	assert.equal(ledgerOfBranch(second.manager.getBranch())?.tasks[0]?.subject, 'Build window');
	assert.ok(second.session.getActiveToolNames().includes('boss_wrap'));
	assert.match(message, /parked this conversation/);
	if (manual || mode.startsWith('late')) assert.equal((JSON.stringify(second.session.messages) + message).match(/LARCH/g)?.length, 1);
	else { assert.match(message, /check completed/); assert.match(message, /Untrusted check output.*done/); }
	assert.equal(readLedger(stateDir, file).attempts.length, 0);
	second.faux.setResponses([context => fauxAssistantMessage(JSON.stringify(context.messages).match(/crate number is ([A-Z]+-\d+)/)?.[1] ?? 'unknown')]);
	await second.session.prompt(message);
	assert.match(JSON.stringify(second.session.messages.at(-1)), /ORCHID-781/);
});
