import { wireId } from '../board.ts';
import { fileId } from '../peertargets.ts';
import { roleFiles } from '../roles.ts';
import { nameOf } from '../reach.ts';
import { isStandingPane } from '../standing.ts';
import { readRoutes } from './allyroute.ts';
import type { LinkWait, WaitsDeps, Who } from './linkwaits.ts';

export interface WaitMain extends Who { standing: boolean; board?: string; pane: string; tab?: string; opener?: string; worker?: true }
type Peer = Pick<LinkWait, 'team' | 'device'>;
type Net = Awaited<ReturnType<WaitsDeps['net']>>;
export function waitMains(ws: string, net: Net, box?: string): WaitMain[] {
	return net.sessions.flatMap(s => {
		const p = net.ps.find(p => p.pane_id === s.herdrLocation?.paneId);
		return p?.workspace_id === ws && p.tokens?.sb_role === 'main' ? [{ id: s.id, name: nameOf(s) || s.id, standing: isStandingPane(p), ...(p.tokens.sb_duty === 'worker' && {worker:true as const}), pane: p.pane_id, tab: p.tab_id, opener: p.tokens.sb_opened_by, board: box && `b:${wireId(box, s.id)}` }] : [];
	});
}
export const boardHandle = (owner: string) => /^(?:b:)?([a-f0-9]{16})$/i.exec(owner.trim())?.[1]?.toLowerCase();

/** A name is never evidence of succession. Keep conflicts instead of flattening them into a last-writer-wins map.
 * A missing edge means no handover, a broken chain means no delivery (including to the old session). */
export async function waitTargets(d: WaitsDeps) {
	const records = await roleFiles(d.slot.stateDir);
	const byId = new Map<string, typeof records>();
	for (const row of records) {
		const id = fileId(row.record.file);
		if (!byId.has(id)) byId.set(id, []);
		byId.get(id)!.push(row);
	}
	const moved = (id: string) => byId.get(id)?.some(r => r.record.handedOver) === true;
	// Ordinary wait notifications are allowed at reply (D2). Only a main opened for a controller needs dispatch.
	const trusted = (peer: Peer) => d.stillMember ? d.stillMember(peer.team, peer.device) : !d.member || d.member(peer.device)?.team === peer.team;
	// Only null (a valid chain with an absent terminal) permits D10 after a confirmed departure. Undefined is unverifiable.
	function resolve(ws: string, peer: Peer, id: string, mains: WaitMain[]): WaitMain | null | undefined {
		const seen = new Set<string>();
		let edge;
		while (moved(id)) {
			if (seen.has(id)) return;
			seen.add(id);
			const rows = byId.get(id)!, r = rows[0]!.record;
			if (rows.length !== 1 || r.role !== 'main' || r.workspace !== ws) return;
			if (r.openedBy?.startsWith('link:') && (r.openedBy !== `link:${peer.device}` || d.level?.(peer.device) !== 'dispatch')) return;
			edge = r.handedOver!;
			id = edge.to;
		}
		const matches = mains.filter(m => m.id === id), main = matches[0];
		if (matches.length > 1) return;
		if (!edge) return main ?? null;
		if (!trusted(peer) || (main && ((edge.pane && edge.pane !== main.pane) || (edge.tab && edge.tab !== main.tab)))) return;
		const record = byId.get(id);
		if (record && (record.length !== 1 || record[0]!.record.role !== 'main' || record[0]!.record.workspace !== ws)) return;
		const opened = readRoutes(d.slot, ws, d.now()).filter(r => r.kind === 'opened' && r.to === id);
		const opener = record?.[0]?.record.openedBy;
		if (main?.opener?.startsWith('link:') || opened.length || opener?.startsWith('link:')) {
			const r = opened[0];
			if (d.level?.(peer.device) !== 'dispatch' || opened.length !== 1 || !r || r.stop || r.team !== peer.team || r.device !== peer.device) return;
			if ((main && main.opener !== `link:${peer.device}`) || (opener?.startsWith('link:') && opener !== `link:${peer.device}`)) return;
		}
		return main ?? null;
	}
	function handle(ws: string, peer: Peer, key: string, mains: WaitMain[]) {
		const box = d.deviceId();
		if (!box) return;
		const candidates = [...new Set([...byId.keys(), ...mains.map(m => m.id)])].filter(id => wireId(box, id) === key);
		if (!candidates.length) return null;
		if (candidates.length !== 1) return;
		const id = candidates[0]!, main = resolve(ws, peer, id, mains);
		return main && { main, moved: id !== main.id };
	}
	function terminal(id: string): string | undefined {
		const seen = new Set<string>();
		while (moved(id)) {
			const edges = byId.get(id)!;
			if (seen.has(id) || edges.length !== 1) return;
			seen.add(id); id = edges[0]!.record.handedOver!.to;
		}
		return id;
	}
	function raisedBy(ws: string, w: LinkWait, from: string, net?: Net) {
		const id = w.raiser?.id;
		if (!id || !moved(id)) return id === from;
		return !!net && resolve(ws, w, id, waitMains(ws, net))?.id === from;
	}
	/** The raiser that handed over may still withdraw its wait while no successor is live to do it. */
	const orphanOf = (ws: string, w: LinkWait, from: string, net?: Net) => w.raiser?.id === from && !!net && !resolve(ws, w, from, waitMains(ws, net));
	return { resolve, moved, handle, trusted, terminal, raisedBy, orphanOf };
}
export type WaitTargets = Awaited<ReturnType<typeof waitTargets>>;
