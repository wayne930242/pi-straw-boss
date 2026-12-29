import { existsSync, readFileSync, rmSync } from "node:fs";
import { coreHolder, incomplete, type CoreFacts } from "./sbcore/facts.ts";
import { inCore } from "./sbcore/ids.ts";
import { join } from "node:path";
import { describe, cutOf, turnEnded } from "./cut.ts";
import type { HostChild } from "./host/park.ts";
import { shapeOf } from "./host/run-stop.ts";
import { RUN_END_EVENT } from "./host/run-end.ts";
import { type HerdrRun, type Pane, panes, type Session } from "./herdr.ts";
import { lastText } from "./inherit.ts";
import type { Todo } from "./items.ts";
import { artifacts } from "./netdata.ts";
import { CONFIRM_MS, LOOKS } from "./dead.ts";
import { classifyRun, encoded, newTerminal, type NoticeRun, noticeText, type PaneFact, type Rescue, type RunFacts, type Verdict } from "./straggler.ts";
import { readRecord, type RecordState, type RunEntry, type StragglerRecord, updateRecord } from "./stragglerrecord.ts";
import { readMark } from "./workermark.ts";
import { createScan, type Ends, idOfFile, lineageOf, runsOf, type ScanRun, sessionFacts } from "./stragglerscan.ts";

// The straggler look (docs/specs/2026-12-01-straggler-rescue.md S2 to S7): the launcher's own Straw Boss scans its lineage once at each session start, then looks again on the 15 s timer at
// the runs that scan left open, until none is left. Each run is told once per state (`straw-boss-stragglers.json`, written before the message goes), and the main's model decides: Straw Boss never
// rescues by itself. The table is straggler.ts's; what is read is stragglerscan.ts's.

export const STRAGGLER = "straw-boss-straggler";
const PARK = "straw-boss-park.json";

export interface StragglerDeps {
	run: HerdrRun;
	now(): number;
	/** The state folder the role records and close-outs live in. */
	stateDir: string;
	file(): string | undefined;
	entries(): readonly unknown[];
	sessions(): Promise<Session[]>;
	/** The runs Maestro tracks in this process (host/park.ts `hostChildren`). */
	children(): HostChild[];
	todos(): Todo[] | undefined;
	/** One steering message that starts a turn; throws when the session cannot take it. */
	deliver(text: string, details: unknown): void;
	tell(text: string, level?: "info" | "warning"): void;
	/** The tower's digest line. */
	note(text: string): void;
	emit(event: string, payload: unknown): void;
	/** The heads an adopter took over (closeout.ts), each with its lineage. */
	heads?(): string[];
	/** Whether this session may offer a run a close-out stopped: the reopened main, or the adopter its close-out record names. */
	mine?(closeout: string): boolean;
	/** An adopter's hold of its notice until its import (closeout.ts `adoption`): `hold`, a line the notice adds, or undefined to send it as it is. */
	hold?(runs: NoticeRun[]): "hold" | string | undefined;
	/** The originating session still controls the host. A denied inventory is not an empty one. */
	active(): boolean;
	windows?: boolean;
}

type Seen = { first: number; looks: number };
/** How long a tracked run without launch files is looked for: a loaded Mac starts a child in a minute or more, and its activity file comes only then. */
const FIND_MS = 10 * 60_000;
/** One run of the lineage as a close-out sees it. */
export interface Surveyed { run: ScanRun; verdict: Verdict; panes: PaneFact[] }

/** The park record of a launcher: its parked session files, and how many entries were not yet asked to resume. */
export function parkOf(launcher: string): { files: Set<string>; unasked: number } {
	try {
		const parked = ((JSON.parse(readFileSync(join(artifacts(launcher), PARK), "utf8")) as { parked?: { session?: unknown; asked?: unknown; finished?: unknown }[] }).parked ?? []).filter((e) => typeof e?.session === "string");
		return { files: new Set(parked.map((e) => e.session as string)), unasked: parked.filter((e) => !e.asked && !e.finished).length };
	} catch {
		return { files: new Set(), unasked: 0 };
	}
}

/** The todo a run is bound to (park.ts `itemOf`): its uid, else `<session8>#<id>`. */
export const itemOf = (todos: Todo[] | undefined, id: string, me: string) => ((t) => (t ? (t.uid ?? `${me.slice(0, 8)}#${t.id}`) : undefined))(todos?.find((x) => x.runs?.includes(id) || x.agent === id));

export function stragglers(d: StragglerDeps) {
	const scan = createScan(), looked = new Map<string, number>(), rests = new Set<string>(), open = new Map<string, ScanRun>(), seen = new Map<string, Seen>(), pending = new Map<string, Seen>();
	let all: ScanRun[] = [], files: string[] = [], placed = false, scanned = false, starting = false, busy = false, stopped = false, failed = false, heldLine = "", lookedAt = 0;
	/** Runs offered already whose pane Herdr restarted is still there; and foreign ones that stood a minute in such a pane. */
	const kept = new Set<string>(), settled = new Set<string>();

	const active = () => !stopped && d.active();
	/** Whether the launch files of a tracked run that were not there yet are still looked for. */
	const sought = (k: HostChild) => k.sessionFile.endsWith(".jsonl") && d.now() - (looked.get(k.id) ?? d.now()) < FIND_MS;
	const live = (f: string, ps: Pane[] & CoreFacts, ss: Session[]) => ps.some(p => p.agent_session?.value === f) || ss.some(s => s.id === idOfFile(f)) || (ps.coreRead !== undefined && !!coreHolder(ps, f, idOfFile(f)));
	const addFiles = (more: string[]) => {
		const now = d.now();
		for (const f of more) {
			if (files.includes(f)) continue;
			files.push(f);
			for (const r of runsOf(f, now)) (all.push(r), open.set(r.id, r));
		}
	};

	/** The start scan: the lineage, its runs of the last 24 h, then the first look. A predecessor whose pi is live keeps its runs until it has been gone in two looks. */
	async function start(): Promise<void> {
		placed = true; // The timer retries once the host is active (sb's session_start runs first).
		const own = active() && d.file();
		if (!own) return;
		[scanned, starting] = [true, true];
		try { await scanAll(own); } finally { starting = false; }
	}
	async function scanAll(own: string): Promise<void> {
		[all, files] = [[], []];
		open.clear();
		const lineage = lineageOf(d.stateDir, own, d.heads?.() ?? []);
		const [ps, ss] = await Promise.all([panes(d.run).catch(() => undefined), d.sessions().catch(() => [] as Session[])]);
		if (!active()) return void (scanned = false);
		addFiles([own]);
		for (const f of lineage.slice(1)) {
			if (ps && !live(f, ps, ss)) addFiles([f]);
			else pending.set(f, { first: d.now(), looks: 0 });
		}
		await look();
	}

	/** The terminal of each tracked run's pane, noted once: the proof, later, that a pane in another terminal was restored. */
	function noteTerminals(own: string, kids: HostChild[], ps: Pane[]): void {
		// A kid's launch record may be in any folder of the lineage (a rotated predecessor's): each folder is read again only for a kid not found yet (SR-F008).
		const launcherOf = (id: string) => all.find((x) => x.id === id);
		const missing = kids.filter((k) => !launcherOf(k.id) && sought(k));
		if (missing.length) {
			const now = d.now();
			for (const k of missing) if (!looked.has(k.id)) looked.set(k.id, now);
			for (const f of files.length ? files : [own]) for (const r of runsOf(f, now)) if (!launcherOf(r.id)) all.push(r);
		}
		for (const k of kids) {
			const r = launcherOf(k.id);
			if (!r || readRecord(r.launcher).notes[k.id]) continue;
			const pane = r.surface && ps.find((p) => p.pane_id === r.surface && p.agent_session?.value === k.sessionFile);
			if (pane && pane.terminal_id) updateRecord(r.launcher, (fresh) => void (fresh.notes[k.id] = { pane: pane.pane_id, terminal: pane.terminal_id! })); // merged into a fresh read (SR-F005)
		}
	}

	async function look(): Promise<void> {
		const own = active() && d.file();
		if (busy || failed || !own) return; // after a failed send nothing more is written or told (SR-F006)
		const kids = d.children();
		const unnoted = kids.some((k) => ((r) => (r ? !readRecord(r.launcher).notes[k.id] : sought(k)))(all.find((x) => x.id === k.id)));
		if (!open.size && !pending.size && !unnoted) return;
		// Runs that were told already need only their end, which is a file; whether their pane still stands is asked once a minute.
		if (!pending.size && !unnoted && d.now() - lookedAt < CONFIRM_MS && [...open.values()].every((r) => kept.has(r.id) && !existsSync(`${r.session}.exit`) && !takenBy(r).taken)) return;
		busy = true;
		try {
			const ps = await panes(d.run).catch(() => undefined);
			if (!ps || !active()) return;
			const ss = await d.sessions().catch(() => [] as Session[]), now = d.now();
			if (!active()) return;
			lookedAt = now;
			noteTerminals(own, kids, ps);
			for (const [f, s] of pending) {
				if (live(f, ps, ss)) { pending.set(f, { first: now, looks: 0 }); continue; }
				if (s.looks + 1 >= LOOKS && now - s.first >= CONFIRM_MS) (pending.delete(f), addFiles([f]));
				else pending.set(f, { first: s.looks ? s.first : now, looks: s.looks + 1 });
			}
			if (!open.size) return;
			const trackedIds = new Set(kids.map((k) => k.id)), trackedFiles = new Set(kids.map((k) => k.sessionFile));
			const ends = scan.ends(own, d.entries() as never[], files), records = new Map<string, StragglerRecord>(), rec = (f: string) => records.get(f) ?? (records.set(f, readRecord(f)), records.get(f)!);
			const parks = new Map(files.map((f) => [f, parkOf(f)])), holdPark = (parks.get(own)?.unasked ?? 0) > 0;
			const todos = d.todos(), me = idOfFile(own), acts: { r: ScanRun; write?: RunEntry; tell?: NoticeRun; end?: unknown }[] = [];
			let heldCount = 0;
			for (const r of [...open.values()]) {
				const entry = rec(r.launcher).runs[r.id], facts = await factsOf(r, entry, { now, ends, ps, ss, trackedIds, trackedFiles, parks, rec });
				if (!active()) return void (scanned = false); // rescan even the earlier rows removed from open but not yet told
				if (!facts) continue;
				let v = classifyRun(facts), held = false;
				if (holdPark && !v.closedOut && (v.state === "straggler" || v.state === "restored" || v.state === "idle-own")) (v = { state: "confirming", reason: "held while the park waits" }, held = true, heldCount++);
				// The pi Herdr just started may still be booting, or go on by itself at a monitor's wake or a message: how it rests is judged once it was seen so for a minute.
				const strange = v.state === "foreign" && facts.panes.some((pane) => newTerminal({ ...facts, pane }));
				if ((v.state === "restored" && !v.closedOut) || (strange && !settled.has(r.id))) {
					const was = seen.get(r.id);
					if (was && now - was.first >= CONFIRM_MS) settled.add(r.id);
					else v = { state: "confirming", reason: "Herdr just restarted its pane" };
				}
				if (v.state === "confirming" || v.state === "straggler") {
					const was = seen.get(r.id);
					seen.set(r.id, { first: was?.first ?? now, looks: (was?.looks ?? 0) + 1 });
				} else seen.delete(r.id);
				if (v.state === "running" || (v.state === "confirming" && !held) || (v.state === "foreign" && !facts.panes.every((p) => AT_REST.includes(p.status ?? "")))) rests.delete(r.id);
				else rests.add(r.id);
				const act = actOn(r, v, entry, facts, todos, me);
				// An offered pane may go on by itself all the same: its report still comes here. Herdr may name the session of a pane it restarted only later, so its own pane in a new terminal counts without that name.
				const offered = act.write?.state === "offered" || (v.state === "handled" && entry?.state === "offered"), noted = rec(r.launcher).notes[r.id];
				const inNew = (p: Pane) => newTerminal({ surface: r.surface, noted, pane: { pane: p.pane_id, terminal: p.terminal_id, shape: "unknown" } });
				const stands = (p: Pane) => p.agent_session?.value ? p.agent_session.value === r.session && (p.pane_id === (act.write ?? entry)?.pane || inNew(p)) : inNew(p);
				if (offered && ps.some(stands)) (act.keep = true, kept.add(r.id));
				else kept.delete(r.id);
				if (!act.keep) open.delete(r.id);
				if (act.write || act.tell) acts.push({ r, ...act });
			}
			if (heldCount && heldLine !== String(heldCount)) (heldLine = String(heldCount), d.tell(`Straw Boss: ${heldCount} stopped subagent run${heldCount === 1 ? "" : "s"} of this main wait for /boss unpark before they are offered`));
			if (!acts.length) return;
			// At most 12 runs a notice; the rest, and all of them while an adopter holds its notice, stay open with nothing written, for a later look.
			let { told } = noticeText(acts.flatMap((x) => (x.tell ? [x.tell] : [])));
			const hold = told.length ? d.hold?.(told) : undefined;
			if (hold === "hold") told = [];
			const shown = new Set(told.map((t) => t.id)), changed = new Map<string, Map<string, RunEntry>>();
			for (const x of acts) {
				if (x.tell && !shown.has(x.r.id)) {
					open.set(x.r.id, x.r);
					rests.delete(x.r.id);
					kept.delete(x.r.id);
					continue;
				}
				if (x.write) (changed.get(x.r.launcher) ?? changed.set(x.r.launcher, new Map()).get(x.r.launcher)!).set(x.r.id, x.write);
			}
			// The record first: a run is told once, whatever happens to the send. Only this look's own entries, on a fresh read, and none another writer changed meanwhile (a rescue, a close-out: SR-F005).
			for (const [f, writes] of changed) updateRecord(f, (fresh) => {
				for (const [id, e] of writes) if (fresh.runs[id]?.state === records.get(f)?.runs[id]?.state) fresh.runs[id] = e;
			});
			for (const x of acts) if (x.end && shown.has(x.r.id)) d.emit(RUN_END_EVENT, x.end); // a report delivered here counts its spend in the ledger, once (S6)
			if (!told.length || failed) return;
			const offered = told.filter((r) => r.state === "straggler" || r.state === "restored" || r.state === "idle-own" || r.state === "looping");
			try {
				d.deliver(noticeText(told, hold ? [hold] : []).text, { runs: told.map((r) => ({ id: r.id, name: r.name, sessionPath: r.session, state: r.state, ...(r.pane ? { pane: r.pane } : {}), ...(r.item ? { item: r.item } : {}) })) });
				if (offered.length) {
					const line = `${offered.length} subagent run${offered.length === 1 ? "" : "s"} of this main stopped without reporting; it was asked whether to rescue them`;
					d.tell(`Straw Boss: ${line}`);
					d.note(line);
				}
				// Read and told: Maestro would take a `.exit` left here for the end of the next run on this file.
				for (const r of told) if (r.state === "reported") rmSync(`${r.session}.exit`, { force: true });
			} catch (error) {
				failed = true;
				d.tell(`Straw Boss: could not tell this session of its stopped subagent runs: ${(error as Error).message}`, "warning");
			}
		} finally {
			busy = false;
		}
	}

	async function factsOf(r: ScanRun, entry: RunEntry | undefined, c: { now: number; ends: Ends; ps: Pane[]; ss: Session[]; trackedIds: Set<string>; trackedFiles: Set<string>; parks: Map<string, { files: Set<string> }>; rec: (f: string) => StragglerRecord }): Promise<RunFacts | undefined> {
		const closedOut = entry?.state === "closed-out" ? (entry.closeout && d.mine?.(entry.closeout) ? "mine" : "other") : undefined;
		const legacy = c.ends.legacy.get(r.session), ownEnd = c.ends.ids.has(r.id) || (legacy !== undefined && legacy > (r.generated ?? 0));
		const ended = ownEnd ? "own" : c.ends.cancels.has(r.id) ? (entry?.state === "closed-out" ? "closeout" : "own") : undefined;
		// The cheap rows first (SR-F008): a run tracked, ended, parked or told already reads no session file and asks Herdr nothing.
		const tracked = c.trackedIds.has(r.id) || c.trackedFiles.has(r.session), parked = (c.parks.get(r.launcher)?.files.has(r.session) ?? false) && !(closedOut === "mine" && r.launcher !== d.file()); // a reopened main's park stays its own; an adopter cannot unpark another main's (SR-F010)
		const cheap = { now: c.now, tracked, ...(closedOut ? { closedOut } : {}), ...(ended ? { ended } : {}), parked, ...(entry ? { handled: entry.state } : {}), ...(entry?.state === "offered" && existsSync(`${r.session}.exit`) ? { exit: "done" } : {}), ...takenBy(r), started: true, panes: [], interactive: !r.autoExit, listed: false, seen: { first: c.now, looks: 0 }, rescues: [] } satisfies RunFacts;
		if (["tracked", "ended", "parked", "handled", "taken"].includes(classifyRun(cheap).state)) return cheap;
		if (incomplete(c.ps) && inCore(r.surface)) return;
		const s = sessionFacts(r.session);
		const onFile = c.ps.filter((p) => p.agent_session?.value === r.session);
		const paneFacts: PaneFact[] = [];
		const held = coreHolder(c.ps, r.session, s.headerId, r.surface);
		if (held && !onFile.some(p => p.pane_id === held)) paneFacts.push({ pane: held, shape: "unknown" });
		for (const p of onFile) paneFacts.push({ pane: p.pane_id, ...(p.terminal_id ? { terminal: p.terminal_id } : {}), ...(p.agent_status ? { status: p.agent_status } : {}), shape: await shapeOf(d.run, p.pane_id, r.script, d.windows) });
		const later = all.some((x) => x.id !== r.id && x.session === r.session && (x.generated ?? x.activityMs) > (r.generated ?? r.activityMs));
		const rescues: Rescue[] = (c.rec(r.launcher).rescues[r.session] ?? []).flatMap((x) => {
			const at = Date.parse(x.at), run = all.find((y) => y.id === x.run);
			if (!Number.isFinite(at)) return [];
			const reported = c.ends.ids.has(x.run) || Boolean(s.exit), gone = run && !c.trackedIds.has(x.run);
			return [{ at, reported, ...(gone ? { stoppedAt: Math.max(run.activityMs, at) } : {}) }];
		});
		return {
			now: c.now, tracked: c.trackedIds.has(r.id) || c.trackedFiles.has(r.session), ...(closedOut ? { closedOut } : {}), ...(ended ? { ended } : {}),
			parked, ...(entry ? { handled: entry.state } : {}),
			...(s.normalEnd ? { normalEnd: true as const } : {}), ...(s.mark?.run === r.id ? { worker: { terminal: s.mark.terminal } } : {}), ...(paneFacts.length && turnEnded(r.session) ? { turnEnded: true as const } : {}), persistent: r.persistent || s.persistent, ...(s.owner !== undefined ? { owner: s.owner } : {}), started: s.started,
			activityMs: r.activityMs, ...(r.lastEvent === "session_shutdown" ? { shutdown: true as const } : {}), ...(s.sessionMs !== undefined ? { sessionMs: s.sessionMs } : {}), laterRun: later, ...(s.newestAssistantMs ? { newestAssistantMs: s.newestAssistantMs } : {}),
			...(s.exit ? { exit: s.exit } : {}), panes: paneFacts, ...(r.surface ? { surface: r.surface } : {}), ...(c.rec(r.launcher).notes[r.id] ? { noted: c.rec(r.launcher).notes[r.id] } : {}),
			interactive: !r.autoExit, listed: Boolean(s.headerId) && c.ss.some((x) => x.id === s.headerId), seen: seen.get(r.id) ?? { first: c.now, looks: 0 }, rescues,
		};
	}

	/** What a verdict does: keep the run open, write its record entry, and tell it in the notice. */
	function actOn(r: ScanRun, v: Verdict, entry: RunEntry | undefined, f: RunFacts, todos: Todo[] | undefined, me: string): { keep?: true; write?: RunEntry; tell?: NoticeRun; end?: unknown } {
		const at = new Date(f.now).toISOString(), own = d.file() ?? "", to = idOfFile(own);
		const mk = (state: RecordState, why?: string, pane?: string): RunEntry => ({ ...(entry ?? {}), file: r.session, name: r.name, state, at, to, ...(why ? { why } : {}), ...(pane ? { pane } : {}) });
		const item = itemOf(todos, r.id, me), base: NoticeRun = { id: r.id, name: r.name, session: r.session, state: v.state, ...(r.agent ? { agent: r.agent } : {}), ...(item ? { item } : {}), lastActive: Math.max(f.activityMs ?? 0, f.sessionMs ?? 0), ...(r.autoExit ? {} : { autoExit: false as const }) };
		switch (v.state) {
			case "tracked": case "ended": case "parked": case "handled": return {};
			case "refused": return { write: mk("skipped", v.reason) };
			case "stale": return { write: mk("stale", v.reason) };
			case "taken": { const pane = readMark(r.session)?.pane; return { write: mk("skipped", v.reason, pane), tell: { ...base, ...(pane ? { pane } : {}) } }; }
			case "superseded": return { write: mk("skipped", v.reason), tell: { ...base, ...(f.newestAssistantMs ? { continuedAt: f.newestAssistantMs } : {}) } };
			case "reported": {
				const exit = readExit(r.session), report = exit.type === "ping" ? `It asked for help:\n${encoded(r.name, exit.message ?? "")}` : encoded(r.name, lastText(r.session));
				return { write: mk("delivered"), tell: { ...base, report }, end: { v: 1, id: r.id, kind: exit.type === "ping" ? "ping" : "result", name: r.name, sessionFile: r.session, ...(item ? { item } : {}) } };
			}
			case "running": case "foreign": {
				const why = v.state, pane = f.panes[0]?.pane;
				if (entry?.state === "watching" && entry.why === why) return { keep: true };
				return { keep: true, write: mk("watching", why, pane), tell: { ...base, ...(pane ? { pane } : {}) } };
			}
			case "confirming": return { keep: true };
			default: {
				const cut = cutOf(r.session);
				return { ...(v.adopt ? { keep: true as const } : {}), write: mk("offered", v.reason, v.adopt), tell: { ...base, why: v.reason, ...(v.state === "restored" && f.turnEnded ? { report: encoded(r.name, lastText(r.session)) } : {}), ...(cut ? { cut: describe(cut) } : {}), ...(v.adopt ? { pane: v.adopt } : {}) } };
			}
		}
	}

	/**
	 * The lineage's runs as a close-out sees them (closeout.ts): scanned afresh, each classified, nothing written or sent. A predecessor whose pi is live keeps its runs. A run seen gone only now counts as
	 * `confirming`, which is open: the close-out stops or lists it all the same.
	 */
	async function survey(): Promise<Surveyed[] | undefined> {
		const own = active() && d.file();
		if (!own) return;
		const [ps, ss] = await Promise.all([panes(d.run).catch(() => [] as Pane[]), d.sessions().catch(() => [] as Session[])]);
		if (!active()) return;
		[all, files] = [[], []];
		open.clear();
		addFiles([own, ...lineageOf(d.stateDir, own, d.heads?.() ?? []).slice(1).filter((f) => !live(f, ps, ss))]);
		const kids = d.children(), now = d.now(), trackedIds = new Set(kids.map((k) => k.id)), trackedFiles = new Set(kids.map((k) => k.sessionFile));
		const ends = scan.ends(own, d.entries() as never[], files), records = new Map<string, StragglerRecord>(), rec = (f: string) => records.get(f) ?? (records.set(f, readRecord(f)), records.get(f)!);
		const parks = new Map(files.map((f) => [f, parkOf(f)])), out: Surveyed[] = [];
		for (const r of all) {
			const entry = rec(r.launcher).runs[r.id], told = entry?.state === "offered" || entry?.state === "adopting";
			// A run offered but not rescued yet is still open for a close-out (SR-F004): classified as if never told.
			const facts = await factsOf(r, told ? undefined : entry, { now, ends, ps, ss, trackedIds, trackedFiles, parks, rec });
			if (!active()) return;
			if (!facts) out.push({ run: r, verdict: { state: "confirming", reason: "incomplete core list" }, panes: [] });
			else out.push({ run: r, verdict: classifyRun(facts), panes: facts.panes });
		}
		return out;
	}

	return {
		survey,
		start: () => start().catch((error: Error) => d.tell(`Straw Boss: the look at stopped subagent runs failed: ${error.message}`, "warning")),
		poll: () => (placed && !scanned ? start() : look()).catch((error: Error) => d.tell(`Straw Boss: the look at stopped subagent runs failed: ${error.message}`, "warning")),
		stop: () => void (stopped = true),
		/** Whether a run of this session may still report here: the start scan is not done, or a run it left open works or was not told yet. One at rest that was told holds nobody. */
		waits: () => !failed && (!scanned || starting || busy || [...open.keys()].some((id) => !rests.has(id))),
		/** Whether anything is left to look at (tests). */
		open: () => open.size + pending.size,
	};
}

/** The fact that the boss made this very run a main (reopened.ts): a mark of an earlier run on the same file says nothing of it. */
const takenBy = (r: ScanRun): { taken?: true } => ((m) => (m?.main && m.run === r.id ? { taken: true } : {}))(readMark(r.session));
const AT_REST = ["idle", "done"];

function readExit(session: string): { type?: string; message?: string } {
	try { return JSON.parse(readFileSync(`${session}.exit`, "utf8")); } catch { return {}; }
}
