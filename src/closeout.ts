import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLOSEOUT_MS, type CloseoutMain, type CloseoutRecord, type CloseoutRun, closedForGood, OPEN, reopenRefusal, adoptRefusal, mainName, type Stop, stopFor } from "./closeoutrule.ts";
import { OpenLimitError } from "./openlimits.ts";
import { execFileExe } from "./exe.mjs";
import type { Pane, Session } from "./herdr.ts";
import { coreHolder } from "./sbcore/facts.ts";
import { ReviveRefused, takeLock } from "./revive.ts";
import { type HostChild, markClosedOut } from "./host/park.ts";
import { type StopDeps, stopRun } from "./host/run-stop.ts";
import { hostCaller } from "./host/caller.ts";
import { hostOwnsRuns } from "./host/state.ts";
import type { Todo } from "./items.ts";
import { itemOf, stragglers, type Surveyed } from "./stragglers.ts";
import { updateRecord } from "./stragglerrecord.ts";
import { idOfFile, sessionFacts } from "./stragglerscan.ts";
import { loadRecord, recordPath, type RoleRecord } from "./roles.ts";
import type { Kit } from "./state.ts";
import { snapshotOfBranch, todosOfBranch } from "./todo.ts";
import { withTopicLock } from "./topic.ts";

// The close-out of a main closed for good (docs/specs/2026-12-01-straggler-rescue.md §5, S11): in its own process, in its closing path, before pi quits. The record first
// (`<stateDir>/closeouts/<key>.json`, with the role record as it was, so a reopen can restore it); then each open run of the lineage is stopped (a tracked run by the host's own cancel, a pane proven
// to be the run's own by `herdr pane close`, a foreign pane never); then each run's straggler record says `closed-out`, and the close-out record `closed`. Nothing is sent from here: the sb server's
// sweep tells the tower (server/deadwatch.ts). The rules are closeoutrule.ts's.

const GIT_MS = 3000;
export const closeoutsDir = (stateDir: string) => join(stateDir, "closeouts");
export const closeoutKey = (file: string) => createHash("sha256").update(file).digest("hex").slice(0, 32);
export const closeoutPath = (stateDir: string, file: string) => join(closeoutsDir(stateDir), `${closeoutKey(file)}.json`);

/** One close-out record, or undefined when it is missing or unreadable. */
export function readCloseout(path: string): CloseoutRecord | undefined {
	try {
		const r = JSON.parse(readFileSync(path, "utf8")) as CloseoutRecord;
		return r?.v === 1 && typeof r.at === "number" && typeof r.main?.session === "string" && typeof r.main.file === "string" && Array.isArray(r.runs) ? r : undefined;
	} catch {
		return undefined;
	}
}
/** Writes a record whole (a temporary file renamed over it, mode 0600). */
export function writeCloseout(path: string, r: CloseoutRecord): void {
	mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
	const temp = `${path}.${process.pid}.tmp`;
	writeFileSync(temp, JSON.stringify(r, null, 2), { mode: 0o600 });
	renameSync(temp, path);
}
/** Every close-out record of the state folder, with its path. */
export function listCloseouts(stateDir: string): { path: string; record: CloseoutRecord }[] {
	let names: string[] = [];
	try { names = readdirSync(closeoutsDir(stateDir)).filter((n) => /^[0-9a-f]{32}\.json$/.test(n)); } catch { /* none */ }
	return names.flatMap((n) => ((path, record) => (record && path === closeoutPath(stateDir, record.main.file) ? [{ path, record }] : []))(join(closeoutsDir(stateDir), n), readCloseout(join(closeoutsDir(stateDir), n))));
}
/** The close-out record of the session whose id is `session`, if any. */
export const closeoutOf = (stateDir: string, session: string) => listCloseouts(stateDir).find((c) => c.record.main.session === session);
/** Changes a record under its lock (topic.ts's pattern), read afresh inside it; `change` returns false to write nothing. */
export function changeCloseout<T>(path: string, change: (r: CloseoutRecord | undefined) => T): T {
	return withTopicLock(path, () => change(readCloseout(path)));
}

export interface CloseoutDeps extends StopDeps {
	now(): number;
	stateDir: string;
	/** The closing main as its record names it, or undefined when this session is no main. */
	main(): CloseoutMain | undefined;
	role(): "main" | "member" | "train" | "tower" | undefined;
	/** The role record as it is now (roles.ts), and whether the session handed over (`successor`). */
	roleRecord(): { handedOver?: unknown } | undefined;
	successor(): boolean;
	survey(): Promise<Surveyed[] | undefined>;
	children(): HostChild[];
	todos(): Todo[] | undefined;
	itemOf(todos: Todo[] | undefined, id: string): string | undefined;
	git?(cwd: string, args: string[]): Promise<string | undefined>;
	/** Set while the close-out started and its first record is not on disk: the shutdown keeps the role record then (session.ts). */
	started?(on: boolean): void;
}

const gitRun = (cwd: string, args: string[]) => new Promise<string | undefined>((done) => execFileExe("git", ["-C", cwd, ...args], { encoding: "utf8", deadline: GIT_MS, windowsHide: true }, (error, out) => done(error ? undefined : out.trim() || undefined)));

/** The close-out; `run` resolves once the record says `closed`, or with what it reached when the caller stops waiting (closing.ts waits 20 s at most). */
export function createCloseout(d: CloseoutDeps) {
	const git = d.git ?? gitRun;
	async function run(): Promise<"none" | "closed"> {
		if (!d.active()) return "none";
		const main = d.main();
		if (!main || d.role() !== "main" || d.roleRecord()?.handedOver || d.successor()) return "none";
		const path = closeoutPath(d.stateDir, main.file), key = closeoutKey(main.file), at = d.now();
		// A minimal record before anything slow (SR-F002): a close-out cut off in the survey or the git calls is still told. Until it is on disk the role record stays (`started`).
		d.started?.(true);
		writeCloseout(path, { v: 1, at, step: "closing", main, role: d.roleRecord() ?? null, lineage: [main.file], runs: [] });
		d.started?.(false);
		const surveyed = await d.survey();
		if (!surveyed || !d.active()) return "none";
		for (const k of d.children()) if (!surveyed.some((x) => x.run.id === k.id)) surveyed.push({ run: { id: k.id, launcher: main.file, session: k.sessionFile, name: k.name, ...(k.agent ? { agent: k.agent } : {}), autoExit: !k.interactive, persistent: false, activityMs: d.now(), resume: false, script: "" }, verdict: { state: "tracked", reason: "Maestro tracks it" }, panes: [] });
		const open = surveyed.filter((x) => OPEN.includes(x.verdict.state));
		if (!closedForGood({ role: "main", handedOver: false, successor: false, openRuns: open.length })) return (rmSync(path, { force: true }), "none");
		const todos = d.todos();
		const runs: (CloseoutRun & { stop: Stop; launcher: string })[] = await Promise.all(open.map(async (x) => {
			const r = x.run, own = x.panes.find((p) => p.shape === "script"), item = d.itemOf(todos, r.id), subject = todos?.find((t) => t.uid === item || t.runs?.includes(r.id))?.subject, cwd = sessionFacts(r.session).cwd;
			const worktree = cwd ? await git(cwd, ["rev-parse", "--show-toplevel"]) : undefined, branch = worktree ? await git(worktree, ["rev-parse", "--abbrev-ref", "HEAD"]) : undefined;
			const stop = stopFor(x.verdict.state, Boolean(own ?? x.verdict.adopt)), pane = stop === "close-pane" ? (own?.pane ?? x.verdict.adopt) : x.panes[0]?.pane;
			return { id: r.id, name: r.name, ...(r.agent ? { agent: r.agent } : {}), ...(item ? { item } : {}), ...(subject ? { subject } : {}), session: r.session, ...(cwd ? { cwd } : {}), ...(worktree ? { worktree } : {}), ...(branch ? { branch } : {}), ...(r.autoExit ? {} : { autoExit: false as const }), state: x.verdict.state, ...(pane ? { pane } : {}), stop, launcher: r.launcher };
		}));
		if (!d.active()) return "none";
		const plainRuns = () => runs.map(({ stop: _s, launcher: _l, ...x }) => x);
		const tickets = (todos ?? []).flatMap((t) => (t.ticket && t.status !== "completed" ? [{ id: t.ticket, todo: t.id, status: t.status }] : [])).slice(0, 64); // for the owner lookup (docs/specs/2026-12-09-owner-lookup.md)
		const record: CloseoutRecord = { v: 1, at, step: "closing", main, role: d.roleRecord() ?? null, lineage: [...new Set(open.map((x) => x.run.launcher))], runs: plainRuns(), ...(tickets.length ? { tickets } : {}) };
		writeCloseout(path, record); // the record first: a close-out cut off after this is still told
		const retained = await Promise.all(runs.map(r => stopRun(d, r)));
		if (!d.active() || retained.includes(false)) return "none";
		const when = new Date(d.now()).toISOString();
		for (const r of runs) updateRecord(r.launcher, (rec) => void (rec.runs[r.id] = { file: r.session, name: r.name, state: "closed-out", at: when, closeout: key, ...(r.pane ? { pane: r.pane } : {}) }));
		writeCloseout(path, { ...record, step: "closed", runs: plainRuns() });
		return "closed";
	}
	return { run };
}

/** The close-out of this session as panefull.ts wires it into its close (closing.ts): only a main under sb's own host has one. */
export function mainCloseout(kit: Kit, sessions: () => Promise<Session[]>): () => Promise<unknown> {
	const { pi, cfg, s, guiDir } = kit;
	let close: ReturnType<typeof createCloseout> | undefined;
	pi.on("session_start", (_event, ctx) => {
		const sm = ctx.sessionManager, file = sm.getSessionFile(), session = file ? idOfFile(file) : "";
		const caller = hostCaller(sm, () => close === mine && hostOwnsRuns());
		const branch = () => sm.getBranch(), todos = () => todosOfBranch(branch());
		const adopted = adoption(guiDir, () => file, branch, cfg.now);
		const survey = () => stragglers({ ...caller, heads: adopted.heads, mine: adopted.mine, run: cfg.run, now: cfg.now, stateDir: guiDir, file: () => file, entries: branch, sessions, todos, deliver: () => {}, tell: () => {}, note: () => {}, emit: () => {} }).survey();
		const main = (): CloseoutMain | undefined => (file && s.at?.workspaceId ? { session, file, name: mainName([pi.getSessionName(), s.ownName, s.info.tab], session), ...(s.duty ? { kind: s.duty } : {}), workspace: s.at.workspaceId, ...(s.info.workspace ? { workspaceLabel: s.info.workspace } : {}), ...(s.at.tabId ? { tab: s.at.tabId } : {}), cwd: cfg.cwd(), ...(s.openedBy ? { openedBy: s.openedBy } : {}) } : undefined);
		const mine = createCloseout({
			...caller, run: cfg.run, sleep: cfg.sleep, now: cfg.now, stateDir: guiDir, main, role: kit.role, roleRecord: () => (file ? loadRecord(recordPath(guiDir, file)) : undefined), successor: () => Boolean(s.saved.successor),
			survey, todos, itemOf: (list, id) => itemOf(list, id, session), mark: markClosedOut, started: (on) => void (s.closing && (s.closing.keepRole = on || undefined)),
		});
		close = mine;
	});
	pi.on("tool_result", (event, ctx) => {
		if (event.toolName === "todo" && !event.isError && event.input.action === "import") {
			const sm = ctx.sessionManager;
			adoption(guiDir, () => sm.getSessionFile(), () => sm.getBranch(), cfg.now).imported();
		}
	});
	pi.on("session_shutdown", () => void (close = undefined));
	return async () => close?.run() ?? "none";
}

/**
 * The reopen of a main closed for good (boss_revive_main, docs/specs/2026-12-01-straggler-rescue.md §5, Reopen): its close-out record admits it (closeoutrule.ts), and under the revive lock `taken` is written and the
 * role record restored from the record's snapshot, ended as a quit at the close, so the revive runs as for a quit main. Undefined when no close-out record names the session; a refusal throws.
 * `undo` takes `taken` back and removes the restored record, for a revive that fails.
 */
export function reopenClosed(stateDir: string, session: string, workspace: string, ps: Pane[], ss: Session[], by: string, here: { label?: string; existing?: Set<string> } = {}): { key: string; undo(): void } | undefined {
	const q = session.trim(), hit = listCloseouts(stateDir).find((c) => c.record.main.session === q || (q.length >= 8 && c.record.main.session.startsWith(q)) || c.record.main.name === q);
	if (!hit) return undefined;
	const { file } = hit.record.main, now = Date.now(), live = stillHeld(hit.record, ps, ss);
	const refusal = reopenRefusal(hit.record, { now, workspace, live, ...(here.label !== undefined ? { label: here.label } : {}), homeGone: here.existing !== undefined && !here.existing.has(hit.record.main.workspace) });
	if (refusal) throw new ReviveRefused(`it is closed-out, and ${refusal}`);
	const role = hit.record.role as RoleRecord | null;
	if (!role || typeof role !== "object" || role.role !== "main") throw new ReviveRefused("its close-out record kept no role record to restore");
	const unlock = takeLock(stateDir, file, now), at = now;
	try {
		changeCloseout(hit.path, (r) => {
			if (!r || r.taken) throw new ReviveRefused(`its work was taken already${r?.taken ? ` (${r.taken.how})` : ""}`);
			writeCloseout(hit.path, { ...r, taken: { how: "reopen", by, at } });
		});
		const path = recordPath(stateDir, file);
		mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
		writeFileSync(`${path}.${process.pid}.tmp`, JSON.stringify({ ...role, workspace, file, at, ended: { at: hit.record.at, reason: "quit" } } satisfies RoleRecord), { mode: 0o600 });
		renameSync(`${path}.${process.pid}.tmp`, path);
	} finally {
		unlock();
	}
	return {
		key: `closeout-${hit.record.at}`,
		undo: () => {
			try { changeCloseout(hit.path, (r) => r?.taken?.how === "reopen" && r.taken.at === at && writeCloseout(hit.path, { ...r, taken: undefined })); } catch { /* left taken: the boss sees it in the record */ }
			const path = recordPath(stateDir, file);
			if ((loadRecord(path)?.at ?? -1) >= at) rmSync(path, { force: true }); // the restored record, or one the revived pi wrote after it (SR-F011)
		},
	};
}

/** The main that actually handed this session its ledger through adoption, not a reopen or an untaken close-out. */
export function adoptedSource(state: string, file: string, recipient: string): string | undefined {
	const r = readCloseout(closeoutPath(state, file));
	return r?.main.file === file && r.taken?.how === "adopt" && r.taken.by === recipient ? r.main.session : undefined;
}

/** The close-out records of a workspace a tower may still reopen or adopt: one line each, for boss_revive_main's list. */
export const closedOutLines = (stateDir: string, workspace: string, now: number): string[] =>
	listCloseouts(stateDir).filter(({ record: r }) => r.main.workspace === workspace && !r.taken && r.expired === undefined && now - r.at <= CLOSEOUT_MS).map(({ record: r }) => `- «${r.main.name}» (session ${r.main.session}): closed-out at ${new Date(r.at).toISOString()} with ${r.runs.length} unfinished subagent run${r.runs.length === 1 ? "" : "s"}; reopen it with action revive, or adopt its work with boss_open_main {adopt}.`);

// --- adopt (docs/specs/2026-12-01-straggler-rescue.md §5, Adopt) ------------------------------------------------------------------------------------------------------------------------------

/** The first message of a main that adopts a closed main's work: the import first, then the tower's notice verbatim. */
export const adoptText = (r: CloseoutRecord, request: string) =>
	`You adopt the work of main «${r.main.name.replace(/\n/g, " ")}», which was closed with unfinished subagent runs. First, before any other todo call, copy its todos: todo ${JSON.stringify({ action: "import", session: r.main.file })}. Straw Boss then tells you its stopped runs, each with the one call that rescues it; make each call exactly as given, its message included. The closed main's tower notice follows, verbatim.\nRequest, verbatim:\n${request}`;

function stillHeld(r: CloseoutRecord, ps: Pane[], ss: Session[]) {
	const { file, session } = r.main;
	return ps.some(p => p.agent_session?.value === file) || ss.some(s => s.id === session) || !!coreHolder(ps, file, session, (r.role as { pane?: string } | null)?.pane);
}

/** An adopt the opener may run: the closed main's record admitted (closeoutrule.ts `adoptRefusal`), and the session id the new main is reserved under. A refusal throws. */
export function adoptPlan(stateDir: string | undefined, adopt: string, sender: string, workspace: string, ps: Pane[], ss: Session[], here: { label?: string; existing?: Set<string> } = {}): { path: string; record: CloseoutRecord; id: string } {
	const hit = stateDir ? closeoutOf(stateDir, adopt.trim()) : undefined;
	const refusal = adoptRefusal(hit?.record, { now: Date.now(), workspace, live: !!hit && stillHeld(hit.record, ps, ss), sender, ...(here.label !== undefined ? { label: here.label } : {}), homeGone: Boolean(hit) && here.existing !== undefined && !here.existing.has(hit!.record.main.workspace) });
	if (refusal) throw new OpenLimitError(`No main adopts ${adopt.slice(0, 40)}: ${refusal}`);
	return { path: hit!.path, record: hit!.record, id: randomUUID() };
}
/** Writes `taken` for the adopter under the record's lock, before its pi starts; the undo takes it back for an open that fails. */
export function takeForAdopt(plan: { path: string; id: string }): (unconfirmed?: string) => void {
	const at = Date.now();
	changeCloseout(plan.path, (r) => {
		if (!r || r.taken) throw new OpenLimitError(`its work was taken already${r?.taken ? ` (${r.taken.how})` : ""}`);
		writeCloseout(plan.path, { ...r, taken: { how: "adopt", by: plan.id, at } });
	});
	return pane => {
		try {
			changeCloseout(plan.path, r => {
				if (r?.taken?.by !== plan.id) return;
				writeCloseout(plan.path, { ...r, taken: pane ? { ...r.taken, failedOpen: { pane, at: Date.now() } } : undefined });
			});
		} catch { /* leave taken rather than release a possibly live adopter */ }
	};
}

/** Whether a branch holds a task imported from the closed main (`origin.session` its id or its file): an adopter's import is done then, runs with no todo included (SR-F003). */
export function importedFrom(entries: readonly unknown[], main: { session: string; file: string }): boolean {
	const snap = snapshotOfBranch(entries) as { tasks?: { origin?: { session?: unknown } }[] } | undefined;
	return (snap?.tasks ?? []).some((t) => t?.origin?.session === main.session || t?.origin?.session === main.file);
}
/** The files the todos of a branch bind runs to (`metadata.herdr.runs[].session` and `also`): what an adopter's import brought. */
export function boundFiles(entries: readonly unknown[]): Set<string> {
	const snap = snapshotOfBranch(entries) as { tasks?: { status?: string; metadata?: { herdr?: { runs?: { session?: unknown; also?: unknown }[] } } }[] } | undefined, out = new Set<string>();
	for (const t of snap?.tasks ?? []) if (t?.status !== "deleted") for (const r of t?.metadata?.herdr?.runs ?? []) for (const f of [r?.session, ...(Array.isArray(r?.also) ? r.also : [])]) if (typeof f === "string") out.add(f);
	return out;
}

export const HOLD_MS = 10 * 60_000;
/**
 * What a session that adopted or reopened a closed main needs of its close-outs: the heads it took over (its lineage), whether a close-out is its own, the hold of an adopter's notice until its import (10 minutes at
 * most, then sent with a line that the import is missing), and the import guard of a rescue (host/rescue.ts §3 step 3).
 */
export function adoption(stateDir: string, file: () => string | undefined, entries: () => readonly unknown[], now: () => number) {
	const id = () => ((f) => (f ? idOfFile(f) : ""))(file());
	const adopted = () => listCloseouts(stateDir).filter((c) => c.record.taken?.how === "adopt" && c.record.taken.by === id());
	let since: number | undefined;
	return {
		imported() {
			for (const { path, record } of adopted()) if (record.taken?.failedOpen && importedFrom(entries(), record.main)) {
				changeCloseout(path, r => {
					if (r?.taken?.failedOpen && r.taken.by === id()) writeCloseout(path, { ...r, taken: { ...r.taken, failedOpen: undefined } });
				});
			}
		},
		heads: () => adopted().map((c) => c.record.main.file),
		mine: (key: string) => ((r) => Boolean(r) && ((r!.main.file === file() && (!r!.taken || r!.taken.how === "reopen")) || (r!.taken?.how === "adopt" && r!.taken.by === id())))(readCloseout(join(closeoutsDir(stateDir), `${key}.json`))), // the closed main's own file only while no adopter took it (SR-F011)
		hold: (runs: { session: string }[]): "hold" | string | undefined => {
			const files = new Set(adopted().flatMap((c) => c.record.runs.map((r) => r.session)));
			if (!runs.some((r) => files.has(r.session))) return undefined;
			const bound = boundFiles(entries());
			if (runs.some((r) => files.has(r.session) && bound.has(r.session)) || adopted().some((c) => importedFrom(entries(), c.record.main))) return undefined;
			since ??= now();
			return now() - since < HOLD_MS ? "hold" : `The closed main's todos are not imported yet, so these rescues are refused until you import them: todo ${JSON.stringify({ action: "import", session: adopted()[0]?.record.main.file ?? "" })}.`;
		},
		importRefusal: (path: string) => {
			const c = adopted().find((x) => x.record.runs.some((r) => r.session === path));
			return c && !boundFiles(entries()).has(path) && !importedFrom(entries(), c.record.main) ? `sb: import the closed main's todos first: todo ${JSON.stringify({ action: "import", session: c.record.main.file })}; a rescue before it binds to no todo.` : undefined;
		},
	};
}
