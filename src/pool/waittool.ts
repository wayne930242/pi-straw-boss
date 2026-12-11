import {untilInput,timeBlocked} from './timeblock.ts';
import { Type } from 'typebox';
import type { Kit } from '../state.ts';
import { ledgerList } from '../forkimport.ts';
import { parseLinks } from './links.ts';
import { postTask } from './post.ts';
import { holdsFor } from './lineage.ts';
import { isItemId, poolEnabled, poolKey, readItems, updateItem } from './store.ts';

type Params = Record<string, unknown>;
export const postWhat=(v:unknown):string=>{if(typeof v!=='string'||!v.trim()||/[\r\n]/.test(v)||Array.from(v).length>120)throw new Error('what is one line of at most 120 characters');return v;};
export function itemAfter(p: Params): string[] | undefined {
	if (p.after !== undefined && p.waitsOn !== undefined) throw new Error('give after or waitsOn, not both');
	const ls = p.after ?? p.waitsOn; if (ls === undefined) return;
	if (!Array.isArray(ls)) throw new Error('after lists pool item ids');
	return [...new Set(ls.map(l => { const id = typeof l === 'string' && l.startsWith('item:') ? l.slice(5) : l; if (!isItemId(id)) throw new Error('Items wait on other items only; put other link kinds on a todo wait.'); return id; }))];
}
export function poolWait(dir: string, key: string, session: string, tasks: readonly {id?: unknown; status?: unknown; metadata?: unknown}[], p: Params,now=Date.now()) {
	const until=untilInput(p.until,now), item = String(p.item ?? '');
	if (/^#[1-9]\d*$/.test(item)) {
		const id = Number(item.slice(1)), ls = p.waitsOn ?? (until!==undefined?[]:undefined); if (!tasks.some(t => t.id === id && ['pending','in_progress'].includes(String(t.status)))) throw new Error('wait names an open todo of this session');
		if (!Array.isArray(ls) || !ls.every(l => typeof l === 'string' && !/\s/.test(l))) throw new Error('waitsOn lists link tokens');
		const parsed = parseLinks(ls.join(' ')); if (ls.length && (!parsed || parsed === 'invalid')) throw new Error('invalid todo link list');
		return { text: `Set your wait with todo ${JSON.stringify({action:'update',id,...(p.waitsOn!==undefined && {waitsOn:ls.join(' ') || null}),...(until!==undefined && {until:new Date(until).toISOString()})})}.`, details: {item,links:ls} };
	}
	const after = itemAfter(p); if (!after && until===undefined) throw new Error('item wait needs after or until');
	const items = readItems(dir,key); if (after?.some(a => !items.some(i => i.id === a))) throw new Error('after names no item of this project');
	const seen = new Set<string>(), reachesSelf = (id: string): boolean => { if (id === item) return true; if (seen.has(id)) return false; seen.add(id); return !!items.find(i => i.id === id)?.after?.some(reachesSelf); };
	if (after?.some(reachesSelf)) throw new Error('a pool item cannot wait on itself');
	// A held item's waits are its holder's todo's from the claim on (docs/specs/2026-12-11-work-store.md §4): the import comes first, then the wait is set on that todo.
	const held = items.find(i => i.id === item);
	if (held?.state === 'claimed' && held.claim && (held.posted.by === `session:${session}` || holdsFor(dir,held.claim.by,session))) {
		if (held.claim.imported === undefined) throw new Error('import the claim first: a held item waits in its holder\'s todo');
		const todo = tasks.find(t => (t.metadata as {pool?: {item?: unknown}} | undefined)?.pool?.item === item);
		if (!todo) throw new Error(`${item} is held: its holder sets the wait on its todo`);
		return { text: `${item} is held as your todo #${String(todo.id)}: set the wait there with todo ${JSON.stringify({action:'update',id:todo.id,...(after && {waitsOn:after.map(a=>`item:${a}`).join(' ')}),...(until!==undefined && {until:new Date(until).toISOString()})})}.`, details: {item,todo:todo.id} };
	}
	if (!updateItem(dir,key,item,undefined,it => {
		if (it.posted.by !== `session:${session}` && !(it.claim && holdsFor(dir,it.claim.by,session))) throw new Error('only the poster or holder sets a wait');
		if (it.state !== 'open') throw new Error(`item is ${it.state}`); return {...it,...(after && {after}),...(until!==undefined && {until:timeBlocked(until,now)?until:undefined})};
	})) throw new Error('no such pool item');
	return { text: `Set the wait on ${item}.`, details: {item,links:(after??[]).map(id => ({link:`item:${id}`,state:items.find(i=>i.id===id)?.state==='done'?'landed':'open'}))} };
}
export function registerChildPool(kit: Kit) {
	const {pi,guiDir,cfg} = kit;
	pi.registerTool({ name:'pool',label:'pool',description:'Post short work or set a wait on your item or #todo. Only a tab main claims.', parameters:Type.Object({action:Type.Union([Type.Literal('post'),Type.Literal('wait')]),until:Type.Optional(Type.String()),what:Type.Optional(Type.String({maxLength:120})),item:Type.Optional(Type.String()),waitsOn:Type.Optional(Type.Array(Type.String())),after:Type.Optional(Type.Array(Type.String()))}),
		execute:async (_id,p,_signal,_progress,ctx) => {
			if (!poolEnabled(guiDir) || cfg.env.STRAW_BOSS_RUN_NONCE) throw new Error('pool unavailable in this session');
			const session = ctx.sessionManager.getSessionId(), {key,project} = poolKey(ctx.cwd);
			if (!session) throw new Error('missing session id');
			if (p.action !== 'post' && p.action !== 'wait') throw new Error('only a tab main claims pool items');
			const result = p.action === 'post' ? (() => { const after = itemAfter(p); if (after?.some(id=>!readItems(guiDir,key).some(i=>i.id===id))) throw new Error('after names no local item'); const it = postTask(guiDir,{subject:postWhat(p.what)},{project,by:`session:${session}`,name:pi.getSessionName(),now:cfg.now(),until:untilInput(p.until,cfg.now()),after,aim:ctx.cwd}); return {text:`Posted ${it.id}.`,details:{items:[it.id]}}; })() : poolWait(guiDir,key,session,ledgerList(ctx.sessionManager.getBranch())?.tasks ?? [],p,cfg.now());
			return {content:[{type:'text',text:result.text}],details:result.details};
		} });
}
