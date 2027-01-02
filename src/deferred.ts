import type { ExtensionAPI, ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { TSchema } from 'typebox';
import { ENTRY } from './sessionentry.ts';

import { fieldsOf, stampedBody } from './headerfields.ts';
import { serverId, slotOf } from './server/record.ts';

const gates = new WeakMap<ExtensionAPI, Map<string, () => boolean>>();
const names = new Set(['link_request', 'link_job', 'boss_rotate', 'sb_ward', 'boss_fork', 'boss_duty', 'sb_doctor', 'train_car', 'ship']);
// "ship" is also an ordinary word, so its name alone asks for no load.
const mentioned = new RegExp(`\\b(?:${[...names].filter(name => name !== 'ship').join('|')})\\b`, 'g');
const search = 'tool_search';

/** Keep pi's order and selections, including tools it restored on /reload. Never register a missing tool. */
function add(pi: ExtensionAPI, wanted: string[]) {
	if (!wanted.length) return [];
	const active = pi.getActiveTools(), extra = wanted.filter(n => !active.includes(n));
	if (extra.length) pi.setActiveTools([...active, ...extra]);
	return extra;
}

/** A role gate withdraws the tool from search as well as the active set. The execution guard stays in the tool. `always`: a role that may call it sees it from its first turn, not only once it searched. */
export function roleTool<P extends TSchema>(pi: ExtensionAPI, eligible: () => boolean, tool: ToolDefinition<P>, always = false) {
	const shown = always ? { exposure: 'direct', defaultActive: false } as const : { exposure: 'deferred' } as const;
	// A rejoining main may still look like a chatter at registration. Let pi restore its
	// selection first; apply the role at the start of the run, once membership has settled.
	if (!gates.has(pi)) gates.set(pi, new Map());
	gates.get(pi)!.set(tool.name, eligible);
	pi.registerTool({ ...tool, ...shown });
	let visible = true;
	return () => {
		const allowed = eligible();
		if (allowed !== visible) {
			visible = allowed;
			pi.registerTool({ ...tool, ...(allowed ? shown : { exposure: 'hidden' }) });
		}
		const active = pi.getActiveTools();
		if (!allowed && active.includes(tool.name)) pi.setActiveTools(active.filter(n => n !== tool.name));
		// An older pi ignores exposure, and has the role gate of defaultActive:false: as for `always`, the tool is added here.
		if (allowed && !active.includes(tool.name) && !pi.getAllTools().some(t => t.name === tool.name && t.exposure === 'deferred')) add(pi, [tool.name]);
	};
}

/** Load only sb's own registered tools, never an arbitrary name in quoted text. */
export function activateNamed(pi: ExtensionAPI, text: string) {
	const hits = text.replaceAll('Not boss_rotate', '').match(mentioned);
	return hits ? add(pi, pi.getAllTools().filter(t => t.exposure === 'deferred' && hits.includes(t.name) && (gates.get(pi)?.get(t.name)?.() ?? true)).map(t => t.name)) : [];
}

interface Notice { customType: string; content: unknown; details?: unknown }
function noticeText(m: Notice, server: string, tookFork?: (id: string) => boolean) {
	if (m.customType === 'intercom_message') {
		// Use the broker's sender and original message, never the rendered envelope or attachments.
		const d = m.details as { from?: { id?: string }; message?: { crossMachine?: unknown; content?: { text?: unknown } } } | undefined;
		const raw = d?.message?.content?.text;
		if (typeof raw !== 'string' || d?.message?.crossMachine) return '';
		const h = fieldsOf(raw), body = stampedBody(raw);
		if (!body || !h?.id || h.id !== d?.from?.id || h.origin || h.verified) return '';
		if (h.id === server && ['capacity_notice', 'link_job', 'evidence_request', 'car_notice'].includes(h.kind ?? '')) return body;
		// A peer can write a matching header. handFork changes the local record before sending.
		if (h.kind === 'handoff' && h.role === 'main' && body.startsWith('sb fork: main ')) {
			const id = /Check: boss_fork \{"fork":"([^"]+)"/.exec(body)?.[1];
			if (id && tookFork?.(id)) return 'boss_fork';
		}
		return '';
	}
	// straw-link carries another device's words, and the owed-reply reminder quotes a peer's.
	if (!/^(?:sb-|straw-boss(?!-owed$))/.test(m.customType)) return '';
	if (typeof m.content === 'string') return m.content;
	return Array.isArray(m.content) ? m.content.map(c => typeof c?.text === 'string' ? c.text : '').join('\n') : '';
}

/** pi's built-in search is optional (notably in SDK sessions and explicit tool allowlists). */
export function registerDeferred(pi: ExtensionAPI, jobNow: () => boolean, env: NodeJS.ProcessEnv = process.env, tookFork?: (id: string) => boolean) {
	const server = serverId(slotOf('', env));
	const notice = (m: Notice) => activateNamed(pi, noticeText(m, server, tookFork));
	pi.on('before_agent_start', (event, ctx) => {
		const tools = pi.getAllTools(), deferred = tools.filter(t => names.has(t.name) && t.exposure === 'deferred');
		if (!deferred.length) return;
		const loader = tools.some(t => t.name === search && t.reachesTools && t.exposure !== 'hidden');
		if (!(env.PI_SUBAGENT_ID && env.PI_SUBAGENT_AUTO_EXIT === '1')) {
			add(pi, loader ? [search] : deferred.map(t => t.name));
			if (deferred.some(t => t.name === 'link_job') && jobNow()) add(pi, ['link_job']);
		}
		activateNamed(pi, event.systemPromptOptions?.sections?.[ENTRY] ?? '');
		if (event.messageType === 'custom') notice(event.message);
		else if (event.prompt?.startsWith('<skill name="pi-straw-boss-subagents"')) activateNamed(pi, event.prompt);
		// An idle noWake message is stored without a message_end. Inspect only the unread tail.
		const branch = ctx.sessionManager.getBranch();
		for (let i = branch.length - 1; i >= 0; --i) {
			const e = branch[i]!;
			if (e.type === 'message' && e.message.role === 'assistant') break;
			if (e.type === 'custom_message') notice(e);
		}
	});
	pi.on('message_end', ({ message }) => {
		if (message.role === 'custom') {
			// pi declares tools before delivering queued steers and follow-ups.
			const loaded = notice(message);
			if (!loaded.length) return;
			const text = '\n' + loaded.map(n => `${n} is loaded; callable from your next model call, do not search.`).join('\n');
			const content = typeof message.content === 'string' ? message.content + text : [...message.content, {type:'text' as const, text}];
			return {message: {...message, content}};
		}
		// Includes sb's guard refusals, which skip tool_result.
		if (message.role === 'toolResult' && message.isError) for (const c of message.content ?? []) if (c.type === 'text' && /^sb(?: self-check)?:/.test(c.text)) activateNamed(pi, c.text);
	});
	pi.on('tool_result', e => {
		if (e.toolName === 'boss_duty' && !e.isError && jobNow()) activateNamed(pi, 'link_job');
		if (e.toolName === 'read' && !/(?:^|[\\/])pi-straw-boss-subagents[\\/]SKILL\.md$/.test(String(e.input?.path))) return;
		if (e.toolName === 'board_read') {
			if (e.content.some(c => c.type === 'text' && /^\s*\{\s*"moved"\s*:\s*"link_job status"\s*\}\s*$/.test(c.text))) activateNamed(pi, 'link_job');
			return;
		}
		if (!/^(?:boss_|sb_|link_|tower_|call_tower$|read$)/.test(e.toolName)) return;
		for (const c of e.content ?? []) if (c.type === 'text') activateNamed(pi, c.text);
	});
}
