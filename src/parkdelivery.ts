import { keptReceipt } from './commandmail.ts';
import { heldHere, holderName } from './hold.ts';
import { heldLine } from './moments.ts';
import { fromTail } from './peertargets.ts';
import { type DeadRow, keptText, keyOf, type Missed, parkWelcome, readLedger, updateLedger } from './revive.ts';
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
/** Which of these messages the broker has brought already: pi-intercom left them in the conversation under their own ids. */
function brought(file: string, ids: ReadonlySet<string>) {
	const found = new Set<string>();
	if (ids.size) fromTail(file, text => {
		for (const row of text.split('\n')) if (row.includes('"intercom_message"')) try {
			const e = JSON.parse(row) as { type?: string; customType?: string; details?: { message?: { id?: string } } }, id = e.details?.message?.id;
			if (e.type === 'custom_message' && e.customType === 'intercom_message' && id && ids.has(id)) found.add(id);
		} catch { /* a cut line says nothing */ }
		return found.size === ids.size || undefined;
	});
	return found;
}
/** Both a hand start and the launcher come here under the same revive lock. Acknowledge exactly the prefix sent: late arrivals stay due, without repeating the welcome. */
export async function deliverPark(dir: string, row: DeadRow, send: ParkSend, now: () => number) {
	const { file, session } = row, since = row.record.ended!.at;
	for (;;) {
		const record = putAway(loadRecord(recordPath(dir, file)));
		if (record?.park.session !== session || record.ended.at !== since || mayWake(record.park, now()) === 'held') return; // his pause may have come meanwhile
		const { missed, parkedDelivery } = readLedger(dir, file);
		const n = parkedDelivery?.since === since ? parkedDelivery.batches : 0;
		if (n && !missed.length) {
			const back = changePark(dir, file, since, p => readLedger(dir, file).missed.length ? p : undefined);
			if (!back || !readLedger(dir, file).missed.length) return; // gone; or a rule kept it, and another round would find the same
			continue;
		}
		// pi-intercom rejects a different payload under a replayed id. Freeze even the welcome and hold line before sending.
		// Per opening: a text written for a pi that closed before it took it is out of date.
		const { joinedAt: opened, byBoss } = record.park, ends = endsOf(record.park);
		let pending = parkedDelivery?.since === since && parkedDelivery.opened === opened ? parkedDelivery.pending : undefined;
		// What the broker took as well: without his pause it is the broker's alone, and under it nothing is told that has come from there already. Never beside a frozen batch, which counts its messages.
		if (!pending && missed.some(m => m.broker)) {
			const ours = (m: Missed) => !!byBoss || !!m.broker?.back, came = brought(file, new Set(missed.flatMap(m => ours(m) && m.broker?.id || []))), over = (m: Missed) => !!m.broker && (!ours(m) || !!m.broker.id && came.has(m.broker.id));
			if (missed.some(over)) { updateLedger(dir, file, now(), ledger => { ledger.missed = ledger.missed.filter(m => !over(m)); }); continue; }
		}
		if (!pending) {
			const held = heldHere(dir, now()), batch = missed.slice(0, 8);
			pending = { text: n ? keptText(batch, now()) : parkWelcome({ ...row, record: { ...record, file } }, batch, now(), held && heldLine(holderName(held)), missed.slice(batch.length).some(m => m.his)), count: batch.length };
			updateLedger(dir, file, now(), ledger => { ledger.parkedDelivery = { since, opened, batches: n, pending, ...(ends && { ends }) }; });
		}
		const { text, count } = pending;
		// A pause of his that came back after an opening by hand tells anew: another text needs another id.
		const result = await send(session, text, `park-${keyOf(file)}-${since}-${n}${opened === undefined ? '' : `-${opened}`}${byBoss ? `-${keyOf(text).slice(0, 8)}` : ''}`);
		if (result.status !== 'sent') throw new Error(`The reopened main did not take its message: ${result.detail ?? result.status}`);
		updateLedger(dir, file, now(), ledger => {
			for (const m of ledger.missed.splice(0, count)) if (m.dlv) keptReceipt(dir, session, m.dlv, m.text, now());
			ledger.parkedDelivery = { since, opened, batches: n + 1, at: now(), ...(ledger.parkedDelivery?.ends && { ends: ledger.parkedDelivery.ends }) };
		});
	}
}
