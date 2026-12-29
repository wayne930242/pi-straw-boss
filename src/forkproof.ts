import { randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import type { Fork, ForkClaim } from "./fork.ts";
import { type Pane, type Session, START_MS } from "./herdr.ts";
import { ownFile } from "./netdata.ts";
import { MAIN_WAIT_MS } from "./openlimits.ts";
import { alive, runs } from "./remote.ts";
import { coreHolder } from "./sbcore/facts.ts";
import { birthOf } from "./procs/birth.ts";
import { startedLater, startOf } from "./startof.ts";
import { moveId } from "./todo/fields.ts";
import type { LedgerChange } from "./todoledger.ts";
import { topicsDir } from "./topic.ts";
import { TRUST_MAX_MS } from "./trust/wait.ts";

type Row = Record<string, unknown>;
const row = (v: unknown): v is Row => typeof v === "object" && v !== null && !Array.isArray(v);

/** A successor owns the request, not the ledger that issued it. Never infer a move from its path or destination alone. */
export function originalMove(f: Fork, path = f.movePath): Row[] {
	const why = `Fork ${f.id.slice(0, 8)}: cannot verify the original move`;
	if (!path || !isAbsolute(path) || !moveId(f.moveId) || basename(f.movePath ?? "") !== `${f.moveId}.json`) throw new Error(`${why}: check its move id and file`);
	let file: unknown;
	try { file = JSON.parse(readFileSync(path, "utf8")); } catch { throw new Error(`${why}: ${path} is unreadable; only the source ledger can rebuild it with the original ids`); }
	if (row(file) && file.kind === "todo/move-v1" && file.moveId === f.moveId && file.from === (f.origin ?? f.source.id) && file.to === f.id && Array.isArray(file.tasks)) {
		const tasks: unknown[] = file.tasks;
		if (f.ids.length && new Set(f.ids).size === f.ids.length && tasks.length === f.ids.length && f.tasks.length === f.ids.length && tasks.every(row) && f.ids.every(id => {
			const expected = f.tasks.find(t => t.id === id), got = tasks.find(t => t.id === id);
			return expected && got && (!expected.uid || expected.uid === got.uid);
		})) return tasks;
	}
	throw new Error(`${why}: the move id, source, destination or todo batch differs; do not resend or import it`);
}

/** Check the proposed additions as well as the file. Another move into this main need not be this fork's. */
export function importProblem(f: Fork, change: LedgerChange, ready: boolean): string | undefined {
	const path = typeof change.params.path === "string" ? resolve(change.cwd, change.params.path) : undefined;
	const had = new Set(change.before.filter(row).map(t => t.id)), added = change.after.filter(row).filter(t => !had.has(t.id));
	const from = f.origin ?? f.source.id;
	if ((!path || path !== f.movePath) && !added.some(t => row(t.origin) && t.origin.session === from && f.ids.includes(t.origin.id as number))) return;
	if (f.imported) return `Fork ${f.id.slice(0, 8)} was already imported`;
	if (!ready) return `sb: these todos are fork ${f.id.slice(0, 8)}'s, and the tower has not recorded this main's topic yet: wait for its handoff, which comes once it has; nothing was imported`;
	if (!path) return "Cannot verify the original move without its path";
	try { originalMove(f, path); } catch (error) { return (error as Error).message; }
	if (added.length !== f.ids.length || !f.tasks.every(t => added.some(x => row(x.origin) && x.origin.session === from && x.origin.id === t.id && (!t.uid || x.uid === t.uid)))) return "The proposed import differs from the original move";
}

/** Only the original list can vouch for a lost move file. The successor relies on the record and the issued file instead. */
export function checkTombs(f: Fork, tasks: Row[]): void {
	if (f.origin) return;
	const batch = tasks.filter(t => row(t.moved) && t.moved.to === f.id);
	if (batch.length !== f.ids.length || !f.tasks.every(t => batch.some(b => b.status === "deleted" && b.id === t.id && (!t.uid || t.uid === b.uid) && row(b.moved) && b.moved.from === f.source.id && b.moved.moveId === f.moveId))) {
		throw new Error(`Fork ${f.id.slice(0, 8)}: this list does not prove the original move; nothing sent`);
	}
}

/** Never steal a live opener's claim on age. Probe before taking the file lock; compare its token under the lock. */
export async function forkClaim(): Promise<ForkClaim> {
	const pid = process.pid, started = process.platform === "win32" ? startOf(pid) : await startedLater(pid);
	const birth = birthOf(pid);
	return { pid, started, ...(birth ? { birth } : {}), at: Date.now(), token: randomUUID() };
}
export function claimHeld(c: Fork["opening"]) {
	if (c === undefined) return false;
	if (typeof c === "number") return !Number.isSafeInteger(c) || c <= 0 || alive(c);
	if (!c || !Number.isSafeInteger(c.pid) || c.pid <= 0 || !Number.isFinite(c.at) || !c.token) return true;
	return runs(c, c.at);
}
export const sameClaim = (a: Fork["opening"], b: Fork["opening"]) => a === b || (!!a && !!b && typeof a === "object" && typeof b === "object" && a.token === b.token);

// Before launchPane, a failed start left its model pick here. Give a concurrent legacy launch its full startup and trust window.
function recentTopic(state: string, id: string) {
	try {
		const topic = statSync(join(topicsDir(state), `${id}.json`), { throwIfNoEntry: false });
		return topic && Date.now() - topic.mtimeMs <= START_MS + MAIN_WAIT_MS + TRUST_MAX_MS;
	} catch { return true; }
}
const holds = (p: Pane, pane?: string, terminal?: string) => p.pane_id === pane && (!terminal || !p.terminal_id || terminal === p.terminal_id);

/** A list failure or evidence on just one side is never evidence that a new tab is safe. */
export function forkPresence(state: string, f: Fork, sessions: Session[], panes: Pane[]): { live?: Session; conflict?: string; terminal?: string } {
	const matches = sessions.filter(s => s.id === f.id), live = matches[0];
	const pane = panes.find(p => p.pane_id === live?.herdrLocation?.paneId);
	const other = panes.find(p => p !== pane && (holds(p, f.opened?.pane, f.opened?.terminal) || holds(p, f.launchPane, f.launchTerminal) || ownFile(p.agent_session?.value, f.id) || p.agent_session?.value === f.id));
	const held = other?.pane_id ?? coreHolder(panes, undefined, f.id, f.opened?.pane ?? f.launchPane, pane?.pane_id);
	if (held) return { conflict: `pane ${held} may still hold this session` };
	if (matches.length > 1 || (live && (!pane || sessions.some(s => s !== live && s.herdrLocation?.paneId === pane.pane_id)))) return { conflict: "the session and pane lists disagree" };
	if (!live && !f.opened && !f.launchPane && recentTopic(state, f.id)) return { conflict: "a recent topic exists without a confirmed tab" };
	if ((f.step === "opened") !== !!f.opened) return { conflict: "the open record is incomplete" };
	return { live, terminal: pane?.terminal_id };
}

/** Read again after an asynchronous lookup; never apply a decision to a different move, owner, or open. */
export const sameFork = (a: Fork, b: Fork) => a.source.id === b.source.id && a.origin === b.origin && (a.step === b.step || (a.step === "moved" && b.step === "asked")) && a.moveId === b.moveId && a.movePath === b.movePath && a.ids.join() === b.ids.join() && a.opened?.at === b.opened?.at && a.launchPane === b.launchPane && a.launchTerminal === b.launchTerminal;
