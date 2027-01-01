import { createHash } from "node:crypto";
import { type BossPause, DAY, mayWake, meet, type Parked, putAway, standing, validPark, wakeWords } from './waitparking.ts';
import { sideLock } from './pool/side.ts';
import { handOnWork } from "./work/store.ts";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { isMainKind, type MainKind } from "./duty.ts";
import { TOWER_LABEL } from "./terminal/seats.ts";
import type { Kit } from "./state.ts";
import { ENTRY } from "./sessionentry.ts";
import { TRAIN, type TrainId, trainFromToken, trainLabel, trainToken } from "./trainrole.ts";

// What a Herdr restore cannot keep. After `herdr server stop` and a new server, Herdr resumes each pi pane into its session file, but a role lives in
// things the restore drops: STRAW_BOSS_ROLE in the pane's environment, the pane and workspace tokens, and, for a session without a conversation yet, the
// session entry pi never wrote. Each tower and main therefore records its role in the state directory, keyed by its session file (the one thing a resumed
// pane keeps, even when pi had not written it), together with the pane and tab it held. A resumed session takes the role back only in that same pane and
// tab; anywhere else, or with no record, it stays a member.
// A record is dropped when the session is closed on purpose (Closing). A /quit, a guard demotion, and a Herdr stop all look alike from inside the process, and
// a stop demotes the mains just before it ends them, so none of those drops it: a record outlives a demotion, which is why a restored main never opens its tower
// (the tower comes back with its own record, and a base without one clears its mains, guard.ts).
// Two checks keep a record from outliving its meaning. A tab has one main record: the session that becomes its main drops the others for the tab (a demoted
// main, whose record would race the new one at a restore). And a main takes the role back only in a pane whose terminal is not the one it recorded: Herdr starts
// a new terminal for a pane it restores, while a `/resume` in the same shell after a /quit finds the old one, and that is no restore. (A tower needs no such
// check: it closes its pane when it quits, and its record is dropped then.)
// A record is a claim, never a proof: the session's own shell can write this folder (and its session file), so a record that says `tower` or `train` gives the
// role back only in the tab Herdr labels as that role's (the tower glyph, a train's `train <MMDDx>`), which a restore keeps and no file holds. The caller reads the
// label from Herdr (`Here.tabLabel`). A main has no such tab (its label is its own free name), so its record stands on the checks above
// (docs/specs/2026-11-07-train-workers.md §29).

/**
 * How a session with a record ended without a close on purpose (docs/specs/2026-11-23-tower-revive.md §2): `quit` is a /quit, Ctrl-D, or another session of the same pi (/new, /resume, /fork), `signal` a SIGHUP or SIGTERM
 * pi turned into a quit. A crash, a kill -9, and a pane or tab Herdr closed leave no mark: pi never runs its shutdown then (§1, P0). The mark says nothing to `held`: a Herdr restore brings the session back whatever it says, and the next record a start writes has none.
 */
export interface Ended { at: number; reason: "quit" | "new" | "resume" | "fork" | "signal" | "parked" | "handed-over-car"; cars?: string[]; /** He ended pi while every open todo waited: the server puts the main away (server/handclose.ts). */ waits?: true; openLinks?: readonly string[] }
export interface Moving {
	from: string; to: "core" | "herdr"; at: number; pid: number; terminal: string; tab: string;
	/** A start may have reached the host. The containing record names its pane. */
	sent?: number; back?: true; shell?: string; slot?: string; stopping?: true;
	bytes?: number; cut?: true;
	/** Only notification remains. Recovery must not try either host again. */
	failure?: string;
}
export interface RoleRecord { moving?: Moving; role: "tower" | "main" | "train"; pane: string; tab: string; workspace: string; terminal?: string; file?: string; openedBy?: string; /** A train's project and code (docs/specs/2026-11-07-train-workers.md §3.3). */ train?: TrainId; /** A main's kind, for a restore before its first message, when pi has written no entry yet (docs/specs/2026-11-09-agent-kinds.md §6). */ duty?: MainKind; at: number; ended?: Ended; park?: Parked; /** A main that opened its successor with boss_handover, once that successor took the handoff (RVR-F004): never raised as dead or revived, however it ends. */ handedOver?: HandedOver; /** When the main sent its wrap milestone (wrapup.ts): its workspace's tower, or the device's standing main, may close it whoever opened it (closemain.ts). */ wrapped?: number }
/** The successor a main handed its work to: when, its session id, and the tab and pane it was opened in (the tower's refusal names the tab). */
export interface HandedOver { at: number; to: string; tab?: string; pane?: string; /** A rotation in the same pane (boss_rotate, rotate.ts): a wait card's notice follows it (rotationmarks.ts). */ rotated?: true; closed?: true }
/** Where a session runs now: the pane, tab, and workspace of the record must all be these. `tabLabel` is the label Herdr lists for the tab now, the proof of a tower's or a train's tab; left out, neither role is given back. */
export interface Here { paneId?: string; tabId?: string; workspaceId?: string; terminalId?: string; tabLabel?: string }

const keyOf = (file: string) => createHash("sha256").update(file).digest("hex").slice(0, 32);
const ENDED = new Set<Ended["reason"]>(["quit", "new", "resume", "fork", "signal", "parked", "handed-over-car"]);
/** The folder of the role records in a state folder, and the record of one session file there. */
export const rolesDir = (stateDir: string) => join(stateDir, "roles");
export const recordPath = (stateDir: string, file: string) => join(rolesDir(stateDir), `${keyOf(file)}.json`);
/** One record as written, or undefined when it is missing or proves nothing (a role it may not name, a field of the wrong type). `problem` hears why a file that is there could not be read. */
export function loadRecord(record: string, problem?: (why: string) => void): RoleRecord | undefined {
	let raw: string;
	try {
		raw = readFileSync(record, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") problem?.((error as Error).message);
		return undefined;
	}
	return parseRecord(raw);
}
/** A record's text as `loadRecord` checks it (the owner lookup reads the files with fs/promises, ownersources.ts). */
export function parseRecord(raw: string): RoleRecord | undefined {
	try {
		const r = JSON.parse(raw) as Partial<RoleRecord>;
		const m = r.moving;
		if (m !== undefined && !(m && r.role === "main" && typeof m.from === "string" && (m.to === "core" || m.to === "herdr")
			&& Number.isFinite(m.at) && Number.isSafeInteger(m.pid) && m.pid > 1 && typeof m.terminal === "string" && typeof m.tab === "string"
			&& (m.failure === undefined || ["down_twin", "down_failed", "down_file", "down_changed", "down_expired", "down_unknown", "unconfirmed"].includes(m.failure))
			&& (m.bytes === undefined || Number.isSafeInteger(m.bytes)) && (m.sent === undefined || Number.isFinite(m.sent))
			&& [m.cut, m.stopping, m.back].every(v => v === undefined || v === true) && (m.shell === undefined || typeof m.shell === "string"))) delete r.moving;
		if (r.duty !== undefined && !isMainKind(r.duty)) delete r.duty; // a kind that is none says nothing; the role still stands
		if (r.ended !== undefined && !(typeof r.ended === "object" && r.ended !== null && typeof r.ended.at === "number" && ENDED.has(r.ended.reason))) delete r.ended; // a mark that cannot be read says the session did not end cleanly
		if (r.ended?.reason === 'handed-over-car' && (!Array.isArray(r.ended.cars) || !r.ended.cars.length || !r.ended.cars.every(c => typeof c === 'string' && c.length <= 512))) delete r.ended;
		if (r.handedOver !== undefined && !(typeof r.handedOver === "object" && r.handedOver !== null && typeof r.handedOver.at === "number" && typeof r.handedOver.to === "string" && [r.handedOver.tab, r.handedOver.pane].every((v) => v === undefined || typeof v === "string"))) delete r.handedOver;
		if (r.wrapped !== undefined && typeof r.wrapped !== "number") delete r.wrapped;
		if (r.ended?.reason !== 'parked' || r.role !== 'main' || r.handedOver || r.wrapped || !validPark(r.park, r.ended.at)) delete r.park;
		if (r.role === TRAIN && !(r.train && trainFromToken(trainToken(r.train as TrainId)))) return undefined; // a train record names its project and code, or proves nothing
		return (r.role === "tower" || r.role === "main" || r.role === TRAIN) && typeof r.pane === "string" && typeof r.tab === "string" && typeof r.workspace === "string" && (r.terminal === undefined || typeof r.terminal === "string") && (r.file === undefined || typeof r.file === "string") && (r.openedBy === undefined || typeof r.openedBy === "string") ? (r as RoleRecord) : undefined;
	} catch {
		return undefined; // a record that cannot be read proves nothing
	}
}
/** Writes `patch` into a session's own record in place, nothing else changed; nothing when it has none. */
function patchRecord(stateDir: string, file: string, patch: Partial<RoleRecord>): void {
	const path = recordPath(stateDir, file), record = loadRecord(path);
	if (!record) return;
	const temp = `${path}.${process.pid}.tmp`;
	writeFileSync(temp, JSON.stringify({ ...record, ...patch } satisfies RoleRecord), { mode: 0o600 });
	renameSync(temp, path);
}
/** RVR-F004: the main of `file` handed its work over (tools.ts `boss_handover`); the records it writes later keep the mark from its session's `successor` entry. */
export function markHandedOver(stateDir: string, file: string, h: HandedOver): void {
	handOnWork(stateDir, basename(file, ".jsonl").split("_").pop()!, h.to, h.at); // its piece of work goes with it (work/store.ts), before the successor's first turn
	patchRecord(stateDir, file, { handedOver: h });
}
/** The main of `file` sent its wrap milestone (wrapup.ts); the records it writes later keep the mark from its session's `wrapped` entry. */
export const markWrapped = (stateDir: string, file: string, at: number | undefined): void => patchRecord(stateDir, file, { wrapped: at });
/** The tower has the milestone and this main is ready to close. */
export function recordWrapped({ pi, s, guiDir }: Pick<Kit, 'pi' | 's' | 'guiDir'>, at: number) {
	pi.appendEntry(ENTRY, { wrapped: (s.saved.wrapped = at) });
	if (s.file) try { markWrapped(guiDir, s.file, at); } catch { /* the next record this session writes keeps the entry */ }
}
/** RV-F001: the main is no longer done (new input after its wrap, a close of its own that failed, a start that is not the same pi in its pane): the mark goes from its entries, its state and its record. */
export function dropWrapped(k: { pi: { appendEntry(type: string, data: unknown): void }; s: { saved: { wrapped?: number | null }; file?: string }; guiDir: string }): void {
	if (!k.s.saved.wrapped) return;
	k.s.saved.wrapped = null;
	k.pi.appendEntry(ENTRY, { wrapped: null });
	if (k.s.file) try { markWrapped(k.guiDir, k.s.file, undefined); } catch { /* the next record this session writes leaves it out */ }
}
/** Every record of the state folder that names its session file, with the path it was read from. */
export function readRecords(stateDir: string): { path: string; record: RoleRecord & { file: string } }[] {
	let names: string[] = [];
	try {
		names = readdirSync(rolesDir(stateDir)).filter((name) => /^[0-9a-f]{32}\.json$/.test(name));
	} catch { /* no records */ }
	return names.flatMap((name) => {
		const path = join(rolesDir(stateDir), name), record = loadRecord(path);
		// The file a record names has to be the one its name is the key of: a record copied under another key claims a session it was not written for.
		return record?.file && path === recordPath(stateDir, record.file) ? [{ path, record: record as RoleRecord & { file: string } }] : [];
	});
}

/** The same session-file bindings, without blocking the server's notice loop. */
export async function roleFiles(state: string): Promise<ReturnType<typeof readRecords>> {
	const dir = rolesDir(state), names = (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter(e => e.isFile() && /^[a-f0-9]{32}\.json$/.test(e.name));
	return (await Promise.all(names.map(async e => { const path = join(dir, e.name), r = parseRecord(await readFile(path, "utf8").catch(() => "")); return r?.file && path === recordPath(state, r.file) ? [{ path, record: { ...r, file: r.file } }] : []; }))).flat();
}

/** The role records of the sessions on this machine, in `roles/` of the state directory. */
export function createRoles({ cfg, s, guiDir, tell }: Kit) {
	const dir = rolesDir(guiDir);
	const path = (file: string) => recordPath(guiDir, file);
	const load = (record: string, quiet = false): RoleRecord | undefined => loadRecord(record, quiet ? undefined : (why) => tell(`Straw Boss: could not read this session's role record: ${why}`, "warning"));
	// A record marked rotated (boss_rotate) is lineage only, for its wait cards (rotationmarks.ts): its session gave the pane to the one it rotated to, so it holds, claims, and restores nothing (rotate review F004).
	const lineageOnly = (r: RoleRecord) => r.ended?.reason === 'handed-over-car' || putAway(r) || r.handedOver?.rotated || r.handedOver?.closed;
	const within = (here: Here): RoleRecord | undefined => {
		const record = s.file ? load(path(s.file)) : undefined;
		return record && !lineageOnly(record) && here.paneId === record.pane && here.tabId === record.tab && here.workspaceId === record.workspace ? record : undefined;
	};
	/** The newest main record of a tab. A tab has one, but a demoted main's record from before the one-record rule may be left beside it. */
	const mainOf = (tab: string, workspace: string): RoleRecord | undefined => {
		let names: string[] = [];
		try {
			names = readdirSync(dir).filter((name) => name.endsWith(".json"));
		} catch { /* no records */ }
		const mains = names.flatMap((name) => load(join(dir, name), true) ?? []).filter((r) => r.role === "main" && r.tab === tab && r.workspace === workspace && !lineageOnly(r));
		return mains.sort((a, b) => b.at - a.at)[0];
	};
	const forget = (handed = false) => {
		if (!s.file) return;
		const h = handed && load(path(s.file), true)?.handedOver;
		if (h) patchRecord(guiDir, s.file, { handedOver: { ...h, closed: true } }); // keep the lineage, not the pane claim
		else rmSync(path(s.file), { force: true });
	};
	return {
		/**
		 * The role this session recorded for the pane, tab, and workspace it is in now; undefined when it recorded none there, or when `here` lacks one of the
		 * three. A main also needs proof of a restart (a terminal other than the one it recorded) and the newest main record of its tab: a tab has one main.
		 * A tower and a train need the tab Herdr labels as theirs (`here.tabLabel`): the record alone gives neither role.
		 */
		held(here: Here): RoleRecord["role"] | undefined {
			const record = within(here);
			if (record?.role === "tower") return here.tabLabel === TOWER_LABEL ? "tower" : undefined;
			if (!record || !record.terminal || !here.terminalId || record.terminal === here.terminalId) return undefined;
			// A train takes its role back on the same proof as a main (a new terminal for the same pane, tab, and workspace), in the tab that carries its code; a tab has no "newest train" to check, since no one else is crowned beside it.
			if (record.role === TRAIN) return record.train && here.tabLabel === trainLabel(record.train.code) ? TRAIN : undefined;
			return mainOf(record.tab, record.workspace)?.at === record.at ? "main" : undefined;
		},
		/** The role the record names for the pane, tab, and workspace the session is in, proven or not: what tells the start to ask Herdr for the tab's label, and what a refusal names. */
		claimed(here: Here): RoleRecord["role"] | undefined {
			return within(here)?.role;
		},
		moving: (here: Here) => within(here)?.moving,
		/** Whether the record is a main's from this very terminal: a pi started in the shell that outlived the session, which no restore brought. */
		sameShell(here: Here): boolean {
			const record = within(here);
			return (record?.role === "main" || record?.role === TRAIN) && record.terminal !== undefined && record.terminal === here.terminalId;
		},
		/**
		 * The marker (`sb_opened_by`) a main a tower opened had before a Herdr restore, for a main taking its role back (`held` said main); none without `here`. A restore is a
		 * plain startup, which keeps neither the pane's tokens nor the claim of the one-time token, and the tower is a new session. What closes the main is the tower token
		 * of its workspace at the time of the ask (closemain.ts), so the record only has to bring the marker back: it is read where the main ran (same pane, tab, and
		 * workspace), and a main the boss opened has none.
		 */
		openerOf(here?: Here): string | undefined {
			const record = here && within(here);
			return record && (record.role === "main" || record.role === TRAIN) ? record.openedBy : undefined;
		},
		/** The kind a main recorded for the pane, tab, and workspace it is in now: read when `held` says main (session.ts). */
		dutyOf(here: Here): MainKind | undefined {
			const record = within(here);
			return record?.role === "main" ? record.duty : undefined;
		},
		/** The project and code a train recorded for the pane, tab, and workspace it is in now. */
		trainOf(here: Here): TrainId | undefined {
			const record = within(here);
			return record?.role === TRAIN ? record.train : undefined;
		},
		/** The main record of a tab, whichever session left it: the main a Herdr restore may be bringing back there. */
		mainOf,
		parked(session: string) {
			const record = s.file && load(path(s.file), true);
			return !!record && record.file === s.file && putAway(record)?.park.session === session;
		},
		remember(role: RoleRecord["role"]) {
			const openedBy = role === "main" || role === TRAIN ? s.openedBy ?? s.restoredOpener : undefined;
			if (s.file) {
				try {
					mkdirSync(dir, { recursive: true, mode: 0o700 });
					const file = path(s.file), temp = `${file}.${process.pid}.tmp`, at = cfg.now();
					// A revive that fails after pi has joined must not consume the wait. Its server clears it after the first message is accepted.
					const prior = role === 'main' ? load(file, true) : undefined;
					const resuming = prior?.park && prior.file === s.file ? { park: { ...prior.park, joined: true, joinedAt: s.startedAt ?? prior.park.joinedAt ?? at }, ended: prior.ended } : {};
					writeFileSync(temp, JSON.stringify({ ...resuming, moving: prior?.moving, role, pane: s.at.paneId, tab: s.at.tabId, workspace: s.at.workspaceId, ...(s.at.terminalId ? { terminal: s.at.terminalId } : {}), file: s.file, ...(openedBy ? { openedBy } : {}), ...(role === TRAIN && s.train ? { train: s.train } : {}), ...(role === "main" && isMainKind(s.duty) ? { duty: s.duty } : {}), ...(role === "main" && s.saved.successor?.main ? { handedOver: { at: s.saved.successor.at, to: s.saved.successor.main, tab: s.saved.successor.tab, pane: s.saved.successor.pane } } : {}), ...(role === "main" && s.saved.wrapped ? { wrapped: s.saved.wrapped } : {}), at } satisfies RoleRecord), { mode: 0o600 });
					renameSync(temp, file);
				} catch (error) {
					return void tell(`Straw Boss: could not record this session's role, so a Herdr restore will not bring it back: ${(error as Error).message}`, "warning");
				}
			}
			// What follows tidies other files, and one that vanished meanwhile (another session tidying too) is no failure. It runs also for a session with no file of
			// its own (a main that has none): the demoted main's record must not outlive the tab's new main.
			let names: string[] = [];
			try {
				names = readdirSync(dir).filter((name) => name.endsWith(".json") && (!s.file || join(dir, name) !== path(s.file)));
			} catch { /* nothing to tidy */ }
			for (const name of names) {
				try {
					const other = join(dir, name), record = load(other, true);
					// Keep rotation lineage, including the predecessor waiting for this rotation's receipt.
					if (s.saved.rotation?.transferId && s.saved.rotation.file === record?.file) continue;
					const rival = role === "main" && record?.role === "main" && record.tab === s.at.tabId && record.workspace === s.at.workspaceId && !lineageOnly(record) && !record.ended?.waits; // he quit it while its todos only waited: the server has yet to put it away (server/handclose.ts)
					if (rival) rmSync(other, { force: true });
				} catch { /* gone already, or unreadable: left for the next write */ }
			}
		},
		forget,
		/**
		 * The session ended without a close on purpose (session.ts, `session_shutdown`): its record, if it has one, keeps how (`Ended`). A tower's revive reads it (dead.ts): a quit is no death. Written in place, nothing else changed,
		 * so a Herdr restore that follows still finds the record as `held` reads it.
		 */
		markEnded(reason: Ended["reason"], waits: boolean | readonly string[] = false) {
			if (!s.file) return;
			try {
				if (!putAway(load(path(s.file), true))) patchRecord(guiDir, s.file, { ended: { at: cfg.now(), reason, ...(waits && { waits: true as const }), ...(Array.isArray(waits) && waits.length && { openLinks: waits }) } });
			} catch { /* a mark that is not written leaves the session looking dead: the tower run that hears of it decides */ }
		},
	};
}
export type Roles = ReturnType<typeof createRoles>;

export function parkRole(dir: string, file: string, pane: string, at: number, park: Parked) {
	sideLock(rolesDir(dir), keyOf(file), () => {
		const r = loadRecord(recordPath(dir, file));
		if (r?.file !== file || r.pane !== pane || r.role !== 'main' || r.handedOver || r.wrapped || r.park || r.duty && r.duty !== 'coordinator' || !validPark(park, at)) throw new Error('No current coordinator role to park');
		patchRecord(dir, file, { ended: { reason: 'parked', at }, park });
	}, 500);
}
/** A quit whose todos the server found not to wait after all: it stays a plain quit. */
export function dropQuitWaits(dir: string, file: string, at: number) {
	sideLock(rolesDir(dir), keyOf(file), () => {
		const r = loadRecord(recordPath(dir, file));
		if (r?.file === file && r.ended?.at === at && r.ended.waits) patchRecord(dir, file, { ended: { at, reason: r.ended.reason } });
	}, 500);
}
export function retainCarRole(dir: string, file: string, cars: string[], at: number) {
	const r = loadRecord(recordPath(dir, file));
	if (r?.file !== file || r.role !== 'main' || r.handedOver || r.park || !cars.length) return false;
	patchRecord(dir, file, { ended: { reason: 'handed-over-car', at, cars } });
	return true;
}

/** Only a return turns a completed conversation into a wake request. Recheck the role under the parking writer's lock. */
export function settleCarRole(dir: string, file: string, session: string, id: string, now: number, reason?: string) {
	return sideLock(rolesDir(dir), keyOf(file), () => {
		const path = recordPath(dir, file), r = loadRecord(path);
		if (r?.file !== file || r.role !== 'main' || r.handedOver || r.ended?.reason !== 'handed-over-car' || !r.ended.cars?.includes(id)) return false;
		const cars = r.ended.cars.filter(c => c !== id);
		if (reason) {
			const park: Parked = { session, name: session, why: 'Car handed over', links: [], tickets: [], until: now + 86400000, wake: reason, wakeAt: now };
			patchRecord(dir, file, { wrapped: undefined, ended: { reason: 'parked', at: now }, park });
		} else if (cars.length) patchRecord(dir, file, { ended: { ...r.ended, cars } });
		else rmSync(path, { force: true });
		return true;
	}, 500);
}
export const parkedRoles = (dir: string, now?: number) => readRecords(dir).flatMap(({ record }) => putAway(record, now) ?? []);
export type Sleeping = ReturnType<typeof parkedRoles>[number];
/** The one rule for writers under his pause (docs/specs/2027-01-01-one-pause.md, section 3): nobody else wakes, removes or replaces it. A wake that is not his press is noted in `met`, and the record comes back without one. */
function under(p: Parked, next: Parked | undefined): Parked | undefined {
	if (!p.byBoss || next?.pressed) return next;
	if (!next) return mayWake(p, 0) === 'held' ? p : next;
	if (standing(p) && next.wake && (next.wake !== p.wake || p.failed && !next.failed)) return next.wake === p.wake ? p : meet(p, wakeWords(next), Date.now());
	return next;
}
/** Always reread after an await. A cancellation or a newer park of the same conversation wins. Under his pause `under` decides: whoever asked for a wake looks at the returned `wake`. */
export function changePark(dir: string, file: string, at: number, change: (p: Parked) => Parked | undefined) {
	// The sender is another process. A sweep saving check output must not overwrite its wake.
	return sideLock(rolesDir(dir), keyOf(file), () => {
		const r = loadRecord(recordPath(dir, file));
		if (r?.file !== file || !r.park || r.ended?.at !== at) return;
		const park = under(r.park, change(r.park));
		if (park !== r.park) patchRecord(dir, file, { park, ended: park ? r.ended : undefined });
		return park;
	}, 500);
}
/** His press over a main that is put away, or another time for one he has paused. Each press writes a new `ended.at`, so whoever read the record before finds another one, and it drops what an earlier opening left. Undefined: the record is not the one he saw. */
export function holdRole(dir: string, file: string, seen: number, now: number, his: Pick<BossPause, 'until' | 'why'> & Pick<Parked, 'unkept'>): Parked | undefined {
	return sideLock(rolesDir(dir), keyOf(file), () => {
		const r = putAway(loadRecord(recordPath(dir, file)));
		if (r?.file !== file || r.ended.at !== seen) return;
		const { pressed, hand, wake, wakeAt, unmet, advice, ends, joined, joinedAt, red, critical, failures, failed, told, unservedAt, away, ...rest } = r.park, at = Math.max(now, seen + 1);
		const unkept = rest.unkept ?? his.unkept, due = [...(wake && !pressed ? wakeWords({ wake, ends }) : []), ...(unkept ? ['message'] : [])];
		const park: Parked = { ...meet(rest, due, now), until: his.until ?? at + 30 * DAY, ...(unkept && { unkept }),
			byBoss: { at, since: rest.byBoss?.since ?? seen, due: rest.byBoss?.due ?? rest.until, ...(his.until !== undefined && { until: his.until }), ...(his.why && { why: his.why }) } };
		if (!validPark(park, at)) throw new Error('This pause cannot be written');
		patchRecord(dir, file, { ended: { reason: 'parked', at }, park });
		return park;
	}, 500);
}
/** The pi that was closing stays open after all. A pause he pressed meanwhile is not taken back: the server's look finds the pi joined, and counts that as his 繼續. */
export function unpark(dir: string, file: string, at: number) {
	changePark(dir, file, at, () => undefined);
	const r = putAway(loadRecord(recordPath(dir, file)));
	if (r?.park.byBoss?.since === at) changePark(dir, file, r.ended.at, p => ({ ...p, joined: true, joinedAt: Date.now() }));
}
/** A finished tab opened again: its role comes back as a parked one that is due, so the ordinary wake reopens it. False when the session has a role again already. */
export function reopenRole(dir: string, role: RoleRecord & { file: string }, at: number, park: Parked) {
	mkdirSync(rolesDir(dir), { recursive: true, mode: 0o700 });
	return sideLock(rolesDir(dir), keyOf(role.file), () => {
		const path = recordPath(dir, role.file), temp = `${path}.${process.pid}.tmp`;
		const held = loadRecord(path);
		if (held && held.ended?.reason !== 'handed-over-car') return false; // one kept for its riding car alone is closed
		writeFileSync(temp, JSON.stringify({ ...role, at, ended: { reason: 'parked', at }, park } satisfies RoleRecord), { mode: 0o600 });
		renameSync(temp, path);
		return true;
	}, 500);
}
export function wakeParked(dir: string, target: string, reason: string, workspace?: string) {
	const matches = parkedRoles(dir).filter(r => (!workspace || r.workspace === workspace) && r.park.session === target);
	if (matches.length !== 1) return;
	const r = matches[0]!;
	return changePark(dir, r.file, r.ended.at, p => p.wake && !p.failed ? p : { ...p, wake: reason, wakeAt: Date.now(), pressed: undefined, unmet: undefined, ends: undefined, advice: undefined, failed: undefined, told: undefined, failures: 0 });
}
