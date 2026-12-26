import { heldHere, holderName } from './hold.ts';
import { heldLine } from './moments.ts';
import { type DeadRow, keptText, keyOf, parkWelcome, readLedger, updateLedger } from './revive.ts';
import { changePark, loadRecord, recordPath } from './roles.ts';

export type ParkSend = (to: string, text: string, id: string) => Promise<{ status: string; detail?: string }>;
/** Both a hand start and the launcher come here under the same revive lock. Acknowledge exactly the prefix sent: late arrivals stay due, without repeating the welcome. */
export async function deliverPark(dir: string, row: DeadRow, send: ParkSend, now: () => number) {
	const { file, session } = row, since = row.record.ended!.at;
	for (;;) {
		const record = loadRecord(recordPath(dir, file));
		if (record?.park?.session !== session || record.ended?.at !== since) return;
		const { missed, parkedDelivery } = readLedger(dir, file);
		const n = parkedDelivery?.since === since ? parkedDelivery.batches : 0;
		if (n && !missed.length) {
			changePark(dir, file, since, () => undefined);
			return;
		}
		const held = heldHere(dir, now()), batch = missed.slice(0, 8);
		const message = n ? keptText(batch) : parkWelcome(row, batch, held && heldLine(holderName(held)));
		const result = await send(session, message, `park-${keyOf(file)}-${since}-${n}`);
		if (result.status !== 'sent') throw new Error(`The reopened main did not take its message: ${result.detail ?? result.status}`);
		updateLedger(dir, file, now(), ledger => {
			ledger.missed.splice(0, batch.length);
			ledger.parkedDelivery = { since, batches: n + 1 };
		});
	}
}
