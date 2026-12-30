import type { Ask } from '../host.ts';
import type { Kit } from '../state.ts';
import { registerLinkGuard } from './linkguard.ts';
import { parseLinks } from './links.ts';
import { ownsBoard } from '../trainrole.ts';
import { nameWorld } from './waitnames.ts';

/** Use the same proof as parking. A missing server cannot vouch for an unbounded link. */
/** `apart`: a session that sees no other main's work here, a teammate's or a run. Its words pass as they always did. */
export function registerReportWaits({pi, cfg, me, guiDir, role}: Kit, reportTo: () => string | undefined, ask?: Ask, apart: () => boolean = () => false) {
	registerLinkGuard(pi.events, {
		active: () => !!reportTo(), now: cfg.now,
		known: async links => {
			const result = await ask?.({cmd:'park-links', sessions:[me()], links, box:true}, {start:'never'});
			return result?.ok === true && result.box === true && !result.refusal;
		},
	}, () => me() && ownsBoard(role()) && !apart() ? nameWorld(guiDir, me(), cfg.now()) : undefined);
	// The wait router or parking wakes us. Settle only links the server actually saw end,
	// through the ledger's own serialized writer. A mixed-version ledger refuses the new
	// spelling; the wake still tells the main to clear it manually.
	pi.on('before_agent_start', async () => {
		if (!reportTo() || !ask) return;
		const request: {v:1; out?:{sessionId:string; waits:{waitsOn?:string}[]}} = {v:1};
		pi.events.emit('todo:waits',request);
		const session = me();
		if (!request.out || request.out.sessionId !== session) return;
		const links = [...new Set(request.out.waits.flatMap(w => {
			const p = parseLinks(w.waitsOn);
			return p && p !== 'invalid' ? p.links.filter(l => l.startsWith('wait:')) : [];
		}))];
		if (!links.length) return;
		const facts = await ask({cmd:'claim-facts',sessions:[session],links}, {start:'never'}).catch(() => undefined);
		if (!facts?.ok) return;
		for (const link of links) {
			const fact = (facts.links as Record<string,{state:string;outcome?:string}> | undefined)?.[link];
			if (session !== me() || fact?.state !== 'ended') continue;
			const change: Record<string,unknown> = {v:1,sessionId:session,link,line:`Box question ${fact.outcome ?? 'closed'}`,at:new Date(cfg.now()).toISOString()};
			pi.events.emit('todo:settle',change);
			const reply = await change.out as {ok?:boolean} | undefined;
			if (!reply?.ok) pi.sendMessage({customType:'sb-box-wait',content:`${link} ended. The ledger could not clear it. Remove just that link from waitsOn and resume the todo if ready.`, display:true},{deliverAs:'steer'});
		}
	});
}
