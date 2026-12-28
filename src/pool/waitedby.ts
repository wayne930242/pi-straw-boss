import { join } from 'node:path';
import { capDir, readCaps } from '../capacity.ts';
import { line } from '../safetext.ts';
import { ENTRY, type Kit } from '../state.ts';
import { parkedRoles } from '../roles.ts';
import { parkedLists } from '../server/todoseek.ts';
import { ledgerOfBranch } from '../todo/replay.ts';

/** Who waits for this main's open todos, by its own list: a fact a main meets in the result of its next `todo` call, once for each waiter. It changes nothing; the end of the todo wakes them (server/waitwatch.ts). */
export function waitedBy({ guiDir, me, s, pi, cfg }: Kit): string | undefined {
	const mine = me(), open = (ledgerOfBranch(s.branch())?.tasks ?? []).filter((t) => t.status === 'pending' || t.status === 'in_progress');
	if (!mine || !open.length) return;
	const told = s.saved.waitedFor ?? [], fresh: string[] = [], rows: string[] = [];
	// A waiter that sb put away waits all the same; its name is on the park record.
	const asleep = new Map(parkedRoles(guiDir).map((r) => [r.park.session, r.park.name])), caps = readCaps(capDir(join(guiDir, 'board')), cfg.now(), true);
	const waits = [...caps.filter((c) => !asleep.has(c.session)), ...(asleep.size ? parkedLists(guiDir) : [])].filter((c) => c.session !== mine).flatMap((c) => (c.waits ?? []).filter((w) => !w.inferred).map((w) => ({ ...w, by: c })));
	for (const t of open) {
		const names = new Set([`todo:${t.uid}`, `todo:${mine.slice(0, 8)}#${t.id}`]);
		const by = waits.filter((w) => w.links.some((l) => names.has(l))).map((w) => ({ key: `${t.uid ?? t.id}<${w.uid ?? `${w.by.session}#${w.id}`}`, said: `${w.by.session.slice(0, 8)} #${w.id}${((who) => (who ? ` (${line(who).slice(0, 40)}${asleep.has(w.by.session) ? ', parked' : ''})` : ''))(w.by.line?.who ?? asleep.get(w.by.session))}` })).filter((x) => !told.includes(x.key));
		if (!by.length) continue;
		fresh.push(...by.map((x) => x.key));
		rows.push(`#${t.id} "${line(String(t.subject)).slice(0, 60)}" ← ${by.map((x) => x.said).join(', ')}`);
	}
	if (!rows.length) return;
	pi.appendEntry(ENTRY, { waitedFor: (s.saved.waitedFor = [...told, ...fresh].slice(-500)) }); // in the session file, so a reload does not say it again
	return `sb: others wait for your todos: ${rows.slice(0, 10).join('; ')}${rows.length > 10 ? `; and ${rows.length - 10} more` : ''}. They are told when it is completed or deleted.`;
}
