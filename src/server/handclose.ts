import { join } from 'node:path';
import { capDir, readCaps } from '../capacity.ts';
import { type HerdrRun, panes, type Session } from '../herdr.ts';
import { loopWaits } from '../parkloops.ts';
import { LIST_BYTES } from '../peertargets.ts';
import { fileRefusal, ReviveBusy, sessionHeader, sessionNotes, takeLock } from '../revive.ts';
import { dropQuitWaits, loadRecord, parkRole, readRecords, recordPath, type RoleRecord } from '../roles.ts';
import { inCore } from '../sbcore/ids.ts';
import { commandRecord, seatSessions } from '../seat.ts';
import { readBackApart } from '../todo/readback.ts';
import { parkQueue } from '../queued.ts';
import { clockReason, deadline, waiting, waitName } from '../waitparking.ts';

// A tab he closes himself, or a pi he ends, while every open todo waits on something sb can follow, is put away as if it had parked (the boss, 2026-12-29). The waits are the todos' own, read as a parking main reads them
// (waitparking.ts `waiting`), and the server's rules on links hold (claimops.ts `park-links`). Whatever does not fit stays what it was: dead for a closed pane, quit for a /quit.
//
// What tells his hand from a death (probed on Herdr 0.9.5, 2026-12-30): Herdr sends `pane_closed` or `tab_closed` only when somebody asks it to close one, by key, click or command. A pi or a shell that ends or is killed sends
// `pane_exited`; a Herdr stop, an update and a reboot only end the stream. Two things it does not say: who asked, so an agent that runs `herdr pane close` looks like him; and whether pi still ran. The last look and the broker
// tell that, so a crash whose leftover pane he closes keeps its revive, unless he does it before the next look, within a minute.

const MIN = 60_000, SETTLE_MS = 3 * MIN, SIGNAL_MS = 5000;
export interface HandCloseDeps {
	stateDir: string; root: string; run: HerdrRun;
	now(): number;
	sessions(): Promise<Session[]>;
	recovering(): boolean;
	workspaces(): Promise<{ workspace: string; checkout?: string }[]>;
	/** Why a link cannot wake this session, or a wait with a teammate's device needs it open (claimops.ts). A link that ended after `since` can: it wakes it at once. */
	refuses(session: string, links: readonly string[], since: number): Promise<string | undefined>;
	log(event: string, facts: Record<string, string | number | boolean>): void;
}
type Main = RoleRecord & { file: string };
/** A main that may be put away, and that no close, handover or move has spoken for. A pi in core outlives the pane that shows it. */
const free = (r: RoleRecord | undefined) => r?.role === 'main' && !r.handedOver && !r.wrapped && !r.park && !r.moving && (!r.duty || r.duty === 'coordinator') && !r.openedBy?.startsWith('link:') && (!r.ended || r.ended.reason === 'signal' || !!r.ended.waits);

export function createHandClose(d: HandCloseDeps) {
	/** The files whose pi the last look found running. */
	let alive: ReadonlySet<string> = new Set();
	/** What he closed and when, until it is put away or its list says no: Herdr and the broker can take a moment to drop a pi. */
	const asked = new Map<string, number>(), running = new Set<Promise<unknown>>();
	// For the next death notice only. Do not copy todo prose into the tower's prompt.
	const missing = new Map<string, { joined: number; at: number; text: string }>();
	const failed = (e: unknown) => d.log('hand-close-failed', { why: (e as Error).message.slice(0, 200) });
	/** Puts it away when its list only waited `at` the moment he ended it; a time that passed since reopens it at once. `false`: it does not, and will not without a change; undefined: it still runs, or it could not be told now. */
	async function away({ file, at: joined }: Main, at: number): Promise<boolean | undefined> {
		const dir = d.stateDir, now = d.now(), header = sessionHeader(file), session = header?.id;
		if (!session) return false;
		const [ps, sessions, served] = await Promise.all([panes(d.run), d.sessions(), d.workspaces()]);
		if (sessions.some(s => s.id === session) || ps.some(p => p.agent_session?.value === file)) return;
		let unlock: () => void;
		try { unlock = takeLock(dir, file, now); } catch (e) { if (e instanceof ReviveBusy) return; throw e; } // a revive that failed closes the pane it made
		try {
			const record = loadRecord(recordPath(dir, file));
			if (!record || !free(record) || record.at !== joined) return false;
			if (fileRefusal(file, { root: d.root, checkout: served.find(w => w.workspace === record.workspace)?.checkout }) || seatSessions(dir, 'leads').has(session) || commandRecord(dir).read().holder === session) return false;
			const cap = readCaps(capDir(join(dir, 'board')), now, true).find(c => c.session === session);
			if (cap?.runs?.length) return false; // its subagents still work: a tower's revive takes their results up
			const { found } = await readBackApart(file, s => s, LIST_BYTES), loops = loopWaits(undefined, session, at), q = parkQueue(dir, session, file, at, true, () => found), list = waiting(found?.tasks ?? [], at, false, undefined, loops, q, session);
			// Still check shared waits, but a link confirmed open at quit may already have landed by this look.
			const open = record.ended?.openLinks;
			const unchecked = Array.isArray(open) ? list.links.filter(link => !open.includes(link)) : list.links;
			if (list.keep.length || list.ready.length || !list.open.length && !q.place && !list.loops.length) {
				const ids = (ns: number[]) => ns.map(n => `#${n}`).join(', ');
				const text = [list.ready.length && `ready or due: ${ids(list.ready)}`, list.unclear.length && `unclear wait: ${ids(list.unclear)}`].filter(Boolean).join('; ');
				missing.set(file, { joined, at: now, text: text || 'no wake condition' });
				d.log('hand-close-no-wake', { session, why: list.refusal ?? 'No wake condition' });
				return false;
			}
			if (q.busy || loops.stays || await d.refuses(session, unchecked, at)) return false;
			const why = list.open.length ? waitName(list) : q.place ?? 'Time loop';
			parkRole(dir, file, record.pane, at, {
				session, name: sessionNotes(file).name ?? cap?.line?.who ?? session.slice(0, 8), ...(header.cwd && { cwd: header.cwd }), why: list.links.length || q.place ? why : clockReason(why, !!list.loops.length), until: Math.max(Date.parse(deadline(list, at)), at + MIN),
				links: list.links, tickets: list.tickets, ...(list.places?.length && { places: list.places }), ...(list.loops.length && { loops: list.loops }), ...(cap?.waits && { waits: cap.waits }), byHim: true,
			});
			d.log('main-put-away', { session, by: record.ended?.waits ? 'quit' : 'closed' });
			return true;
		} finally { unlock(); }
	}
	const settle = async (r: Main, at: number) => {
		const over = d.now() - at >= SETTLE_MS;
		try { if (await away(r, at) !== undefined || over) asked.delete(r.file); }
		catch (e) { if (over) asked.delete(r.file); failed(e); }
	};
	return {
		/** Herdr's event for a pane or a tab that somebody closed. */
		closed({ event, data }: { event: string; data: Record<string, unknown> }) {
			const kind = event.replace('.', '_'), pane = kind === 'pane_closed' && data.pane_id, tab = kind === 'tab_closed' && data.tab_id;
			if (!pane && !tab || d.recovering()) return;
			const at = d.now(), was = alive, mine = readRecords(d.stateDir).map(r => r.record).filter(r => (pane ? r.pane === pane : r.tab === tab) && !inCore(r.pane) && free(r));
			if (!mine.length) return;
			const work = (async () => {
				const listed = new Set((await d.sessions().catch(() => [])).map(s => s.id));
				for (const r of mine) {
					const ran = r.ended ? !!r.ended.waits || at - r.ended.at < SIGNAL_MS : was.has(r.file) || listed.has(sessionHeader(r.file)?.id ?? '');
					if (ran) { asked.set(r.file, at); await settle(r, at); }
				}
			})().catch(failed).finally(() => running.delete(work));
			running.add(work);
		},
		/** Before each look for the dead: what he closed a moment ago, and the mains whose pi he ended while their todos only waited (session.ts marks them), also from before this server started. */
		async look() {
			for (const { record: r } of readRecords(d.stateDir)) {
				const at = asked.get(r.file);
				if (at !== undefined) await settle(r, at);
				else if (r.ended?.waits && free(r)) try { if (await away(r, r.ended.at) === false) dropQuitWaits(d.stateDir, r.file, r.ended.at); } catch (e) { failed(e); }
			}
		},
		looked(files: Iterable<string>) {
			alive = new Set(files);
			for (const [file, note] of missing) if (alive.has(file) || d.now() - note.at > 60 * MIN) missing.delete(file);
		},
		note(file: string, joined: number) {
			const note = missing.get(file);
			return note?.joined === joined ? ` Not parked at hand close: ${note.text}.` : '';
		},
		async settled() { while (running.size) await Promise.all(running); },
	};
}
