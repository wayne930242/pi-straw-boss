import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

const tower = {
	message: 'call_tower: give why and a brief message; reference details. Forward the whole car slip or train: manifest verbatim. workspace: ID or exact label. reply defaults to true for ordinary calls. Opens a missing tower. Use only one of route, waitsOn, linkWait, standing or boss.',
	milestone: 'milestone: report a result the tower asked for; reply false unless needed. Other milestones are recorded only.',
	shared: 'shared: say what and for how long, e.g. box-01 until 14:30. A heads-up or board overlap wakes the tower; otherwise sb records it. Go ahead unless the tower names a clash.',
	blocked: 'blocked: say what you need from outside your tab. If you do not know the owner, the tower finds them. For a decision only the boss can make, give boss {question, options?, item?} with the blocked todo. Ask again only with boss_wait_ask.',
	route: 'route: hand off work outside your topic as a pool item. Set route to the repo or app path. Include a check: line, and result: wanted only if you need the result. Go on with your own topic.',
	waitsOn: 'blocked + waitsOn {device, what, owner?}: only that device can do the next step. device: label, short id or id. waitsOn.what: one line, ≤200 bytes. owner: main name or b:<16 hex>, ≤40 characters. milestone + waitsOn {device, cancel:true, wait}: withdraw L<n> or wire id; omitting wait withdraws all on that device.',
	linkWait: 'linkWait {id, state}: use L<n> from board_read {only:"waits"}, including @workspace when shown. taken: own it; note: send message and keep open; done/declined: send message and close; escalated with why blocked: leave to boss. On your own wait use note only. note/done/declined send the message verbatim to the device.',
	standing: 'standing {device, main?, what?}: blocked asks a standing or named box main; milestone informs it. device: label, short id or id. what: ≤200 bytes, default first line of message. On a wait you hold from that device use linkWait note instead.',
};
export const towerHelp = () => Object.values(tower).join('\n');

const post = 'post: give what (≤120 characters) for new work. post/wait: waitsOn is a list of links; until takes an ISO time or duration such as 2h.';
const wait = 'wait: item is your pool item or #todo. Give waitsOn or until (ISO time or 2h). A live project lead or coordinator can also change an open item. A written wait or pending wait: reply stays blocked at the deadline; [] clears links and written waits.';
const promote = 'promote: give item and project to create a ticket only on a promotion notice or the boss’s request.';
const local = {
	post: `${post} Add check, points and ticket as needed, or use move alone with the movePath from todo move to "pool". for names a session. device names a teammate’s box or auto; worker {branch, base?, model?} goes with device. post with just item and device approves a pull.`,
	wait, promote,
	claim: 'claim: only a tab main takes work. Name an item or ticket in item, or omit it to take the next eligible work. With item and device, request a pull.',
	done: 'done: item is an item id or release:<app>/<env>@<version>. Finish an imported todo instead. Only if its gate can never pass, supply why: the commit or release and why the gate cannot pass.',
	return: 'return: give item and optional why to release a claim or decline an offer.',
	offer: 'offer: pass a dispatched item you hold to a local main. Give item and for (session id).',
	drop: 'drop: withdraw your item by id. Give why when required.',
	unplaceable: 'unplaceable: tower only. Give item and why no main in this workspace can take it, including what you tried.',
	list: 'list: all:true includes taken items.',
	answer: 'answer: reply to sb’s question about idle todos. keep: [{id, after, until?}]; back: [id].',
};
const box = {
	post: `${local.post} Box duty: give device, to (report handle or new), brief or ticket (claims it). To switch models use new, replaces and model.`,
	wait: `${wait} A report requests a controller turn with item, line, est and cap.`,
	accept: 'accept: box duty checks the result before accepting item. To send it back use return with item and why.',
	rule: 'rule: box duty sets text on one device.',
	drain: 'drain: box duty drains one device until a time up to 4h away; now ends the drain.',
};
export type PoolView = 'child' | 'local' | 'linked' | 'run';
export function poolHelp(view: PoolView, topic?: string) {
	const lines: Record<string, string> = view === 'child' ? { post, wait } : view === 'run' ? { promote: 'promote: give item and project from the promotion notice only.' } : view === 'linked' ? { ...local, ...box } : local;
	if (topic && Object.hasOwn(lines, topic)) return lines[topic]!;
	return `pool {action:"help", topic?: action name}\n${Object.values(lines).join('\n')}`;
}

interface Input { action?: unknown; why?: unknown; [key: string]: unknown }
function usage(name: string, input: Input, view: PoolView) {
	if (name === 'pool') return poolHelp(view, String(input.action));
	const mode = ['waitsOn', 'linkWait', 'standing', 'boss', 'route'].find(k => input[k] != null) ?? input.why;
	const key = mode === 'boss' ? 'blocked' : String(mode);
	return Object.hasOwn(tower, key) ? tower[key as keyof typeof tower] : `${tower.message} why: milestone, shared, blocked, route or help.`;
}

// Validation errors and tool_call blocks skip tool_result. Their finalized message still reaches message_end.
export function registerHelp(pi: ExtensionAPI, view: PoolView) {
	const pending = new Map<string, Input>();
	const ours = (name: string) => name === 'pool' || name === 'call_tower';
	const hint = (name: string, input: Input) => ({ type: 'text' as const, text: `Usage: ${usage(name, input, view)}` });
	pi.on('tool_result', e => {
		if (e.isError && ours(e.toolName)) return { content: [...(e.content ?? []), hint(e.toolName, e.input ?? {})] };
	});
	pi.on('message_end', ({ message: m }) => {
		if (m.role === 'assistant') {
			pending.clear();
			for (const c of m.content ?? []) if (c.type === 'toolCall' && ours(c.name)) pending.set(c.id, c.arguments);
		} else if (m.role === 'toolResult' && m.isError && ours(m.toolName) && !m.content?.some(c => c.type === 'text' && c.text.startsWith('Usage: '))) {
			return { message: { ...m, content: [...(m.content ?? []), hint(m.toolName, pending.get(m.toolCallId) ?? {})] } };
		}
	});
}
