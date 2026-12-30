import { panes, type Pane } from '../herdr.ts';
import { ownFile } from '../netdata.ts';
import { coreHolder } from '../sbcore/facts.ts';
import { ENTRY, type Kit } from '../state.ts';
import { claimMonitors, monitorSource } from './monitor.ts';

type Runtime = Pick<Kit, 's' | 'cfg' | 'pi' | 'me'>;
interface Heir { main?: string; tab: string; pane: string; transferId?: string }

/** Only the main that consumed this opener's one-time pane token can accept its request. Never parse a handoff message. */
export function acceptHandoff({ pi, s, me }: Runtime, from: string, active: unknown, through: unknown) {
	if (typeof active !== 'boolean' || !s.joined || !s.isMain || s.stopped || s.closing || s.rotating || s.handing || s.saved.handoverFrom !== from || from === me()) return { accepted: false };
	if (typeof through !== 'number' || !Number.isSafeInteger(through) || through < 0) return { accepted: false };
	try {
		if (through && through !== s.saved.manualThrough) pi.appendEntry(ENTRY, { manualThrough: (s.saved.manualThrough = through) });
		if (active) claimMonitors(pi, from, me());
		return { accepted: true };
	} catch (error) { return { accepted: false, reason: String(error) }; }
}

/** Check both the intercom identity and the exact main in the pane we opened. A live pi in some other pane is not our heir. */
export async function heirStatus({ s, cfg, me }: Runtime, heir: Heir, all?: Pane[]): Promise<'live' | 'gone' | 'unknown'> {
	const [sessions, ps] = await Promise.all([s.c.listSessions(), all ?? panes(cfg.run)]);
	const id = heir.main, channel = s.c.snapshot();
	if (!id || !channel.connected || !channel.supported || !s.joined) return 'unknown';
	const main = sessions.filter(x => x.id === id);
	const pane = ps.find(p => p.pane_id === heir.pane);
	if (main.length === 1 && main[0]?.herdrLocation?.paneId === heir.pane && pane?.agent === 'pi' && pane.tab_id === heir.tab && pane.workspace_id === s.at.workspaceId && pane.tokens?.sb_role === 'main') return 'live';
	// Absence counts only in two healthy listings that can both place this source. A moved session, even during broker reconnect, is not gone.
	if (main.length || pane || !sessions.some(x => x.id === me() && x.herdrLocation?.paneId === s.at.paneId) ||
		!ps.some(p => p.pane_id === s.at.paneId && p.workspace_id === s.at.workspaceId) ||
		coreHolder(ps, undefined, id, heir.pane) ||
		ps.some(p => p.agent_session?.value === id || ownFile(p.agent_session?.value, id))) return 'unknown';
	return 'gone';
}

export async function verifyHeir(k: Runtime, heir: Heir, all?: Pane[]) {
	if (await heirStatus(k, heir, all) !== 'live') throw new Error('The designated successor is not live in its tab');
	const source = monitorSource(k.pi, 'handover', k.me());
	if (heir.transferId !== undefined) source.receipt(heir.main!, heir.transferId);
	else if (source.active()) throw new Error('Unresolved monitor/loop work started during handover. Check MonitorList and LoopList.');
}

export async function retirement(k: Runtime, all?: Pane[]) {
	const { s } = k, heir = s.saved?.successor;
	if (s.handing || s.rotating || s.saved?.pendingTransfer || s.saved?.pendingRotation || s.saved?.rotation?.transferId) return 'Unresolved transfer: check MonitorList and LoopList first';
	if (!heir?.main) return;
	try { await verifyHeir(k, heir, all); } catch (e) { return `Unresolved successor receipt: ${String(e)}`; }
}
