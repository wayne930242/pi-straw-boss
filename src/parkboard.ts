import type { LocalRow, ParkLine } from './board.ts';
import { parkedRoles } from './roles.ts';
import { MAIL_LIMIT, type Parked } from './waitparking.ts';

const command = (file: string) => `pi --session '${file.replaceAll("'", "'\\''")}'`;
export function recovery(p: Parked, file: string) {
	return `Reopen failed: ${p.failed}. Check the file before recovery: ${command(file)}`;
}

/** Only the host's own rows. Never project check commands or output, not even into a local board snapshot. */
export function showParked(dir: string, rows: LocalRow[], live: ReadonlySet<string>) {
	for (const { park, workspace, file } of parkedRoles(dir)) {
		const { session, name, why, until } = park;
		if (live.has(session)) continue;
		const prior = rows.findIndex(r => r.session === session);
		const status = park.failed ? recovery(park, file) : park.red ? 'Waiting for room: device red.' : park.wake ? 'Wake requested.' : '';
		const need = !status && park.boss ? [park.boss.card, park.boss.need].filter(Boolean).join(' · ') : undefined;
		const now = [need && `Waits for you: ${need}`, `${why}; until ${new Date(until).toISOString()}.`, status, MAIL_LIMIT].filter(Boolean).join(' ');
		const parked: ParkLine = { why, until, ...(need && { need }), status: park.failed ? 'failed' : park.red ? 'red' : park.wake ? 'wake' : 'waiting',
			...(park.failed && { error: park.failed, command: command(file), unserved: park.failed === `No tower serves workspace ${workspace}` }) };
		const row = { session, main: name, workspace, tab: '', state: 'parked', parked, now, items: rows[prior]?.items ?? [] };
		if (prior === -1) rows.push(row); else rows[prior] = row;
	}
	return rows;
}
