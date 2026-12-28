import type { ExtensionAPI, ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { TSchema } from 'typebox';
import { ENTRY } from './sessionentry.ts';

const names = new Set(['link_request', 'link_job', 'boss_rotate', 'sb_ward', 'boss_fork', 'boss_duty', 'sb_doctor']);
const mentioned = new RegExp(`\\b(?:${[...names].join('|')})\\b`, 'g');
const search = 'tool_search';

/** Keep pi's order and selections, including tools it restored on /reload. Never register a missing tool. */
function add(pi: ExtensionAPI, wanted: string[]) {
	if (!wanted.length) return;
	const active = pi.getActiveTools(), extra = wanted.filter(n => !active.includes(n));
	if (extra.length) pi.setActiveTools([...active, ...extra]);
}

/** A role gate withdraws the tool from search as well as the active set. The execution guard stays in the tool. */
export function roleTool<P extends TSchema>(pi: ExtensionAPI, eligible: () => boolean, tool: ToolDefinition<P>) {
	// A rejoining main may still look like a chatter at registration. Let pi restore its
	// selection first; apply the role at the start of the run, once membership has settled.
	pi.registerTool({ ...tool, exposure: 'deferred' });
	let visible = true;
	return () => {
		const allowed = eligible();
		if (allowed !== visible) {
			visible = allowed;
			pi.registerTool({ ...tool, exposure: allowed ? 'deferred' : 'hidden' });
		}
		const active = pi.getActiveTools();
		if (!allowed && active.includes(tool.name)) pi.setActiveTools(active.filter(n => n !== tool.name));
		// Older pi ignores exposure. Preserve the previous defaultActive:false role gate there.
		if (allowed && !active.includes(tool.name) && !pi.getAllTools().some(t => t.name === tool.name && t.exposure === 'deferred')) add(pi, [tool.name]);
	};
}

/** Load only sb's own registered tools, never an arbitrary name in quoted text. */
export function activateNamed(pi: ExtensionAPI, text: string) {
	const hits = text.match(mentioned);
	if (hits) add(pi, pi.getAllTools().filter(t => t.exposure === 'deferred' && hits.includes(t.name)).map(t => t.name));
}

interface Notice { customType: string; content: unknown }
const notice = (pi: ExtensionAPI, m: Notice) => {
	if (m.customType !== 'intercom_message' && !/^(?:sb-|straw-boss|straw-link)/.test(m.customType)) return;
	if (typeof m.content === 'string') activateNamed(pi, m.content);
	else if (Array.isArray(m.content)) for (const c of m.content) if (typeof c?.text === 'string') activateNamed(pi, c.text);
};

/** pi's built-in search is optional (notably in SDK sessions and explicit tool allowlists). */
export function registerDeferred(pi: ExtensionAPI, jobNow: () => boolean) {
	pi.on('before_agent_start', (event, ctx) => {
		const tools = pi.getAllTools(), deferred = tools.filter(t => names.has(t.name) && t.exposure === 'deferred');
		if (!deferred.length) return;
		const loader = tools.some(t => t.name === search && t.reachesTools && t.exposure !== 'hidden');
		add(pi, loader ? [search] : deferred.map(t => t.name));
		if (deferred.some(t => t.name === 'link_job') && jobNow()) add(pi, ['link_job']);
		activateNamed(pi, event.systemPromptOptions?.sections?.[ENTRY] ?? '');
		if (event.messageType === 'custom') notice(pi, event.message);
		else if (event.prompt?.startsWith('<skill name="pi-straw-boss-subagents"')) activateNamed(pi, event.prompt);
		// An idle noWake message is stored without a message_end. Inspect only the unread tail.
		const branch = ctx.sessionManager.getBranch();
		for (let i = branch.length - 1; i >= 0; --i) {
			const e = branch[i]!;
			if (e.type === 'message' && e.message.role === 'assistant') break;
			if (e.type === 'custom_message') notice(pi, e);
		}
	});
	pi.on('message_end', ({ message }) => {
		if (message.role === 'custom') notice(pi, message);
		// Includes sb's guard refusals, which skip tool_result.
		if (message.role === 'toolResult' && message.isError) for (const c of message.content ?? []) if (c.type === 'text') activateNamed(pi, c.text);
	});
	pi.on('tool_result', e => {
		if (e.toolName === 'boss_duty' && !e.isError && jobNow()) activateNamed(pi, 'link_job');
		if (e.toolName === 'read' && !/(?:^|[\\/])pi-straw-boss-subagents[\\/]SKILL\.md$/.test(String(e.input?.path))) return;
		if (e.toolName === 'bash' && !/cli\.mjs\b/.test(String(e.input?.command))) return;
		if (!/^(?:boss_|sb_|link_|tower_|board_read$|call_tower$|read$|bash$)/.test(e.toolName)) return;
		for (const c of e.content ?? []) if (c.type === 'text') activateNamed(pi, c.text);
	});
}
