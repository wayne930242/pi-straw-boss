import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { createAgentSession, createToolSearchExtension, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
import { registerDeferred } from '../src/deferred.ts';
import { registerDoctor } from '../src/doctorlive.ts';
import { run } from '../src/server/cli.ts';
import { USAGE } from '../src/server/cliusage.ts';
import { STANDING_HINT } from '../src/standinghint.ts';
import { holdEndedThereText } from '../src/moments.ts';
import { World } from './fakes.ts';

let w = new World();
afterEach(async () => { await w.stopAll(); w = new World(); });
const rare = ['link_request', 'link_job', 'boss_rotate', 'sb_ward', 'boss_fork', 'boss_duty', 'sb_doctor'];
async function main(duty?: 'standing' | 'box') {
	mkdirSync(join(w.stateDir, 'link'), { recursive: true });
	writeFileSync(join(w.stateDir, 'link/enabled'), JSON.stringify({ v: 1, at: 1 }));
	const policy = { path: '/etc/straw-link/policy.json', uid: 1000, stat: () => ({ uid: 0, symlink: false }), writable: () => false, read: () => JSON.stringify({ unattended: true }) };
	const a = w.agent({ id: 'm', pane: 'wA:p1', tab: 'wA:t1', extensions: createToolSearchExtension(), deps: duty === 'box' ? { link: { policy } } : {} });
	await a.start(); await a.promote();
	if (duty === 'standing') await a.tool('boss_duty', { duty, reason: 'watch' });
	await a.run();
	return a;
}

test('a linked main starts with search, not its seven deferred tools; the pi loader and a reload keep the selection', async () => {
	const a = await main();
	assert.deepEqual(rare.filter(n => a.active?.includes(n)), []);
	for (const name of ['tool_search', 'boss_handover', 'boss_wait_ask', 'boss_broadcast', 'call_tower', 'pool']) assert.ok(a.active?.includes(name), name);
	for (const name of rare) assert.equal(a.tools.get(name)?.exposure, 'deferred', name);
	await a.tool('tool_search', { query: 'sb_ward', limit: 1 });
	assert.ok(a.active?.includes('sb_ward'));
	await a.fire('session_start', { reason: 'reload' }); await w.quiet(); await a.run();
	assert.deepEqual(rare.filter(n => a.active?.includes(n)), ['sb_ward']);
});
for (const duty of ['standing', 'box'] as const) test(`${duty} starts with link_job`, async () => {
	const a = await main(duty);
	assert.ok(a.active?.includes('link_job'));
	assert.ok(a.active?.includes('tool_search'));
	if (duty === 'box') assert.ok(!a.tools.has('link_request'));
});

test('taking standing duty loads link_job in the same turn', async () => {
	const a = await main();
	assert.ok(!a.active?.includes('link_job'));
	assert.equal((await a.call('boss_duty', { duty:'standing', reason:'watch' })).isError, false);
	assert.ok(a.active?.includes('link_job'));
});

test('role gates hide fork and ward from search, then defer them on promotion; a notice cannot undo the gate', async () => {
	const a = w.agent({ id: 'chatter', pane: 'wA:p1', tab: 'wA:t1', extensions: createToolSearchExtension() });
	await a.start(); await a.run();
	for (const n of ['boss_fork', 'sb_ward']) assert.equal(a.tools.get(n)?.exposure, 'hidden');
	await a.promote(); await a.run();
	await a.tool('tool_search', { query: 'boss_fork', limit: 1 });
	assert.ok(a.active?.includes('boss_fork'));
	await a.tool('boss_duty', { duty: 'integrator', reason: 'run trains' }); await a.run();
	await a.fire('message_end', { message: {role: 'custom', customType:'straw-boss-fork', content:'Check: boss_fork'} });
	assert.equal(a.tools.get('boss_fork')?.exposure, 'hidden');
	assert.ok(!a.active?.includes('boss_fork'));
});

test('the lead prompt, idle notices and guard errors load their tools before the next call', async () => {
	const cwd = join(w.stateDir, 'acme');
	mkdirSync(join(cwd, '.straw-boss'), { recursive: true });
	writeFileSync(join(cwd, '.straw-boss/apps.json'), '{}');
	const a = w.agent({ id:'lead', pane:'wA:p1', tab:'wA:t1', extensions:createToolSearchExtension(), deps:{ cwd: () => cwd },
		entries:[{customType:'straw-boss', data:{duty:'standing', dutyAt:7, lead:{project:'acme', at:7}}}] });
	w.herdr.pane(a.pane).cwd = a.cwd = cwd;
	await a.start(); await a.promote();
	assert.match((await a.run())['straw-boss']!, /boss_duty/);
	assert.ok(a.active?.includes('boss_duty'));
	const idle = { type:'custom_message', customType:'straw-boss-rotate', content:'Retry with boss_rotate.' };
	a.transcript.push(idle); await a.run();
	assert.ok(a.active?.includes('boss_rotate'));
	await a.fire('message_end', {message:{role:'toolResult',toolName:'todo',isError:true,content:[{ type:'text', text:'Run sb_doctor.' }]}});
	assert.ok(a.active?.includes('sb_doctor'));
});

test('delivered notices, skill reads and tool results load just the tools they name', async () => {
	const a = await main();
	const cases = [
		['boss_duty', 'boss_watch', STANDING_HINT], ['link_request', 'intercom_message', holdEndedThereText('box', 'abcdef')],
		['boss_rotate', 'straw-boss', 'Rotate with boss_rotate.'], ['boss_fork', 'straw-boss-fork', 'Call boss_fork again.'],
		['sb_ward', 'boss_watch', 'a ward is set with sb_ward'], ['link_job', 'board_read', 'Use link_job status.'],
		['sb_doctor', 'read', 'Run `sb_doctor` (or `/boss doctor`).'],
	] as const;
	for (const [name, source, text] of cases) {
		assert.ok(!a.active?.includes(name), name);
		if (source === 'intercom_message' || source.startsWith('straw-')) await a.fire('message_end', { message: { role: 'custom', customType: source, content: text } });
		else await a.fire('tool_result', { toolName: source, input: { path: '/skills/pi-straw-boss-subagents/SKILL.md' }, isError: source === 'board_read', content: [{ type: 'text', text }] });
		assert.ok(a.active?.includes(name), name);
	}
	await a.run();
	assert.deepEqual(rare.filter(n => a.active?.includes(n)), rare);
});

test('help has no delivery, dialog or engagement; bad calls include the relevant usage', async () => {
	const a = await main(), before = [a.sent.length, a.dialogs.length, a.entries.length];
	const help = await a.call('call_tower', { why: 'help' });
	assert.equal(help.isError, false);
	assert.match(help.result.content[0]!.text!, /linkWait.*declined/s);
	const pool = await a.call('pool', { action: 'help', topic: 'done' });
	assert.equal(pool.isError, false); assert.match(pool.result.content[0]!.text!, /commit or release/);
	assert.doesNotMatch(pool.result.content[0]!.text!, /drain/);
	assert.deepEqual([a.sent.length, a.dialogs.length, a.entries.length], before);
	for (const [name, input, term] of [['pool', {action:'done'}, /commit or release/], ['call_tower', {why:'shared', waitsOn:{device:'x'},message:'x'}, /waitsOn.what/]] as const) {
		const out = await a.fireChained('tool_result', { toolName: name, input, content: [{type:'text', text:'Refused'}], isError: true });
		assert.match(JSON.stringify(out.content), term);
	}
});

test('pi reload restores a tool registered late after real tool_search and a direct call', async t => {
	const cwd = w.stateDir, agentDir = join(cwd, 'agent');
	mkdirSync(agentDir, { recursive: true });
	const faux = createFauxCore({ models: [{ id: 'faux' }] });
	const runtime = await ModelRuntime.create({ authPath: join(agentDir, 'auth.json'), modelsPath: null, refreshOnCreate: false });
	runtime.registerProvider('faux', { api: faux.api as never, baseUrl: 'http://faux.invalid', apiKey: 'x', streamSimple: faux.streamSimple as never, models: [{ id: 'faux', name: 'faux', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100_000, maxTokens: 4000 }] });
	const loader = new DefaultResourceLoader({ cwd, agentDir, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
		extensionFactories: [createToolSearchExtension(), pi => {
			const doctor = registerDoctor(pi, { env: { PI_CODING_AGENT_DIR: agentDir }, role: () => 'main' });
			pi.on('session_start', () => doctor.addTool());
			registerDeferred(pi, () => false);
		}],
	});
	await loader.reload();
	const { session } = await createAgentSession({ cwd, agentDir, resourceLoader: loader, modelRuntime: runtime, model: runtime.getModel('faux','faux')!, sessionManager: SessionManager.inMemory(), settingsManager: SettingsManager.inMemory({}) });
	t.after(() => session.dispose());
	// As in the TUI, bind a shutdown handler: without bindings pi skips session_start on reload.
	await session.bindExtensions({ abortHandler: () => void session.abort(), shutdownHandler: () => {} });
	assert.ok(!session.getActiveToolNames().includes('sb_doctor'));
	faux.setResponses([fauxAssistantMessage([fauxToolCall('tool_search', { query: 'sb_doctor' })]), fauxAssistantMessage([fauxToolCall('sb_doctor', {})]), fauxAssistantMessage('done')]);
	await session.prompt('check');
	assert.deepEqual(session.messages.flatMap(m => m.role === 'toolResult' && !m.isError ? [m.toolName] : []), ['tool_search', 'sb_doctor']);
	await session.reload();
	assert.ok(session.getActiveToolNames().includes('sb_doctor'));
});

test('help comes before CLI dispatch, including subcommands with their own parsers', async () => {
	for (const cmd of ['', 'up', 'heavy', 'pool', 'auto', 'turn', 'job', 'hold', 'skylink', 'reload', 'capacity', 'ward']) for (const flag of ['--help', '-h']) {
		let text = '';
		const code = await run([cmd, flag].filter(Boolean), { stateDir: w.stateDir, out: t => { text += t; }, err: t => assert.fail(t) });
		assert.equal(code, 0); assert.equal(text.trim(), USAGE.trim());
	}
});
