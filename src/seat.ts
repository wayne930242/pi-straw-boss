import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Pane, Session } from "./herdr.ts";
import type { CoordinatorDuty } from "./duty.ts";
import { holderOf, type LockDeps, takeLock } from "./server/trainlock.ts";
import type { Kit } from "./state.ts";
import type { CheckoutProject } from "./train/appsconfig.ts";
import { isName } from "./train/spec.ts";

// A duty only one main of a project may hold: the releaser's (release.ts) and the lead's (lead.ts). Cross-process and independent of pane names or
// token TTL: the gate's atomic link and dead-process recovery, in a directory of its own (never a train gate or a heavy slot).
export type SeatFolder = "releasers" | "leads" | "command" | "boxes";
const directory = (dir: string, folder: SeatFolder, project: string) => join(dir, folder, project);
/** No `ps` for the start time: a lookup also asks for a live session of that id, and the server looks on its main thread. */
const CHEAP: LockDeps = { startOf: () => undefined };

/** The session id in a project's seat, whose process still runs. The lock alone is no recipient: see `seatMain`. */
export const seatOwner = (dir: string, folder: SeatFolder, project: string, deps?: LockDeps) => holderOf(directory(dir, folder, project), "main", deps)?.train;

/** What outlives the lock: when the seat was last given (`at`), and the successor (`heir`) a holder that handed over passed it to, until the next holder sits down. */
interface Given { at: number; parkRounds?: boolean; heir?: string; holder?: string; until?: number; turn?: string; rounds?: number[] }
const givenFile = (dir: string, folder: SeatFolder, project: string) => join(directory(dir, folder, project), "seat.json");
function given(dir: string, folder: SeatFolder, project: string): Given {
	try {
		const { at, heir, holder, until, turn, rounds, parkRounds } = JSON.parse(readFileSync(givenFile(dir, folder, project), "utf8")) as Record<keyof Given, unknown>;
		return { ...(parkRounds === true && { parkRounds }), at: typeof at === "number" ? at : 0, ...(typeof heir === "string" && heir ? { heir } : {}), ...(typeof holder === "string" && holder ? { holder } : {}), ...(typeof until === "number" ? { until } : {}), ...(typeof turn === "string" && { turn }), ...(Array.isArray(rounds) && rounds.every(Number.isFinite) && { rounds }) };
	} catch { return { at: 0 }; }
}
function give(dir: string, folder: SeatFolder, project: string, to: Given) {
	const file = givenFile(dir, folder, project), temp = `${file}.${process.pid}.tmp`;
	mkdirSync(directory(dir, folder, project), { recursive: true, mode: 0o700 });
	writeFileSync(temp, JSON.stringify(to), { mode: 0o600 });
	renameSync(temp, file);
}
/** The computer's one seat. Only its lock holder writes the grant, including the heir before releasing the lock. */
const computerRecord = (dir: string, folder: 'command' | 'boxes') => ({
	read: () => given(dir, folder, "local"),
	write: (record: Given) => give(dir, folder, "local", { rounds: given(dir, folder, "local").rounds, ...record }),
	owner: () => seatOwner(dir, folder, "local", CHEAP),
	lock: (id: string) => takeLock(directory(dir, folder, "local"), "main", { train: id, step: 0 }),
});
/** Keep the address through a reload; rotation instead passes it once the successor has an id. */
export function onSeatShutdown(pi: Kit['pi'], seat: ReturnType<typeof computerRecord>, rotating: () => boolean, held: () => boolean, pass: (id: string) => void, leave: () => void) {
	pi.on('session_shutdown', e => {
		if (rotating()) return;
		try { if (held() && e.reason === 'reload') pass(seat.read().holder!); } finally { leave(); }
	});
}
export const commandRecord = (dir: string) => computerRecord(dir, 'command');
export const boxRecord = (dir: string) => computerRecord(dir, 'boxes');
/** Undefined before the first appointment, null on vacancy. During a reload or pass, hold the address briefly for the same main. */
export function commandOwner(dir: string, now = Date.now(), forRounds = false): string | null | undefined {
	const seat = commandRecord(dir), record = seat.read();
	if (!record.at && !record.holder && !record.heir) return undefined;
	if (forRounds && !record.parkRounds) return null;
	return record.heir && now < (record.until ?? 0) ? record.heir : record.holder && seat.owner() === record.holder ? record.holder : null;
}
const seated = (dir: string, folder: SeatFolder, project: string) => seatOwner(dir, folder, project, CHEAP) ?? given(dir, folder, project).heir;

/** The seat's owner as a live main of the seat's duty: the lock's session, matched against the net at each call. */
export function seatMain(dir: string, folder: SeatFolder, project: string, duty: CoordinatorDuty, sessions: readonly Session[], ps: readonly Pane[]): { session: Session; pane: Pane } | undefined {
	const owner = seated(dir, folder, project), session = sessions.find(x => x.id === owner), pane = ps.find(p => p.pane_id === session?.herdrLocation?.paneId);
	return session && pane?.tokens?.sb_role === "main" && pane.tokens.sb_duty === duty ? { session, pane } : undefined;
}
/** The session ids in every project's seat, for a reader that already holds the live net. */
export function seatSessions(dir: string, folder: SeatFolder): Set<string> {
	let projects: string[] = [];
	try { projects = readdirSync(join(dir, folder)).filter(isName); } catch { /* no seat yet */ }
	return new Set(projects.flatMap((project) => seated(dir, folder, project) ?? []));
}

/** `projectOf` names the project of a folder; `what` names the seat in the refusal to a session that may hold none; `taken` words the refusal of a seat that is held or unavailable. */
export function projectSeat({ pi, cfg, guiDir, me, s }: Kit, folder: SeatFolder, projectOf: (dir: string) => CheckoutProject, what: string, taken: (project: string, owner: string | undefined) => string) {
	let held: { project: string; leave(): void } | undefined;
	const leave = () => { held?.leave(); held = undefined; };
	pi.on("session_shutdown", leave);
	const project = () => {
		const read = projectOf(cfg.cwd());
		if (!read.ok) throw new Error(read.refusal);
		return read.project;
	};
	return {
		leave,
		/** The project of this checkout; throws while it is unknown. */
		project,
		/** Who sits there now, by the lock alone; undefined too while the project is unknown. */
		owner: () => { try { return seatOwner(guiDir, folder, project()); } catch { return undefined; } },
		/** Whether a main that handed over left the seat to this session. */
		passed: () => { try { return given(guiDir, folder, project()).heir === me(); } catch { return false; } },
		/** Whether the seat was given to another main after `at`; false while the project is unknown. */
		since: (at: number) => { try { return given(guiDir, folder, project()).at > at; } catch { return false; } },
		/** Sits down and returns the project. A pass to this session stands until `settle`. */
		take(): string {
			const at = project();
			if (!me() || s.stopped || s.openedBy?.startsWith("link:")) throw new Error(`Only a local main can take ${what}`);
			if (held?.project === at) return at;
			const lock = takeLock(directory(guiDir, folder, at), "main", { train: me(), step: 0 });
			if (!lock.ok) throw new Error(taken(at, lock.holder?.train));
			leave();
			held = { project: at, leave: lock.release };
			return at;
		},
		/** The holder's own record of the seat, given at `at`, is written: older claims end, and a pass is spent. */
		settle: (at: number) => { if (held) give(guiDir, folder, held.project, { at }); },
		/** Gives back a pass this session has not taken. */
		renounce() { if (this.passed()) give(guiDir, folder, project(), { at: cfg.now() }); },
		/** Leaves the seat to `to`, which then takes it itself; the pass is written first, so the project is never without a holder or an heir. Throws, still holding, when it cannot be written. */
		pass(to: string) {
			if (!held) return;
			give(guiDir, folder, held.project, { at: cfg.now(), heir: to });
			leave();
		},
	};
}
