import type { LocalRow, ParkLine } from './board.ts';
import { parkedRoles, wakeParked } from './roles.ts';
import { MAIL_LIMIT, type Parked } from './waitparking.ts';

const command = (file: string) => `pi --session '${file.replaceAll("'", "'\\''")}'`;
export function recovery(p: Parked, file: string) {
	return `Reopen failed: ${p.failed}. Check the file before recovery: ${command(file)}`;
}

/** This computer's time with its offset: the boss reads it as his clock, an agent as a full timestamp. */
export function localTime(at: number) {
	const off = -new Date(at).getTimezoneOffset(), two = (n: number) => String(n).padStart(2, '0');
	return `${new Date(at + off * 60000).toISOString().slice(0, 16).replace('T', ' ')} ${off < 0 ? '-' : '+'}${two(Math.floor(Math.abs(off) / 60))}:${two(Math.abs(off) % 60)}`;
}
/** `/boss board wake <name or id>`: the page's Wake now, in the terminal. */
export function wakeByName(dir: string, who: string) {
	const rows = parkedRoles(dir).filter(({ park: p }) => p.session === who || p.name === who || who.length >= 8 && p.session.startsWith(who));
	if (rows.length !== 1) return rows.length ? `Several parked conversations match ${who}: ${rows.map(r => r.park.session).join(', ')}. Name one by its id.` : `No parked conversation is named ${who}. /boss board lists them.`;
	const { session, name } = rows[0]!.park;
	return wakeParked(dir, session, 'The boss requested a wake on the board.') ? `Wake requested for ${name}. It reopens within about a minute, or once the device has room.` : `${name} is no longer parked.`;
}

/** Only the host's own rows. Never project check commands or output, not even into a local board snapshot. */
export function showParked(dir: string, rows: LocalRow[], live: ReadonlySet<string>) {
	for (const { park, workspace, file } of parkedRoles(dir)) {
		const { session, name, why, until } = park;
		if (live.has(session)) continue;
		const prior = rows.findIndex(r => r.session === session);
		const status = park.failed ? recovery(park, file) : park.red ? 'Waiting for room: device red.' : park.wake ? 'Wake requested.' : '';
		const need = !status && park.boss ? [park.boss.card, park.boss.need].filter(Boolean).join(' · ') : undefined;
		const now = [need && `Waits for you: ${need}`, `${why}; until ${localTime(until)}.`, status, MAIL_LIMIT].filter(Boolean).join(' ');
		const parked: ParkLine = { why, until, ...(need && { need }), status: park.failed ? 'failed' : park.red ? 'red' : park.wake ? 'wake' : 'waiting',
			...(park.failed && { error: park.failed, command: command(file), unserved: park.failed === `No tower serves workspace ${workspace}` }) };
		const row = { session, main: name, workspace, tab: '', state: 'parked', parked, now, items: rows[prior]?.items ?? [] };
		if (prior === -1) rows.push(row); else rows[prior] = row;
	}
	return rows;
}
