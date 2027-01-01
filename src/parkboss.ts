import { randomUUID } from 'node:crypto';
import { sending } from './commandmail.ts';
import { changePark, parkedRoles, type Sleeping, wakeParked } from './roles.ts';
import { noteMissed } from './revive.ts';
import { commandOwner, commandRecord } from './seat.ts';
import { lastAsk, standing } from './waitparking.ts';

export const ROUND = 'sb: parked questions for this command center. The local dialog handles them; do not ask again. ';
/** Never one he has paused: he is not asked again for what it waits for. */
export const waitingForBoss = (dir: string) => parkedRoles(dir).filter(r => r.park.boss && !r.park.byBoss && !r.park.wake && !r.park.failed && !r.park.joined).sort((a, b) => a.park.name.localeCompare(b.park.name));
export function roundHours(now: number) {
	const hour = new Date(now).getHours();
	return hour >= 9 && hour < 21;
}
export function roundsToday(dir: string, now: number) {
	return (commandRecord(dir).read().rounds ?? []).filter(at => new Date(at).toDateString() === new Date(now).toDateString());
}
/** The server sends only a key. The holder reads the current rows when it actually has a screen. */
export async function remindBoss(dir: string, now: number, send?: (ws: string, to: string, text: string, id: string) => Promise<{status: string}>) {
	const owner = commandOwner(dir, now, true);
	if (!owner) return;
	const due = waitingForBoss(dir).filter(({ park: p }) => p.boss!.next <= now && now < p.until);
	if (roundsToday(dir, now).length >= 2) {
		for (const r of due) deferBoss(dir, r, now);
		return;
	}
	if (!send || !roundHours(now) || !due.length || due.some(({ park: { boss: b } }) => b!.owner === owner && now - (b!.sent ?? 0) < 10 * 60000)) return;
	const key = randomUUID();
	for (const r of due) changePark(dir, r.file, r.ended.at, p => p.wake || !p.boss || p.boss.next > now ? p : { ...p, boss: { ...p.boss, round: key, sent: now, owner } });
	const sent = await send(due[0]!.workspace, owner, ROUND + key, `park-boss-${key}`).catch(() => undefined);
	if (sent?.status !== 'sent') for (const r of due) changePark(dir, r.file, r.ended.at, p => p.boss?.round !== key ? p : { ...p, boss: { ...p.boss, owner: undefined } });
}
/** No second mailbox: the same ledger and exact-session delivery as an ordinary message during parking. Under his pause it is kept (`held`) and opens nothing. */
/** Whether it was kept; `held`: under his pause, so nothing wakes for it. */
export function keepAnswer(dir: string, r: Sleeping, from: string, text: string, now: number): boolean | 'held' {
	let kept: boolean | 'held' = false;
	changePark(dir, r.file, r.ended.at, p => {
		const mark = from === 'wait card' ? undefined : sending(dir, from, { id: p.session, name: p.name }, text, now);
		noteMissed(dir, r.file, now, from, text, mark?.dlv);
		mark?.sent(); kept = standing(p) ? 'held' : true;
		return { ...p, wake: p.wake ?? 'The boss replied.', ...(p.failed && { failed: undefined, pressed: undefined, failures: 0, told: undefined }) };
	});
	return kept;
}
export function keepCard(dir: string, to: string, text: string, now: number) {
	const r = parkedRoles(dir).find(r => r.park.session === to && r.park.boss);
	return r && keepAnswer(dir, r, 'wait card', text, now);
}
export function nextMorning(now: number) {
	const day = new Date(now); day.setHours(10, 0, 0, 0);
	do day.setDate(day.getDate() + 1); while ([0, 6].includes(day.getDay()));
	return day.getTime();
}
export function deferBoss(dir: string, r: Sleeping, now: number, at?: number) {
	changePark(dir, r.file, r.ended.at, p => {
		if (!p.boss || p.wake) return p;
		const last = lastAsk(p.until), next = Math.min(at ?? nextMorning(now), last > now ? last : p.until);
		return { ...p, boss: { ...p.boss, next, round: undefined, owner: undefined, sent: undefined } };
	});
}
export function wakeVacant(dir: string, now: number) {
	if (commandOwner(dir, now, true)) return;
	const reason = 'The command center is vacant.';
	// Red sweeps can leave the last batch queued. Count it until those tabs reopen or fail.
	const queued = parkedRoles(dir).filter(r => r.park.wake === reason && !r.park.failed && !r.park.unservedAt).length;
	for (const r of waitingForBoss(dir).slice(0, Math.max(0, 3 - queued))) wakeParked(dir, r.park.session, reason);
}
