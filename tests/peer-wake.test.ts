import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { holdAway } from '../src/away.ts';
import { deliverPark } from '../src/parkdelivery.ts';
import { parkedMail } from '../src/parkmail.ts';
import { readLedger } from '../src/revive.ts';
import { parkedRoles, parkRole, recordPath, rolesDir } from '../src/roles.ts';
import { createDeadWatch, type DeadWatchDeps } from '../src/server/deadwatch.ts';
import { type HeadHost, headTool } from '../src/server/headtools.ts';
import { DAY } from '../src/waitparking.ts';
import { type Agent, World } from './fakes.ts';

// A main reopens a paused one with call_peer (src/peerwake.ts). With the boss's words of this turn it is his press; without them it waits for room on a red computer and never opens what he paused himself.

const at = new Date(2027, 0, 2, 22, 25).getTime(), words = '把 Build 叫起來，跟他說先準備下一個書系的內容';
let world = new World();
afterEach(async () => { await world.stopAll(); world = new World(); });

/** A red computer and the server's own look. Only Herdr, the broker and the launcher are played: a reopened session is live at once and takes its first message. */
function rig() {
	const dir = world.stateDir, root = join(dir, 'sessions'), clock = { now: at }, data = { red: true, critical: false, fail: false };
	mkdirSync(root, { recursive: true }); mkdirSync(rolesDir(dir), { recursive: true }); mkdirSync(join(dir, 'capacity', 'load'), { recursive: true });
	const level = () => writeFileSync(join(dir, 'capacity', 'load', 'pressure.json'), JSON.stringify({ at: clock.now, state: { level: 'red' } })); level();
	const opened: string[] = [], first: { to: string; text: string }[] = [], told: { to: string; text: string }[] = [], live: string[] = [];
	const rows = () => parkedRoles(dir), row = (id: string) => rows().find(r => r.park.session === id);
	const d = { stateDir: dir, root, now: () => clock.now, run: async () => JSON.stringify({ result: { panes: [] } }), sessions: async () => live.map(id => ({ id })), recovering: () => false,
		workspaces: async () => [{ workspace: 'wA', checkout: dir }, { workspace: 'wB', checkout: dir }], notice: () => true, log(event: string, f: { why?: string }) { if (event === 'dead-sweep-failed') assert.fail(f.why); },
		parking: { red: () => data.red, critical: async () => data.critical, answered: () => false, deliver: async (_ws: string, to: string, text: string) => { told.push({ to, text }); return { status: 'sent' }; },
			revive: async (_ws: string, { session }: { session: string }) => {
				if (data.fail) throw new Error('launcher down at /private/folder');
				const record = row(session)!; opened.push(session); live.push(session);
				await deliverPark(dir, { record, session, file: record.file, verdict: { state: 'dead', reason: 'parked' } }, async (to, text) => { first.push({ to, text }); return { status: 'sent' }; }, d.now);
			} } } as unknown as DeadWatchDeps;
	const server = createDeadWatch(d);
	const park = (n: number, name: string, workspace = 'wA') => {
		const id = `beefface-0000-4000-8000-00000000000${n}`, file = join(root, `stamp_${id}.jsonl`);
		writeFileSync(file, `${JSON.stringify({ type: 'session', id, cwd: dir })}\n`);
		writeFileSync(recordPath(dir, file), JSON.stringify({ role: 'main', workspace, tab: `t${n}`, pane: `p${n}`, file, at: at - DAY }));
		parkRole(dir, file, `p${n}`, at - DAY, { session: id, name, why: 'CI', until: at + 5 * DAY, links: [], tickets: [] });
		return { id, file };
	};
	return { dir, clock, data, opened, first, told, row, park, missed: (file: string) => readLedger(dir, file).missed, look: async (ms = 60_000) => { clock.now += ms; level(); await server.sweep(); } };
}
type Rig = ReturnType<typeof rig>;
async function sender(w: Rig, id = 'alpha', pane = 'wA:p1', tab = 'wA:t1') {
	const a = world.agent({ id, name: 'Alpha', pane, tab, ui: true, deps: { now: () => w.clock.now } }), submit = a.terminalEditor();
	await a.start(); await a.promote();
	return { a, says: async (text: string) => { submit(text); await a.fire('input', { source: 'interactive', text }); await a.fire('before_agent_start', { messageType: 'user', prompt: text, systemPromptOptions: { sections: {} } }); } };
}
const wake = async (a: Agent, of: string, quote?: string, more = {}) => ((r) => r.content.map(c => (c.type === 'text' ? c.text : '')).join(''))(await a.tool('call_peer', { to: 'main', of, message: 'Let astra prepare the next series.', ...(quote && { quote }), ...more }));

test('on a red computer his words to one main reopen a paused one at the next look, with the message as its first turn', async () => {
	const w = rig(), { id } = w.park(1, 'Build', 'wB'), { a, says } = await sender(w); await says(words);
	const answer = await wake(a, 'Build', words);
	assert.match(answer, /^Continuing Build\. The server checks now; only critically short memory can hold it back/); assert.match(answer, /sb tells you once/);
	await w.look();
	assert.deepEqual(w.opened, [id]); assert.equal(w.first.length, 1); assert.ok(w.first[0]!.text.includes(words)); assert.match(w.first[0]!.text, /From Alpha: Let astra prepare the next series\./);
	await w.look(); assert.equal(w.told.length, 1, 'the sender hears once'); assert.equal(w.told[0]!.to, 'alpha'); assert.match(w.told[0]!.text, /«Build» .*is open and has your message/);
});

test('without his words it waits for room as before, the answer says until when, and the sender hears once when it is open', async () => {
	const w = rig(), { id } = w.park(1, 'Build'), { a } = await sender(w);
	assert.match(await wake(a, id.slice(0, 8)), /^Wake requested for Build\. The device is red, so it waits up to 10 minutes for room, until 22:35; .*If the boss told you in this turn to wake it, his words as quote open it now\./);
	assert.equal(w.row(id)!.park.pressed, undefined); await w.look(); await w.look(8 * 60_000); assert.deepEqual([w.opened, w.told], [[], []]);
	await w.look(2 * 60_000); await w.look(); assert.deepEqual(w.opened, [id]); assert.match(w.first[0]!.text, /^Message from main Alpha \(session alpha\): Let astra prepare the next series\.$/m);
	assert.deepEqual(w.told.map(x => x.to), ['alpha']);
});

test('one he paused himself opens with his words, and without them stays shut with nothing kept', async () => {
	const w = rig(), { id, file } = w.park(1, 'Build'), { a, says } = await sender(w); holdAway(w.dir, id, {}, at); await w.look();
	await assert.rejects(wake(a, 'Build'), /Not opened, nothing kept: Build: the boss paused it; only he continues it\. If he told you in this turn to wake it, pass his words as quote\./);
	assert.deepEqual(w.missed(file), []); await w.look(); assert.deepEqual([w.opened, w.told], [[], []]);
	await says(words); await wake(a, 'Build', words); await w.look(); assert.deepEqual(w.opened, [id]); assert.ok(w.first[0]!.text.includes(words));
});

test('only what he typed here in this turn counts as his words', async () => {
	const w = rig(), { id } = w.park(1, 'Build'), { a, says } = await sender(w), shut = () => assert.rejects(wake(a, 'Build', words), /verbatim words typed in this pane this turn/);
	await shut(); await says(words); await a.fire('agent_settled'); await shut(); await says('Something else.'); await shut();
	await a.fire('message_start', { message: { role: 'custom', customType: 'intercom_message', details: { from: { id: 'other' }, message: { content: { text: words } } } } }); await shut();
	assert.equal(w.row(id)!.park.wake, undefined);
	await says(words); await assert.rejects(wake(a, 'nobody', words), /No paused main goes by "nobody"/); await assert.rejects(wake(a, 'Build', undefined, { ask: true }), /answers no ask/);
});

test('a name that two go by lists them and wakes none; without his words an open main of the name gets the message as before', async () => {
	const w = rig(), one = w.park(1, 'Build'), two = w.park(2, 'build', 'wB'), { a, says } = await sender(w); await says(words);
	await assert.rejects(wake(a, 'Build', words), new RegExp(`2 mains go by "Build": .*${one.id} \\(paused, workspace wA\\).*${two.id} \\(paused, workspace wB\\).*None woken`));
	world.herdr.addTab('wA:t2', 'live'); w.park(3, 'Docs'); const live = world.agent({ id: 'docs-live', name: 'Docs', pane: 'wA:p2', tab: 'wA:t2' }); await live.start(); await live.promote();
	await assert.rejects(wake(a, 'Docs', words), /2 mains go by "Docs": .*docs-live \(open\)/); const tab = /the main of tab ([^.]+)\./.exec(await wake(a, 'Docs'))![1]!; w.park(4, tab); live.name = 'Notes'; assert.match(await wake(a, tab), /^Sent to Notes/);
	await w.look(); assert.deepEqual(w.opened, []); assert.match(await wake(a, two.id, words), /^Continuing build/);
});

test('critically short memory holds his words too, and the sender hears once that it could not be opened, without a path', async () => {
	const w = rig(), { id } = w.park(1, 'Build'), { a, says } = await sender(w); await says(words); w.data.critical = true;
	await wake(a, 'Build', words); await w.look(); assert.deepEqual(w.opened, []); assert.match(await wake(a, 'Build', words), /already being reopened; your words go with it\. Memory is critically short, so nothing opens now/);
	w.data.critical = false; w.data.fail = true; for (let i = 0; i < 4; i++) await w.look();
	assert.equal(w.told.length, 1); assert.match(w.told[0]!.text, new RegExp(`Build.*${id}.* could not be opened: its tower or the boss can say why`)); assert.doesNotMatch(w.told[0]!.text, /private/);
});

test('a tower that carries his words of its turn opens it at once, in a pi tower and at the head; other words are refused', async () => {
	const w = rig(), { id } = w.park(1, 'Build'), head = w.park(2, 'Docs', 'wB'), tower = world.tower('tower-a', 'wA:t9', 'wA:p9', true, { now: () => w.clock.now }), submit = tower.terminalEditor(); await tower.start();
	const revive = (quote: string) => tower.tool('boss_revive_main', { action: 'revive', session: 'Build', reason: 'Prepare the next series.', quote });
	await assert.rejects(revive(words), /verbatim/); submit(words); await tower.fire('input', { source: 'interactive', text: words }); await tower.fire('before_agent_start', { messageType: 'user', prompt: words, systemPromptOptions: { sections: {} } });
	await revive(words); const host = { boardDir: join(w.dir, 'board'), now: () => w.clock.now } as unknown as HeadHost, ask = (his: string[]) => headTool(host, 'boss_revive_main', { action: 'revive', session: head.id, reason: 'Go on.', quote: words }, { his });
	await assert.rejects(ask(['Something else.']), /verbatim/); await ask([words]);
	await w.look(); assert.deepEqual(w.opened.sort(), [id, head.id]); assert.match(w.first[0]!.text, /From tower .*: Prepare the next series\./);
});

test('intercom to a paused main names the call that opens it', async () => {
	const w = rig(), { id } = w.park(1, 'Build'), kit = { s: {}, cfg: { now: () => at }, guiDir: w.dir, me: () => 'alpha' } as never;
	const mail = async (details: object, more = {}) => JSON.stringify(await parkedMail(kit, { content: [], details, input: { to: id, action: 'send', message: 'Look', ...more } } as never, () => false));
	assert.match(await mail({ delivery: 'queued', delivered: true }, { noWake: true }), /call_peer \{to: .*quote/); assert.match(await mail({ delivery: 'queued', delivered: true }), /asked for its wake.*call_peer \{to: .*quote/);
	holdAway(w.dir, id, {}, at); assert.match(await mail({ delivery: 'queued', delivered: true }), /reads this when he continues\..*call_peer \{to: .*quote/);
});
