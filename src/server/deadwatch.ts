import { join } from "node:path";
import { listGate, partial } from "../sbcore/client.ts";
import { paneId } from "../sbcore/ids.ts";
import { keepViews } from "../sbcore/view.ts";
import { tellOnce } from "../sbcore/recovery.ts";
import { displaced } from "../sbcore/moved.ts";
import { checkParked, parkChecks, type ParkingHost, redRoom } from './parkwatch.ts';
import { parkedRoles } from '../roles.ts';
import { followNames, topicsDir } from '../topic.ts';
import { putAway } from '../waitparking.ts';
import { remindBoss, wakeVacant } from '../parkboss.ts';
import { tellAsked } from '../peerwake.ts';
import type { HerdrRun, Session } from "../herdr.ts";
import { changeCloseout, closeoutKey, listCloseouts, writeCloseout } from "../closeout.ts";
import { closedText, due } from "../closeoutrule.ts";
import { createHandClose } from "./handclose.ts";
import { createMonitorWake, type MonitorWakeDeps } from "./monitorwake.ts";
import { type DeadRow, diedText, failedIn, gatherDead, LOOP_MS, readLedger, updateLedger } from "../revive.ts";

// The sweep of the resident tower (docs/specs/2026-11-23-tower-revive.md §3): once a minute it reads the role records of each workspace it serves, and a main or train that is dead in two looks a minute apart, outside
// Herdr's recovery window, becomes one `main_died` notice on that workspace's queue, once per death. The notice wakes a run, which decides (D1 A): the code never revives on its own, but for one
// case: a main whose finished monitor waits for it (monitorwake.ts, §12).

export interface DeadWatchDeps {
	parking?: ParkingHost;
	stateDir: string;
	run: HerdrRun;
	now(): number;
	sessions(): Promise<Session[]>;
	/** pi's sessions folder. */
	root: string;
	recovering(): boolean;
	/** The workspaces served now, each with its checkout and label. */
	workspaces(): Promise<{ workspace: string; checkout?: string; label?: string }[]>;
	/** The ids of every workspace Herdr has now, and the head tower's workspace: where a gone workspace's close-out goes (live-3). */
	existing?(): Promise<Set<string>>;
	head?(): string | undefined;
	/** Queues a notice for a workspace's tower (runs.ts `notice`): false when none serves it. */
	notice(workspace: string, text: string, key: string): boolean;
	log(event: string, facts: Record<string, string | number | boolean>): void;
	/** What pi-todo-monitor holds for a dead session, and the opener's revive (monitorwake.ts); without them no main is reopened here. */
	results?: MonitorWakeDeps["results"];
	reopen?: MonitorWakeDeps["reopen"];
}

export function createDeadWatch(d: DeadWatchDeps) {
	/** The looks that found a file dead: the first one's time and how many there were. A look that finds it anything else forgets it. */
	const seen = new Map<string, { first: number; looks: number }>();
	/** What the last sweep found, by workspace: the brief's section. */
	const last = new Map<string, DeadRow[]>();
	const checks = parkChecks(d, () => sweep(), e => d.log('park-check-failed', { why: e.message.slice(0, 200) }));
	const wakes = createMonitorWake(d);
	const hand = createHandClose({ ...d, refuses: async (session, links, since) => (d.parking?.refuses ? d.parking.refuses(session, links, since) : 'nothing here can reopen it') });
	let busy: 'minute' | 'press' | undefined, next: 'minute' | 'press' | undefined;
	// A press can arrive after this sweep read the parked records. Coalesce presses, not the minute timer.
	function kick() {
		if (busy) next ??= 'press';
		else void sweep('press');
	}
	/** After a `press` only the tabs the boss pressed: the tries and turns of the others are counted by the minute. */
	async function sweep(why: 'minute' | 'press' = 'minute'): Promise<void> {
		if (busy) { if (busy === 'press' && why === 'minute') next = 'minute'; return; }
		busy = why;
		const minute = why === 'minute', mine = (found: DeadRow[]) => minute ? found : found.filter(r => putAway(r.record)?.park.pressed);
		try {
			if (minute && d.parking && !d.recovering()) wakeVacant(d.stateDir, d.now());
			if (minute && d.parking && !d.recovering()) await hand.look();
			const served = await d.workspaces(), early = new Set<string>();
			const core = minute ? d.run.core : undefined, beforeList = d.now();
			let present: Set<string> | undefined;
			if (core) {
				const list = await listGate(core.home).optional(() => core.list(1000));
				if (list && !partial(list)) present = new Set(list.sessions.filter(s => s.state !== "ended").map(s => paneId(s.id)));
				if (list && !partial(list) && d.run.herdr) await keepViews(d.run.herdr, list.sessions).catch(e => d.log("core-view-failed", { why: e.message }));
				if (list && !partial(list)) for (const row of list.sessions) {
					if (displaced(d.stateDir, core.home, row)) {
						await core.request({ op: "end", id: row.id }).catch(e => d.log("move-end-failed", { why: e.message }));
						continue;
					}
					const ws = row.labels.group;
					if (!ws || !served.some(s => s.workspace === ws) || row.on_loss !== "restore") continue;
					if (row.state === "stuck" && !row.resume) early.add(paneId(row.id));
					tellOnce(d.stateDir, row, "tower", (text, key) => d.notice(ws, text, key));
				}
			}
			const rows = new Map<string, DeadRow[]>(), pending: DeadRow[] = [];
			const sessions = await d.sessions(), room = redRoom(d, new Set(sessions.map(s => s.id)));
			followNames(topicsDir(d.stateDir), new Map([...parkedRoles(d.stateDir).map(r => [r.park.session, r.park.name] as const), ...sessions.flatMap(s => s.name ? [[s.id, s.name] as const] : [])])); // open now: the name it has now
			for (const { workspace, checkout } of served) {
				const found = await gatherDead({ stateDir: d.stateDir, run: d.run, now: d.now(), sessions: async () => sessions, sessionList: sessions, root: d.root, workspace, ...(checkout ? { checkout } : {}), recovering: d.recovering(), seen: (file) => seen.get(file) ?? { first: d.now(), looks: 0 } });
				rows.set(workspace, found);
			}
			// Losing a tower must not lose its parked mains. Do not announce ordinary deaths outside the served workspaces.
			if (d.parking) {
				const unserved = new Set(parkedRoles(d.stateDir).map(r => r.workspace).filter(ws => !rows.has(ws)));
				for (const workspace of unserved) {
					const found = await gatherDead({ stateDir: d.stateDir, run: d.run, now: d.now(), sessions: async () => sessions, sessionList: sessions, root: d.root, workspace });
					await checkParked(d, mine(found), pending, false, room);
				}
			}
			if (minute) hand.looked([...rows.values()].flat().flatMap(r => r.running ? [r.file] : []));
			const now = d.now(), dying = new Set<string>();
			for (const [workspace, found] of rows) {
				await checkParked(d, mine(found), pending, true, room);
				if (!minute) continue;
				last.set(workspace, found.filter((r) => !putAway(r.record) && r.verdict.state !== "closed" && r.verdict.state !== "live" && r.verdict.state !== "handed"));
				for (const r of found) {
					if (putAway(r.record) || early.has(r.record.pane)) continue;
					const { state } = r.barred ?? r.verdict;
					if (state === "restoring" && !r.waitingCore && (r.stuck || !d.recovering())) {
						// Seen dead but not confirmed yet: this look counts.
						const was = seen.get(r.file);
						seen.set(r.file, was ? { first: was.first, looks: was.looks + 1 } : { first: now, looks: 1 });
						dying.add(r.file);
						continue;
					}
					if (state !== "dead") continue;
					dying.add(r.file);
					if (r.barred) {
						await wakes.barred(workspace, r, r.barred);
						continue;
					}
					if (!r.key) continue;
					const ledger = readLedger(d.stateDir, r.file, r.session);
					// The crash-loop guard: a session that died within 10 minutes of a revive is listed, not raised; and one whose revive failed in the last 24 h is the boss's (RVR-F003), whatever its death's key.
					const revived = ledger.attempts.filter((a) => a.outcome === "revived").at(-1);
					const loop = revived !== undefined && r.ageMs !== undefined && now - r.ageMs - revived.at < LOOP_MS;
					const failed = failedIn(ledger, now).length > 0;
					if (await wakes.look(workspace, r, ledger, loop)) continue;
					if (ledger.detections.some((x) => x.key === r.key)) continue;
					updateLedger(d.stateDir, r.file, now, (l) => void l.detections.push({ key: r.key!, at: now }));
					if (loop || failed) {
						d.log(failed ? "main-died-failed" : "main-died-loop", { workspace, session: r.session });
						continue;
					}
					const queued = d.notice(workspace, diedText(r, now) + hand.note(r.file, r.record.at), `main_died:${r.key}`);
					d.log("main-died", { workspace, session: r.session, queued });
				}
			}
			const deliver = d.parking?.deliver;
			if (deliver && !d.recovering()) await tellAsked(d.stateDir, d.now(), (to, text, id) => deliver('', to, text, id));
			if (!minute) return;
			for (const file of [...seen.keys()]) if (!dying.has(file)) seen.delete(file);
			if (d.parking && !d.recovering()) await remindBoss(d.stateDir, d.now(), d.parking.present?.() ? d.parking.deliver : undefined);
			await closeouts(served, failed => !!present && failed.at < beforeList && !present.has(failed.pane) && !sessions.some(s => s.id === failed.by));
			checks.start(pending);
		} catch (cause) {
			d.log("dead-sweep-failed", { why: (cause as Error).message.slice(0, 200) });
		} finally {
			busy = undefined;
			const then = next; next = undefined;
			if (then) void sweep(then);
		}
	}
	/**
	 * A main closed for good (closeout.ts, docs/specs/2026-12-01-straggler-rescue.md §5): each close-out record that is closed (or cut off at `closing` for 2 minutes), not told, not taken and under 24 h old
	 * becomes one `main_closed` notice on its workspace's queue, marked `told` once the queue took it; while no tower serves the workspace it is tried again each minute, and after 24 h it is `expired`.
	 */
	async function closeouts(served: { workspace: string; label?: string }[], goneAfterFailure: (failed: { pane: string; at: number; by: string }) => boolean): Promise<void> {
		const records = listCloseouts(d.stateDir);
		if (!records.length) return;
		const exists = records.some((c) => !served.some((w) => w.workspace === c.record.main.workspace)) ? await d.existing?.().catch(() => undefined) : undefined;
		for (const { path, record } of records) {
			// Only failed launches return to the tower. A successful adopt stays taken even after exit.
			const taken = record.taken;
			if (taken?.failedOpen && goneAfterFailure({ ...taken.failedOpen, by: taken.by })) {
				changeCloseout(path, r => {
					if (r?.taken?.by === taken.by && r.taken.failedOpen) writeCloseout(path, { ...r, taken: undefined, told: undefined, toldHead: undefined });
				});
				continue;
			}
			const verdict = due(record, d.now()), home = record.main.workspace;
			// Its own workspace's tower; else, when Herdr no longer has that workspace, a served one of its label, else the head tower (live-3).
			const gone = !served.some((w) => w.workspace === home) && exists !== undefined && !exists.has(home);
			const twin = gone ? served.find((w) => w.label !== undefined && w.label === record.main.workspaceLabel)?.workspace : undefined, head = gone && !twin ? d.head?.() : undefined;
			const to = served.some((w) => w.workspace === home) ? home : (twin ?? head);
			if (verdict === "done" || verdict === "wait" || (verdict === "tell" && (!to || (head && record.toldHead !== undefined)))) continue;
			changeCloseout(path, (r) => {
				if (!r || due(r, d.now()) !== verdict) return;
				if (verdict === "expire") return void (writeCloseout(path, { ...r, expired: d.now() }), d.log("main-closed-expired", { workspace: r.main.workspace, session: r.main.session }));
				const queued = d.notice(to!, closedText(r, twin ? "label" : head ? "head" : undefined), `main_closed:${closeoutKey(r.main.file)}`);
				if (queued) writeCloseout(path, head ? { ...r, toldHead: d.now() } : { ...r, told: d.now() }); // the head's notice leaves it for a tower of its label (recheck-2)
				d.log("main-closed", { workspace: to!, session: r.main.session, queued });
			});
		}
	}
	return { sweep, kick, closed: hand.closed, closesSettled: hand.settled, checksSettled: checks.settled, settled: wakes.settled, rows: (workspace: string): DeadRow[] => last.get(workspace) ?? [], ledgerDir: join(d.stateDir, "revive") };
}
export type DeadWatch = ReturnType<typeof createDeadWatch>;
