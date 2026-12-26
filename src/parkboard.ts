import type { LocalRow } from './board.ts';
import { parkedRoles } from './roles.ts';
import { MAIL_LIMIT, type Parked } from './waitparking.ts';

export function recovery(p: Parked, file: string) {
	return `Reopen failed: ${p.failed}. Check the file before recovery: pi --session '${file.replaceAll("'", "'\\''")}'`;
}

/** Only the host's own rows. Never project check commands or output, not even into a local board snapshot. */
export function showParked(dir: string, rows: LocalRow[], live: ReadonlySet<string>) {
	for (const { park, workspace, file } of parkedRoles(dir)) {
		const { session, name, why, until } = park;
		if (live.has(session)) continue;
		const prior = rows.findIndex(r => r.session === session);
		const status = park.failed ? recovery(park, file) : park.red ? 'Waiting for room: device red.' : park.wake ? 'Wake requested.' : '';
		const now = [`${why}; until ${new Date(until).toISOString()}.`, status, MAIL_LIMIT].filter(Boolean).join(' ');
		const row = { session, main: name, workspace, tab: '', state: 'parked', now, items: rows[prior]?.items ?? [] };
		if (prior === -1) rows.push(row); else rows[prior] = row;
	}
	return rows;
}
