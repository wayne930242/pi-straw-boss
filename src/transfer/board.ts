import { randomUUID } from 'node:crypto';
import { unlinkSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { basename, isAbsolute, join } from 'node:path';
import type { Ask } from '../host.ts';
import { slotOf } from '../server/record.ts';
import type { Kit } from '../state.ts';
import { here, intentPath, store, uuid, type Address, type Attempt, type Intent, type Receipt } from './board-record.ts';

/** The server consumes an addressed, one-use local intent. Neither a socket request naming an owner nor a copied session entry can create an offer. */
export function createBoard({ cfg, guiDir, s, me, role }: Kit, ask: Ask | undefined = cfg.ask,reportTo?:()=>string|undefined) {
	let unoffered: Attempt | undefined, sent: string | undefined;
	const valid = (a: Address) => /^[A-Za-z0-9][A-Za-z0-9.-]{0,127}$/.test(a.id) && isAbsolute(a.file) && basename(a.file).endsWith(`_${a.id}.jsonl`);
	function check(q: Intent) {
		const { attempt: a, place } = q;
		const abort = q.op === 'abort', current = q.op === 'claim' || q.op === 'activate' ? q.attempt.to : a.from;
		if (!uuid(a.transferId) || !valid(a.from) || !valid(current) || !s.joined || s.stopped || s.closing || s.isTower || s.isTrain || s.remoteOrigin || (s.openedBy?.startsWith('link:')&&s.openedBy!==`link:${reportTo?.()}`) ||
			(role() !== 'main' && !(abort && s.rotating)) || me() !== current.id || s.file !== current.file || !place.paneId || !place.tabId || !place.workspaceId || !here(place, s.at)) throw new Error('Board rotation needs the exact local main and pane');
		if (q.op === 'claim' || q.op === 'activate') {
			const r = s.saved.rotation;
			if (current.id === a.from.id || !r || r.transferId !== a.transferId || r.to !== current.id || r.from !== a.from.id || r.file !== a.from.file || r.pane !== place.paneId || r.tab !== place.tabId) throw new Error('No matching board rotation for this successor');
		}
	}
	async function run(q: Intent) {
		check(q);
		if (q.op === 'abort' && isDeepStrictEqual(unoffered, q.attempt)) return;
		const first = q.op === 'prepare' && !sent;
		if (first) unoffered = q.attempt;
		if (!ask) throw new Error('Board rotation needs the sb server');
		const nonce = randomUUID(), path = intentPath(join(slotOf(guiDir, cfg.env).dir, 'threads'), nonce);
		store(path, q);
		if (first) { unoffered = undefined; sent = q.attempt.transferId; }
		try {
			const r = await ask({ cmd: 'thread-board', nonce }, { start: 'never' });
			if (r?.ok !== true || r.echo !== q.echo || r.op !== q.op || r.transferId !== q.attempt.transferId) throw new Error(`Board ${q.op}: ${r?.error ?? 'missing or mismatched receipt'}`);
			check(q);
			if (q.op === 'abort' && sent === q.attempt.transferId) sent = undefined;
		} finally {
			// The server must consume this exact file before it acts. Winning the unlink proves that a missing/legacy server never reserved the board.
			try {
				unlinkSync(path);
				if (first) { unoffered = q.attempt; sent = undefined; }
			} catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
		}
	}
	const envelope = () => ({ place: { ...s.at }, echo: randomUUID() });
	// The controller's live attempt also contains private prompt and ledger state. Only the agreed fields cross this boundary.
	const source = ({ transferId, from, runs }: Attempt) => structuredClone({ transferId, from, runs });
	const receipt = (r: Receipt) => ({ ...source(r), to: { ...r.to } });
	return {
		prepare: (a: Attempt) => run({ ...envelope(), op: 'prepare', attempt: source(a) }),
		abort: (a: Attempt) => run({ ...envelope(), op: 'abort', attempt: source(a) }),
		claim: (a: Receipt) => run({ ...envelope(), op: 'claim', attempt: receipt(a) }),
		activate: (a: Receipt) => run({ ...envelope(), op: 'activate', attempt: receipt(a) }),
	};
}
