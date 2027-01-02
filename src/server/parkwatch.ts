import { execFileExe, resolveExe } from '../exe.mjs';
import { type DeadRow, ownMail, readLedger, ReviveBusy, sessionHeader, takeLock, updateLedger } from '../revive.ts';
import { changePark, loadRecord, parkedRoles, recordPath } from '../roles.ts';
import type { ReviveRequest } from '../opener.ts';
import { openCommand, recovery } from '../away.ts';
import { deliverPark } from '../parkdelivery.ts';
import { missingPlace, type PlaceSnapshot } from '../queued.ts';
import { confirmSend } from './confirmsend.ts';
import type { IntercomLike } from './kit.ts';
import type { CarFile } from '../train/cars.ts';
import { ADVICE, ASKED_IN_WAIT, BOSS, BY_HAND, DAY, type Check, IN_BROKER, mayWake, meet, type Parked, putAway, ROOM_MS, standing, wakeWords } from '../waitparking.ts';
import { endText, type Fact, type TodoFate, parkResolver } from './waitresolve.ts';

/** A queued envelope is no receipt. The same id lets intercom deduplicate a replay after a server restart. */
export async function sendWake(client: IntercomLike, to: string, text: string, messageId: string) {
	const target = (await client.listSessions()).find(s => s.id === to);
	if (!target) throw new Error('The parked conversation disconnected before delivery');
	return confirmSend(client, target, messageId, () => client.send(to, { messageId, text }));
}


export interface ParkingHost {
	present?(): boolean;
	red(): boolean;
	/** Memory is critically short: nothing opens however late it is. */ critical?(): Promise<boolean>;
	answered(workspace: string, session: string, since: number, card?: string): boolean | string;
	/** Why these links or a wait with a teammate's device keep a session from being put away (claimops.ts). */ refuses?(session: string, links: readonly string[], since?: number): Promise<string | undefined>;
	revive(workspace: string, request: ReviveRequest): Promise<unknown>;
	deliver?(workspace: string, to: string, text: string, id: string): Promise<{ status: string; detail?: string }>;
	cars?(): readonly CarFile[];
	todoFate?: TodoFate;
	run?(check: Check): Promise<{ code: number | string; output: string }>;
}
interface Dependencies {
	stateDir: string;
	now(): number;
	recovering(): boolean;
	notice(workspace: string, text: string, key: string): boolean;
	parking?: ParkingHost;
	head?(): string | undefined;
}

/** execFileExe owns the process group and a hard deadline. The watchdog also ends the group if the server itself dies. */
const guarded = `
"$3" -e 'setTimeout(() => process.kill(-Number(process.argv[1]), "SIGKILL"), 65000)' "$$" </dev/null >/dev/null 2>&1 &
watchdog=$!
"$1" -c "$2" </dev/null
result=$?
kill "$watchdog" 2>/dev/null
wait "$watchdog" 2>/dev/null
exit "$result"`;
async function run(check: Check) {
	return new Promise<{ code: number | string; output: string }>(done => {
		const child = execFileExe('sh', ['-c', guarded, 'park-check', resolveExe('sh'), check.command, process.execPath], { cwd: check.cwd, deadline: 60000, maxBuffer: 65536 }, (err, out, stderr) => {
			const code = err ? err.code ?? 'timeout' : 0;
			const output = `${out}\n${stderr}`.trim().replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(-1200);
			done({ code, output });
		});
		// The shell may finish while a grandchild holds a pipe open. End its group on exit, not on close or the next timeout.
		child?.once('exit', () => {
			if (child.pid && process.platform !== 'win32') try { process.kill(-child.pid, 'SIGKILL'); } catch { /* group already empty */ }
		});
	});
}
const failureLine = (p: Parked, file: string) => `Parked main ${p.name} (${p.session}): ${recovery(p.failed!, openCommand(file))}`;

/** Two slots for the whole server. No backlog: choose the oldest due checks on each fresh look. */
export function parkChecks(d: Dependencies, wake: () => Promise<void>, error: (cause: Error) => void) {
	const running = new Map<string, Promise<void>>();
	async function check(r: DeadRow) {
		const { file, record, session } = r, since = record.ended!.at, dir = d.stateDir, now = d.now();
		if (d.recovering()) return;
		let release: () => void;
		try { release = takeLock(dir, file, now); } catch (err) { if (err instanceof ReviveBusy) return; throw err; }
		let ready = false;
		try {
			const current = putAway(loadRecord(recordPath(dir, file))), p = current?.park;
			if (current?.ended.at !== since || !p?.check || p.session !== session || p.wake || p.failed || now < (p.next ?? 0)) return;
			const check = p.check;
			if (!changePark(dir, file, since, x => ({ ...x, next: now + check.minutes * 60000 }))) return;
			const { code, output } = await (d.parking?.run ?? run)(check);
			const errors = code === 0 || code === 75 ? 0 : (p.errors ?? 0) + 1;
			const reason = code === 0 ? 'The check completed.' : errors >= 2 ? `The check failed twice (last: ${code}).` : undefined;
			ready = !!changePark(dir, file, since, x => ({ ...x, output, errors, wake: x.wake ?? reason }))?.wake;
		} finally { release(); }
		if (ready) await wake(); // re-read the workspace and live sessions before opening anything
	}
	return {
		start(due: DeadRow[]) {
			for (const r of due.sort((a, b) => (a.record.park?.next ?? 0) - (b.record.park?.next ?? 0))) {
				if (running.size >= 2) break;
				if (running.has(r.session)) continue;
				running.set(r.session, check(r).catch(error).finally(() => running.delete(r.session)));
			}
		},
		async settled() { while (running.size) await Promise.all(running.values()); },
	};
}

/** Who may open on a red device in one sweep: a wake that has waited ten minutes, since its time can be a customer's update window. One tab a sweep, the longest due first, whatever its workspace. What the boss pressed open himself waits for no turn and takes none (`Parked.pressed`), and nothing under his pause does: it opens by his press or his time, which counts as one. `live`: open now, so there is nothing to open; one that joined and closed again has its turn like any other. */
export function redRoom(d: Pick<Dependencies, 'stateDir' | 'now' | 'parking'>, live: ReadonlySet<string> = new Set()) {
	const now = d.now(), dueAt = (p: Parked) => p.wakeAt ?? p.until;
	const next = parkedRoles(d.stateDir).map(r => r.park).filter(p => !p.failed && !p.pressed && !p.byBoss && !live.has(p.session) && now - dueAt(p) >= ROOM_MS).sort((a, b) => dueAt(a) - dueAt(b))[0]?.session;
	let critical: Promise<boolean> | undefined;
	return { next, critical: () => critical ??= d.parking?.critical?.() ?? Promise.resolve(false) };
}
/** One pass per absolute time, never replaying the checks a sleeping machine missed. */
export async function checkParked(d: Dependencies, rows: DeadRow[], due: DeadRow[], served = true, room = redRoom(d)) {
	const host = d.parking, dir = d.stateDir;
	if (!host || d.recovering()) return;
	let resolve: ReturnType<typeof parkResolver> | undefined;
	const shot: PlaceSnapshot = { lines: new Map(), owners: {} };
	for (const r of rows) {
		const away = putAway(r.record);
		if (r.waitingCore || !away) continue;
		const { file, session } = r, { workspace } = away, since = away.ended.at;
		const edit = (fn: (p: Parked) => Parked | undefined) => changePark(dir, file, since, fn);
		const announce = (p: Parked) => {
			const to = served ? workspace : d.head?.();
			if (to && p.failed && !p.told && d.notice(to, failureLine(p, file), `park-failed:${session}:${since}`)) edit(x => x.failed === p.failed ? { ...x, told: true } : x);
		};
		const fail = (reason: string) => edit(p => {
			const failures = (p.failures ?? 0) + 1;
			return { ...p, failures, ...(failures >= 2 && { failed: reason.slice(0, 300) }) };
		});
		let p = away.park;
		const unserved = `No tower serves workspace ${workspace}`;
		if (served && (p.unservedAt !== undefined || p.failed === unserved)) {
			const current = edit(x => ({ ...x, unservedAt: undefined, ...(x.failed === unserved && { failed: undefined, failures: 0, told: undefined }) }));
			if (!current) continue;
			p = current;
		}
		if (p.byBoss && !p.pressed && p.wake === ASKED_IN_WAIT) { // his press in a tab whose sb does not know the pause
			const asked = edit(x => x.pressed || x.wake !== ASKED_IN_WAIT ? x : { ...x, pressed: true, hand: true, wake: BY_HAND, wakeAt: d.now() });
			if (!asked) continue;
			p = asked;
		}
		if (r.verdict.state === 'live') {
			// A hand start may not be main. Only the original pane can still be draining its quit.
			if (r.originalPane && !p.joined && r.record.at <= since) continue;
			if (p.byBoss) try { // what came since the last look, so that the welcome has it
				const read = await underHis(r, p, since);
				if (!read) continue;
				p = read;
			} catch { continue; }
			// Somebody opened what he has paused: that is his 繼續, also when his time has come by now, since only a press lets the record go. `away` comes with it, or the welcome would wait for ever.
			if (p.byBoss && (!p.pressed || mayWake(p, d.now()) === 'held')) {
				const back = edit(x => ({ ...x, pressed: true, hand: true, away: x.away ?? d.now(), wake: x.pressed ? x.wake : undefined, ends: undefined }));
				if (!back) continue;
				p = back;
			}
			let release: () => void;
			try { release = takeLock(dir, file, d.now()); } catch { continue; }
			try {
				if (!host.deliver) throw new Error('No tower can deliver the pending message');
				await deliverPark(dir, r, (to, text, id) => host.deliver!(workspace, to, text, id), d.now);
			} catch (err) {
				const changed = fail((err as Error).message);
				if (changed) announce(changed);
			} finally { release(); }
			continue;
		}
		if (p.byBoss) {
			const lapsed = !!p.pressed && !p.wake; // opened by hand, and closed before its welcome: his pause stands again as he had set it
			if (r.verdict.state === 'restoring' && (lapsed || standing(p) || !p.pressed)) continue;
			try {
				if (lapsed) {
					const back = edit(x => x.pressed && !x.wake ? { ...x, pressed: undefined, hand: undefined, joined: undefined, joinedAt: undefined, failures: undefined, failed: undefined, told: undefined } : x);
					if (!back) continue;
					p = back;
					updateLedger(dir, file, d.now(), l => { if (l.parkedDelivery?.since === since) delete l.parkedDelivery; }); // its next opening is told everything
				}
				const current = await underHis(r, p, since);
				if (!current) continue;
				p = current;
			} catch { continue; } // a file or a lock that could not be read: the next look asks again
			if (p.failed || mayWake(p, d.now()) === 'held') { announce(p); continue; }
			if (!p.pressed) { // his time
				const now = d.now(), due = edit(x => ({ ...x, pressed: true, hand: true, wake: 'The time the boss had set for it has come.', wakeAt: now }));
				if (!due) continue;
				p = due;
			}
		}
		if (!p.failed) {
			try {
				if (await mistaken(p)) {
					const back = edit(x => x.wake === p.wake ? { ...x, wake: undefined, wakeAt: undefined, ends: undefined, advice: undefined, unmet: undefined, red: undefined, critical: undefined } : x);
					if (!back) continue;
					p = back;
				}
				const header = sessionHeader(file);
				if (r.verdict.state === 'invalid' || p.session !== session || !header || header.id !== session || p.check && header.cwd !== p.check.cwd) throw new Error(`session file: ${r.verdict.reason}`);
				const now = d.now();
				let wake = p.wake ?? (p.places && missingPlace(dir, session, p.places, now, shot)), unmet = false;
				const ends: string[] = [], advice = new Set<string>();
				if (!wake && now >= p.until) { wake = 'The wake deadline arrived.'; ends.push('time'); advice.add(ADVICE.time); }
				if (!wake && ownMail(readLedger(dir, file, session).missed).some(m => m.at >= since)) wake = 'A message arrived.';
				const answer = !wake && host.answered(workspace, session, since, p.boss?.card);
				if (answer) wake = typeof answer === 'string' ? answer : 'A wait card was answered.';
				if (!wake && p.check && now >= since + 7 * DAY) wake = 'Still waiting after seven days of checks.';
				if (!p.ends && !p.hand && p.links.length) { // whatever wakes it, its links that ended are part of the one wake
					resolve ??= parkResolver(dir, now, host.cars?.() ?? [], host.todoFate);
					const over: string[] = [];
					for (const link of p.links) {
						const fact = await resolve(link);
						if (fact.state === 'open') continue;
						over.push(endText(link, fact)); ends.push(`${link} ${fact.state}`); advice.add(ADVICE[fact.state]);
						if (fact.state !== 'landed') unmet = true;
					}
					const pressed = wake?.endsWith(BY_HAND), cause = pressed ? wake!.slice(0, -BY_HAND.length).trim() : wake; // his press stays the last word: it counts as his input (waitparking.ts `byHisHand`)
					if (over.length) wake = [cause, over.join('; ') + (pressed ? '.' : ''), pressed && BY_HAND].filter(Boolean).join(' ');
				}
				if (!wake && p.check && now >= (p.next ?? 0)) due.push(r);
				if (!wake) continue;
				const why = { wake, ...(unmet && { unmet: true as const }), ...(ends.length && { ends, advice: [...advice].join(' ') }) }, asked = (x: Parked): Parked => (x.wake === p.wake ? { ...x, ...why } : x);
				if (!served) {
					// A service can disappear briefly while its tower registers again. Count elapsed time, not sweeps.
					const failed = edit(x => ({ ...asked(x), unservedAt: x.unservedAt ?? now,
						...(x.unservedAt !== undefined && now - x.unservedAt >= 60000 && { failed: unserved }) }));
					if (failed) announce(failed);
					continue;
				}
				const red = host.red(), wakeAt = p.wakeAt ?? (now >= p.until ? p.until : now), turn = red && (!!p.pressed || now - wakeAt >= ROOM_MS), critical = turn && await room.critical();
				const waiting = edit(x => ({ ...asked(x), wakeAt: x.wakeAt ?? wakeAt, red: red && (critical || !p.pressed), critical: critical || undefined }));
				if (!waiting || critical || red && !p.pressed && !(turn && room.next === session) || d.recovering()) continue;
				await host.revive(workspace, { session, reason: 'Resume parked conversation', parkAt: since });
				edit(() => undefined);
				continue;
			} catch (err) {
				if (err instanceof ReviveBusy) continue;
				const changed = fail((err as Error).message);
				if (!changed) continue;
				p = changed;
			}
		}
		announce(p);
	}
	/** Up to 0.212.0 a todo that is open on a paused list could be read as come back, by an older car of it. A wake for that alone, which still waits for room, is none. */
	async function mistaken(p: Parked) {
		const links = p.ends?.map(e => /^(todo:\S+) returned$/.exec(e)?.[1]);
		if (!links?.length || p.hand || p.pressed || !p.wake?.startsWith(`${links[0]}:`)) return false;
		for (const link of links) if (!link || (await (resolve ??= parkResolver(dir, d.now(), host!.cars?.() ?? [], host!.todoFate))(link)).state !== 'open') return false;
		return true;
	}
	/** His pause stands, or has just ended: what would have opened it is noted and opens nothing, no check runs, and the first look that finds no pi says so. What cannot be read is named and holds nothing up. */
	async function underHis({ file, session, record }: DeadRow, p: Parked, since: number) {
		const now = d.now(), { since: from = since, due } = p.byBoss!, met = p.pressed ? [] : [...wakeWords(p)], unread: string[] = []; // a wake that an older sb wrote
		const unkept = !p.pressed && p.wake === IN_BROKER;
		try {
			const lost = p.places && missingPlace(dir, session, p.places, now, shot);
			if (lost) met.push(lost);
		} catch { unread.push('its place in a line'); }
		if (due !== undefined && now >= due) met.push('time');
		if (readLedger(dir, file, session).missed.some(m => m.at >= from && m.from !== BOSS)) met.push('message');
		try {
			if (host!.answered(record.workspace, session, from, p.boss?.card)) met.push('answer');
		} catch { if (!p.met?.some(m => m.what === 'answer')) unread.push('its wait for an answer'); }
		for (const link of p.links) {
			let fact: Fact | undefined;
			try { fact = await (resolve ??= parkResolver(dir, now, host!.cars?.() ?? [], host!.todoFate))(link); } catch { /* named below */ }
			if (fact && fact.state !== 'open') met.push(`${link} ${fact.state}`);
			else if ((!fact || fact.unknown || fact.unmet && !fact.unmet.sure) && !p.met?.some(m => m.what.startsWith(`${link} `))) unread.push(link);
		}
		return changePark(dir, file, since, x => {
			const noted = meet(x, met, now), same = (x.unread ?? []).join('\n') === unread.join('\n') && !unkept;
			return noted === x && same && x.away && (x.pressed || !x.wake) ? x : { ...noted, away: x.away ?? now, unread: unread.length ? unread : undefined, ...(unkept && { unkept }), ...(!x.pressed && { wake: undefined, wakeAt: undefined, ends: undefined, advice: undefined, unmet: undefined }) };
		});
	}
}
