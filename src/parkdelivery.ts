import { keptReceipt } from './commandmail.ts';
import { heldHere, holderName } from './hold.ts';
import { heldLine } from './moments.ts';
import { type DeadRow, keptText, keyOf, parkWelcome, readLedger, updateLedger } from './revive.ts';
import { changePark, loadRecord, recordPath } from './roles.ts';
import { endsOf, HOUR, mayWake, putAway } from './waitparking.ts';

/** Whether the wake of this session's pause named the landing of these links: from its reopening until an hour after its welcome. */
export function wokenBy(dir: string, file: string | undefined, now: number, links: readonly string[]): boolean {
	if (!file) return false;
	const last = readLedger(dir, file).parkedDelivery;
	const park = putAway(loadRecord(recordPath(dir, file)))?.park, ends = (park && endsOf(park)) ?? (last?.at !== undefined && now - last.at < HOUR ? last.ends : undefined);
	return !!ends && links.every(l => ends.includes(`${l} landed`));
}
export type ParkSend = (to: string, text: string, id: string) => Promise<{ status: string; detail?: string }>;
/** Both a hand start and the launcher come here under the same revive lock. Acknowledge exactly the prefix sent: late arrivals stay due, without repeating the welcome. */
export async function deliverPark(dir: string, row: DeadRow, send: ParkSend, now: () => number) {
	const { file, session } = row, since = row.record.ended!.at;
	for (;;) {
		const record = putAway(loadRecord(recordPath(dir, file)));
		if (record?.park.session !== session || record.ended.at !== since || mayWake(record.park, now()) === 'held') return; // his pause may have come meanwhile
		const { missed, parkedDelivery } = readLedger(dir, file);
		const n = parkedDelivery?.since === since ? parkedDelivery.batches : 0;
		if (n && !missed.length) {
			if (!changePark(dir, file, since, p => readLedger(dir, file).missed.length ? p : undefined)) return;
			continue;
		}
		// pi-intercom rejects a different payload under a replayed id. Freeze even the welcome and hold line before sending.
		// Per opening: a text written for a pi that closed before it took it is out of date.
		const { joinedAt: opened } = record.park, ends = endsOf(record.park);
		let pending = parkedDelivery?.since === since && parkedDelivery.opened === opened ? parkedDelivery.pending : undefined;
		if (!pending) {
			const held = heldHere(dir, now()), batch = missed.slice(0, 8);
			pending = { text: n ? keptText(batch) : parkWelcome({ ...row, record: { ...record, file } }, batch, now(), held && heldLine(holderName(held))), count: batch.length };
			updateLedger(dir, file, now(), ledger => { ledger.parkedDelivery = { since, opened, batches: n, pending, ...(ends && { ends }) }; });
		}
		const { text, count } = pending;
		const result = await send(session, text, `park-${keyOf(file)}-${since}-${n}${opened === undefined ? '' : `-${opened}`}`);
		if (result.status !== 'sent') throw new Error(`The reopened main did not take its message: ${result.detail ?? result.status}`);
		updateLedger(dir, file, now(), ledger => {
			for (const m of ledger.missed.splice(0, count)) if (m.dlv) keptReceipt(dir, session, m.dlv, m.text, now());
			ledger.parkedDelivery = { since, opened, batches: n + 1, at: now(), ...(ledger.parkedDelivery?.ends && { ends: ledger.parkedDelivery.ends }) };
		});
	}
}
