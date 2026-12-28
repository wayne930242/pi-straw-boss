import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { classifyCwd, inodeOnDisk, readCwds, type Cwd } from "../procs/cwd.ts";
import { reap as realReap, type KillReport } from "../procs/kill.ts";
import { killSet, type Owned, type Place, type Protect } from "../procs/killset.ts";
import { type Marks, readMarks } from "../procs/marker.ts";
import { type Began, sameBegan } from "../procs/proc.ts";
import { baseName, descendants, identOf, isOrphan, readTable, refOf, sameProc, type Proc, type Ref } from "../procs/table.ts";
import { type Checkout, checkoutOf, physical, under } from "../procs/worktree.ts";
import { beganOf, birthsFor, sameNow, startOf, type StartReads } from "../startof.ts";
import type { CoreFacts } from "../sbcore/facts.ts";
import { processReader, type ProcessSource } from "../terminal/herdr-processes.ts";
import { writeJson } from "./record.ts";

// The owner registry and the reaper of the server (docs/specs/2026-11-04-procs.md B, C; plan sb-procs-plan.md): a worker's pi says hello with its pid and start time, the worktree it works in, and its pane; every
// tick the server writes down the descendants of each live owner by (pid, start time); when an owner ends (bye, its pid gone or reused, or Herdr says its pane and terminal closed) what it left is killed by
// the kill sequence of src/procs/kill.ts: the snapshot, the processes that carry its marker, and the orphans that work in its worktree, minus the protected set. Records survive a server restart in
// `<slot dir>/procs/owners.json` (mode 600), so a worker that ended while the server was down is still reaped.
// Nothing here logs or returns a command line or an environment. Every signal goes through the kill sequence, and so through the test kill guard.

export const OWNERS_FILE = "owners.json";
export const TICK_MS = 10_000, SLOW_TICK_MS = 30_000, SLOW_AFTER_MS = 1000;
/** Fast ticks in a row that bring a slow tick back to 10 s; and the least time between two writes of owners.json for a change no restart needs at once (a snapshot, a beat's hello). */
export const FAST_AGAIN = 10, SAVE_EVERY_MS = 60_000;
const ID = /^[A-Za-z0-9._-]{1,64}$/;
/** How many times a reap whose cwd rule was left out (Herdr's panes unknown) is tried again at a tick. */
export const DEFER_MAX = 3;
/** Programs that are never a worker's pi. */
const SHELLS = new Set(["sh", "bash", "zsh", "fish", "dash", "ksh", "csh", "tcsh"]);
/** The most descendants one owner's snapshot keeps. */
const SNAPSHOT_MAX = 2000;
/** A process read this soon after its start may have been read between its fork and its exec (the parent's environment): its "no marker" is not kept. */
const MARKER_SETTLE_MS = 2000;
/** `ps` prints `lstart` in UTC (the table's reader sets TZ=UTC); NaN for text that is no such time. */
const startMs = (started: string) => Date.parse(`${started} UTC`);

/** What a worker's pi says about itself. */
export interface Hello { pid: number; started?: string; /** Linux (procs/birth.ts); a worker of 0.188.1 and older says none. */ birth?: string; id?: string; subagentId?: string; /** "train": the pi of a train, an owner like a worker's (docs/specs/2026-11-07-train-workers.md §3.3). */ role?: "train"; sessionFile?: string; pane?: string; terminal?: string; cwd?: string }
export interface OwnerRecord {
	id: string; pid: number; started: string; birth?: string; roots: string[]; snapshot: Ref[]; subagentId?: string; role?: "train"; pane?: string; terminal?: string; cwd?: string; helloAt: number; seenAt: number;
	/** Set when the owner ends. `left`: the reap ran and something stayed alive, so the record stays for `reap`; without it the reap has not finished (a restart resumes it). */
	ended?: { at: number; reason: string; left?: boolean; /** The cwd rule was left out of the reap because the live panes were not known: tries so far; the next ticks try again until `DEFER_MAX`. */ retry?: number };
}
export interface PaneEvent { event: string; data: Record<string, unknown> }
export interface ProcsDeps {
	/** The folder of the slot (`slot.dir`); the registry keeps its files in `procs/` below it. */
	dir: string;
	now(): number;
	log(event: string, facts: Record<string, number | string | boolean>): void;
	/** The process table now (the account's own processes); undefined where there is none. A failed read throws. */
	read?: () => Promise<Proc[] | undefined>;
	cwds?: (pids: readonly number[]) => Promise<Map<number, Cwd>>;
	markers?: (pids: readonly number[]) => Promise<Map<number, string>>;
	/** The owner and heavy-slot markers of each pid (one read gives both); `markers` alone stands for it with owners only. */
	marks?: (pids: readonly number[]) => Promise<Map<number, Marks>>;
	inode?: (path: string) => string | null;
	checkout?: (cwd: string) => Checkout;
	/** The start time of a pid now (the identity of an owner). */
	startOf?: (pid: number) => string | undefined;
	/** Its birth (procs/birth.ts); not read by default when `startOf` is replaced. */
	birthOf?: (pid: number) => string | undefined;
	/** What is never signalled besides the other live owners: the Herdr server, live panes' shells and foregrounds, sb servers, the intercom broker. Read at each reap. */
	protect?: (table: readonly Proc[]) => Promise<Protect[]>;
	/** The panes Herdr lists now with their terminal and working folder: how a pane event without a terminal is told from a reused id, and which linked worktrees a live session (not an owner) works in. Throwing means unknown. */
	panes?: () => Promise<{ pane_id: string; terminal_id?: string; cwd?: string; workspace_id?: string }[]>;
	/** The workspaces of Herdr that are linked worktrees, with their checkout folder (a pane that closes in one with no owner gets the cwd rule). Throwing means unknown. */
	workspaces?: () => Promise<{ workspace_id: string; checkout_path: string }[]>;
	/** The physical path of a folder (symlinks resolved), and whether it is there. */
	real?: (path: string) => string;
	exists?: (path: string) => boolean;
	/** The kill sequence; `groups: false` for a bounded reap (no group signal, each pid verified before its own signal). */
	reap?: (refs: readonly Ref[], options?: { groups?: boolean }) => Promise<KillReport>;
	/** Pids that must outlive any reap: this server. */
	self?: number[];
	/** Gets the table of each tick (the stall watch, stallwatch.ts; the slot use, slotuse.ts, with `heavyIds`: the SB_HEAVY_ID of the processes it asks, through the marker cache): it runs behind the tick, which never waits for it. */
	watch?: (table: readonly Proc[], heavyIds: (procs: readonly Proc[]) => Promise<Map<number, string>>) => Promise<void>;
	ownUid?: number;
	platform?: NodeJS.Platform;
}
export interface ReapResult { owner: string; reason: string; targets: number; termed: number; killed: number; skipped: number; left: { pid: number; program: string }[]; spared: number; /** The cwd rule was left out: the live panes of Herdr were not known, so the reap did not risk a session's orphans. */ deferred?: boolean }
export interface OwnerRow { id: string; pid: number; started: string; live: boolean; roots: string[]; snapshot: number; pane?: string; subagentId?: string; role?: "train"; endedReason?: string }
export interface Procs {
	/** Loads the records, reaps the owners that ended while the server was down, and takes the first tick (its cost is logged once). */
	start(): Promise<void>;
	hello(hello: Hello): Promise<{ id: string }>;
	beat(id: string): boolean;
	/** The owner says it is leaving: it ends now and its reap runs behind this call (`settled()` waits for it). */
	bye(id: string): boolean;
	tick(): Promise<void>;
	/** A Herdr pane event (`pane.exited`, `pane.closed`); anything else is ignored. */
	paneEvent(event: PaneEvent): Promise<void>;
	list(): OwnerRow[];
	reapOwner(id: string): Promise<ReapResult>;
	/**
	 * Reaps what is left in a checkout; refuses while a live owner works there. `bounded` is a pane close's (docs/how-it-works.md#a-checked-pane-close): the path must be the root of a linked worktree, the caller
	 * is verified by its start time and spared with what it runs under, no owner record's snapshot is taken, and a target's child is one only when it works in the root itself.
	 */
	reapCheckout(path: string, bounded?: { caller: Ref }): Promise<ReapResult>;
	/** How long the next tick should wait: 10 s, or 30 s after a tick that cost more than a second, until 10 fast ticks in a row. */
	tickMs(): number;
	/** Writes owners.json now when a change is waiting for its minute (the server's exit). */
	flush(): void;
	/** Resolves once every reap started so far has finished. */
	settled(): Promise<void>;
}

export class ProcsRefusal extends Error {}

export function createProcs(d: ProcsDeps): Procs {
	const folder = join(d.dir, "procs"), file = join(folder, OWNERS_FILE);
	const read = d.read ?? (() => readTable()), cwdsOf = d.cwds ?? ((pids) => readCwds(pids)), markers = d.markers;
	const marksOf = d.marks ?? (markers ? async (pids: readonly number[]) => new Map([...(await markers(pids))].map(([pid, owner]): [number, Marks] => [pid, { owner }])) : (pids: readonly number[]) => readMarks(pids));
	const inode = d.inode ?? inodeOnDisk, checkout = d.checkout ?? checkoutOf, probe: StartReads = { startOf: d.startOf ?? startOf, birthOf: birthsFor(d) }, reap = d.reap ?? ((refs, options) => realReap(refs, options));
	const platform = d.platform ?? process.platform, self = d.self ?? [process.pid], real = d.real ?? physical, exists = d.exists ?? existsSync;
	const owners = new Map<string, OwnerRecord>();
	const pending = new Set<Promise<unknown>>();
	/** The linked worktrees of Herdr's workspaces as the last look saw them: a workspace that closes with its last pane is gone from the next list. */
	const linked = new Map<string, string>();
	/** The roots a pane-close reap is running for, so the pane.exited and pane.closed of one pane do not run it twice. */
	const busy = new Set<string>();
	/** The ended owners whose reap is running now. */
	const running = new Set<OwnerRecord>();
	let tickEvery = TICK_MS, ticking: Promise<void> | undefined, fast = 0;
	/** The table of the last read (a tick's, or a hello's own): a hello of a process in it takes its start time from it (S2). */
	let lastTable: Proc[] | undefined;
	/** The adopted orphans each owner's snapshot held at the last tick (S2: a new one is written at once). */
	const orphans = new WeakMap<OwnerRecord, Set<string>>();
	const readNow = async () => {
		const table = await read();
		if (table) lastTable = table;
		return table;
	};
	/**
	 * The markers each process carried when it was read, by (pid, start time, program): a process's starting environment does not change, so a reap reads only the processes it has not
	 * seen (S1 of docs/specs/2026-12-03-priority-load.md). A new program name under the same pid and start time is an exec and is read again; a pid that left `table` is dropped.
	 */
	const markerSeen = new Map<number, { ident: string; comm: string; marks: Marks | undefined }>();
	async function markersCached(procs: readonly Proc[], table: readonly Proc[] = procs): Promise<Map<number, Marks>> {
		const out = new Map<number, Marks>(), ask: Proc[] = [], here = new Set(table.map((p) => p.pid));
		for (const p of procs) {
			const seen = markerSeen.get(p.pid);
			if (seen && seen.ident === identOf(p) && seen.comm === p.comm) (seen.marks && out.set(p.pid, seen.marks));
			else ask.push(p);
		}
		for (const pid of markerSeen.keys()) if (!here.has(pid)) markerSeen.delete(pid);
		if (!ask.length) return out;
		const got = await marksOf(ask.map((p) => p.pid)), at = d.now();
		for (const p of ask) {
			const marks = got.get(p.pid);
			if (marks) out.set(p.pid, marks);
			// A marker is kept at once; "none" only for a process that was read well after it started (and whose start time reads as one).
			if (marks || at - startMs(p.started) >= MARKER_SETTLE_MS) markerSeen.set(p.pid, { ident: identOf(p), comm: p.comm, marks });
		}
		return out;
	}

	let savedAt = -Infinity, dirty = false;
	// A write that fails (no space, the folder gone) is one log line: the registry goes on in memory, and nothing of the server depends on this file.
	const save = () => {
		dirty = false;
		savedAt = d.now();
		try {
			mkdirSync(folder, { recursive: true, mode: 0o700 });
			writeJson(file, { v: 1, owners: [...owners.values()] });
		} catch (error) {
			d.log("procs-error", { text: `owners.json was not written (${(error as NodeJS.ErrnoException).code ?? (error as Error).name})` });
		}
	};
	/** A change a restart can do without for a minute (a snapshot, a repeated hello): written at most once a minute, and at the exit. An owner that starts or ends is written at once. */
	const saveLater = () => {
		dirty = true;
		if (d.now() - savedAt >= SAVE_EVERY_MS) save();
	};
	const load = () => {
		try {
			const parsed = JSON.parse(readFileSync(file, "utf8")) as { owners?: unknown };
			for (const r of Array.isArray(parsed.owners) ? parsed.owners : []) {
				const o = r as Partial<OwnerRecord>;
				if (typeof o?.id === "string" && ID.test(o.id) && Number.isSafeInteger(o.pid) && typeof o.started === "string" && Array.isArray(o.roots) && Array.isArray(o.snapshot)) {
					owners.set(o.id, { ...(o as OwnerRecord), snapshot: o.snapshot.filter((s: Ref) => Number.isSafeInteger(s?.pid) && typeof s?.started === "string") });
				}
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return; // none yet: the next hello makes the file
			// A file that is there but does not parse is kept aside (the next save would overwrite every ended record in it) and said once.
			d.log("procs-error", { text: `owners.json is not readable (${(error as Error).name}); starting empty` });
			try { renameSync(file, `${file}.bad`); } catch { /* the save below replaces it */ }
		}
	};
	const owned = (r: OwnerRecord): Owned => ({ id: r.id, pid: r.pid, started: r.started, ...(r.birth ? { birth: r.birth } : {}), roots: r.roots, snapshot: r.snapshot });
	const rowOf = (table: readonly Proc[], r: Ref) => table.find((p) => !p.zombie && sameProc(refOf(p), r));
	const alive = (table: readonly Proc[], r: Ref) => rowOf(table, r) !== undefined;
	const rootsOf = (cwd: string | undefined): string[] => {
		// Only a linked worktree has roots: a worker in the parent checkout gets no cwd rule (a main's long-lived processes live there). The root is physical, as lsof reports a working folder.
		const c = cwd ? checkout(cwd) : undefined;
		return c?.kind === "linked" ? [c.root] : [];
	};
	const overlap = (a: string, b: string) => under(a, b) || under(b, a);

	/**
	 * The linked worktrees where a live pane of Herdr works that is not `subject`'s, and whether that is known. A pane without a folder is placed by its workspace's checkout; one that cannot be placed
	 * (no workspace, or the workspaces cannot be read) makes the answer unknown.
	 */
	async function heldRoots(subject: OwnerRecord): Promise<{ roots: string[]; unknown: boolean }> {
		if (!d.panes) return { roots: [], unknown: false };
		let panes: Awaited<ReturnType<NonNullable<ProcsDeps["panes"]>>> | undefined;
		try {
			panes = await d.panes();
		} catch { /* unknown */ }
		if (!Array.isArray(panes)) return { roots: [], unknown: true };
		const roots: string[] = [];
		let unknown = false, looked: boolean | undefined;
		for (const p of panes) {
			if (p.pane_id === subject.pane) continue;
			if (p.cwd) {
				roots.push(...rootsOf(p.cwd));
				continue;
			}
			if (!p.workspace_id) {
				unknown = true;
				continue;
			}
			looked ??= await lookAtWorkspaces();
			const place = linked.get(p.workspace_id);
			if (place) roots.push(...rootsOf(place));
			else if (!looked) unknown = true;
		}
		return { roots, unknown };
	}
	/**
	 * A hello is a pi's word about itself, and its snapshot later becomes a kill list: so a pid that is the Herdr server, a pane's shell, this server, an sb server or the intercom broker, a shell, or a process that has
	 * Herdr or a pane's shell below it (a terminal app, tmux) is refused. A pane's foreground is not on this list: the worker's pi is that.
	 */
	async function refuseProtected(pid: number, table: readonly Proc[], pane?: string): Promise<void> {
		const proc = table.find((p) => p.pid === pid && !p.zombie);
		if (!proc) return;
		const no = (what: string) => new ProcsRefusal(`procs-hello: pid ${pid} is ${what}, not a pi`);
		if (SHELLS.has(baseName(proc.comm).replace(/^-/, ""))) throw no("a shell");
		if (self.includes(pid)) throw no("this server");
		const all = (await d.protect?.(table)) ?? [];
		const named = all.filter((p) => p.why !== "pane-foreground");
		const hit = named.find((p) => p.pid === pid && sameBegan(p, proc) !== false);
		if (hit) throw no(`protected (${hit.why})`);
		// The foreground of another pane than the one the hello names is that pane's pi.
		if (pane && all.some((p) => p.why === "pane-foreground" && p.pid === pid && p.pane !== undefined && p.pane !== pane)) throw no("the foreground of another pane");
		const below = new Set(descendants(table, [pid]).map((p) => p.pid));
		const shells = new Set(named.filter((p) => p.why === "pane").map((p) => p.pid));
		// A `herdr` CLI call below a worker's pi is no Herdr server: only a herdr with a pane's shell below it is (or any herdr when Herdr listed no pane).
		const server = (p: Protect) => p.why === "herdr" && (shells.size === 0 || descendants(table, [p.pid]).some((c) => shells.has(c.pid)));
		if (named.some((p) => (server(p) || p.why === "pane") && below.has(p.pid))) throw no("above Herdr or a pane's shell");
	}
	/** The kill set of one owner on a fresh table, and the kill sequence over it. */
	async function reapSet(subject: OwnerRecord, reason: string, explicit = false, bounded?: { spare: number[] }): Promise<ReapResult> {
		const table = await readNow();
		if (!table) throw new Error("the process table could not be read; nothing was signalled");
		// By record, not by id: a new hello under the id of the ended owner is a live owner this reap must spare.
		const live = [...owners.values()].filter((o) => !o.ended && o !== subject && alive(table, o)).map(owned);
		// The linked worktrees where a pane works that is no owner's (a main, Claude Code, Codex): the cwd rule keeps out of them. An explicit `reap --checkout` is the caller's word and skips this. When the panes are not
		// known (Herdr does not answer, a pane's place cannot be told) the cwd rule is left out of this reap: unknown is not "no session there".
		const { roots: held, unknown } = explicit || !subject.roots.length ? { roots: [], unknown: false } : await heldRoots(subject);
		if (unknown) d.log("procs-held-unknown", { owner: subject.id, reason });
		const owner = unknown ? { ...owned(subject), roots: [] } : owned(subject);
		const orphans = owner.roots.length ? table.filter((p) => !p.zombie && isOrphan(p, reapersOf(table))) : [];
		const found = await cwdsOf(orphans.map((p) => p.pid));
		const places = new Map<number, Place>();
		for (const [pid, cwd] of found) places.set(pid, { path: cwd.path, removed: classifyCwd(cwd, inode(cwd.path)) === "removed" });
		// A bounded reap walks to a child only where the child works in the root: so the folders of what the orphans in the root started are read too.
		const placed = bounded ? descendants(table, [...places].filter(([, at]) => !at.removed && owner.roots.some((root) => under(at.path, root))).map(([pid]) => pid)) : [];
		for (const [pid, cwd] of placed.length ? await cwdsOf(placed.filter((p) => !p.zombie).map((p) => p.pid)) : []) places.set(pid, { path: cwd.path, removed: classifyCwd(cwd, inode(cwd.path)) === "removed" });
		const markers = new Map([...(await markersCached(table.filter((p) => !p.zombie)))].flatMap(([pid, m]) => (m.owner ? [[pid, m.owner] as [number, string]] : [])));
		const protect = (await d.protect?.(table)) ?? [];
		const { targets, spared } = killSet({ owner, live, table, places, markers, protect, reapers: reapersOf(table), self: [...self, ...(bounded?.spare ?? [])], held, ...(d.ownUid !== undefined ? { ownUid: d.ownUid } : {}), ...(bounded ? { children: "placed" as const } : {}) });
		const report: KillReport = targets.length ? await reap(targets.map((t) => refOf(t.proc)), ...(bounded ? [{ groups: false }] : [])) : { termed: 0, killed: 0, skipped: 0, groups: 0, left: [] };
		const result: ReapResult = { owner: subject.id, reason, targets: targets.length, termed: report.termed, killed: report.killed, skipped: report.skipped, left: report.left, spared: spared.length, ...(unknown ? { deferred: true } : {}) };
		d.log("procs-reaped", { owner: subject.id, reason, targets: targets.length, termed: report.termed, killed: report.killed, left: report.left.length, protected: spared.length, ...(unknown ? { deferred: true } : {}) });
		return result;
	}
	/** The user's `systemd --user` adopts orphans on Linux (a subreaper): a process named systemd whose parent is init. */
	const reapersOf = (table: readonly Proc[]) => (platform === "linux" ? table.filter((p) => p.ppid === 1 && baseName(p.comm) === "systemd").map((p) => p.pid) : []);

	/** The owner ends: its record is closed and its reap runs; a record with something left alive stays marked `ended` for a later `reap`. */
	function end(record: OwnerRecord, reason: string): Promise<void> {
		if (record.ended) return Promise.resolve();
		record.ended = { at: d.now(), reason };
		save();
		d.log("procs-owner-ended", { owner: record.id, reason, pid: record.pid });
		return reapEnded(record, reason);
	}
	/** The reap of an ended owner. What it does to the registry is keyed by the record: the id may belong to a newer owner by the time a slow reap ends. */
	function reapEnded(record: OwnerRecord, reason: string): Promise<void> {
		running.add(record);
		const work = reapSet(record, reason).then(
			(result) => {
				const current = owners.get(record.id) === record;
				if (result.left.length) {
					d.log("procs-left", { owner: record.id, count: result.left.length, programs: result.left.map((l) => l.program).slice(0, 5).join(",") });
					record.snapshot = [];
					if (record.ended) record.ended.left = true;
				} else if (result.deferred) {
					// The snapshot and marker rules ran; the cwd rule waits for the panes to be known. The record stays for the next ticks, and then for `reap`.
					if (record.ended) {
						record.ended.retry = (record.ended.retry ?? 0) + 1;
						if (record.ended.retry >= DEFER_MAX) (record.ended.left = true, d.log("procs-error", { owner: record.id, text: "the live panes of Herdr stayed unknown; orphans in its worktree are left for procs reap" }));
					}
				} else if (current) owners.delete(record.id);
				if (current) save();
			},
			(error: Error) => {
				// The reap could not run (no table): the record stays, `ended`, and the next tick or a `reap` tries again.
				d.log("procs-error", { owner: record.id, text: error.message.slice(0, 200) });
				record.ended = { at: d.now(), reason: `${reason}; reap failed` };
				if (owners.get(record.id) === record) save();
			},
		).finally(() => void running.delete(record));
		pending.add(work);
		work.finally(() => pending.delete(work)).catch(() => undefined);
		return work;
	}
	/** A pane closed in a linked worktree with no owner: the orphans that work in the checkout (and what they started) are killed, unless a live owner or pane works there too. */
	async function reapWorkspace(ws: string | undefined, pane: string, reason: string): Promise<void> {
		// The workspace is looked at on every such event: Herdr may reuse an id, and a workspace that closed with its pane is gone from the list (its last known place is then the one).
		const before = ws ? linked.get(ws) : undefined;
		if (ws) await lookAtWorkspaces();
		const root = ws ? rootsOf((ws ? linked.get(ws) : undefined) ?? before)[0] : undefined;
		if (!root || busy.has(root)) return;
		busy.add(root);
		// The id is outside what an owner may be called, so the marker rule never matches a process that carries a name like it.
		const subject: OwnerRecord = { id: `(pane ${pane})`.slice(0, 64), pid: -1, started: "", roots: [root], snapshot: [], pane, helloAt: d.now(), seenAt: d.now() };
		const work = reapSet(subject, reason).then((result) => void (result.deferred && d.log("procs-error", { owner: subject.id, text: "the live panes of Herdr are unknown; orphans in the worktree are left for procs reap" })), (error: Error) => d.log("procs-error", { owner: subject.id, text: error.message.slice(0, 200) })).finally(() => void busy.delete(root));
		pending.add(work);
		work.finally(() => pending.delete(work)).catch(() => undefined);
		await work;
	}
	/** Whether Herdr's workspaces were read; the map keeps its last state when they were not. */
	const lookAtWorkspaces = async (): Promise<boolean> => {
		const found = await d.workspaces?.().catch(() => undefined);
		if (!found) return false;
		linked.clear();
		for (const w of found) linked.set(w.workspace_id, w.checkout_path);
		return true;
	};

	/** A tick, and its cost: one over a second moves the tick to 30 s, and 10 fast ones in a row bring it back to 10 s (S2). */
	async function takeTick(): Promise<void> {
		const began = d.now();
		try {
			await tickOnce();
		} finally {
			const cost = d.now() - began, was = tickEvery;
			if (cost > SLOW_AFTER_MS) (fast = 0, tickEvery = SLOW_TICK_MS);
			else if (++fast >= FAST_AGAIN) tickEvery = TICK_MS;
			if (tickEvery !== was) d.log("procs-tick-rate", { everyMs: tickEvery, ms: cost });
			if (dirty && d.now() - savedAt >= SAVE_EVERY_MS) save();
		}
	}
	async function tickOnce(): Promise<void> {
		const table = await readNow();
		if (!table) return;
		void d.watch?.(table, async (procs) => new Map([...(await markersCached(procs, table))].flatMap(([pid, m]) => (m.heavy ? [[pid, m.heavy] as [number, string]] : [])))).catch((error: Error) => d.log("procs-error", { text: `the tick's watch failed: ${String(error?.message).slice(0, 160)}` }));
		await lookAtWorkspaces();
		let changed = false, adopted = false;
		for (const r of [...owners.values()]) {
			if (r.ended) continue;
			const row = rowOf(table, r);
			if (!row) {
				void end(r, "pid gone");
				continue;
			}
			// A record of an older version has no birth: it takes it while its start time text still matches.
			if (!r.birth && row.birth) (r.birth = row.birth, changed = true);
			// What the owner has started: everything below it now, plus what an earlier tick saw that is still alive with the same identity (it may have been adopted by init since).
			const below = descendants(table, [r.pid]).filter((p) => !p.zombie).map(refOf);
			const kept = r.snapshot.flatMap((s) => rowOf(table, s) ?? []).map(refOf).filter((s) => !below.some((b) => sameProc(b, s)));
			// The adopted orphans (kept) go first: they are what the snapshot exists for, and the cap drops the tail.
			const next = [...kept, ...below].slice(0, SNAPSHOT_MAX);
			if (next.length !== r.snapshot.length || next.some((s, i) => !sameProc(s, r.snapshot[i] ?? { pid: -1, started: "" }))) changed = true;
			r.snapshot = next;
			// An orphan the owner's tree no longer shows is known only by the snapshot: one adopted since the last tick is written at once (a server that stops within the minute would lose it).
			const was = orphans.get(r), now = new Set(kept.map((k) => `${k.pid}/${k.birth ?? k.started}`));
			if ([...now].some((k) => !was?.has(k))) adopted = true;
			orphans.set(r, now);
			r.seenAt = d.now();
		}
		// An owner whose reap could not run (no table) is tried again, and so is one whose cwd rule was left out because Herdr's panes were not known.
		for (const r of owners.values()) {
			if (r.ended?.reason.endsWith("; reap failed")) {
				const reason = r.ended.reason.slice(0, -"; reap failed".length);
				r.ended = undefined;
				void end(r, reason);
			} else if (r.ended && r.ended.retry !== undefined && !r.ended.left && !running.has(r)) void reapEnded(r, r.ended.reason);
		}
		if (adopted) save();
		else if (changed) saveLater();
	}

	return {
		async start() {
			load();
			const table = await readNow();
			for (const r of [...owners.values()]) {
				// A reap that a restart cut off (the record is ended but not finished) is run again; one that left something stays for `reap`.
				if (r.ended) {
					if (!r.ended.left && r.ended.retry === undefined && !r.ended.reason.endsWith("; reap failed")) void reapEnded(r, r.ended.reason);
					continue;
				}
				if (table && !alive(table, r)) void end(r, "gone while the server was down");
			}
			d.log("procs-start", { owners: owners.size });
			const began = d.now();
			await takeTick();
			const cost = d.now() - began;
			d.log("procs-tick-cost", { ms: cost, owners: owners.size, procs: table?.length ?? 0, everyMs: tickEvery });
		},
		async hello(h) {
			if (!Number.isSafeInteger(h.pid) || h.pid <= 1) throw new ProcsRefusal("procs-hello needs the pid of the pi");
			const id = h.id ?? `p${h.pid}`;
			if (!ID.test(id)) throw new ProcsRefusal("procs-hello: the owner id is 1 to 64 letters, digits, and . _ -");
			// The pid must be a process of this account that has the birth or the start time the pi gave (or, without one, the one it has now). Where there is no table (Windows) the start time is asked of the pid.
			// A pid in the last table with the start the pi gave is taken from it (a pi says hello again when a beat fails, so a slow server would read more tables exactly when it is slow);
			// a newer one gets a fresh table. The hello of the live owner it already is was checked against the protected set at its first hello (and every reap still spares that set).
			const known = owners.get(id), row = lastTable?.find((p) => p.pid === h.pid && !p.zombie);
			// Only a hello that names its start time is taken from the last table: one without could be a pid reused since that table was read.
			const again = Boolean(known && !known.ended && known.pid === h.pid && row && sameProc(refOf(row), known) && sameBegan(h, row));
			const table = again || (row && sameBegan(h, row)) ? lastTable : await readNow();
			const now = table?.find((p) => p.pid === h.pid && !p.zombie), is: Began = table ? (now ?? {}) : beganOf(h.pid, probe), { started } = is;
			// A worker that says no birth read its text before the clock was corrected, or names another process: that is not known, so it is not refused for good, and its next hello reads the text again.
			if (started && is.birth && !h.birth && sameBegan(h, is) === false) throw new Error("procs-hello: that pid has another start time now than the one given; say hello again");
			if (!started || sameBegan(h, is) === false) throw new ProcsRefusal("procs-hello: that pid is not a process of this account with that start time");
			if (table && !again) await refuseProtected(h.pid, table, h.pane);
			const me: Ref = { pid: h.pid, started, ...(is.birth ? { birth: is.birth } : {}) }, same = known !== undefined && !known.ended && sameProc(known, me);
			if (known && !known.ended && !same) {
				// Another pi under the id of a live one: an id collision (a nested pi inherits its parent's subagent id) must not end the live owner and kill its tree.
				if (table ? alive(table, known) : sameNow(known, probe) === true) throw new ProcsRefusal(`procs-hello: the owner id ${id} is in use by pid ${known.pid}; an id needs the pid or the session in it`);
				void end(known, "replaced by a new hello");
			}
			const cwd = typeof h.cwd === "string" && h.cwd.length <= 4096 ? h.cwd : undefined;
			const text = (v: unknown, max = 200) => (typeof v === "string" && v.length > 0 && v.length <= max ? v : undefined);
			const keep = same ? known : undefined;
			const record: OwnerRecord = {
				id, ...me, roots: rootsOf(cwd), snapshot: keep?.snapshot ?? [], helloAt: keep?.helloAt ?? d.now(), seenAt: d.now(),
				...(text(h.subagentId) ? { subagentId: text(h.subagentId)! } : {}), ...(h.role === "train" ? { role: "train" as const } : {}), ...(text(h.pane) ? { pane: text(h.pane)! } : {}), ...(text(h.terminal) ? { terminal: text(h.terminal)! } : {}), ...(cwd ? { cwd } : {}),
			};
			owners.set(id, record);
			if (keep) saveLater();
			else save();
			d.log("procs-hello", { owner: id, pid: h.pid, worktree: record.roots.length > 0 });
			return { id };
		},
		beat(id) {
			const r = owners.get(id);
			if (!r || r.ended) return false;
			r.seenAt = d.now();
			return true;
		},
		bye(id) {
			const r = owners.get(id);
			if (!r || r.ended) return false;
			void end(r, "bye");
			return true;
		},
		async tick() {
			// One tick at a time: a slow table read never stacks a second one behind it.
			if (ticking) return ticking;
			ticking = takeTick().finally(() => void (ticking = undefined));
			return ticking;
		},
		async paneEvent(raw) { const event = { ...raw, event: raw.event.replace("_", ".") }; // Herdr 0.9.5 puts `pane_exited` and `pane_closed` on the wire (T4 replay), though the subscription asks for the dotted names; the log keeps the dotted ones
			if (event.event !== "pane.exited" && event.event !== "pane.closed") return;
			const pane = typeof event.data.pane_id === "string" ? event.data.pane_id : undefined, terminal = typeof event.data.terminal_id === "string" ? event.data.terminal_id : undefined;
			if (!pane) return;
			let theirs = false;
			for (const r of [...owners.values()]) {
				if (r.pane !== pane) continue;
				// A pane id is reused by Herdr: the event is the owner's only when it names the owner's terminal, or (without one) when the owner's terminal is no longer the one in that pane.
				if (terminal !== undefined && r.terminal !== undefined && terminal !== r.terminal) continue;
				if (terminal === undefined && r.terminal !== undefined) {
					const now = await d.panes?.().catch(() => undefined);
					const same = now?.find((p) => p.pane_id === pane);
					if (!now || (same && (same.terminal_id === undefined || same.terminal_id === r.terminal))) continue;
				}
				theirs = true;
				if (!r.ended) void end(r, event.event);
			}
			// No owner of this pane: an agent that is not pi closed it. In a linked worktree it gets the cwd-orphan rule alone.
			const ws = typeof event.data.workspace_id === "string" ? event.data.workspace_id : typeof (event.data.pane as { workspace_id?: unknown } | undefined)?.workspace_id === "string" ? (event.data.pane as { workspace_id: string }).workspace_id : undefined;
			if (!theirs) await reapWorkspace(ws, pane, event.event);
		},
		list() {
			return [...owners.values()].map((r) => ({ id: r.id, pid: r.pid, started: r.started, live: !r.ended, roots: r.roots, snapshot: r.snapshot.length, ...(r.pane ? { pane: r.pane } : {}), ...(r.subagentId ? { subagentId: r.subagentId } : {}), ...(r.role ? { role: r.role } : {}), ...(r.ended ? { endedReason: r.ended.reason } : {}) }));
		},
		async reapOwner(id) {
			const r = owners.get(id);
			if (!r) throw new ProcsRefusal(`no owner ${id}`);
			if (!r.ended) {
				const table = await readNow();
				if (table && alive(table, r)) throw new ProcsRefusal(`owner ${id} (pid ${r.pid}) is alive; reap works on an owner that has ended`);
			}
			// Not explicit: an owner is named, not a checkout, and its caller does not know whether a session works in that root now.
			const result = await reapSet(r, "reap");
			if (!result.left.length && !result.deferred && owners.get(id) === r) (owners.delete(id), save());
			return result;
		},
		async reapCheckout(path, bounded) {
			// Only a linked worktree, or a checkout that is gone and was a known owner's, is reaped: never `/`, a home folder, a main checkout, or a folder above checkouts.
			const physicalPath = real(path), table = await readNow();
			const holders = (where: string) => [...owners.values()].filter((r) => !r.ended && table && alive(table, r) && r.roots.some((root) => overlap(where, root)));
			const spare: number[] = [];
			let root: string | undefined;
			if (bounded) {
				// A pane close names the root it worked in, which is there; and the caller, with what it runs under, is never a target (kit2-F003).
				const c = exists(physicalPath) ? checkout(physicalPath) : undefined;
				if (c?.kind !== "linked" || c.root !== physicalPath) throw new ProcsRefusal(`${path} is not the root of a linked worktree: a pane close reaps a checkout by its root only`);
				const at = (pid: number) => table?.find((p) => p.pid === pid && !p.zombie);
				if (!table || sameBegan(bounded.caller, at(bounded.caller.pid) ?? {}) !== true) throw new ProcsRefusal(`the caller (pid ${bounded.caller.pid}) is not in the process table with the start time it gave; nothing was signalled`);
				for (let p = at(bounded.caller.pid); p && p.pid > 1 && !spare.includes(p.pid); p = at(p.ppid)) spare.push(p.pid);
				root = c.root;
			} else if (exists(physicalPath)) {
				const c = checkout(physicalPath);
				if (c.kind !== "linked") throw new ProcsRefusal(`${path} is ${c.kind === "none" ? "in no checkout" : `in a ${c.kind} checkout`}: reap --checkout takes a linked worktree (or a removed one a worker was known to work in)`);
				root = c.root;
			} else {
				root = [...owners.values()].flatMap((r) => r.roots).filter((known) => under(physicalPath, known)).sort((a, b) => b.length - a.length)[0];
				if (!root) throw new ProcsRefusal(`${path} is gone and no known worker worked in it: reap --checkout takes a linked worktree (or a removed one a worker was known to work in)`);
			}
			const live = [...holders(physicalPath), ...holders(root)];
			if (live.length) throw new ProcsRefusal(`a live owner works in ${path}: ${[...new Set(live)].map((h) => `${h.id} (pid ${h.pid})`).join(", ")}`);
			// A bounded reap takes no owner record: its snapshot may name what never worked in the root.
			const known = bounded ? undefined : [...owners.values()].find((r) => r.roots.some((r2) => r2 === root));
			const subject: OwnerRecord = known ?? { id: "(checkout)", pid: -1, started: "", roots: [root], snapshot: [], helloAt: d.now(), seenAt: d.now() };
			const result = await reapSet(subject, bounded ? "pane-close" : "reap", true, bounded ? { spare } : undefined);
			if (known && !result.left.length && owners.get(known.id) === known) (owners.delete(known.id), save());
			return result;
		},
		tickMs: () => tickEvery,
		flush: () => void (dirty && save()),
		settled: async () => void (await Promise.allSettled([...pending])),
	};
}

/** The pids (with the start time and the birth the record gives, when it has them) of the sb servers that `server.json` files under a state folder name (this slot's and the secondary slots'). */
export function serverPids(stateDir: string): { pid: number; started?: string; birth?: string }[] {
	const files = [join(stateDir, "server.json")];
	try {
		for (const hash of readdirSync(join(stateDir, "servers"))) files.push(join(stateDir, "servers", hash, "server.json"));
	} catch { /* no secondary slots */ }
	const found: { pid: number; started?: string; birth?: string }[] = [];
	for (const f of files) {
		try {
			const { pid, started, birth } = JSON.parse(readFileSync(f, "utf8")) as { pid?: unknown; started?: unknown; birth?: unknown };
			if (typeof pid === "number" && Number.isSafeInteger(pid) && pid > 1) found.push({ pid, ...(typeof started === "string" && started ? { started } : {}), ...(typeof birth === "string" && birth ? { birth } : {}) });
		} catch { /* none, or not a record */ }
	}
	return found;
}

const PANE_READS = 8;
export interface ProtectSources extends Partial<ProcessSource> {
	stateDir: string;
	/** The folder of pi's agent state: the intercom broker's pid file is `<agentDir>/intercom/broker.pid`. */
	agentDir: string;
	self: number;
}
/**
 * The protected set (plan C): the Herdr server, every live pane's shell and foreground, the sb servers named in a `server.json` (with what they started), the intercom broker, and this server.
 * Read at each reap, not each tick. A source that cannot be read protects nothing it would have named: the reap then rests on the kill set's own rules (a pane's pi is a live owner, spared as one).
 */
export async function protectedSet(table: readonly Proc[], { run, readProcesses, stateDir, agentDir, self }: ProtectSources): Promise<Protect[]> {
	const out: Protect[] = [{ pid: self, why: "sb-server", tree: true }];
	for (const p of table) if (baseName(p.comm) === "herdr") out.push({ ...refOf(p), why: "herdr" });
	// The birth, else the start time, that the record names limits the protection to that process: a pid reused since is not spared. The text does not count where the table has births (Linux), as that of a live server
	// changes there with the clock: the pid of a server.json without a birth (0.188.1 and older) is spared as it is; a reused one spared by mistake is only left running.
	const born = new Set(table.filter((p) => p.birth).map((p) => p.pid));
	for (const { pid, started, birth } of serverPids(stateDir)) out.push({ pid, ...(birth ? { birth } : started && !born.has(pid) ? { started } : {}), why: "sb-server", tree: true });
	try {
		const pid = Number(readFileSync(join(agentDir, "intercom", "broker.pid"), "utf8").trim());
		if (Number.isSafeInteger(pid) && pid > 1) out.push({ pid, why: "intercom-broker", tree: true });
	} catch { /* no broker */ }
	if (run) {
		try {
			const infoFor = processReader({ run, readProcesses });
			const { result } = JSON.parse(await run(["pane", "list"])) as { result?: CoreFacts & { panes?: { pane_id: string }[] } };
			if ((run.core || result?.coreRead) && result?.coreRead !== "ok") throw new ProcsRefusal("core did not return a complete list; nothing was signalled");
			for (const pid of result?.corePids ?? []) if (pid > 0) out.push({ pid, why: "core", tree: true });
			const listed = result?.panes ?? [];
			// A slow pane holds only its own slot. Keep the listing order and wait for every
			// answer before judging a hello or a reap. Only the socket reader fans out, never the CLI.
			const answers = listed.map((): Protect[] => []);
			let next = 0;
			async function worker() {
				while (next < listed.length) {
					const i = next++, row = answers[i]!;
					try {
						const pane = listed[i]!.pane_id, info = await infoFor(pane);
						// A worker's pi is its pane's foreground, but a hello may not name a shell.
						if (typeof info?.shell_pid === "number" && info.shell_pid > 1) row.push({ pid: info.shell_pid, why: "pane" });
						for (const f of info?.foreground_processes ?? []) if (typeof f.pid === "number" && f.pid > 1) row.push({ pid: f.pid, why: "pane-foreground", pane });
					} catch { /* the pane closed meanwhile */ }
				}
			}
			await Promise.all(Array.from({ length: Math.min(listed.length, readProcesses ? PANE_READS : 1) }, worker));
			for (const row of answers) for (const protection of row) out.push(protection);
		} catch (error) {
			if (run.core || error instanceof ProcsRefusal) throw error;
		}
	}
	return out;
}
