import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { availableParallelism, devNull, homedir, loadavg, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { execFileSyncExe } from "../exe.mjs";
import { handoffText } from '../train/handoff.ts';
import { checkAcceptRef, checkCar, checkEvidence, missingSlipFields, parseAppAccept, parseSlip } from "../train/accept.ts";
import { ancestorIn, readInput } from "../train/acceptfile.ts";
import { archivedCar, archiveIndex, namedTrain, readArchived, readTrain } from "../train/archive.ts";
import { departedApp, departureFile } from "../train/departure.ts";
import { evidencePath } from "../train/evidencepath.ts";
import { type Fetched, slipNeeds, type VersionSource } from "../train/needscheck.ts";
import { appsPlaces, carRepos, enclosingAppsDir, openRefusal, projectAppsDir, readAppIntegration } from "../train/appsconfig.ts";
import { type Board, type BoardEnd, boardPath, boardState, endOf, readEnd, writeEnd, MAX_TRAINS, trainboardDir, factsOf, hasEnded, MAX_CLEARS, readBoard, readStackFile, readTrainboards, readUnwrittenClears, STALE_MS, UNWRITTEN_CLEARS, type Writer, writeBoard, writeUnwrittenClears } from "../train/board.ts";
import { compareCodes, isCode, isName, isObject, SHA_RE, shortCode, validateStep } from "../train/spec.ts";
import type { StackFile } from "../train/stackfile.ts";
import { endOf as carEnd, noticeStatus, stateLine, type Attempt } from "../train/cars.ts";
import { type CarListing, carsFolderOk, listCars, MAX_CAR_FILES } from "../trainboard.ts";
import { holding, loadLimit, stepWaits, type FactStep, type TrainFacts, type Wait, waitMessage } from "../train/waits.ts";
import { writeStack } from "../train/stack.ts";
import { gateDeps, type GateDeps, type GateFile, readGate, runGate, writerAlive } from "./traingate.ts";
import { plain } from "./operatesanitize.ts";
import { heldLocks, holderAlive, lockDirOf } from "./trainlock.ts";
import { hostFor } from "../hostpick.ts";
import type { Pane } from "../herdrmodel.ts";
import { coreHolder, paneRows } from "../sbcore/facts.ts";
import type { Opened } from "../opener.ts";
import { TRAIN, type TrainId, trainFromToken } from "../trainrole.ts";
import { slotOf } from "./record.ts";
import { trainOpenOf } from "./towerstore.ts";
import { archiveCommand } from "./archivecli.ts";
import { waitsCommand } from "./carwaits.ts";
import { ownFile } from "../netdata.ts";

// The `train` commands of cli.mjs (docs/specs/2026-11-07-train-workers.md §9.2): `gate` (traingate.ts), `check`, `status`, `clear`, `end`. Kept out of cli.ts (procscli.ts is the model). Exit codes: `gate` as the wrapper
// says (0, 1, 3, 143); `check` 0 when nothing is refused and 2 when something is (a usage error is 2 too); `status` 0 (`--watch` runs until it is killed, and ends with 1 when its stdout closes or fails); `clear` and `end` 0 done, 1 refused (the train's state does not allow it), 2 usage.

export interface TrainIo {
	clashQueue?(project:string):Promise<import('./procscli.ts').Asked>;
	out(text: string): void;
	err(text: string): void;
	env: NodeJS.ProcessEnv;
	/** The state folder (`<state>/trainboard/…`, and `<state>/locks/…`: the locks are the computer's, whichever slot asks). */
	stateDir: string;
	cwd?: string;
	now?: () => number;
	alive?: (writer: Writer) => boolean;
	/** Whether a step's wrapper still runs, by the pid and start time its gate file names (trainlock.ts `holderAlive`): replaced by tests. */
	stepAlive?: (holder: Pick<GateFile, "pid" | "started" | "birth">) => boolean;
	/** Herdr's pane list, every workspace's (the slot's socket by default): whether an unwritten train's session is live. Replaced by tests. */
	panes?: () => Promise<Pane[]>;
	/** The newest open of a train in the towers' opener ledgers (towerstore.ts `trainOpenOf`): the pane and session it was opened in. Replaced by tests. */
	openOf?: (project: string, code: string) => Pick<Opened, "pane" | "main"> | undefined;
	user?: string;
	/** `git merge-base --is-ancestor` in `cwd` (in the app's own repository when the app is a submodule of the project), and whether a file is there: replaced by tests. */
	isAncestor?: (older: string, newer: string) => boolean;
	/** The version a needed app's target runs (`needs:`, train/needscheck.ts `fetchVersion`): replaced by tests. */
	versions?: (source: VersionSource) => Promise<Fetched>;
	/** Whether git knows a commit, and the tip of a branch on origin, for a slip's head (A5): replaced by tests. */
	hasCommit?: (sha: string) => boolean;
	remoteTip?: (branch: string) => { sha: string } | { none: true } | { error: string };
	exists?: (path: string) => boolean;
	load?: () => { now: number; cores: number } | undefined;
	gate?: Partial<GateDeps>;
	/** The wait between the looks of `status --watch`, and what ends it (a kill ends it otherwise). */
	sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
	signal?: AbortSignal;
	/** Where `status --watch` writes its lines when given (cli.ts gives stdout): a write it holds back is waited for (`drain`), and a pipe that closes or fails ends the watch. */
	stream?: Pick<NodeJS.EventEmitter, "once" | "off"> & { write(text: string): boolean };
}

const usage = (io: TrainIo, text: string) => (io.err(`${text}\n`), 2);

export async function runTrain(flags: Record<string, string | true>, io: TrainIo): Promise<number> {
	switch (flags.sub) {
		case 'clash': return (await import('./clashcli.ts')).clashCli(flags,io);
		case "gate": return typeof flags.spec === "string" ? runGate(flags.spec, gateDeps(io.env, { out: (line) => io.out(`${line}\n`), ...io.gate })) : usage(io, "train gate needs --spec <file>");
		case "check": return await check(flags, io);
		case "status": return status(flags, io);
		case "notices": return notices(flags, io);
		case "clear": return await clear(flags, io);
		case "end": return await end(flags, io);
		case "archive": return flags.on === true && flags.off === true ? usage(io, "--on or --off, not both") : await archiveCommand(flags, io);
		case "waits": return await waitsCommand(flags.json === true, io);
	}
	return usage(io, "train needs gate, check, status, clear, end, notices, archive or waits");
}

// ---- check

async function check(flags: Record<string, string | true>, io: TrainIo): Promise<number> {
	const cwd = io.cwd ?? process.cwd();
	if ((flags.step === undefined) === (flags.accept === undefined)) return usage(io, "train check needs --step <spec.json> or --accept <file> (with --app, --slip, and --app-accept, which only adds to the app's integration.accept in apps.json), one of them");
	if (flags.step !== undefined && (flags["app-accept"] !== undefined || flags.slip !== undefined || flags.app !== undefined)) return usage(io, "--app, --app-accept and --slip go with --accept");
	if (flags.accept === undefined && flags.slip !== undefined) return usage(io, "--slip goes with --accept");
	const evidenceFile = (path: string) => evidencePath(path, cwd, homedir());
	const read = (flag: string) => {
		try {
			return { text: readInput(flag === "accept" ? evidenceFile(String(flags[flag])) : resolve(cwd, String(flags[flag]))) };
		} catch (error) {
			return { refusal: `sb: cannot read --${flag} ${String(flags[flag])}: ${(error as Error).message}` };
		}
	};
	const refusals: string[] = [];
	if (flags.step !== undefined) {
		const input = read("step");
		if (input.refusal) refusals.push(input.refusal);
		else {
			let value: unknown;
			try {
				value = JSON.parse(input.text!);
			} catch (error) {
				value = undefined;
				refusals.push(`sb: the step file is not JSON (${(error as Error).message})`);
			}
			// The file may be the todo's whole metadata (`{ "sb": … }`) or `metadata.sb` itself.
			if (value !== undefined) refusals.push(...validateStep(isObject(value) && isObject(value.sb) && value.spec === undefined ? value.sb : value));
		}
	} else {
		// `--accept none` is no evidence at all (the slip says `accept: none`): it is checked against what the app requires (`--app-accept`), and a file named `none` is read as `./none`.
		const none = typeof flags.accept === "string" && flags.accept.trim().toLowerCase() === "none";
		const accept: { text?: string; refusal?: string } = none ? {} : read("accept"), slip = flags.slip !== undefined ? read("slip") : undefined;
		const list = typeof flags["app-accept"] === "string" ? String(flags["app-accept"]).split(",").map((k) => k.trim()).filter(Boolean) : [];
		const setting = parseAppAccept(list);
		if (accept.refusal) refusals.push(accept.refusal);
		if (slip?.refusal) refusals.push(slip.refusal);
		if (!setting.ok) refusals.push(setting.refusal);
		const parsed = slip?.text !== undefined ? parseSlip(slip.text) : undefined, fields = parsed?.fields;
		if (parsed) try { handoffText(parsed.fields.handoff, parsed.then); } catch (error) { refusals.push((error as Error).message); }
		if (fields) refusals.push(...missingSlipFields(fields));
		// An open deploy note can swallow a required field and prevent checkCar from running.
		if (refusals.length && parsed && !Array.isArray(parsed.deploy) && !refusals.includes(parsed.deploy.refusal)) refusals.unshift(parsed.deploy.refusal);
		if (!none && fields?.accept && (fields.accept.toLowerCase() === "none" || evidenceFile(String(flags.accept)) !== evidenceFile(fields.accept))) refusals.push(`sb: --accept ${flags.accept} differs from slip accept: ${fields.accept}`);
		// What the app requires is the file's (TB-F001): the project's apps.json, for the app `--app` names, else the slip's `car:` (or `app:`), else the evidence's `car.app`. `--app-accept` can only add to it. The file is the
		// repository's main checkout's, from any worktree (appsconfig.ts). When there is none, a named app could not be checked, and the check says so instead of ok (0.77.3); with no app named, the flag alone is checked. The file's
		// refusals are the train open's own (`openRefusal`, appsconfig.ts `validateApps`), so the check and the open cannot disagree.
		// Where git answers about the car's commits: `cwd`, or the app's own repository when the app is one (a submodule of the project, `carRepos`; 0.80.1).
		let required: string[] = setting.ok ? setting.accept : [], repos = [cwd];
		if (!accept.refusal && !slip?.refusal && setting.ok) {
			const app = typeof flags.app === "string" ? flags.app : fields ? fields.car : evidenceApp(accept.text);
			// From an app's folder that is a repository of its own, the project's apps.json is in a folder above it (A6).
			const dir = projectAppsDir(cwd) ?? enclosingAppsDir(cwd);
			if (dir === undefined) {
				if (app) refusals.push(`sb: app ${app} could not be checked: ${noAppsWhere(cwd)}; run train check in the project's checkout`);
			} else {
				const config = app ? openRefusal(dir, app) : undefined, found = app ? readAppIntegration(dir, app) : { ok: false as const, refusal: "sb: the project has an apps.json, so name the app to check against: --app <name>" };
				if (config) refusals.push(config);
				else if (found.ok) {
					required = [...new Set([...required, ...found.accept])]; repos = carRepos(dir, app, cwd);
					if (fields?.car && fields.car !== app) refusals.push(`sb: --app ${app} differs from slip car: ${fields.car}`);
					if (found.sizing?.budget !== undefined && !fields) refusals.push('sb: this app has a budget; supply a slip with a risk: declaration at its head');
				}
				else refusals.push(found.refusal);
			}
		}
		if (!accept.refusal && !slip?.refusal && setting.ok && !refusals.length) {
			const exists = io.exists ?? ((path: string) => existsSync(evidenceFile(path)));
			const isAncestor = io.isAncestor ?? ancestorIn(repos);
			const options = { appAccept: required, exists, isAncestor };
			refusals.push(...(slip ? checkCar(slip.text!, accept.text, options) : none ? checkAcceptRef("none", required) : checkEvidence(accept.text!, options)));
			if (fields) {
				const heads = headRefusals(fields, repos, io);
				refusals.push(...heads.refusals);
				for (const warning of heads.warnings) io.err(`${warning}\n`);
				// The form asks for it (docs/specs/2026-12-23-car-settle.md); a slip without it is as good as before.
				if (parsed!.then === undefined) io.err("sb: note: the slip has no then: line. Add one then: <step> per acceptance step and handoff: <absolute path>, or then: none.\n");
			}
		}
	}
	// A slip's `needs:` (todo #254): a config that cannot answer refuses; a version not yet deployed, or not readable now, holds the car (exit 3), which a later check passes.
	const needs = flags.slip !== undefined && !refusals.length ? await slipNeeds(readInput(resolve(cwd, String(flags.slip))), projectAppsDir(cwd) ?? enclosingAppsDir(cwd), io.versions) : { refusals: [], held: [] };
	refusals.push(...needs.refusals);
	io.out(`${JSON.stringify({ ok: refusals.length === 0 && needs.held.length === 0, refusals, ...(needs.held.length ? { held: needs.held } : {}) })}\n`);
	return refusals.length ? 2 : needs.held.length ? 3 : 0;
}

// No prompt may hold the check: git's own and the credential manager's are off, and ssh runs in batch mode unless the caller set its own ssh command (F008).
const GIT_ENV = () => ({ ...process.env, GIT_GRAFT_FILE: devNull, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", ...(process.env.GIT_SSH_COMMAND === undefined ? { GIT_SSH_COMMAND: "ssh -o BatchMode=yes" } : {}) });

/** `git cat-file -e <sha>^{commit}` in any of the folders: whether git knows the commit there. */
const hasCommit = (repos: string[]) => (sha: string) => repos.some((at) => {
	try {
		execFileSyncExe("git", ["--no-replace-objects", "cat-file", "-e", `${sha}^{commit}`], { cwd: at, stdio: "ignore", timeout: 15_000, killSignal: "SIGKILL", env: GIT_ENV() });
		return true;
	} catch {
		return false;
	}
});

/** The tip of `branch` on `origin`, asked of the first folder (`git ls-remote`, at most 30 s): `none` when origin has no such branch, `error` when origin could not be asked. */
const remoteTip = (repos: string[]) => (branch: string): { sha: string } | { none: true } | { error: string } => {
	try {
		const out = String(execFileSyncExe("git", ["ls-remote", "origin", `refs/heads/${branch}`], { cwd: repos[0], stdio: ["ignore", "pipe", "pipe"], timeout: 30_000, killSignal: "SIGKILL", env: GIT_ENV(), encoding: "utf8" }));
		const line = out.split(/\r?\n/).find((l) => l.endsWith(`\trefs/heads/${branch}`));
		return line ? { sha: line.slice(0, line.indexOf("\t")).toLowerCase() } : { none: true };
	} catch (error) {
		const e = error as { stderr?: unknown; message?: string; signal?: string };
		return { error: e.signal === "SIGKILL" ? "no answer in 30 s" : (String(e.stderr ?? "").trim().split(/\r?\n/).at(-1) || e.message || "git failed").slice(0, 200) };
	}
};

/**
 * A slip's `head:` checked in git (0.80.17, A5): a commit git knows where the car's commits are (the app's own repository when it is one), and the tip of the slip's `branch:` on origin. An unknown commit and a tip that is another commit (or
 * no branch on origin) are refusals naming both; an origin that could not be asked (the network, no remote) is a warning, since the merge itself fetches again.
 */
function headRefusals(fields: Record<string, string>, repos: string[], io: Pick<TrainIo, "hasCommit" | "remoteTip">): { refusals: string[]; warnings: string[] } {
	const head = fields.head?.toLowerCase(), branch = fields.branch;
	if (!head || !SHA_RE.test(head) || !branch) return { refusals: [], warnings: [] };
	const where = repos.join(", ");
	if (!(io.hasCommit ?? hasCommit(repos))(head)) return { refusals: [`sb: slip head ${head} is not a commit git knows in ${where}: a mistyped head, or a branch not fetched (git fetch, then check the head the slip names)`], warnings: [] };
	const tip = (io.remoteTip ?? remoteTip(repos))(branch);
	if ("error" in tip) return { refusals: [], warnings: [`sb: warning: the tip of ${branch} on origin could not be read (${tip.error}); the slip's head ${head} was checked in git only`] };
	if ("none" in tip) return { refusals: [`sb: slip head ${head}: origin has no branch ${branch}; push the car's branch, or name the branch the head is on`], warnings: [] };
	return tip.sha === head ? { refusals: [], warnings: [] } : { refusals: [`sb: slip head ${head} is not the tip of ${branch} on origin, which is ${tip.sha}: push the branch, or name its tip in the slip`], warnings: [] };
}

/** Where `train check` looked for an apps.json and found none: the repository's main checkout, whose file every worktree of it reads (appsconfig.ts). */
const noAppsWhere = (cwd: string): string => `no apps.json at ${appsPlaces(cwd)}`;

/** The app an evidence file names (`car.app`), if it is one. */
function evidenceApp(text: string | undefined): string | undefined {
	try { const car = (JSON.parse(text ?? "null") as { car?: { app?: unknown } } | null)?.car; return typeof car?.app === "string" ? car.app : undefined; } catch { return undefined; }
}

// ---- status

export interface StepRow { id: number; kind: string; name: string; status: string; round: number; outcome?: string; waits: Wait[]; gate?: GateFile }
export interface TrainRow {
	project: string; app?: string; code: string; state: TrainFacts["state"]; reason?: string; session?: { id: string; pid: number; live: boolean }; round?: number; steps: StepRow[];
	cars: { tickets: string[]; branch: string; head: string; coordinator: string }[]; holds?: { lanes: string[]; targets: string[] };
	/** How `train end` ended it, when it did; `endProblem` when its `end.json` is there and was not taken. */
	end?: BoardEnd; endProblem?: string;
	/** Its `stack.json` while current (stacked trains §6). */
	stack?: StackFile;
}
/** A train by its code (`train`) and the finished ones of the archive besides the live (`finished`): neither is read unless it is asked for. */
export interface StatusAsk { project?: string; train?: string; finished?: boolean }
export interface Status { load?: { now: number; cores: number }; locks: { name: string; train: string; step: number; pid: number; since: string }[]; trains: TrainRow[]; truncated: boolean; unlisted: string[] }

const newestFirst = (a: { code: string }, b: { code: string }) => compareCodes(b.code, a.code);
/** The projects a lookup by code or of finished trains asks: the one named, else every project of the trainboards. */
const projectsAsked = (stateDir: string, project?: string): string[] => { if (project !== undefined) return isName(project) ? [project] : []; try { return readdirSync(trainboardDir(stateDir)).filter(isName).sort(); } catch { return []; } };
/** The trains a status asks for beside, or instead of, the live ones. */
function askedTrains(stateDir: string, ask: StatusAsk): ReturnType<typeof readTrainboards> {
	const live = readTrainboards(stateDir, ask.project !== undefined ? { project: ask.project } : {}), projects = projectsAsked(stateDir, ask.project);
	if (ask.train !== undefined) return { ...live, truncated: false, trains: isCode(ask.train) ? projects.flatMap((project) => readTrain(stateDir, project, ask.train!) ?? []) : [] };
	if (!ask.finished) return live;
	const known = new Set(live.trains.map((t) => `${t.project}/${t.code}`)), room = Math.max(0, MAX_TRAINS - live.trains.filter((t) => !hasEnded(t)).length);
	const left = projects.flatMap((project) => [...archiveIndex(stateDir, project).lines.values()].filter((l) => !known.has(`${project}/${l.code}`)).map((l) => ({ project, code: l.code })));
	// The finished ones of the live folder and of the archive are cut together, by code: a train that is being moved is not missed.
	const finished = [...live.trains.filter(hasEnded), ...left].sort(newestFirst), shown = new Set(finished.slice(0, room));
	return { ...live, truncated: live.truncated || finished.length > room, trains: [...live.trains.filter((t) => !hasEnded(t) || shown.has(t)), ...left.filter((t) => shown.has(t)).sort(newestFirst).flatMap((t) => readTrain(stateDir, t.project, t.code) ?? [])] };
}

/** Every live train on this computer from the trainboards, and what `ask` names besides: its state, its steps with the wait each is in and the wrapper's last word, the load now, and the locks held. */
export function trainStatus(io: Pick<TrainIo, "stateDir" | "now" | "alive" | "load">, ask: StatusAsk = {}): Status {
	const now = (io.now ?? Date.now)(), alive = io.alive ?? ((w: Writer) => writerAlive(w));
	const { trains: reads, truncated, unlisted } = askedTrains(io.stateDir, ask);
	// What a train waits on is asked of the live trains, whichever are shown.
	const opened = departedApp(io.stateDir), facts = reads.map((r) => factsOf(r, { now, alive, opened })), all = ask.train === undefined ? facts : readTrainboards(io.stateDir).trains.map((r) => factsOf(r, { now, alive, opened }));
	const load = (io.load ?? (() => ({ now: loadavg()[0]!, cores: availableParallelism() })))();
	const locks = heldLocks(lockDirOf(io.stateDir)).map(({ name, holder }) => ({ name, train: holder.train, step: holder.step, pid: holder.pid, since: holder.since }));
	const held = Object.fromEntries(locks.map((l) => [l.name, { train: l.train, step: l.step }]));
	const trains = reads.map((read, i): TrainRow => {
		const train = facts[i]!;
		if (!read.ok) return { project: read.project, code: read.code, state: "unreadable", reason: read.reason, steps: [], cars: [] };
		const { board } = read, steps = board.steps.map((s): StepRow => {
			const fact: FactStep = train.steps.find((x) => x.id === s.id) ?? { id: s.id, kind: s.kind, status: s.status, round: s.round, ...(s.holds ? { holds: s.holds } : {}), ...(s.load ? { load: s.load } : {}), ...(s.lock ? { lock: s.lock } : {}) };
			const gate = s.status === "in_progress" ? readGate(join(dirname(read.file), `gate-${s.id}.json`)) : undefined;
			return {
				id: s.id, kind: s.kind, name: s.name, status: s.status, round: s.round, ...(s.outcome ? { outcome: s.outcome } : {}),
				waits: s.status === "in_progress" ? stepWaits(train, fact, { trains: all, ...(load ? { load } : {}), locks: held }) : [], ...(gate ? { gate } : {}),
			};
		});
		const held2 = holding(train);
		return {
			project: board.project, app: board.app, code: board.code, state: train.state, session: { id: board.writer.session, pid: board.writer.pid, live: alive(board.writer) }, round: board.round, steps,
			cars: board.cars.map((c) => ({ tickets: c.tickets, branch: c.branch, head: c.head, coordinator: c.coordinator })), holds: { lanes: held2.lanes, targets: held2.targets }, ...(train.state === "ended" && endOf(board, read.end) ? { end: endOf(board, read.end)! } : {}), ...(read.endProblem ? { endProblem: read.endProblem } : {}), ...(train.stack ? { stack: train.stack } : {}),
		};
	});
	return { ...(load ? { load } : {}), locks, trains, truncated, unlisted };
}

const waitText = (w: Wait) => ("load" in w ? `load <=${w.load.max} (now ${w.load.now})` : "lock" in w ? `lock ${w.lock.name}${w.lock.holder ? ` held by ${w.lock.holder.train} #${w.lock.holder.step}` : ""}`
	: "base" in w ? waitMessage([w]).replace(/^waiting: /, "") : "lane" in w ? `lane ${w.lane.app} held by ${w.lane.holder}${w.lane.why ? ` (${w.lane.why})` : ""}` : `target ${w.target.target} held by ${w.target.holder}${w.target.why ? ` (${w.target.why})` : ""}`);

/** A stacked round in `train status` (stacked trains §6): on its base, re-cut with the gates kept or rerun, or broken. */
export function stackWords(p: NonNullable<StackFile["stack"]>): string {
	const on = shortOr(p.on);
	if (p.state === "broken") return `broken: ${p.why ?? `base train ${on}`}`;
	if (p.state === "recut") return p.tree === "same" ? `re-cut onto ${p.onto?.slice(0, 12) ?? "?"}, gates kept` : "re-cut, gates rerun";
	return `on ${on} @ ${p.head.slice(0, 12)}, stacked`;
}
const shortOr = (code: string) => { try { return shortCode(code); } catch { return code; } };

function render(s: Status): string {
	const lines = [s.load ? `load ${Math.round(s.load.now * 10) / 10} on ${s.load.cores} cores` : "load unknown", s.locks.length ? `locks: ${s.locks.map((l) => `${l.name} (${l.train} #${l.step}, pid ${l.pid})`).join(", ")}` : "locks: none"];
	for (const t of s.trains) {
		lines.push(`${t.project} ${t.app ?? "?"} ${t.code} ${t.state}${t.session ? ` session ${t.session.id} ${t.session.live ? "live" : "gone"}` : ""}${t.round ? ` round ${t.round}` : ""}${t.reason ? ` (${t.reason})` : ""}`);
		if (t.endProblem) lines.push(`  (${t.endProblem}; the train reads as it would without it)`);
		const part = t.stack?.stack;
		if (part) lines.push(`  stack: ${stackWords(part)}`);
		if (t.end) lines.push(`  end ${t.end.outcome}${t.end.commit ? ` ${t.end.commit.slice(0, 12)}` : ""}: ${t.end.reason} (evidence: ${t.end.evidence}; ${t.end.by}, ${t.end.at})`);
		for (const c of t.cars) lines.push(`  car ${c.tickets.join(",")} ${c.branch} (${c.coordinator})`);
		for (const st of t.steps) lines.push(`  #${st.id} ${st.kind} ${st.name}: ${st.status}${st.outcome ? ` ${st.outcome}` : ""}${st.gate ? ` [${st.gate.state}: ${st.gate.message}]` : ""}${st.waits.length ? ` waits ${st.waits.map(waitText).join("; ")}` : ""}`);
	}
	if (s.truncated) lines.push("(more trains than the 64 shown)");
	for (const u of s.unlisted) lines.push(`(${u}; the trains in it are not shown)`);
	return `${lines.join("\n")}\n`;
}

const STATES: readonly TrainFacts["state"][] = ["live", "stale", "ended", "unreadable"];
/** `status --watch`: the wait between looks by default, the shortest one `--every` takes, and the longest (seconds; a Node timer waits 2147483647 ms at most and takes a longer wait, or Infinity, as 1 ms). */
export const WATCH_EVERY = 60, WATCH_MIN = 10, WATCH_MAX = 2_147_483;

function status(flags: Record<string, string | true>, io: TrainIo): number | Promise<number> {
	if (flags.project !== undefined && typeof flags.project !== "string") return usage(io, "--project needs a name");
	if (flags.train !== undefined && !isCode(flags.train)) return usage(io, "--train needs a train code (YYYY-MM-DD-<letters>)");
	const wanted = typeof flags.state === "string" ? flags.state.split(",").map((x) => x.trim()).filter(Boolean) : [];
	if (flags.state !== undefined && (!wanted.length || wanted.some((x) => !(STATES as readonly string[]).includes(x)))) return usage(io, `--state is a comma list of ${STATES.join(", ")}`);
	const every = Number(flags.every);
	if (flags.every !== undefined && (flags.watch !== true || !Number.isFinite(every) || every < WATCH_MIN || every > WATCH_MAX)) return usage(io, `--every goes with --watch: the seconds between looks, ${WATCH_MIN} or more and ${WATCH_MAX} at most`);
	// The filter picks rows only: the load, the locks and whether the list was cut are the computer's, whatever is shown.
	const look = () => ((all) => (wanted.length ? { ...all, trains: all.trains.filter((t) => wanted.includes(t.state)) } : all))(trainStatus(io, { ...(flags.project !== undefined ? { project: flags.project as string } : {}), ...(flags.train !== undefined ? { train: flags.train as string } : {}), finished: wanted.includes("ended") }));
	if (flags.watch === true) return watch(io, look, Number(flags.every ?? WATCH_EVERY) * 1000);
	const result = look();
	io.out(flags.json === true ? `${JSON.stringify(result)}\n` : render(result));
	return 0;
}

/**
 * `status --watch` (troubleshoot kit §5 item 5): a look every `--every` seconds, and one JSONL line for every look, changed or not, so a monitor's inactivity timeout (pi-loop-monitor renews it on a `progress` line)
 * is renewed by each look and not only by a change. The line is `{"progress":{"message":…}}`, with `status` (the `--json` object) on the first look and on each look whose trains or locks changed; the load figure alone (the
 * machine's, or the one a step waits on) is no change. A look that throws is a line that says so, and the next look comes as planned. A line the stream holds back is waited for before the next look, so a reader
 * that stopped reading piles up no lines; a stream that closes or fails (its reader is gone) ends the watch with 1.
 */
async function watch(io: TrainIo, look: () => Status, everyMs: number): Promise<number> {
	const sleep = io.sleep ?? watchSleep;
	let last: string | undefined, line: string, gone = false;
	const unloaded = (key: string, value: unknown) => (key === "load" && typeof value === "object" && value !== null ? { ...value, now: undefined } : value);
	// One signal for both ends: the caller's stop, and the reader that went away.
	const stop = new AbortController(), stream = io.stream, end = () => (gone = true, stop.abort());
	const halt = () => stop.abort();
	io.signal?.addEventListener("abort", halt, { once: true });
	stream?.once("close", end);
	stream?.once("error", end);
	const send = async (text: string) => {
		if (!stream) return io.out(text);
		let flowing: boolean;
		try { flowing = stream.write(text); } catch { return end(); }
		if (flowing || stop.signal.aborted) return;
		await new Promise<void>((done) => {
			const on = () => (stream.off("drain", on), stop.signal.removeEventListener("abort", on), done());
			stream.once("drain", on);
			stop.signal.addEventListener("abort", on, { once: true });
		});
	};
	if (io.signal?.aborted) halt();
	while (!stop.signal.aborted) {
		try {
			const status = look(), seen = JSON.stringify(status, unloaded), changed = seen !== last;
			last = seen;
			line = `${JSON.stringify({ progress: { message: watchText(status, changed) }, ...(changed ? { status } : {}) })}\n`;
		} catch (error) {
			line = `${JSON.stringify({ progress: { message: `the look failed: ${String((error as Error)?.message ?? error).slice(0, 200)}` } })}\n`;
		}
		await send(line);
		if (!stop.signal.aborted) await sleep(everyMs, stop.signal);
	}
	io.signal?.removeEventListener("abort", halt);
	stream?.off("close", end);
	stream?.off("error", end);
	return gone ? 1 : 0;
}

/** The wait between looks: the timer and the abort listener go together, whichever ends the wait first (kit2-r2-F001: a listener left per look piled up over a long watch). */
export function watchSleep(ms: number, signal?: AbortSignal, timers: { set(done: () => void, ms: number): unknown; clear(id: unknown): void } = { set: (done, wait) => setTimeout(done, wait), clear: (id) => clearTimeout(id as NodeJS.Timeout) }): Promise<void> {
	if (signal?.aborted) return Promise.resolve();
	return new Promise<void>((done) => {
		const end = () => (timers.clear(timer), signal?.removeEventListener("abort", end), done());
		const timer = timers.set(end, ms);
		signal?.addEventListener("abort", end, { once: true });
	});
}

/** The progress message of one look: whether anything changed since the last look, the trains by state, and the steps that run (cut at 300 characters). */
const watchText = (s: Status, changed: boolean) => {
	const counts = STATES.map((state) => [state, s.trains.filter((t) => t.state === state).length] as const).filter(([, n]) => n > 0).map(([state, n]) => `${n} ${state}`).join(", ") || "no trains";
	const running = s.trains.flatMap((t) => t.steps.filter((st) => st.status === "in_progress").map((st) => `${t.code} #${st.id} ${st.name}${st.waits.length ? " (waits)" : ""}`));
	return `${changed ? "changed" : "unchanged"}: ${counts}${running.length ? `; ${running.join(", ")}` : ""}`.slice(0, 300);
};

// ---- clear

async function clear(flags: Record<string, string | true>, io: TrainIo): Promise<number> {
	const { project, train, lane, target, reason } = flags;
	if (![project, train, reason].every((v) => typeof v === "string") || (lane === undefined) === (target === undefined) || (lane !== undefined && typeof lane !== "string") || (target !== undefined && typeof target !== "string"))
		return usage(io, "train clear needs --project P --train CODE --reason TEXT and one of --lane <app> or --target <name>");
	const why = String(reason).replace(/\s+/g, " ").trim();
	if (!why || why.length > 600) return usage(io, "--reason is 1 to 600 characters");
	let file: string;
	try {
		file = boardPath(io.stateDir, String(project), String(train));
	} catch (error) {
		return usage(io, (error as Error).message);
	}
	const refuse = (text: string) => (io.err(`sb: ${text}\n`), 1);
	const { board: read, ending } = namedTrain(io.stateDir, String(project), String(train));
	if (!read.ok && read.reason === "cannot read: ENOENT" && lstatSync(dirname(file), { throwIfNoEntry: false })?.isDirectory()) return await clearUnwritten(io, { project: String(project), code: String(train), file, why, ...(lane !== undefined ? { lane: String(lane) } : { target: String(target) }) }, refuse);
	if (!read.ok) return refuse(`the board of train ${String(train)} cannot be read (${read.reason}), so what it holds cannot be known and a clear does not release it`);
	const { board } = read, now = (io.now ?? Date.now)(), alive = (io.alive ?? ((w: Writer) => writerAlive(w)))(board.writer), ended = ending.end;
	const state = boardState(board, { now, alive, ...(ended ? { end: ended } : {}) });
	if (state === "ended") return refuse(`train ${board.code} has ended; it holds nothing`);
	if (state === "live") return refuse(alive ? `train ${board.code}'s session is live (pid ${board.writer.pid}); only a train whose session is gone can be cleared` : `train ${board.code}'s session is gone, but its board was updated less than 10 minutes ago; it is stale after that, and a clear is honored only for a stale train`);
	const stacked = readStackFile(file), facts = factsOf({ project: board.project, code: board.code, file, ...read, ...(stacked.stack ? { stack: stacked.stack } : {}) }, { now, alive: () => alive, opened: departedApp(io.stateDir) }), held = holding(facts);
	const key = lane !== undefined ? "lane" : "target", name = String(lane ?? target);
	if (!(key === "lane" ? held.lanes : held.targets).includes(name)) return refuse(`train ${board.code} does not hold ${key} ${name}${board.clears?.some((c) => c[key] === name) ? " (already cleared)" : ""}`);
	if ((board.clears?.length ?? 0) >= MAX_CLEARS) return refuse(`train ${board.code} has ${MAX_CLEARS} clears already`);
	// `updated` stays as it was: the train is stale by it, and a clear is honored only while stale.
	const next: Board = { ...board, clears: [...(board.clears ?? []), { [key]: name, reason: why, by: `cli train clear (${io.user ?? userInfo().username})`, at: new Date(now).toISOString() }] };
	try {
		writeBoard(io.stateDir, next);
		// A stacked round's derived lane (stacked trains §1): the clear is recorded in its stack.json too, `updated` kept, so the train reads broken if it comes back.
		const part = facts.stack?.stack;
		if (key === "lane" && name === board.app && part) writeStack(io.stateDir, board.project, board.code, { ...facts.stack!, stack: { ...part, cleared: true } });
	} catch (error) {
		return refuse(`the clear was not written: ${(error as Error).message}`);
	}
	io.out(`${JSON.stringify({ ok: true, project: board.project, train: board.code, [key]: name, reason: why })}\n`);
	return 0;
}

/**
 * `train clear` of a train whose folder has no `board.json` (it opened and never wrote its board): released into `clears.json` beside where its board goes, with no board written on its behalf. Only once it is stale as a
 * board would be: no step of it still runs (a gate file's live pid), its session is not live (`unwrittenLive`), and neither its open (the departure snapshot) nor anything in its folder is newer than 10 minutes. An open
 * that names no app holds everything, and nothing is released of it.
 */
async function clearUnwritten(io: Pick<TrainIo, "stateDir" | "env" | "now" | "stepAlive" | "panes" | "openOf" | "user" | "out">, c: { project: string; code: string; file: string; why: string; lane?: string; target?: string }, refuse: (text: string) => number): Promise<number> {
	const opened = departedApp(io.stateDir)(c.project, c.code);
	if (!opened) return refuse(`train ${c.code} has written no board and its open names no app (or its departure settings do not read), so what it holds cannot be known and a clear does not release it`);
	const now = (io.now ?? Date.now)(), folder = dirname(c.file), stepAlive = io.stepAlive ?? ((h: Pick<GateFile, "pid" | "started" | "birth">) => holderAlive(h));
	let names: string[];
	try { names = readdirSync(folder); } catch (error) { return refuse(`the folder of train ${c.code} cannot be listed (${(error as NodeJS.ErrnoException).code ?? (error as Error).message}), so whether it still runs cannot be known`); }
	for (const name of names.filter((n) => /^gate-\d+\.json$/.test(n)).sort()) {
		const gate = readGate(join(folder, name));
		if (!gate) return refuse(`the gate file ${name} of train ${c.code} cannot be read, so whether its step still runs cannot be known`);
		if (["waiting", "running", "verifying"].includes(gate.state) && stepAlive({ pid: gate.pid, ...(gate.started ? { started: gate.started } : {}), ...(gate.birth ? { birth: gate.birth } : {}) })) return refuse(`step ${gate.step} of train ${c.code} still runs (pid ${gate.pid}); only a train that is gone can be cleared`);
	}
	const slot = () => slotOf(io.stateDir, io.env);
	let list: Pane[];
	try {
		list = await (io.panes ?? (async () => paneRows(await hostFor({ socket: slot().herdr }).call("pane.list", {}) as { panes: Pane[] })))();
	} catch (error) {
		return refuse(`cannot tell whether train ${c.code}'s session is live (Herdr's pane list could not be read: ${String((error as Error)?.message ?? error).slice(0, 200)}); try again`);
	}
	const open = (io.openOf ?? ((project, code) => trainOpenOf(slot(), project, code, now)))(c.project, c.code), pane = unwrittenLive(list, { project: c.project, code: c.code }, open);
	if (pane) return refuse(`train ${c.code}'s session is live (pane ${pane}); only a train whose session is gone can be cleared`);
	const times = [departureFile(io.stateDir, c.project, c.code), ...names.filter((n) => n !== UNWRITTEN_CLEARS).map((n) => join(folder, n))].map((f) => lstatSync(f, { throwIfNoEntry: false })?.mtimeMs ?? 0);
	if (now - Math.max(...times) < STALE_MS) return refuse(`train ${c.code} has written no board, but it opened or wrote to its folder less than 10 minutes ago; it is stale after that, and a clear is honored only for a stale train`);
	const { clears, problem } = readUnwrittenClears(c.file);
	if (problem) return refuse(`the clears of train ${c.code} cannot be read (${problem}); remove the file to start over`);
	const held = holding({ project: c.project, code: c.code, state: "unreadable", steps: [], unwritten: opened, clears });
	const key = c.lane !== undefined ? "lane" : "target", name = (c.lane ?? c.target)!;
	if (!(key === "lane" ? held.lanes : held.targets).includes(name)) return refuse(`train ${c.code} does not hold ${key} ${name}${clears.some((x) => x[key] === name) ? " (already cleared)" : ` (it has written no board; it holds lane ${opened.app}${opened.targets.length ? ` and target ${opened.targets.join(", ")}` : ""})`}`);
	if (clears.length >= MAX_CLEARS) return refuse(`train ${c.code} has ${MAX_CLEARS} clears already`);
	try {
		writeUnwrittenClears(io.stateDir, c.project, c.code, [...clears, { [key]: name, reason: c.why, by: `cli train clear (${io.user ?? userInfo().username})`, at: new Date(now).toISOString() }]);
	} catch (error) {
		return refuse(`the clear was not written: ${(error as Error).message}`);
	}
	io.out(`${JSON.stringify({ ok: true, project: c.project, train: c.code, [key]: name, reason: c.why, unwritten: true })}\n`);
	return 0;
}

/**
 * The pane of an unwritten train whose session is live, as the server tells a live train (carlanding.ts `trainLive`): a pane that carries its `sb_train` (a pi keeps it over a /reload and clears it when it ends), the pane its
 * open names while it carries a train's role, or a pane whose agent session is the session its open names (Herdr reports the session's file, `…_<id>.jsonl`; netdata.ts `ownFile`). Undefined when none is.
 */
export function unwrittenLive(list: readonly Pane[], train: TrainId, open: Pick<Opened, "pane" | "main"> | undefined): string | undefined {
	return (open && coreHolder(list, undefined, open.main, open.pane)) ?? list.find((p) => ((t) => t?.project === train.project && t.code === train.code)(trainFromToken(p.tokens?.sb_train))
		|| (open !== undefined && ((p.pane_id === open.pane && p.tokens?.sb_role === TRAIN) || (p.agent_session?.value === open.main || ownFile(p.agent_session?.value, open.main)))))?.pane_id;
}

// ---- end

/**
 * Ends a stale train (0.80.17): one whose session is gone and whose board is 10 minutes old, which no land step will end, because its cars all left or its session died after the merge. `landed` names the commit the cars landed in;
 * `none` says nothing merged. The end goes to `end.json` beside the board, whose schema stays the one every version reads (SBR-F001); the train reads as ended from then on: it holds nothing, the watch no longer reports it, and it is
 * deleted 7 days after the end. A train that still holds a deploy target is refused (F007): what the target runs is read and the target cleared first; a lane it still holds goes with the end. A `landed` end lists the cars its integrator received for
 * the train and has not ended (`cars`, from the journal on disk) with their coordinators: the integrator sets each with `train_car landed` on its registered path, which the server checks. Nothing here sets a car (review trainrestart-F001).
 */
async function end(flags: Record<string, string | true>, io: TrainIo): Promise<number> {
	const { project, train, outcome, reason, evidence, commit } = flags;
	if (![project, train, outcome, reason, evidence].every((v) => typeof v === "string") || (commit !== undefined && typeof commit !== "string"))
		return usage(io, "train end needs --project P --train CODE --outcome landed|none --reason TEXT --evidence TEXT, and --commit SHA with landed");
	if (outcome !== "landed" && outcome !== "none") return usage(io, "--outcome is landed or none");
	if (outcome === "landed" && !SHA_RE.test(String(commit ?? "").toLowerCase())) return usage(io, "--outcome landed needs --commit, the 40-hex commit the train's cars landed in");
	if (outcome === "none" && commit !== undefined) return usage(io, "--commit goes with --outcome landed; a train that merged nothing has no commit");
	const why = String(reason).replace(/\s+/g, " ").trim(), proof = String(evidence).replace(/\s+/g, " ").trim();
	if (!why || why.length > 600) return usage(io, "--reason is 1 to 600 characters");
	if (!proof || proof.length > 600) return usage(io, "--evidence is 1 to 600 characters");
	let file: string;
	try {
		file = boardPath(io.stateDir, String(project), String(train));
	} catch (error) {
		return usage(io, (error as Error).message);
	}
	const refuse = (text: string) => (io.err(`sb: ${text}\n`), 1);
	const { board: read, ending: written } = namedTrain(io.stateDir, String(project), String(train));
	if (!read.ok) return refuse(`the board of train ${String(train)} cannot be read (${read.reason}), so how it stands cannot be known and an end is not written`);
	const { board } = read, now = (io.now ?? Date.now)(), alive = (io.alive ?? ((w: Writer) => writerAlive(w)))(board.writer), before = endOf(board, written.end);
	const state = boardState(board, { now, alive, ...(before ? { end: before } : {}) });
	if (state === "ended") return refuse(`train ${board.code} has ended already${before ? ` (${before.outcome}, by ${before.by})` : " (its land step completed)"}`);
	if (state === "live") return refuse(alive ? `train ${board.code}'s session is live (pid ${board.writer.pid}); only a train whose session is gone can be ended` : `train ${board.code}'s session is gone, but its board was updated less than 10 minutes ago; it is stale after that, and only a stale train can be ended`);
	const targets = holding(factsOf({ project: board.project, code: board.code, file, ...read }, { now, alive: () => alive })).targets;
	if (targets.length) return refuse(`train ${board.code} still holds deploy target ${targets.join(", ")}: read what the target runs, then \`train clear --target ${targets[0]}\` with that version as the reason, and end the train after`);
	const ending: BoardEnd = { v: 1, outcome, ...(outcome === "landed" ? { commit: String(commit).toLowerCase() } : {}), reason: why, evidence: proof, by: `cli train end (${io.user ?? userInfo().username})`, at: new Date(now).toISOString() };
	try {
		writeEnd(io.stateDir, board.project, board.code, ending);
	} catch (error) {
		return refuse(`the end was not written: ${(error as Error).message}`);
	}
	// The cars its integrator received for this train and has not ended, as the journal shows them: what the integrator now sets with train_car landed.
	const cars = outcome === "landed" ? listCars(io.stateDir, board.project).cars.flatMap(({ file }) => (file.states.some((st) => st.state === "received" && st.train === board.code) && !carEnd(file) ? [{ ticket: file.car.tickets[0] ?? file.car.head.slice(0, 12), app: file.app, head: file.car.head, coordinator: file.coordinator }] : [])) : undefined;
	const next = cars ? `its integrator sets each car with train_car landed (commit ${ending.commit}): the sb server checks each and tells its coordinator` : undefined;
	io.out(`${JSON.stringify({ ok: true, project: board.project, train: board.code, end: ending, ...(cars ? { cars, next } : {}) })}\n`);
	return 0;
}

// ---- notices

export interface NoticeState { state: string; at: string; by: { role: string; name: string; session: string }; text?: string; status: "pending" | "delivered" | "escalated" | "recorded" | "unreadable"; attempts: { at: string; outcome: string; answer?: string }[]; towerAttempts: number; deliveredAt?: string; escalatedAt?: string }
export interface NoticeCar { project: string; app: string; tickets: string[]; branch: string; head: string; coordinator: string; states: NoticeState[] }
/** `source`: these are the files on disk, which the server wrote and a train could also have written, not the server's own record (its memory). `unreadable`: the car and notice files that failed, with why. */
export interface Notices { source: "journal on disk"; cars: NoticeCar[]; truncated: boolean; unreadable: { project: string; file: string; reason: string }[] }

const MAX_NOTICE_CARS = MAX_TRAINS * 16;

/**
 * Every car's states and notice records under `<state>/trainboard/<project>/cars/`, as the page reads them (`listCars`: the newest 256 files of a project, each validated and capped; a project or cars folder that is a link is not followed), at
 * most 1024 files in all. With `train`, the cars of that finished train from its archive instead. A file that fails is told in `unreadable`, and the car of a notice record that fails shows its states `unreadable`: nothing is guessed. This is the journal on disk (CR-F003), which a train could have written.
 */
export function trainNotices(io: Pick<TrainIo, "stateDir">, opts: { project?: string; pending?: boolean; train?: string } = {}): Notices {
	const root = trainboardDir(io.stateDir), out: Notices = { source: "journal on disk", cars: [], truncated: false, unreadable: [] };
	let names: string[];
	const train = opts.train;
	try { names = opts.project !== undefined ? [opts.project] : readdirSync(root).filter(isName).sort(); } catch { return out; }
	let read = 0;
	for (const project of names) {
		try {
			if (!lstatSync(join(root, project)).isDirectory() || !carsFolderOk(io.stateDir, project)) continue;
		} catch { continue; }
		if (read >= MAX_NOTICE_CARS) { out.truncated = true; break; }
		const listing = train === undefined ? listCars(io.stateDir, project, { max: Math.min(MAX_CAR_FILES, MAX_NOTICE_CARS - read) }) : archivedCars(io.stateDir, project, train);
		read += listing.cars.length + listing.unreadable.length;
		if (listing.truncated) out.truncated = true;
		out.unreadable.push(...listing.unreadable.map((u) => ({ project, file: plain(u.file, 128), reason: plain(u.reason, 200) })));
		for (const { name, file, notice, noticeProblem } of listing.cars) {
			if (noticeProblem) out.unreadable.push({ project, file: plain(name.replace(/\.json$/, ".notice.json"), 128), reason: plain(noticeProblem, 200) });
			const states = file.states.map((entry): NoticeState => {
				const status = noticeStatus(notice, entry.state), record = notice?.states[entry.state];
				let text: string | undefined;
				try { text = plain(stateLine(file, entry), 600); } catch { text = undefined; }
				const told = noticeProblem ? undefined : record;
				return {
					state: entry.state, at: entry.at, by: { role: entry.by.role, name: plain(entry.by.name, 128), session: plain(entry.by.session, 128) }, ...(text ? { text } : {}), status: noticeProblem ? "unreadable" : status.kind,
					attempts: (told?.attempts ?? []).slice(0, 64).map((a: Attempt) => ({ at: plain(a.at, 40), outcome: plain(a.outcome, 20), ...(a.answer !== undefined ? { answer: plain(a.answer, 200) } : {}) })),
					towerAttempts: told?.tower?.length ?? 0, ...(told?.deliveredAt ? { deliveredAt: plain(told.deliveredAt, 40) } : {}), ...(told?.escalatedAt ? { escalatedAt: plain(told.escalatedAt, 40) } : {}),
				};
			}).filter((s) => !opts.pending || s.status === "pending" || s.status === "unreadable");
			if (!states.length) continue;
			if (out.cars.length >= MAX_NOTICE_CARS) { out.truncated = true; break; }
			out.cars.push({ project, app: file.app, tickets: file.car.tickets.map((t) => plain(t, 64)), branch: plain(file.car.branch, 255), head: file.car.head, coordinator: plain(file.coordinator, 128), states });
		}
	}
	return out;
}

/** The cars a finished train took into the archive; none for a train that is not there. */
function archivedCars(stateDir: string, project: string, code: string): CarListing {
	const kept = readArchived(stateDir, project, code), out: CarListing = { cars: [], unreadable: [], truncated: false };
	if (!kept) return out;
	if ("refusal" in kept) return { ...out, unreadable: [{ file: `${code}.json`, reason: kept.refusal }] };
	for (const name of Object.keys(kept.train.cars).filter((n) => !n.endsWith(".notice.json"))) {
		const car = archivedCar(kept.train, name);
		if (car) out.cars.push({ name, ...car }); else out.unreadable.push({ file: name, reason: `its copy in the archive of train ${code} does not read` });
	}
	return out;
}

function notices(flags: Record<string, string | true>, io: TrainIo): number {
	if (flags.project !== undefined && (typeof flags.project !== "string" || !isName(flags.project))) return usage(io, "--project needs a project name");
	if (flags.train !== undefined && !isCode(flags.train)) return usage(io, "--train needs a train code (YYYY-MM-DD-<letters>)");
	const result = trainNotices(io, { ...(flags.train !== undefined ? { train: flags.train as string } : {}), ...(flags.project !== undefined ? { project: flags.project as string } : {}), pending: flags.pending === true });
	if (flags.json === true) return (io.out(`${JSON.stringify(result)}\n`), 0);
	const lines: string[] = ["from the journal on disk (<state>/trainboard/*/cars): what the server wrote, which a train could also have written; the server's own record is in its memory"];
	for (const c of result.cars) {
		lines.push(`${c.project} ${c.tickets.join(",")} ${c.app} ${c.head.slice(0, 12)} coordinator ${c.coordinator}`);
		for (const st of c.states) lines.push(`  ${st.state} ${st.at} by ${st.by.role} ${st.by.name}: ${st.status}${st.deliveredAt ? ` ${st.deliveredAt}` : ""}${st.escalatedAt ? ` ${st.escalatedAt}` : ""}, ${st.attempts.length} attempt${st.attempts.length === 1 ? "" : "s"}${st.attempts.length ? ` (${st.attempts.map((a) => a.outcome).join(", ")})` : ""}${st.text ? `\n    sent: ${st.text}` : ""}`);
	}
	if (lines.length === 1) lines.push(flags.pending === true ? "no pending notices" : "no car notices");
	if (result.truncated) lines.push("(more cars than shown)");
	for (const u of result.unreadable) lines.push(`unreadable: ${u.project}/${u.file}: ${u.reason}`);
	if (result.unreadable.length) lines.push(`(${result.unreadable.length} car or notice file${result.unreadable.length === 1 ? "" : "s"} unreadable)`);
	io.out(`${lines.join("\n")}\n`);
	return 0;
}
