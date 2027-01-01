import { where } from "./where.ts";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { availableParallelism, devNull, homedir, loadavg } from "node:os";
import { evidencePath, unreadEvidence } from "./train/evidencepath.ts";
import { execFileSyncExe } from "./exe.mjs";
import { dirname, join } from "node:path";
import { readGate, startMs, writerAlive } from "./server/traingate.ts";
import { serverCli } from "./server/version.ts";
import { beganOf } from "./startof.ts";
import { legacyDetails, snapshotScan } from "./todo.ts";
import { CHANGED_EVENT, GUARD_EVENT, type LedgerChange, READY_EVENT } from "./todoledger.ts";
import { type Acceptance, acceptanceOf, checkAcceptRef, checkCar, checkEvidence, type EvidenceOptions, manifestBlocks, parseSlip, slipBlocks } from "./train/accept.ts";
import { type Fetched, slipNeeds, type VersionSource } from "./train/needscheck.ts";
import { checkContract, type Contract, type SkillCommand } from "./train/contract.ts";
import { loadRefusals, receiptRisk } from './train/risk.ts';
import { type AppIntegration, carRepos, readAppIntegration, trainProjectDir } from "./train/appsconfig.ts";
import { headerApp, launchApp } from "./train/launch.ts";
import { manifestText, preflight } from "./train/preflight.ts";
import { departedApp, departedBase, departedIntegration, departedWithoutOverlap, readDeparture } from "./train/departure.ts";
import { type BoardRead, type BoardStep, boardPath, capBoard, type CarRow, factsOf, readBoard, readTrainboards, validDeparts, validateTrainTodo, type Writer, writeBoard, writeYard } from "./train/board.ts";
import { type CarView, currentLife, coordinatorWord, forwardsFor, forwardsOf, noticeSatisfied, receivedTold, type TerminalState } from "./train/cars.ts";
import { fieldsOf } from "./headerfields.ts";
import { type Effect, isObject, type Json, shortCode, STEP_REQUIRED, todoEffects, validateStep } from "./train/spec.ts";
import { heldInMove } from "./train/moves.ts";
import { readStack, roundFacts, stackOf, stackPassRefusals, stackStartRefusals, stepFacts, writeStack } from "./train/stack.ts";
import { baseBreak, isCurrent } from "./train/stackfile.ts";
import { AFTER_GATES, type OnBase, phaseRefusals, recutRefusals } from "./train/recut.ts";
import { type FactStep, stepWaits, type TrainFacts, type Wait, waitMessage } from "./train/waits.ts";
import { type Acceptor, buildBoard, buildYard, freezeStep, frozenText, type Row, specHash } from "./trainboard.ts";
import type { MainDuty } from "./mainduty.ts";
import { releaseRefusal } from "./releaseguard.ts";
import { forwardedSlip, manifestWithSlips } from "./manifestslips.ts";
import type { Roles } from "./roles.ts";
import { ENTRY, type Kit } from "./state.ts";
import { TRAIN, type TrainId, trainFromRequest, trainFromToken, trainToken } from "./trainrole.ts";
import { integrationOff } from "./trainswitch.ts";
import { mergeShown, type StepPhase, withRunnerChecks } from "./train/runnercheck.ts";

// The guard of the train's session (docs/specs/2026-11-07-train-workers.md §7, §21; todo #125 task 4): a `tool_call` handler on the session's own tools. In a train it handles every `todo` and `MonitorCreate` call; in the integrator, the `todo`
// calls that carry a `metadata.sb`. Policy reads `event.input`; state reads the session branch (the todo list) with the call applied to a copy. A blocked call leaves the list as it was and the model reads the reason.
//
// What the model can rewrite is exact (§21): the todo list and the step it describes, the files under `<state>/trainboard/`, and its session file on disk. What it cannot: this process's memory, the monitor's own record (what pi-loop-monitor says
// about a monitor it ran: its status, its exit code, its lines), git, and the clock. So a `run` step passes only on the monitor's record of a run of the spec as this guard froze it; the frozen spec's hash, the runs, and the time a step
// started live in this module's memory, are written nowhere the train can reach, and are gone with the process. A /reload therefore forgets them: a step that had run must run again, a report must be written after the step is set in_progress again.
//
// The `todo` rules run on one of two paths (docs/specs/2026-11-24-todo-ledger.md), never both for one call: beside rpiv-todo they run at `tool_call` on the list of the branch; beside pi-todo-ledger they are its `todo:guard` "sb-train"
// (todoledger.ts), which judges the call's `params` on the list `before` it, and the `tool_call` path stands down once the ledger is known (its `todo:ready`, its `todo:changed`, or its first call of the check).

const MIN_TIMEOUT_MS = 120_000, START_GRACE_MS = 60_000, MAX_RUNS = 200;
const NOT_INTEGRATOR = `sb: a train todo is the integrator's: call boss_duty with duty "integrator" first`;
const UNSETTLED = "sb: this session's train role is not settled yet: Straw Boss is still working out whether it is a train (Herdr has not answered). todo and MonitorCreate wait for it; try again in a moment";
const TRAIN_STAYS = "sb: a train's steps stay in the train: nothing of its list moves, as nothing is imported into it";
const GENERIC = (code: string) => `sb: a train's monitor runs one step: describe it "train ${shortCode(code)} #<id> <kind>"`;

// ---- the frozen spec

export { frozenText, specHash };
const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
/** The command a run step's monitor runs: the wrapper on the frozen file, each part quoted for the shell (a `'` in a folder name included). */
export const gateCommand = (node: string, cli: string, file: string) => `${quote(node)} ${quote(cli)} train gate --spec ${quote(file)}`;

// ---- the manifest (§5.3, §5.4)

export interface ManifestCar { ticket: string; slip: string; row?: CarRow; head?: string; evidence?: string }
export interface LeftOut { ticket: string; head: string; word: string }
export interface Manifest { app?: string; cars: ManifestCar[]; leftOut: LeftOut[] }

export { manifestText, slipBlocks };

/** What the manifest check needs besides the text: the app's `integration` from apps.json, and the files and git of the train's own folder. */
export interface ManifestCheck { config(app: string | undefined): AppIntegration; exists(path: string): boolean; /** `app` is the manifest's: git is asked in that app's own repository when it is one (a submodule). */ isAncestor(older: string, newer: string, app?: string): boolean }
/** The refusals of a slip against what its app requires (TB-F001): the kinds the evidence lacks, `accept: none` where something is required, and an evidence file that did not read. */
const OWED = /^sb: (acceptance evidence lacks |accept: none is allowed only |accept: .* names an evidence file, but it was not read)/;

export function parseManifest(text: string, read: (path: string) => string | undefined, check: ManifestCheck): Manifest {
	const { header, blocks } = manifestBlocks(text), cars: ManifestCar[] = [], leftOut: LeftOut[] = [];
	const app = headerApp(header) ?? launchApp(text), config = check.config(app), appAccept = config.ok ? config.accept : [];
	for (const slip of blocks) {
		const parsed = parseSlip(slip), ticket = parsed.tickets[0] ?? parsed.fields.branch ?? "unknown", accept = parsed.fields.accept;
		const evidence = accept && /\.json$/i.test(accept) ? read(accept) : undefined;
		const refusals = checkCar(slip, evidence, { appAccept, exists: () => true, isAncestor: () => false });
		// A car that asks the train for acceptance, or shows less than its app requires (or whose app's requirement cannot be read), is left out: the train runs none and the car goes back to its coordinator.
		const asked = refusals.find((r) => r.startsWith("sb: the train runs no acceptance: "));
		const owed = config.ok ? (appAccept.length ? refusals.find((r) => OWED.test(r)) : undefined) : config.refusal;
		const word = asked ?? (owed ? `sb: car ${ticket}: ${owed.replace(/^sb: /, "")}` : undefined);
		const head = /^[0-9a-f]{40}$/.test(parsed.fields.head ?? "") ? parsed.fields.head! : undefined;
		const shown: Acceptance = config.ok ? acceptanceOf(accept ?? "none", evidence, { appAccept, ...(head ? { head } : {}), exists: check.exists, isAncestor: (older, newer) => check.isAncestor(older, newer, app) }) : { unverified: true };
		const f = parsed.fields, row: CarRow = { tickets: parsed.tickets, branch: f.branch ?? "", head: head ?? "", coordinator: f.coordinator ?? "", departs: f.departs ?? "next", accept: accept ?? "none", ...shown };
		cars.push({ ticket, slip, ...(head ? { head } : {}), ...(evidence ? { evidence } : {}), ...(row.tickets.length && row.branch && row.head && row.coordinator ? { row } : {}) });
		if (word) leftOut.push({ ticket, head: head ?? "", word });
	}
	return { ...(app ? { app } : {}), cars, leftOut };
}

// ---- the runs of the session's monitors (§7.2, §21)

export type RunState = "starting" | "running" | "passed" | "failed" | "stopped" | "refused" | "stale" | "unverified" | "ran another spec";
interface Run {
	step: number; frozen: string; command: string; description: string; call: string; at: number; state: RunState; monitor?: string; session?: string; endedAt?: number; nudged?: true;
	/** The first wrapper line the stream showed: the file it read (`spec`) and its nonce (`run`). It is printed before the command exists. */
	first?: { spec: string; run: string }; conflict?: true;
	/** The last line the stream showed, if it was a wrapper line. */
	last?: { run: string; spec: string; step: unknown; train: unknown; outcome?: string };
}

/** Starts, lines and ends of the monitors a train created, from pi-loop-monitor's events: what the monitor says of itself, not what any file says. */
export class RunBook {
	readonly runs: Run[] = [];
	private readonly now: () => number;
	constructor(now: () => number) {
		this.now = now;
	}
	begin(run: Omit<Run, "state" | "at">) {
		this.runs.push({ ...run, state: "starting", at: this.now() });
		while (this.runs.length > MAX_RUNS) this.runs.shift();
	}
	/** The run of this step that is starting or running; a start that never came is forgotten after a minute. */
	active(step: number): Run | undefined {
		return this.runs.find((r) => r.step === step && (r.state === "running" || (r.state === "starting" && this.now() - r.at < START_GRACE_MS)));
	}
	failedToStart(call: string) {
		const at = this.runs.findIndex((r) => r.call === call && r.state === "starting");
		if (at >= 0) this.runs.splice(at, 1);
	}
	started(d: Json) {
		const run = this.runs.find((r) => r.state === "starting" && r.command === d.command && r.description === d.description && typeof d.monitorId === "string");
		if (run) [run.state, run.monitor] = ["running", d.monitorId as string];
	}
	private of(d: Json) {
		return typeof d.monitorId === "string" ? this.runs.find((r) => r.monitor === d.monitorId && r.state === "running") : undefined;
	}
	output(d: Json) {
		const run = this.of(d);
		if (!run) return;
		let line: unknown;
		try { line = typeof d.line === "string" && d.line.length <= 4000 ? JSON.parse(d.line) : undefined; } catch { line = undefined; }
		const sb = isObject(line) && isObject(line.sb) ? line.sb : undefined;
		if (!sb || typeof sb.spec !== "string" || typeof sb.run !== "string") return void (run.last = undefined);
		if (!run.first) run.first = { spec: sb.spec, run: sb.run };
		else if (run.first.spec !== sb.spec || run.first.run !== sb.run) run.conflict = true;
		const outcome = isObject((line as Json).monitorOutcome) ? ((line as Json).monitorOutcome as Json).status : undefined;
		run.last = { run: sb.run, spec: sb.spec, step: sb.step, train: sb.train, ...(typeof outcome === "string" ? { outcome } : {}) };
	}
	/** The end, by the monitor's own record: a pass is exit 0 of a run that said `passed` in its last line, with the nonce and the file of its first. */
	finished(d: Json, code: string) {
		const run = this.of(d);
		if (!run) return;
		run.endedAt = this.now();
		const reported = isObject(d.reportedOutcome) && typeof d.reportedOutcome.status === "string" ? d.reportedOutcome.status : undefined;
		const word = (s: string | undefined): RunState => (s === "stopped" || s === "refused" ? s : "failed");
		if (d.status === "stopped") run.state = d.reason === "timeout" ? "stale" : "stopped";
		else if (d.status !== "completed" || d.exitCode !== 0) run.state = word(run.last?.outcome ?? reported);
		else if (!run.first || run.last?.outcome !== "passed" || run.last.run !== run.first.run || run.last.spec !== run.first.spec || run.last.step !== run.step || run.last.train !== code || (reported !== undefined && reported !== "passed")) run.state = run.first ? "ran another spec" : "unverified";
		else run.state = run.first.spec === run.frozen && !run.conflict ? "passed" : "ran another spec";
		if (run.state === "ran another spec" && run.last && !run.last.outcome) run.state = "unverified";
	}
	/** Whether a run of this step passed for exactly this spec (`hash`). */
	passed(step: number, hash: string): boolean {
		return this.runs.some((r) => r.step === step && r.state === "passed" && r.frozen === hash);
	}
	/** What to say of the step's last run when none passed. */
	last(step: number, hash: string): string {
		const mine = this.runs.filter((r) => r.step === step);
		const run = mine.at(-1);
		if (!run) return "none";
		return run.state === "passed" && run.frozen !== hash ? "passed for another spec" : run.state;
	}
}

// ---- the guard

export interface GuardPi {
	on(event: string, handler: (event: Json, ctx: Ctx) => unknown): void;
	events?: { on(channel: string, handler: (data: unknown) => void): unknown; emit?(channel: string, data: unknown): void };
}
export interface Ctx { cwd?: string; sessionManager: { getBranch(): readonly unknown[]; getSessionId?(): string } }
/** The id sb's guard registers with pi-todo-ledger. */
export const LEDGER_GUARD_ID = "sb-train";
export interface GuardEnv {
	stateDir: string;
	/** This session's train, when it is one. */
	train(): TrainId | undefined;
	/** Whether this session is a main (the integrator is one). */
	isMain(): boolean;
	/** The main's kind as it runs now (mainduty.ts `now()`): only `integrator` holds `train` todos and writes the yard. */
	duty(): string;
	/** Whether a local sign says this session is a train whose role is not settled yet (§22): the guard refuses `todo` and `MonitorCreate` meanwhile. Left out, a session is never pending. */
	pending?(): boolean;
	session(): { id: string; pane?: string };
	now(): number;
	node: string; cli: string; home: string;
	tell(text: string, level?: "info" | "warning" | "error"): void;
	/** Seams: git, the load, the age of a board's writer, this process's start (tests replace them). */
	git?(cwd: string, args: string[], env?: Record<string, string>): string;
	load?(): { now: number; cores: number } | undefined;
	alive?(writer: Writer): boolean;
	pid?: number;
	/** The sb server's book of cars (§5.5): the one place a car's state and the delivery of its notice are read. The guard never reads the car files on disk, which the train's shell can write. Left out, a check that needs a notice is refused. */
	cars?: CarSource;
	/** Whether the `integrating` and `deploying` skills pi loaded declare the merge-train contract the train's prompts assume (train/contract.ts, TB-F008): a train's and the integrator's mutating calls are refused with its reason when they do not. Left out, nothing is checked. */
	contract?(): Contract;
	/** The version a needed app's target runs (train/needscheck.ts `fetchVersion`); tests replace it. */
	versions?(source: VersionSource): Promise<Fetched>;
}
/** The sb server's answer about the cars of a project, over its socket. */
export interface CarSource { read(project: string): Promise<CarView[]>; /** `cars-onbase` (stacked trains §3 check 1): whether `head` is on the base of train `code` of this train's project on the remote, and the base the server checked; the server resolves both from the train's open. */ onBase?(code: string, head: string): Promise<{ on: boolean; base: string }> }
type Block = { block: true; reason: string } | undefined;
const GIT_ENV = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_NAMESPACE", "GIT_CONFIG", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_EXEC_PATH"];
const realGit = (cwd: string, args: string[], extra: Record<string, string> = {}): string => {
	const env = { ...process.env };
	for (const key of GIT_ENV) delete env[key];
	return String(execFileSyncExe("git", ["-c", "core.fsmonitor=false", "-C", cwd, ...args], { encoding: "utf8", timeout: 15_000, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "pipe"], env: { ...env, ...extra } })).trim();
};
const shortError = (error: unknown) => String((error as { stderr?: unknown }).stderr || (error as Error).message).trim().split("\n")[0]!.slice(0, 200);
const STATUS = ["pending", "in_progress", "completed"];
const sbOf = (row: Row | undefined): Json | undefined => (row && isObject(row.metadata?.sb) ? (row.metadata!.sb as Json) : undefined);
const isStep = (row: Row) => sbOf(row) !== undefined;
/** The tickets an assemble step removes (`spec.removed[].ticket`). */
const removedTickets = (sb: Json): string[] => (isObject(sb.spec) && Array.isArray(sb.spec.removed) ? (sb.spec.removed as Json[]).flatMap((r) => (isObject(r) && typeof r.ticket === "string" ? [r.ticket] : [])) : []);
/** Whether the list holds a round-1 assemble, other than step `self`, that removes this ticket. */
const opened = (shadow: Map<number, Row>, self: number, ticket: string): boolean =>
	[...shadow.values()].some((r) => {
		const s = sbOf(r);
		return r.id !== self && s?.kind === "assemble" && s.round === 1 && isObject(s.spec) && Array.isArray(s.spec.removed) && (s.spec.removed as Json[]).some((x) => x.ticket === ticket);
	});

/** The todo list a call is judged on: its rows and the id its next created todo gets. Read lazily, inside the guard's own error handling. */
type TodoState = () => { rows: Row[]; nextId: number };
/** The id the ledger gives the first todo a call creates: the lowest id `after` has and `before` has not, else one past the highest id `before` holds (tombstones included: ids are never reused until a clear). */
const nextIdOf = (before: readonly unknown[], after: readonly unknown[]): number => {
	const ids = (list: readonly unknown[]) => list.flatMap((t) => (isObject(t) && Number.isInteger(t.id) ? [t.id as number] : []));
	const had = new Set(ids(before)), made = ids(after).filter((id) => !had.has(id));
	return made.length ? Math.min(...made) : Math.max(0, ...had) + 1;
};

export function rowsOfSnapshot(snapshot: unknown): { rows: Row[]; nextId: number } {
	const s = isObject(snapshot) ? snapshot : {}, tasks = Array.isArray(s.tasks) ? s.tasks : [];
	const rows = tasks.flatMap((t): Row[] => (isObject(t) && Number.isInteger(t.id) && STATUS.includes(t.status as string) ? [{ id: t.id as number, status: t.status as string, ...(isObject(t.metadata) ? { metadata: t.metadata } : {}), ...(isObject(t.handedOver) ? { handedOver: t.handedOver } : {}) }] : []));
	return { rows, nextId: Number.isInteger(s.nextId) ? (s.nextId as number) : Math.max(0, ...rows.map((r) => r.id)) + 1 };
}

export function createTrainGuard(pi: GuardPi, env: GuardEnv) {
	const abort = preflight(env.stateDir, env.session, env.train);
	const book = new RunBook(env.now), git = env.git ?? realGit;
	const snapshotOfBranch = snapshotScan();
	const starts = new Map<number, number>(); // the time this guard saw each step go in_progress
	let manifest: Manifest | undefined;
	const toldBoard = new Set<string>();
	/** The heads of removed joined cars, by ticket, as the car book showed them during a todo call (their `dropped` or `returned` life): what `stack.json`'s `removedHeads` falls back on (stacked trains §2). */
	const bookHeads = new Map<string, string>();
	const created = new Date(env.now()).toISOString();

	const appsDir = (ctx: Ctx) => {
		const cwd = ctx.cwd ?? process.cwd(), train = env.train();
		if (!train) return cwd;
		const snapshot = readDeparture(env.stateDir, train.project, train.code);
		return trainProjectDir(cwd, snapshot && "file" in snapshot ? snapshot.file : undefined);
	};
	const expand = (path: string, ctx: Ctx) => evidencePath(path, ctx.cwd ?? process.cwd(), env.home);
	const readText = (ctx: Ctx) => (path: string): string | undefined => {
		try {
			const file = expand(path, ctx), stat = lstatSync(file);
			return stat.isFile() && stat.size <= 32 * 1024 ? readFileSync(file, "utf8") : undefined;
		} catch { return undefined; }
	};
	const manifestOf = (ctx: Ctx): Manifest | undefined => {
		if (manifest) return manifest;
		const text = manifestText(ctx.sessionManager.getBranch());
		const project = { ...ctx, cwd: appsDir(ctx) };
		return text === undefined ? undefined : (manifest = parseManifest(text, readText(project), manifestCheck(project)));
	};
	const isAncestorIn = (ctx: Ctx, app: string | undefined) => (older: string, newer: string): boolean => carRepos(appsDir(ctx), app).some((dir) => { try { git(dir, ["--no-replace-objects", "-c", "core.commitGraph=false", "merge-base", "--is-ancestor", older, newer], { GIT_GRAFT_FILE: devNull }); return true; } catch { return false; } }); // replace refs off (GIT_NO_REPLACE_OBJECTS; RD0801-F002) and no graft file (R0802-F003): neither makes a commit an ancestor in the repository asked
	/** The integration of `app` for train `t` (the train's own, or the one an integrator's `train` todo names): the settings it departed with when it kept them (train/departure.ts, B.5), else apps.json as it is now. */
	const configOf = (ctx: Ctx, app: string, t?: { project: unknown; code: unknown }): AppIntegration => (typeof t?.project === "string" && typeof t.code === "string" ? departedIntegration(env.stateDir, t.project, t.code, app) : undefined) ?? readAppIntegration(appsDir(ctx), app);
	const manifestCheck = (ctx: Ctx): ManifestCheck => ({ config: (app) => (app ? configOf(ctx, app, env.train()) : { ok: false, refusal: "sb: the manifest names no app, so integration.accept of the app is unknown" }), exists: (path) => existsSync(expand(path, ctx)), isAncestor: (older, newer, app) => isAncestorIn(ctx, app)(older, newer) });
	const writer = (): Writer => {
		const pid = env.pid ?? process.pid, { started: said, birth } = beganOf(pid), at = said ? startMs(said) : Number.NaN;
		return { session: env.session().id, ...(env.session().pane ? { pane: env.session().pane } : {}), pid, started: Number.isNaN(at) ? created : new Date(at).toISOString(), ...(birth ? { birth } : {}) };
	};
	const alive = env.alive ?? ((w: Writer) => writerAlive(w));
	// The skills pi loaded change only when the boss updates them and reloads: read at most once a minute, and again on every call while they are refused.
	let contractSeen: { at: number; got: Contract } | undefined;
	const contractNow = (): Contract | undefined => {
		if (env.contract && (!contractSeen || env.now() - contractSeen.at > 60_000 || !contractSeen.got.ok)) contractSeen = { at: env.now(), got: env.contract() };
		return contractSeen?.got;
	};

	/** Every board of the project as the waits read them; a read that is cut or cannot list holds everything, which is a refusal here. */
	function others(project: string): { trains: TrainFacts[] } | { error: string } {
		const read = readTrainboards(env.stateDir, { project, max: 4096 });
		if (read.truncated) return { error: `more than 4096 trainboards of project ${project}, so what is held cannot be known` };
		if (read.unlisted.length) return { error: `what trains of project ${project} hold cannot be known: ${read.unlisted.join("; ")}` };
		return { trains: read.trains.map((b: BoardRead) => factsOf(b, { now: env.now(), alive, opened: departedApp(env.stateDir) })) };
	}
	const factStep = (id: number, sb: Json): FactStep => {
		const spec = isObject(sb.spec) ? sb.spec : {};
		return { id, kind: String(sb.kind), status: "in_progress", round: Number(sb.round), ...(isObject(spec.holds) ? { holds: spec.holds } : {}), ...(isObject(spec.load) ? { load: spec.load } : {}), ...(typeof spec.lock === "string" ? { lock: spec.lock } : {}) };
	};

	// ---- completion evidence, by check type (§6.3)

	function gitRefusals(check: Json, result: Json, ctx: Ctx): string[] {
		const cwd = expand(String(check.cwd), ctx), ref = typeof check.ref === "string" ? check.ref : "HEAD";
		if (ref.startsWith("-")) return ["git check: a ref does not begin with -"];
		let actual: string;
		try { actual = git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]); } catch (error) { return [`git check: git failed in ${cwd}: ${shortError(error)}`]; }
		if (actual !== result.head) return [`git check: ${ref} of ${cwd} is ${actual}, not result.head ${String(result.head).slice(0, 12)}`];
		return (check.contains as string[]).flatMap((sha) => {
			try { git(cwd, ["merge-base", "--is-ancestor", sha, actual]); return []; } catch { return [`git check: ${sha.slice(0, 12)} is not an ancestor of ${ref}`]; }
		});
	}
	function reportRefusals(id: number, check: Json, ctx: Ctx): string[] {
		const file = expand(String(check.path), ctx), began = starts.get(id);
		let stat;
		try { stat = statSync(file); } catch { return [`report ${file} does not exist`]; }
		if (!stat.isFile() || stat.size === 0) return [`report ${file} is empty`];
		if (began === undefined) return ["report check: the step was never seen in_progress by this session; set it in_progress before it completes"];
		return stat.mtimeMs > began ? [] : [`report ${file} was not changed since the step went in_progress (${new Date(began).toISOString()})`];
	}
	function passRefusals(id: number, sb: Json, ctx: Ctx, views: CarView[] | undefined): string[] {
		const spec = sb.spec as Json, check = spec.check as Json;
		const told = (tickets: string[], state: TerminalState | TerminalState[]) => noticeSatisfied(views ?? [], tickets, state, { app: String(sb.app) }).map((r) => r.replace(/^sb: /, `sb: step #${id}: `));
		const own = ((): string[] => {
			switch (check.type) {
				case "run": {
					const hash = specHash(sb), last = book.last(id, hash);
					return (sb.kind === "deploy-verify" ? last === "passed" : book.passed(id, hash)) ? [] : [`sb: step #${id} has no passed run of its spec (last: ${last})`];
				}
				case "git": return gitRefusals(check, sb.result as Json, ctx).map((r) => `sb: step #${id}: ${r}`);
				case "report": return reportRefusals(id, check, ctx).map((r) => `sb: step #${id}: ${r}`);
				default: return told(check.cars as string[], check.state as TerminalState);
			}
		})();
		// An assemble that removes cars passes only when sb has told each car's coordinator that it is dropped or returned (§5.5), whatever its own check is: the check alone is not enough (SB4-F003).
		const removed = sb.kind === "assemble" ? removedTickets(sb) : [];
		return [...own, ...(removed.length ? told(removed, ["dropped", "returned"]) : [])];
	}

	// ---- todo calls

	const startedWord = (id: number, status: string) => `sb: step #${id} is ${status}; a started step is never deleted: complete it as void (why: skipped or superseded)`;

	/** The server's cars of a project, or the refusal in words: a guard that cannot ask the server does not let a notice-dependent step through. */
	async function fetchViews(project: string, what = "the car notices a step waits for"): Promise<CarView[] | string> {
		if (!env.cars) return `sb: this guard has no link to the sb server, so it cannot read ${what}`;
		try { return await env.cars.read(project); } catch (error) { return `sb: the sb server did not answer for the cars of project ${project} (${(error as Error).message}); try again`; }
	}
	/** Whether a step this call completes as passed rests on a notice: a `notice` check, or an assemble that removes cars. */
	const needsCars = (effect: Effect): boolean => {
		const sb = effect.metadata?.sb;
		if (effect.status !== "completed" || !isObject(sb) || !isObject(sb.result) || sb.result.outcome !== "passed" || !isObject(sb.spec) || !isObject(sb.spec.check)) return false;
		return sb.spec.check.type === "notice" || (sb.kind === "assemble" && removedTickets(sb).length > 0);
	};

	function gated(me: TrainId, id: number, kind?: unknown): string | undefined {
		const path = join(dirname(boardPath(env.stateDir, me.project, me.code)), `gate-${id}.json`);
		try {
			if (!lstatSync(path, { throwIfNoEntry: false })) return;
			if (kind && readGate(path)?.kind === kind) return;
		} catch { /* An unreadable gate proves neither absence nor a matching kind. */ }
		return `sb: step #${id} has a gate: keep its kind; never reset to pending or delete it`;
	}

	async function trainTodo(input: Json, ctx: Ctx, me: TrainId, state: TodoState): Promise<string[]> {
		const { rows, nextId } = state();
		if (input.action === "clear") {
			const started = rows.find((r) => isStep(r) && (r.status !== "pending" || gated(me, r.id)));
			return started ? [startedWord(started.id, started.status)] : [];
		}
		if (input.action === "delete") {
			const row = typeof input.id === "number" ? rows.find((r) => r.id === input.id) : undefined;
			return row && isStep(row) && (row.status !== "pending" || gated(me, row.id)) ? [startedWord(row.id, row.status)] : [];
		}
		if (input.action !== "create" && input.action !== "update") return [];
		const effects = todoEffects(input, rows, nextId), batch = input.action === "create" && Array.isArray(input.tasks);
		const shadow = new Map(rows.map((r) => [r.id, r])), begun: number[] = [], info = manifestOf(ctx);
		let views: CarView[] | undefined;
		if (effects.some(needsCars)) {
			const got = await fetchViews(me.project);
			if (typeof got === "string") return [got];
			views = got;
			for (const effect of effects) for (const ticket of isObject(effect.metadata?.sb) ? removedTickets(effect.metadata!.sb as Json) : []) {
				const life = got.filter((v) => !v.unconfirmed && v.file.car.tickets.includes(ticket) && v.file.states.some((x) => x.state === "dropped" || x.state === "returned")).at(-1);
				if (life) bookHeads.set(ticket, life.file.car.head);
			}
		}
		// A re-cut's pass rests on the server's word that the base tip is on the base (stacked trains §3 check 1): asked before the checks, with the long timeout a landed set uses.
		const bases = new Map<number, OnBase>();
		for (const effect of effects) {
			const sb = effect.metadata?.sb;
			if (effect.status !== "completed" || !isObject(sb) || !isObject(sb.spec) || !isObject(sb.spec.recut) || !isObject(sb.result) || sb.result.outcome !== "passed" || typeof sb.result.onto !== "string") continue;
			const on = readStack(env.stateDir, me.project, me.code)?.stack?.on;
			if (!on) { bases.set(effect.id, { refusal: "sb: this train's stack.json names no base train, so the base tip cannot be checked" }); continue; }
			if (!env.cars?.onBase) { bases.set(effect.id, { refusal: "sb: this guard has no link to the sb server, so it cannot check that the base tip is on the base" }); continue; }
			try { bases.set(effect.id, await env.cars.onBase(on, sb.result.onto)); } catch (error) { bases.set(effect.id, { refusal: `sb: the sb server did not answer whether ${sb.result.onto.slice(0, 12)} is on the base of ${on} (${(error as Error).message}); try again` }); }
		}
		for (const effect of effects) {
			const out = step(effect, shadow, me, info, ctx, views, bases.get(effect.id));
			if (out.length) return batch ? out.map((r) => r.replace(/^sb: /, `sb: tasks[${effect.item}]: `)) : out;
			if (effect.status === "deleted") shadow.delete(effect.id);
			else shadow.set(effect.id, { id: effect.id, status: effect.status, ...(effect.metadata ? { metadata: effect.metadata } : {}) });
			if (effect.status === "in_progress" && shadow.get(effect.id)) begun.push(effect.id);
		}
		for (const id of begun) if (rows.find((r) => r.id === id)?.status !== "in_progress" || !starts.has(id)) starts.set(id, env.now());
		return [];
	}

	/** The refusals of one todo a call creates or changes, against the list as the call's earlier todos left it. */
	function step(effect: Effect, shadow: Map<number, Row>, me: TrainId, info: Manifest | undefined, ctx: Ctx, views: CarView[] | undefined, onBase?: OnBase): string[] {
		const before = shadow.get(effect.id);
		const proposed = effect.metadata?.sb;
		if (before && (effect.status === "pending" || effect.status === "deleted" || !isObject(proposed) || proposed.kind !== sbOf(before)?.kind)) {
			const blocked = gated(me, effect.id);
			if (blocked) return [blocked];
		}
		if (effect.status === "deleted") return before && isStep(before) && before.status !== "pending" ? [startedWord(effect.id, before.status)] : [];
		const sb = effect.metadata?.sb;
		if (sb === undefined) return [STEP_REQUIRED];
		const steps = [...shadow.values()].flatMap((r) => { const s = sbOf(r); return s && Number.isInteger(s.round) ? [{ id: r.id, status: r.status, round: s.round as number, app: s.app }] : []; });
		const current = steps.reduce((top, s) => Math.max(top, s.round), 0);
		const prev = sbOf(before), asked = isObject(sb) ? sb : {};
		let round = Math.max(current, 1);
		if (!effect.created && prev && Number.isInteger(prev.round)) round = prev.round as number;
		else if (current >= 1 && asked.round === current + 1) {
			if (asked.kind !== "assemble") return [`sb: a new round starts with an assemble step: step #${effect.id} names round ${String(asked.round)}, and this train is in round ${current}`];
			const open = steps.filter((s) => s.round <= current && s.status !== "completed").sort((a, b) => a.id - b.id)[0];
			if (open) return [`sb: round ${current} still has step #${open.id} ${open.status}; complete it (void) first`];
			round = current + 1;
		}
		const app = steps.find((s) => typeof s.app === "string")?.app ?? info?.app ?? (typeof asked.app === "string" ? asked.app : "unknown");
		const refusals = validateStep(sb, { status: effect.status, id: effect.id, expect: { project: me.project, app: String(app), train: me.code, round } });
		if (refusals.length) return refusals.map((r) => (/result|completed needs/.test(r) && !r.includes("step #") ? r.replace(/^sb: /, `sb: step #${effect.id}: `) : r));
		const spec = asked.spec as Json, check = spec.check as Json;
		// A manifest car that asks for acceptance is left out of round 1, and no step carries it (D13, §5.4).
		for (const out of info?.leftOut ?? []) {
			const removed = Array.isArray(spec.removed) ? (spec.removed as Json[]).some((r) => r.ticket === out.ticket) : false;
			if (asked.kind === "assemble" && asked.round === 1 && !removed) return [`${out.word} Put ${out.ticket} in this assemble's spec.removed and set it returned with train_car; no step carries it.`];
			// Round 1 starts with an assemble that removes the car; a step of round 1 before one would run the round without the removal (SB4-F002).
			if (round === 1 && asked.kind !== "assemble" && !opened(shadow, effect.id, out.ticket)) return [`sb: round 1 starts with an assemble: car ${out.ticket} was left out of round 1 (it asks the train for acceptance). Create the round's assemble with ${out.ticket} in spec.removed first.`];
			const carried = (Array.isArray(spec.cars) && spec.cars.includes(out.ticket)) || (check.type === "notice" && (check.cars as string[]).includes(out.ticket)) || (check.type === "git" && out.head !== "" && (check.contains as string[]).includes(out.head));
			if (carried) return [`sb: car ${out.ticket} was left out of round 1: it asks the train for acceptance; no step carries it`];
		}
		if (effect.status === "in_progress" && before?.status !== "in_progress" && check.type !== "run" && isObject(spec.holds)) {
			const read = others(me.project);
			if ("error" in read) return [`sb: step #${effect.id} cannot start: ${read.error}`];
			const own: TrainFacts = { project: me.project, code: me.code, state: "live", steps: [factStep(effect.id, asked)] };
			const waits = stepWaits(own, own.steps[0]!, { trains: [own, ...read.trains.filter((t) => t.code !== me.code)] });
			if (waits.length) return [`sb: step #${effect.id} ${waitMessage(waits)}; start it when it is free`];
		}
		const result = asked.result;
		// A stacked assemble (stacked trains §1, §2): §1's rule at its start and again at its pass, on the boards as read now.
		const passing = effect.status === "completed" && isObject(result) && result.outcome === "passed";
		if (asked.kind === "assemble" && isObject(spec.stack) && ((effect.status === "in_progress" && before?.status !== "in_progress") || passing)) {
			const read = others(me.project), on = spec.stack as { on: string; round: number; head: string };
			if ("error" in read) return [`sb: step #${effect.id} cannot stack: ${read.error}`];
			// `overlap` from the train's own departure snapshot only (RV-F005): none is 0.
			const departed = departedIntegration(env.stateDir, me.project, me.code, String(app)), refused = stackStartRefusals({ ...me, app: String(app) }, departed?.ok ? departed.overlap : 0, on, read.trains, (code) => departedWithoutOverlap(env.stateDir, me.project, code, String(app)));
			if (refused.length) return refused;
			if (passing) {
				const kept = (info?.cars ?? []).flatMap((c) => (c.head && !(Array.isArray(spec.removed) && (spec.removed as Json[]).some((r) => r.ticket === c.ticket)) ? [{ ticket: c.ticket, head: c.head }] : []));
				const inCheck = expand(String(check.cwd ?? "."), ctx), known = isAncestorIn(ctx, String(app));
				const more = stackPassRefusals(on, check, kept, (older, newer) => { try { git(inCheck, ["--no-replace-objects", "-c", "core.commitGraph=false", "merge-base", "--is-ancestor", older, newer], { GIT_GRAFT_FILE: devNull }); return true; } catch { return known(older, newer); } });
				if (more.length) return more.map((r) => r.replace(/^sb: /, `sb: step #${effect.id}: `));
			}
		}
		if (asked.kind === "assemble" && isObject(spec.recut) && ((effect.status === "in_progress" && before?.status !== "in_progress") || passing)) {
			const refused = recutGate(effect.id, spec, passing ? (result as Json) : undefined, shadow, me, String(app), info, ctx, onBase);
			if (refused.length) return refused;
		}
		// The phase after the gates of a stacked round (stacked trains §3, §5): nothing merges before the re-cut passed, and a merge starts on R with every gate standing.
		const starting = effect.status === "in_progress" && before?.status !== "in_progress";
		if (AFTER_GATES.includes(String(asked.kind)) && (starting || passing)) {
			// The round's base comes from its own `spec.stack` when the train's stack.json does not read (RV-F004), and the base is read either way: a red base refuses (fail closed).
			const rows = [...shadow.values()].filter((r) => r.id !== effect.id), declared = roundFacts(stepFacts(rows)).stack;
			const part = declared ? ((own) => (own && own.on === declared.on && own.round === declared.round && own.head === declared.head ? own : { ...declared, state: "stacked" as const }))(readStack(env.stateDir, me.project, me.code)?.stack) : undefined;
			const read = part ? others(me.project) : undefined, base = read && !("error" in read) ? read.trains.find((t) => t.code === part!.on) : undefined;
			const broken = part ? brokenWord(part, base, round) : undefined, on = isObject(spec.on) && typeof spec.on.head === "string" ? spec.on.head : undefined;
			const refused = phaseRefusals(effect.id, String(asked.kind), rows, { starting, started: before?.status === "in_progress", ...(on ? { on } : {}), ...(broken ? { broken } : {}) });
			if (refused.length) return refused;
		}
		// A round opens with its assemble, and its other steps wait until that assemble has passed: an assemble that exists but cannot pass yet (a removed car's notice is still pending) holds the round (SB4-F003). A void completion is always allowed, and an assemble that is itself void (skipped) does not hold its round.
		if (asked.kind !== "assemble" && (effect.status === "in_progress" || (effect.status === "completed" && isObject(result) && result.outcome !== "void"))) {
			const assembles = [...shadow.values()].flatMap((r) => { const s = sbOf(r); return r.id !== effect.id && s?.kind === "assemble" && s.round === round ? [{ id: r.id, passed: r.status === "completed" && isObject(s.result) && (s.result.outcome === "passed" || s.result.outcome === "void") }] : []; });
			if (assembles.length && !assembles.some((a) => a.passed)) return [`sb: step #${effect.id} waits for round ${round}'s assemble #${assembles[0]!.id} to pass`];
		}
		if (effect.status === "completed" && isObject(result) && result.outcome === "passed") return passRefusals(effect.id, asked, ctx, views);
		return [];
	}

	/** A re-cut's start and pass (stacked trains §3, §4): refused while the round is broken; at its pass, §3's checks 1 to 4 in the re-cut's folder. */
	function recutGate(id: number, spec: Json, result: Json | undefined, shadow: Map<number, Row>, me: TrainId, app: string, info: Manifest | undefined, ctx: Ctx, onBase: OnBase | undefined): string[] {
		const own = readStack(env.stateDir, me.project, me.code), part = own?.stack, read = others(me.project);
		if (!part) return [`sb: step #${id} is a re-cut, but this train's stack.json names no stacked round; a re-cut follows a stacked assemble`];
		if ("error" in read) return [`sb: step #${id} cannot check its base: ${read.error}`];
		const base = read.trains.find((t) => t.code === part.on), broken = brokenWord(part, base, Number((sbOf(shadow.get(id)) ?? {}).round ?? 1));
		if (broken) return [broken];
		if (!result) return [];
		const rows = [...shadow.values()].flatMap((r) => { const s = sbOf(r); return s ? [s] : []; });
		const removed = new Set(rows.flatMap(removedTickets)), left = new Set(info?.leftOut.map((l) => l.ticket));
		const cars = (info?.cars ?? []).flatMap((c) => (c.head && !removed.has(c.ticket) && !left.has(c.ticket) ? [{ ticket: c.ticket, head: c.head }] : []));
		const config = configOf(ctx, app, me), departed = departedBase(env.stateDir, me.project, me.code, app);
		return recutRefusals({
			git, cwd: expand(String((spec.check as Json).cwd), ctx), s: String((spec.recut as Json).from), b: part.head, d: String(result.onto), r: String(result.head), tree: result.tree, on: part.on, base: base?.stack, cars,
			onBase: onBase ?? { refusal: "sb: the base tip was not checked with the sb server" }, departedBase: departed && "base" in departed && typeof departed.base === "string" ? departed.base : undefined, ignore: config.ok ? config.recutIgnore ?? [] : [],
		}).map((r) => r.replace(/^sb: /, `sb: step #${id}: `));
	}
	/** The broken refusal of a stacked round (§4), or undefined while it stands. */
	function brokenWord(part: NonNullable<ReturnType<typeof readStack>>["stack"] & {}, base: TrainFacts | undefined, round: number): string | undefined {
		const why = part.state === "broken" ? part.why ?? `base train ${part.on} broke the round` : ((b) => b && `base train ${part.on} ${b}`)(baseBreak(base && { ...(base.stack ? { stack: base.stack } : {}), ...(base.ended ? { ended: base.ended } : {}) }, part));
		return why && `sb: ${why}; start round ${round + 1}: complete this round's open steps void (superseded), then assemble on the base, or stack on ${part.on}'s new head once it is ready to merge`;
	}

	// ---- the integrator's `train` todo (§7.4)

	/** Checks both new and imported trains. Only a new departure needs receipt forwards from this branch. */
	function budgetOf(ctx: Ctx, app: string, train?: { project: unknown; code: unknown }): boolean | string {
		const config = configOf(ctx, app, train);
		return config.ok ? config.sizing?.budget !== undefined : config.refusal;
	}
	function trainRefusals(sb: unknown, ctx: Ctx, status: string, id: number, project: string | undefined, source: "import" | "edit", handedOver?: unknown): string[] {
		// sb itself completes a train todo when its train opens, with the receipt beside `metadata`, never a result in it (server/cartodos.ts): a handover carries it as it is.
		const bySb = source === "import" && status === "completed" && isObject(sb) && isObject(handedOver) && handedOver.to === `train:${String(sb.train)}`;
		const refusals = validateTrainTodo(sb, { ...(bySb ? {} : { status }), id, project });
		if (refusals.length || !isObject(sb) || !isObject(sb.spec)) return refusals;
		const cars = sb.spec.cars as CarRow[], app = String(sb.app), config = configOf(ctx, app, { project: sb.project, code: sb.train });
		if (!config.ok) return [config.refusal];
		// A finished train records the budget and evidence at departure, not today's.
		if (source === "import" && status === "completed") return claimedRefusals(cars);
		if (sb.spec.departs !== undefined && !validDeparts(sb.spec.departs, config.sizing?.budget !== undefined)) return ["sb: count-only app: omit budget and points from spec.departs"];
		return [...loadRefusals(cars, config.sizing), ...claimedRefusals(cars), ...evidenceRefusals(cars, ctx, app, config.accept)];
	}

	async function integratorTodo(input: Json, ctx: Ctx, state: TodoState): Promise<string[]> {
		if (input.action !== "create" && input.action !== "update") return [];
		const { rows, nextId } = state();
		const project = rows.map(sbOf).find((s) => s?.kind === "train")?.project;
		const batch = input.action === "create" && Array.isArray(input.tasks);
		let views: CarView[] | undefined;
		for (const effect of todoEffects(input, rows, nextId)) {
			const sb = effect.metadata?.sb;
			if (sb === undefined || effect.status === "deleted") continue;
			const refusals = trainRefusals(sb, ctx, effect.status, effect.id, typeof project === "string" ? project : undefined, "edit");
			// The manifest goes to the tower only when every car is received, its slip came from the coordinator the tower's forward names, and sb has told that coordinator (§5.5, §7.4).
			if (!refusals.length && effect.status === "in_progress" && rows.find((r) => r.id === effect.id)?.status !== "in_progress" && isObject(sb) && isObject(sb.spec)) {
				const got = views ?? (typeof sb.project === "string" ? await fetchViews(sb.project) : "sb: the train todo names no project");
				if (typeof got === "string") refusals.push(got);
				else {
					views = got;
					refusals.push(...receiptRefusals((sb.spec.cars as CarRow[]) ?? [], String(sb.app), got, forwardsOf(ctx.sessionManager.getBranch(), fieldsOf, got), budgetOf(ctx, String(sb.app), { project: sb.project, code: sb.train })));
				}
			}
			if (refusals.length) return batch ? refusals.map((r) => r.replace(/^sb: /, `sb: tasks[${effect.item}]: `)) : refusals;
		}
		return [];
	}
	/** For each car of a manifest: the slip's `coordinator` is the session a tower's forward on this branch names as its sender, and the car's `received` notice is told or escalated. */
	function receiptRefusals(cars: readonly CarRow[], app: string, views: CarView[], forwards: ReturnType<typeof forwardsOf>, budgeted: boolean | string): string[] {
		if (typeof budgeted === "string") return [budgeted];
		return cars.flatMap((car) => {
			const ticket = car.tickets[0] ?? "?", sent = forwardsFor(forwards, car.head);
			const own = sent.length === 0 ? [`sb: car ${ticket} has no forward by the tower on this branch: a car slip reaches the integrator as the tower's forward, whose header names its sender (fwd-from)`]
				: sent.some((f) => f.from === car.coordinator) ? [] : [coordinatorWord(ticket, car.coordinator, sent.at(-1)!.from)];
			const block = forwardedSlip(forwards, car.head, app), slip = block ? parseSlip(block) : undefined;
			const bad = receiptRisk(slip?.fields.risk, car.head, car.risk, budgeted, currentLife(views, app, car.head)?.file.retained);
			return [...own, ...(slip?.problems ?? []), ...(bad ? [`sb: car ${ticket}: ${bad}`] : []), ...receivedTold(views, { app, head: car.head, ticket })];
		});
	}
	/** A car's acceptance is what the checked evidence shows; the yard states it from there (TB-F003), so a todo that carries a word of its own about it is refused. */
	const claimedRefusals = (cars: readonly CarRow[]): string[] => cars.flatMap((car) => (car.accepted !== undefined || car.unverified !== undefined ? [`sb: car ${car.tickets[0]}: accepted is set by Straw Boss from the checked evidence; leave accepted and unverified out of the car`] : []));
	/** `train check --accept` on each car's evidence, with the kinds the app requires: the evidence is complete for what the file says and for what the app asks, names the car's head, and asks the train for nothing (§5.2, §5.4). */
	function evidenceRefusals(cars: readonly CarRow[], ctx: Ctx, app: string, appAccept: readonly string[]): string[] {
		const out: string[] = [], read = readText(ctx);
		for (const car of cars) {
			if (car.accept.trim().toLowerCase() === "none") { out.push(...checkAcceptRef("none", appAccept).map((r) => `sb: car ${car.tickets[0]}: ${r.replace(/^sb: /, "")}`)); continue; }
			const text = read(car.accept);
			if (text === undefined) { out.push(unreadEvidence(car.tickets[0], car.accept)); continue; }
			const options: EvidenceOptions = { appAccept, head: car.head, exists: (path) => existsSync(expand(path, ctx)), isAncestor: isAncestorIn(ctx, app) };
			out.push(...checkEvidence(text, options));
		}
		return out;
	}
	/** The acceptance of the integrator's cars as the code reads it now (TB-F003): the app's requirement from apps.json and the evidence file through the reader the check above used; what cannot be read claims nothing. */
	function acceptorOf(ctx: Ctx): Acceptor {
		const read = readText(ctx), configs = new Map<string, AppIntegration>();
		return (car, app) => {
			if (!configs.has(app)) configs.set(app, readAppIntegration(appsDir(ctx), app));
			const config = configs.get(app)!;
			if (!config.ok) return { unverified: true };
			return acceptanceOf(car.accept, car.accept.trim().toLowerCase() === "none" ? undefined : read(car.accept), { appAccept: config.accept, head: car.head, exists: (path) => existsSync(expand(path, ctx)), isAncestor: isAncestorIn(ctx, app) });
		};
	}

	// ---- monitor calls

	/**
	 * Why a run would not count, told before it starts: an assemble that removes cars passes only on the sb server's word of them (`passRefusals`), and the evidence of a run lives only as long as this process. Train 2026-12-31-iq ran its
	 * round 2 to the end while the server refused this session, could not complete the step, and lost the run with its process. Only an answer that refuses counts: a server that does not answer now may answer at the end.
	 */
	async function uncounted(input: Json, ctx: Ctx, me: TrainId): Promise<string | undefined> {
		const id = Number(/#(\d+) /.exec(typeof input.description === "string" ? input.description : "")?.[1]), sb = sbOf(rowsOfSnapshot(snapshotOfBranch(ctx.sessionManager.getBranch())).rows.find((r) => r.id === id));
		if (sb?.kind !== "assemble" || !removedTickets(sb).length || !env.cars) return undefined;
		try { await env.cars.read(me.project); return undefined; } catch (error) {
			return (error as { refused?: unknown }).refused === true ? `sb: a run of step #${id} would not count now: it removes cars, so it passes only with the sb server's word of them, and the server refuses this session (${(error as Error).message}). Start it once train_car and this read work; if they stay refused, tell the tower (call_tower why=blocked)` : undefined;
		}
	}
	function monitorCall(event: Json, input: Json, ctx: Ctx, me: TrainId): string | undefined {
		if (input.herdrPaneId !== undefined) return "sb: a train's monitor runs a step's command; herdrPaneId is refused";
		const generic = GENERIC(me.code), found = /^train (\S+) #(\d+) (\S+)$/.exec(typeof input.description === "string" ? input.description.trim() : "");
		if (!found || (found[1] !== shortCode(me.code) && found[1] !== me.code) || typeof input.command !== "string") return generic;
		const id = Number(found[2]), { rows } = rowsOfSnapshot(snapshotOfBranch(ctx.sessionManager.getBranch())), row = rows.find((r) => r.id === id), sb = sbOf(row);
		if (!row || !sb || sb.kind !== found[3]) return generic;
		const blocked = gated(me, row.id, sb.kind);
		if (blocked) return blocked;
		if (row.status !== "in_progress") return `sb: step #${id} is ${row.status}; a monitor starts only for an in_progress step`;
		const round = rows.flatMap((r) => { const s = sbOf(r); return s && Number.isInteger(s.round) ? [s.round as number] : []; }).reduce((top, r) => Math.max(top, r), 1);
		const app = typeof sb.app === "string" ? sb.app : "unknown";
		const refusals = validateStep(sb, { status: "in_progress", id, expect: { project: me.project, app, train: me.code, round } });
		if (refusals.length) return refusals[0];
		const check = (sb.spec as Json).check as Json;
		if (check.type !== "run") return `sb: step #${id} is a ${String(check.type)} check; a monitor runs a run check`;
		if (input.command !== check.run) return `sb: step #${id} runs ${JSON.stringify(check.run)}, not this command`;
		const running = book.active(id);
		if (running) return `sb: step #${id} already has a running monitor (#${running.monitor ?? "starting"})`;
		const text = frozenText(sb);
		let file: string;
		try { file = freezeStep(env.stateDir, me.project, me.code, id, text); } catch (error) { return `sb: step #${id} cannot be frozen: ${(error as Error).message}`; }
		// Rewritten in place (spike (b)): pi hands this same object to the tool, with no new validation, so the types stay and `description` is left alone.
		input.command = gateCommand(env.node, env.cli, file);
		input.timeout = Math.max(MIN_TIMEOUT_MS, typeof input.timeout === "number" && Number.isFinite(input.timeout) ? input.timeout : 0);
		book.begin({ step: id, session: env.session().id, frozen: createHash("sha256").update(text).digest("hex"), command: input.command as string, description: String(input.description), call: String(event.toolCallId) });
		return undefined;
	}

	// ---- the files

	/** The board of this train, or the yard of this integrator, from the todo list after a call; a failure to write is told once and never fails the call. */
	function publish(rows: Row[], ctx: Ctx) {
		const me = env.train();
		try {
			if (me) {
				const info = manifestOf(ctx), steps = rows.flatMap((r) => { const s = sbOf(r); return s ? [s] : []; });
				const app = String(steps.find((s) => typeof s.app === "string")?.app ?? info?.app ?? "unknown");
				const removed = new Set(steps.flatMap((s) => (isObject(s.spec) && Array.isArray(s.spec.removed) ? (s.spec.removed as Json[]).map((r) => String(r.ticket)) : [])));
				const left = new Set(info?.leftOut.map((l) => l.ticket));
				const cars = (info?.cars ?? []).flatMap((c) => (c.row && !removed.has(c.ticket) && !left.has(c.ticket) ? [c.row] : []));
				const file = boardPath(env.stateDir, me.project, me.code), existing = readBoard(file);
				const read = others(me.project), load = env.load ? env.load() : { now: loadavg()[0]!, cores: availableParallelism() };
				const waits = (s: BoardStep): Wait[] => {
					if ("error" in read) return [];
					const own: TrainFacts = { project: me.project, code: me.code, state: "live", steps: [] };
					const fact: FactStep = { id: s.id, kind: s.kind, status: "in_progress", round: s.round, ...(s.holds ? { holds: s.holds } : {}), ...(s.load ? { load: s.load } : {}), ...(s.lock ? { lock: s.lock } : {}) };
					const w = stepWaits(own, fact, { trains: read.trains.filter((t) => t.code !== me.code), ...(load && s.load ? { load } : {}) });
					return w.filter((x) => !("lock" in x));
				};
				const heads = new Map((info?.cars ?? []).flatMap((c) => (c.head ? [[c.ticket, c.head] as const] : []))), board = buildBoard({ project: me.project, code: me.code, app, rows, cars, heads, writer: writer(), now: env.now(), ...(existing.ok && existing.board.clears ? { clears: existing.board.clears } : {}), waits: (s) => waits(s) });
				const written = capBoard(board);
				writeBoard(env.stateDir, written);
				publishStack(me, app, rows, written.updated, heads, existing.ok ? existing.board : undefined, "error" in read ? [] : read.trains);
			} else if (env.isMain() && env.duty() === "integrator") {
				const project = rows.map(sbOf).find((s) => s?.kind === "train")?.project;
				if (typeof project === "string") writeYard(env.stateDir, buildYard({ project, rows, writer: writer(), now: env.now(), acceptance: acceptorOf(ctx), sizing: app => { const cfg=readAppIntegration(appsDir(ctx),app); return cfg.ok ? cfg.sizing : undefined; } }));
			}
		} catch (error) {
			const text = `Straw Boss: the trainboard could not be written (${(error as Error).message}); the train goes on, and other trains cannot see it`;
			if (!toldBoard.has(text)) (toldBoard.add(text), env.tell(text, "warning"));
		}
	}

	/** The train's `stack.json` at the same publish as its board, with the board's `updated` (stacked trains §2); a separate write, whose failure is told once and fails nothing. */
	function publishStack(me: TrainId, app: string, rows: Row[], updated: string, heads: ReadonlyMap<string, string>, before: { updated: string; round: number } | undefined, trains: readonly TrainFacts[]) {
		try {
			const prior = readStack(env.stateDir, me.project, me.code), existing = before && isCurrent(prior, before) ? prior : undefined;
			writeStack(env.stateDir, me.project, me.code, stackOf({ app, updated, rows, manifestHeads: heads, bookHeads, ...(existing ? { existing } : {}), base: (code) => trains.find((t) => t.code === code) }));
		} catch (error) {
			const text = `Straw Boss: the train's stack.json could not be written (${(error as Error).message}); no train can stack on it`;
			if (!toldBoard.has(text)) (toldBoard.add(text), env.tell(text, "warning"));
		}
	}

	// ---- pi

	/** The refusals of a `todo` call, judged on the list `state` gives, whichever path asks: the tool_call of rpiv-todo's call, or pi-todo-ledger's check. */
	async function todoReasons(input: Json, ctx: Ctx, state: TodoState, after?: readonly unknown[]): Promise<string[]> {
		const me = env.train();
		try {
			if (!me && env.pending?.()) return [UNSETTLED];
			if (input.action === "import") {
				if (me) return ["sb: a train's list is never imported"];
				if (!env.isMain() || !after) return []; // only the ledger supports import; its check, not tool_call, receives the list
				// An append (a move file's tasks, docs/specs/2026-11-30-boss-fork.md) is judged on what it appends: the tasks from the list's next id on, never those already in it. Its train todos must be of the
				// project of the train todos the list holds, as a create of one must (integratorTodo): a train of another project is another integrator's.
				const held = input.append === true ? state().rows.map(sbOf).find((s) => s?.kind === "train")?.project : undefined;
				let project = typeof held === "string" ? held : undefined, carried = false;
				for (const t of input.append === true ? after.filter((t) => isObject(t) && (t.id as number) >= state().nextId) : after) {
					if (!isObject(t) || !isObject(t.metadata) || t.metadata.sb === undefined) continue;
					if (env.duty() !== "integrator") return [NOT_INTEGRATOR];
					const sb = t.metadata.sb, refusals = trainRefusals(sb, ctx, t.status as string, t.id as number, project, "import", t.handedOver);
					if (refusals.length) return refusals;
					if (isObject(sb) && typeof sb.project === "string") (project = sb.project, carried = true);
				}
				return carried ? contractRefusal() : [];
			}
			const integrators = !me && env.isMain() && (hasSb(input) || changesTrainTodo(input, state));
			const reasons = me ? await trainTodo(input, ctx, me, state) : integrators ? (env.duty() === "integrator" ? await integratorTodo(input, ctx, state) : [NOT_INTEGRATOR]) : [];
			// The skills the prompts follow must be the ones they assume; a call that changes nothing (a todo read) is let through.
			const mutates = input.action === "create" || input.action === "update" || input.action === "delete" || input.action === "clear";
			return !reasons.length && mutates && (me || integrators) ? contractRefusal() : reasons;
		} catch (error) {
			return [couldNot(error)];
		}
	}
	async function monitorReasons(event: Json, input: Json, ctx: Ctx): Promise<string[]> {
		const me = env.train();
		try {
			if (!me && env.pending?.()) return [UNSETTLED];
			if (!me) return [];
			const reason = await uncounted(input, ctx, me) ?? monitorCall(event, input, ctx, me); // the wait comes first: nothing is awaited between the look for a running monitor and its entry in the book
			return reason ? [reason] : contractRefusal();
		} catch (error) {
			return [couldNot(error)];
		}
	}
	/**
	 * A move batch (pi-todo-ledger 0.12.0; MOVE-F005, docs/specs/2026-11-30-boss-fork.md) under the rules a removal already has: a train's list is never imported and never moves, and a main keeps what the train holds,
	 * judged on the whole batch (train/moves.ts). Everything else passes, as the delete of a plain todo does; a todo whose child still runs is the live-child guard's (`sb-fork`, forkmain.ts).
	 */
	function moveReasons(change: LedgerChange): string[] {
		if (env.train()) return [TRAIN_STAYS];
		if (env.pending?.()) return [UNSETTLED];
		return env.isMain() ? heldInMove(change) : [];
	}
	const contractRefusal = (): string[] => { const contract = contractNow(); return contract && !contract.ok ? [contract.refusal] : []; };
	// A guard that fails does not let the call through: the train's checks are enforcement.
	const couldNot = (error: unknown) => `sb: the train guard could not check this call (${(error as Error).message}); try again`;

	// ---- pi-todo-ledger (todoledger.ts): sb's rules as its guard, with the context of each session sb saw last (its contract §4: a change names the session, not its branch)

	let ledger = false;
	const seen = new Map<string, Ctx>();
	const remember = (ctx: Ctx) => {
		try {
			const id = ctx.sessionManager.getSessionId?.();
			if (typeof id === "string" && id) seen.set(id, ctx);
		} catch {} // a replaced session's context throws: the next one is remembered at its own start
	};
	/** The ledger's `check`: the call's `params` on the list `before` it, the same rules the tool_call path runs; a noop update (a status said again after a /reload) is judged too, so a step's start is known again. */
	async function ledgerCheck(change: LedgerChange): Promise<string | undefined> {
		ledger = true;
		if (env.train() && abort.refusal()) return abort.refusal();
		if (env.train()) abort.worked();
		if (!isObject(change) || !isObject(change.params) || !Array.isArray(change.before) || !Array.isArray(change.after)) return "sb: the train guard got a change it cannot read; try again";
		if (change.op === "move") return moveReasons(change).join("\n") || undefined;
		const known = typeof change.sessionId === "string" ? seen.get(change.sessionId) : undefined;
		const ctx: Ctx = { cwd: typeof change.cwd === "string" ? change.cwd : known?.cwd, sessionManager: { getBranch: () => { if (!known) throw new Error(`sb has not seen session ${String(change.sessionId)}`); return known.sessionManager.getBranch(); } } };
		const reasons = await todoReasons(change.params, ctx, () => rowsOfSnapshot({ tasks: change.before, nextId: nextIdOf(change.before, change.after) }), change.after);
		return reasons.length ? reasons.join("\n") : undefined;
	}
	const register = () => pi.events?.emit?.(GUARD_EVENT, { v: 1, id: LEDGER_GUARD_ID, imports: true, moves: true, check: ledgerCheck });
	register(); // a ledger that loaded first hears it now; one that loads later asks with todo:ready
	pi.events?.on(READY_EVENT, (d) => {
		if (!isObject(d) || d.v !== 1) return;
		ledger = true;
		register();
	});
	// A ledger that loaded first restores the list at session_start. Its phases name a step whose runner check is shown while the step is still open (train/runnercheck.ts), for the minute look.
	const shown = new Map<string, Map<string, StepPhase>>(), told = new Set<string>();
	/** The trains whose departure sb wrote in this list (server/cartodos.ts), so the yard follows a write no todo call made. */
	let left = "";
	pi.events?.on(CHANGED_EVENT, (d) => {
		if (!isObject(d) || d.v !== 1) return;
		ledger = true;
		if (typeof d.sessionId !== "string") return;
		if (env.train()) return void mergeShown(shown.get(d.sessionId) ?? (shown.set(d.sessionId, new Map()), shown.get(d.sessionId)!), d);
		const { rows } = rowsOfSnapshot(d), now = rows.filter((r) => r.handedOver !== undefined && sbOf(r)?.kind === "train").map((r) => r.id).join(","), ctx = seen.get(d.sessionId);
		if (now !== left && ctx) ((left = now), publish(rows, ctx));
	});
	pi.on("session_start", (_event, ctx) => remember(ctx));
	pi.on("session_tree", (_event, ctx) => remember(ctx));

	pi.on("tool_call", async (event, ctx) => {
		remember(ctx);
		const input = event.input, refusal = abort.tool(String(event.toolName), input, ctx.sessionManager);
		if (refusal) return { block: true, reason: refusal } satisfies Block;
		if (!isObject(input)) return undefined;
		const reason = env.isMain() && releaseRefusal(env.duty(), String(event.toolName), input);
		if (reason) return { block: true, reason } satisfies Block;
		if (event.toolName === "call_tower") return departure(input, ctx);
		let reasons: string[];
		// Beside the ledger, a train's steps register their check as sb's runner check before the tool sees the call (train/runnercheck.ts).
		if (event.toolName === "todo" && ledger && env.train()) { const refused = withRunnerChecks(input, (id) => ((row) => row !== undefined && isStep(row))(rowsOfSnapshot(snapshotOfBranch(ctx.sessionManager.getBranch())).rows.find((r) => r.id === id))); if (refused.length) return { block: true, reason: refused.join("\n") } satisfies Block; }
		if (event.toolName === "MonitorCreate") reasons = await monitorReasons(event, input, ctx);
		else if (event.toolName === "todo" && !ledger) reasons = await todoReasons(input, ctx, () => rowsOfSnapshot(snapshotOfBranch(ctx.sessionManager.getBranch())));
		else return undefined; // beside the ledger, its guard judges the todo call
		return reasons.length ? ({ block: true, reason: reasons.join("\n") } satisfies Block) : undefined;
	});
	/**
	 * The integrator's departure (manifestslips.ts): a `call_tower` with why=shared whose message is a train manifest goes out with every car's forwarded slip appended, rewritten in place as a run step's command is (pi hands the tool this same
	 * object); a manifest that cannot carry them is refused and nothing is sent.
	 */
	async function departure(input: Json, ctx: Ctx): Promise<Block> {
		if (input.why !== "shared" || typeof input.message !== "string" || env.train() || !env.isMain() || env.duty() !== "integrator") return undefined;
		const id = trainFromRequest(input.message);
		if ("refusal" in id) return undefined;
		// The book says which car ended before the open (TCR-F003); a guard that cannot read it sends nothing.
		const views = await fetchViews(id.project, "which cars of the manifest ended, so the manifest is not sent");
		if (typeof views === "string") return { block: true, reason: views };
		try {
			const entries = ctx.sessionManager.getBranch(), out = manifestWithSlips(input.message, rowsOfSnapshot(snapshotOfBranch(entries)).rows, entries, views, app => budgetOf(ctx, app), appsDir(ctx));
			if (out && "refusal" in out) return { block: true, reason: out.refusal };
			// A car whose `needs:` the needed app's auto target does not run yet, or cannot say now, holds the departure (todo #254); it stays received.
			const needs = out ? await slipNeeds(manifestBlocks(out.message).blocks, appsDir(ctx), env.versions) : { refusals: [], held: [] }, word = [...needs.refusals, ...needs.held];
			if (word.length) return { block: true, reason: `${word.join("\n")}\nsb: the manifest is not sent: take the car off the train todo, or call again once it is deployed` };
			if (out) input.message = out.message;
			return undefined;
		} catch (error) {
			return { block: true, reason: `sb: the train guard could not check this manifest (${(error as Error).message}); try again` };
		}
	}
	/** Whether a todo call carries a `metadata.sb`, in its own metadata or in a batch's. */
	function hasSb(input: Json): boolean {
		const meta = (m: unknown) => isObject(m) && m.sb !== undefined;
		return meta(input.metadata) || (Array.isArray(input.tasks) && input.tasks.some((t) => isObject(t) && meta(t.metadata)));
	}
	/** Whether an update reaches a `train` todo of the integrator's list, whatever metadata it carries: completing one needs its result too. */
	function changesTrainTodo(input: Json, state: TodoState): boolean {
		if (input.action !== "update") return false;
		const { rows } = state();
		return sbOf(rows.find((r) => r.id === input.id))?.kind === "train";
	}
	pi.on("tool_result", (event, ctx) => {
		if (event.toolName === "MonitorCreate" && event.isError === true && typeof event.toolCallId === "string") book.failedToStart(event.toolCallId);
		if (event.toolName !== "todo" || event.isError === true || (isObject(event.input) && event.input.action === "help") || (!env.train() && !env.isMain())) return;
		publish(rowsOfSnapshot(snapshotOfBranch(ctx.sessionManager.getBranch()) ?? (!ledger ? legacyDetails(event.details) : undefined)).rows, ctx);
	});
	pi.on("turn_end", (_event, ctx) => {
		if (!env.train() && !env.isMain()) return;
		const { rows } = rowsOfSnapshot(snapshotOfBranch(ctx.sessionManager.getBranch()));
		if (rows.some(isStep)) publish(rows, ctx);
	});
	pi.events?.on("monitor:started", (d) => isObject(d) && book.started(d));
	pi.events?.on("monitor:output", (d) => isObject(d) && book.output(d));
	pi.events?.on("monitor:finished", (d) => { const me = env.train(); if (isObject(d) && me && d.reason !== "displaced") book.finished(d, me.code); }); // displaced: another pi watches it now, and it may still run
	// The normal onDone wins. One minute after a run actually ended, the train's minute look can recover a missed wake; it neither polls the command nor certifies the step.
	function remind(ctx: Ctx, send: (text: string) => void) {
		const me = env.train();
		if (!me) return;
		let session: string | undefined;
		try { session = ctx.sessionManager.getSessionId?.(); } catch { /* a replaced session */ }
		const next = [...((session && shown.get(session)) || new Map<string, StepPhase>()).values()].find((p) => !told.has(p.uid));
		if (next) return void (told.add(next.uid), send(`Train #${next.id} ${next.kind}: the ledger shows its check (sb's outcome passed) while the step is still open. Complete it with its result and start the next eligible step.`));
		if (!book.runs.some(r => r.endedAt !== undefined && !r.nudged)) return;
		const { rows } = rowsOfSnapshot(snapshotOfBranch(ctx.sessionManager.getBranch()));
		for (const row of rows) {
			const sb = sbOf(row);
			if (row.status !== "in_progress" || !sb || sb.train !== me.code || sb.project !== me.project || sb.kind === "hold") continue;
			const run = book.runs.findLast(r => r.step === row.id);
			if (!run || run.session !== env.session().id || run.endedAt === undefined || run.nudged || env.now() - run.endedAt < 60_000 || run.frozen !== specHash(sb)) continue;
			send(`Train #${row.id} ${String(sb.kind)} is still in progress. Monitor #${run.monitor} ended (${run.state}). Check its evidence, record the result and start the next eligible step.`);
			run.nudged = true; return;
		}
	}
	return { book, manifestOf, remind, acceptsAbort: abort.accepts };
}
export type TrainGuard = ReturnType<typeof createTrainGuard>;

/** Local signs, known at once and before Herdr answers, that this session may be a train: it was started as one, its saved entry names one, or its pane's role record does. A sign proves nothing by itself; it only closes the guard until the role is settled. */
export function signsOfTrain(env: NodeJS.ProcessEnv, entries: readonly unknown[], recorded: TrainId | undefined): boolean {
	if (env.STRAW_BOSS_ROLE === TRAIN || recorded !== undefined) return true;
	return entries.some((e) => isObject(e) && e.type === "custom" && e.customType === ENTRY && isObject(e.data) && trainFromToken(e.data.train && trainToken(e.data.train as TrainId)) !== undefined);
}

/** Takes the signs once per start and holds them in `s.trainSign` (SB4R-F001): the guard reads this copy, so a role record moved away or put back mid-window changes nothing. Registered before every other session_start handler, so the copy exists before any of them awaits. */
export function registerTrainSigns(kit: Kit, roles: Pick<Roles, "trainOf">): void {
	const { s, cfg } = kit;
	(kit.pi as unknown as { on(event: string, handler: (event: unknown, ctx: { sessionManager: { getBranch(): readonly unknown[]; getSessionFile(): string | undefined } }) => unknown): void }).on("session_start", (event, ctx) => {
		s.startedAt = (event as { reason?: string }).reason === "reload" ? undefined : cfg.now(); // here, since the handlers after this one may wait for Herdr
		s.file = ctx.sessionManager.getSessionFile();
		const { paneId, tabId, workspaceId } = where(cfg.env);
		s.trainSign = signsOfTrain(cfg.env, ctx.sessionManager.getBranch(), roles.trainOf({ paneId, tabId, workspaceId }));
	});
}

/** The guard of this session, unless the merge train is off (§14.8: with it off nothing of this loads). */
export function registerTrainGuard(kit: Kit, cars: CarSource | undefined, mainDuty: MainDuty): TrainGuard | undefined {
	const { s, cfg } = kit;
	if (integrationOff(cfg.env, kit.guiDir)) return undefined;
	return createTrainGuard(kit.pi as unknown as GuardPi, {
		stateDir: kit.guiDir, train: () => (s.isTrain ? s.train : undefined), pending: () => !s.isTrain && !s.trainSettled && s.trainSign, isMain: () => kit.role() === "main", duty: () => mainDuty.now(), session: () => ({ id: kit.me(), ...(s.at?.paneId ? { pane: s.at.paneId } : {}) }), now: () => cfg.now(),
		node: process.execPath, cli: serverCli(), home: homedir(), tell: kit.tell, ...(cars ? { cars } : {}),
		contract: () => checkContract((kit.pi as { getCommands?(): readonly SkillCommand[] }).getCommands?.()),
	});
}
