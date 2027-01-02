import { existsSync, realpathSync } from "node:fs";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { stateDirOf } from "./paths.ts";
import { readAttention } from "./attentionfile.ts";
import { legacyInventory } from "./towerhistory.ts";
import { type HerdrRun, panes, type Session, workspaces } from "../herdr.ts";
import { hostFor } from "../hostpick.ts";
import { loadIntercom } from "./intercom.ts";
import { pruneState } from "./stateprune.ts";
import { formatWorktrees, scanWorktrees, worktreeRoot } from "./worktreeprune.ts";
import { worktreeScope } from "./worktreeprunedaily.ts";
import { answers as pageAnswers } from "../handover.ts";
import { newer } from "../semver.ts";
import {
	type Ctx, unreachableText, describe, ensure, guiUrl, heldError, herdrListens, isIdentity, detachWarning, lockFor, lockWaitFor, makeCtx, passGate, probe, restart, ServerError, serverEnv, settleLegacy, stop, takeOver, trusted, type Wait, waitReady, within,
} from "./client.ts";
import { ACL_TOKEN } from "./acl.ts";
import { baseFolder, type DeskRecord, deskLockFor, ensureIntegration, makeBase, readDesk, stillBase } from "./desk.ts";
import { ensureTowerVia } from "./towerclient.ts";
import { onFatal } from "./fatal.ts";
import { askProcs, runProcs } from "./procscli.ts";
import { runOwner } from "./ownercli.ts";
import { runDoctor } from "./doctorcli.ts";
import { type PaneDeps, runPane } from "./panecli.ts";
import { runWard } from "./wardcli.ts";
import { runTrain, type TrainIo } from "./traincmds.ts";
import { runningTrains, trainsRefusal } from "./restartguard.ts";
import { callControl, ControlError } from "./socket.ts";
import { logSize, readFrom, tailLog } from "./log.ts";
import { clearStartError, clearStopped, fileOf, readRecord, readStartError, type ServerRecord, slotOf, type StartError } from "./record.ts";
import type { ServerHandle, ServerOptions } from "./main.ts";
import { packageRoot, VERSION } from "./version.ts";
import { localeOf } from "../locale.ts";
import { runPrompt } from "../towerprompt/prompt.ts";
import { serverSource } from "../towerprompt/serversource.ts";
import { runPool } from "../pool/cli.ts";
import { runJobExec } from "../jobs/exec.ts";
import { runShipExec } from "../ship/run.ts";
import { runShipLook } from "../ship/seen.ts";
import { runCapacity } from "./capcli.ts";
import { USAGE } from "./cliusage.ts";
import { runParkAll } from "./clipark.ts";
import { runHeavy } from "./heavycli.ts";
import { runHold } from "./holdcli.ts";
import { runTurn } from "./turncli.ts";
import { runSkylink } from "../skylink/client.ts";
import { runTidy, type TidyDeps } from "./tidy.ts";
import { runReload } from "./reloadcli.ts";
import { readInput, runAuto } from "./autocli.ts";
import { runQueue } from "./queuecli.ts";
import { runPast } from '../past/cli.ts';

// `up --dir <folder> --label <name>` adds the desk steps (docs/specs/2026-10-26-desk-mode.md S5, S6; desk.ts): Herdr's pi integration, the home base, and its tower, which the server makes.
// `cli.mjs` handles both server lifecycle (`run --detached` is internal) and offline commands such as `tower-inventory`.
// Exit codes: 0 done; 1 step failed (JSON on stderr); 2 usage; 3 loader, intercom or ACL failure; 4 `serve` found a live `serve` server; 5 `stop` found a `serve` server (stop its supervisor).
// `prompt` is the one command nobody types: the server types it into a tower's standing pane (towerprompt/), and once it runs it ends with 0 however it ends (a usage error is 2).

export class UsageError extends Error {}
/** `watch` is retired in 0.83.0 (docs/specs/2026-11-23-lite-b2-d-e-f.md §3, e_cli=retire): a monitor that still starts it fails at once and says where to go. */
export const WATCH_RETIRED = "`watch` is retired in 0.83.0: a main or a train watches with the boss_watch tool (key, quiet, idle, until), and the sb server wakes it with one message per change. Stop this monitor.";
const FLAGS: Record<string, { value: string[]; switch: string[] }> = {
	queue: { value: ["workspace", "ids", "quarantine", "restore"], switch: ["dry-run"] },
	attention: { value: [], switch: [] }, "tower-inventory": { value: [], switch: [] }, worktrees: { value: [], switch: ["json", "apply"] },
	park: { value: [], switch: ["all", "json"] }, unpark: { value: [], switch: ["all", "json"] },
	up: { value: ["timeout", "dir", "label", "reason"], switch: ["exact", "force"] }, serve: { value: [], switch: [] }, stop: { value: [], switch: [] }, status: { value: [], switch: ["url"] },
	restart: { value: ["reason", "by"], switch: ["downgrade", "force"] }, logs: { value: ["lines"], switch: ["follow"] }, prompt: { value: ["workspace", "state-dir"], switch: [] }, procs: { value: ["owner", "checkout"], switch: [] }, pane: { value: ["checkout"], switch: ["force"] }, ward: { value: ["item", "until"], switch: ["stop"] }, doctor: { value: ["session"], switch: ["json"] }, train: { value: [], switch: [] }, run: { value: ["by", "detach", "detach-reason", "acl-token"], switch: ["detached"] }, prune: { value: [], switch: ["dry-run"] }, owner: { value: [], switch: ["here", "json"] },
};
// `train` has a word of its own, and each word its flags.
const TRAIN: Record<string, { value: string[]; switch: string[] }> = {
	clash: {value:['app','head','slip'],switch:['json']}, gate: { value: ["spec"], switch: [] }, check: { value: ["step", "accept", "app", "app-accept", "slip"], switch: [] }, status: { value: ["project", "train", "state", "every"], switch: ["json", "watch"] }, clear: { value: ["project", "train", "lane", "target", "reason"], switch: [] }, end: { value: ["project", "train", "outcome", "reason", "evidence", "commit"], switch: [] }, notices: { value: ["project", "train"], switch: ["pending", "json"] }, archive: { value: [], switch: ["off", "on", "json"] }, waits: { value: [], switch: ["json"] },
};
export interface Args { command: string; flags: Record<string, string | true> }
export function parseArgs(argv: string[]): Args {
	const [command, ...rest] = argv;
	if (!command) throw new UsageError(USAGE);
	if (command === "watch") throw new UsageError(WATCH_RETIRED);
	let allowed = Object.hasOwn(FLAGS, command) ? FLAGS[command] : undefined;
	if (!allowed) throw new UsageError(`unknown command ${command}\n${USAGE}`);
	const flags: Record<string, string | true> = {};
	if (command === "worktrees" && rest.shift() !== "prune") throw new UsageError(`worktrees needs prune\n${USAGE}`);
	if (command === "train") {
		const sub = rest.shift() ?? "";
		if (!Object.hasOwn(TRAIN, sub)) throw new UsageError(`train needs gate, check, status, clear, end, notices, archive, waits or clash\n${USAGE}`);
		allowed = TRAIN[sub]!;
		flags.sub = sub;
	}
	// `procs` has a word of its own: `list` (the default) or `reap`.
	if (command === "procs") {
		const sub = rest[0] !== undefined && !rest[0].startsWith("--") ? rest.shift()! : "list";
		if (sub !== "list" && sub !== "reap") throw new UsageError(`unknown procs command ${sub}\n${USAGE}`);
		flags.sub = sub;
	}
	// `pane` has the word `close` and the pane after it.
	if (command === "pane" && (rest.shift() !== "close" || rest[0] === undefined || rest[0].startsWith("--"))) throw new UsageError(`pane close needs the pane: pane close PANE [--checkout ROOT] [--force]\n${USAGE}`);
	if (command === "pane") flags.pane = rest.shift()!;
	if (command === "ward" && (rest[0] === undefined || rest[0].startsWith("--"))) throw new UsageError(`ward needs the pane: ward PANE [--item ID] [--until 2h] [--stop]\n${USAGE}`);
	if (command === "ward") flags.pane = rest.shift()!;
	if (command === "owner" && (rest[0] === undefined || rest[0].startsWith("--"))) throw new UsageError(`owner needs the ticket id: owner <id> [--here] [--json]\n${USAGE}`);
	if (command === "owner") flags.ticket = rest.shift()!;
	for (let i = 0; i < rest.length; i++) {
		const flag = rest[i]!.replace(/^--/, "");
		if (!rest[i]!.startsWith("--")) throw new UsageError(`unexpected argument ${rest[i]}\n${USAGE}`);
		if (command === "queue" && Object.hasOwn(flags, flag)) throw new UsageError(`duplicate option --${flag}`);
		if (allowed.switch.includes(flag)) flags[flag] = true;
		else if (allowed.value.includes(flag)) {
			if (rest[i + 1] === undefined || rest[i + 1]!.startsWith("--")) throw new UsageError(`--${flag} needs a value`);
			flags[flag] = rest[++i]!;
		} else throw new UsageError(`unknown option ${rest[i]}\n${USAGE}`);
	}
	if ((flags.dir === undefined) !== (flags.label === undefined)) throw new UsageError(`--dir and --label go together: the desk steps need both\n${USAGE}`);
	if (flags.dir !== undefined && (!String(flags.dir).trim() || !String(flags.label).trim())) throw new UsageError("--dir and --label are not empty");
	if (command === "procs" && (flags.sub === "reap" ? (flags.owner === undefined) === (flags.checkout === undefined) : flags.owner !== undefined || flags.checkout !== undefined)) throw new UsageError(`procs reap needs --owner or --checkout, one of them; list takes neither\n${USAGE}`);
	if ((command === "park" || command === "unpark") && !flags.all) throw new UsageError(`usage: cli.mjs ${command} --all [--json]; for one main, use /boss ${command} in its pane`);
	if (command === "doctor" && typeof flags.session !== "string") throw new UsageError(`doctor needs --session: a session id, its prefix, or a pane\n${USAGE}`);
	if (flags.timeout !== undefined && !(Number(flags.timeout) > 0)) throw new UsageError("--timeout is a number of seconds");
	if (flags.force === true && command !== "pane" && (typeof flags.reason !== "string" || !flags.reason.trim())) throw new UsageError("--force needs --reason: why the restart cannot wait for the train");
	if (command === "prune" && flags["dry-run"] !== true) throw new UsageError("prune requires --dry-run; only the running server prunes state");
	if (flags.lines !== undefined && !(Number.isInteger(Number(flags.lines)) && Number(flags.lines) > 0)) throw new UsageError("--lines is a positive whole number");
	return { command, flags };
}

export interface CliDeps {
	cwd?: string;
	env?: NodeJS.ProcessEnv;
	/** Replaces the context requesters work in (clock, spawn, liveness); the slot and package are filled in. */
	ctx?: Partial<Ctx>;
	stateDir?: string;
	/** Replaces parts of what `train` works with (the clock, the load, liveness, the wrapper's output and signals). */
	train?: Partial<TrainIo>;
	version?: string;
	cli?: string; // the file the server is started from; this file by default
	out?: (text: string) => void;
	err?: (text: string) => void;
	/** The server process itself, which `run` and `serve` start in this process. */
	server?: (options: ServerOptions) => Promise<ServerHandle>;
	signal?: AbortSignal; // ends a `logs --follow`
	/** The keyboard and the screen of `prompt`. */
	stdin?: Readable;
	stdout?: Writable;
	/** Where the server in this process hears that it is asked to end (SIGTERM, SIGINT, SIGHUP); a kill or a reboot is not a stop, so it only leaves. */
	signals?: (leave: () => void) => void;
	/** Where the server in this process hears of a fatal JavaScript error (an uncaught exception or an unhandled rejection); it leaves as a signal makes it leave, but with exit code 1, so the remote serve entry goes before the process does. */
	fatal?: (leave: (error: unknown) => void) => void;
	herdrListens?: (ctx: Ctx, ms?: number) => Promise<boolean>;
	/** Herdr's CLI, which the desk steps ask (the integration, the home base). */
	herdrCli?: HerdrRun;
	pruneSessions?: () => Promise<Session[]>;
	/** Replaces parts of what `pane close` works with (the process table, the kill sequence, the waits). */ pane?: Partial<PaneDeps>;
	/** Replaces how `tidy` finds who uses a folder, and where it looks for links. */
	tidy?: Pick<TidyDeps, "users" | "places">;
	/** Whether the GUI's page answers 200, which `up` waits for. */
	pageAnswers?: (gui: { port: number; token: string }) => Promise<boolean>;
}

interface Step { name: string; ok: boolean; ms: number; detail?: string }
interface Warning { code: string; text: string }
class StepError extends Error {
	step: string;
	exit: number;
	/** Why a start failed, when a start did (`start-error.json`'s shape): also when the failure left no file, as when the state folder could not be protected. */
	startError: StartError | undefined;
	/** The wait that ran out, when one did (`lock`, `start`, `hello`, `exit`): the JSON on stderr names it beside `step`. */
	wait: Wait | undefined;
	constructor(step: string, message: string, exit = 1, wait?: Wait, startError?: StartError) {
		super(message);
		this.step = step;
		this.exit = exit;
		this.wait = wait;
		this.startError = startError;
	}
}
/** How long `up` may take in all (the lock wait and the start wait together): the start wait of the platform and the lock wait of a start under way ahead of it (60 + 30 s on Windows, 20 + 10 s elsewhere). */
export const UP_SECONDS = { win32: 90, other: 30 } as const;
const CANNOT_RUN = new Set(["acl", "loader", "intercom"]);

/** Runs one command; resolves with its exit code. */
export async function run(argv: string[], deps: CliDeps = {}): Promise<number> {
	const env = deps.env ?? process.env, out = deps.out ?? ((text) => void process.stdout.write(text)), err = deps.err ?? ((text) => void process.stderr.write(text));
	// Leave a wrapped program's own -h/--help after the -- separator alone.
	const end = argv.indexOf('--');
	if (argv.slice(0, end < 0 ? undefined : end).some(arg => arg === '-h' || arg === '--help')) {
		out(`${USAGE}\n`);
		return 0;
	}
	if (argv[0] === "capacity") return ((slot) => runCapacity(argv.slice(1), { stateDir: slot.stateDir, logFile: fileOf(slot, "log"), now: Date.now, out, err }))(slotOf(deps.stateDir ?? stateDirOf(env), env)); // the load monitor's reports (capcli.ts)
	if (argv[0] === "heavy") return runHeavy(argv.slice(1), { stateDir: slotOf(deps.stateDir ?? stateDirOf(env), env).stateDir, env, out, err }); // heavy-job slots (heavycli.ts): a heavy MonitorCreate's wrapper, and the table
	if (argv[0] === "hold") return runHold(argv.slice(1), { stateDir: slotOf(deps.stateDir ?? stateDirOf(env), env).stateDir, env, out, err }); // a hold on heavy work (holdcli.ts)
	if (argv[0] === "skylink") return runSkylink(argv.slice(1), { stateDir: slotOf(deps.stateDir ?? stateDirOf(env), env).stateDir, env, out, err });
	if (argv[0] === "turn") return runTurn(argv.slice(1), { stateDir: slotOf(deps.stateDir ?? stateDirOf(env), env).stateDir, env, out, err }); // resource lines (turncli.ts): a command waits for its turn, and the table
	if (argv[0] === "job") return runJobExec(argv.slice(1), { stateDir: slotOf(deps.stateDir ?? stateDirOf(env), env).stateDir, env, err }); // a box's link job, started detached by its runner (jobs/exec.ts)
	if (argv[0] === "ship") return (argv[1] === "look" ? runShipLook : runShipExec)(argv.slice(1), { stateDir: slotOf(deps.stateDir ?? stateDirOf(env), env).stateDir, env, err }); // a command of a ship lane, started detached by the server (ship/run.ts)
	const askAs = (by: string) => (request: { cmd: string } & Record<string, unknown>) => askProcs(makeCtx({ env, slot: slotOf(deps.stateDir ?? stateDirOf(env), env), version: deps.version ?? VERSION, cli: deps.cli ?? selfPath(), by, ...deps.ctx }), request);
	if (argv[0] === 'past') return runPast(argv.slice(1), { env, cwd: deps.cwd ?? process.cwd(), state: deps.stateDir ?? stateDirOf(env), out, err, ask: askAs('cli past') });
	if (argv[0] === "reload") return runReload(argv.slice(1), { env, lang: localeOf(env, deps.stateDir ?? stateDirOf(env)), out, err, ask: askAs("cli reload") }); // the reload pass (reloadcli.ts), its own words and flags
	if (argv[0] === "auto") return runAuto(argv.slice(1), { env, out, err, ask: askAs("cli auto"), input: () => readInput(deps.stdin ?? process.stdin) }); // the round before he rests (autocli.ts): a main's plan and need cards
	if (argv[0] === "pool") {
		const live = argv[1] === "return" && argv.includes("--nothing-running-in") ? await brokerSessions().catch(() => undefined) : undefined;
		return runPool(argv.slice(1), { stateDir: slotOf(deps.stateDir ?? stateDirOf(env), env).stateDir, out, err, live });
	}
	if (argv[0] === "tidy") return runTidy(argv.slice(1), { env, cwd: deps.cwd ?? process.cwd(), stateDir: slotOf(deps.stateDir ?? stateDirOf(env), env).stateDir, sessions: brokerSessions, usage: USAGE, out, err, ...deps.tidy }); // build folders of the caller's own (tidy.ts)
	let args: Args;
	try {
		args = parseArgs(argv);
	} catch (error) {
		if (!(error instanceof UsageError)) throw error;
		err(`${error.message}\n`);
		return 2;
	}
	const { command, flags } = args;
	if (command === "attention") { out(`${JSON.stringify(await readAttention(deps.stateDir ?? stateDirOf(env), deps.ctx?.now))}\n`); return 0; }
	if (command === "run" && flags["acl-token"] !== undefined && !ACL_TOKEN.test(String(flags["acl-token"]))) {
		err(`--acl-token is 32 hex digits\n${USAGE}\n`);
		return 2;
	}
	if (command === "run" && flags.detach !== undefined && flags.detach !== "wmi" && flags.detach !== "wmi-in-job" && flags.detach !== "direct") {
		err(`--detach is wmi, wmi-in-job, or direct\n${USAGE}\n`);
		return 2;
	}
	if (command === "up" && flags.dir !== undefined && env.STRAW_BOSS_DESK !== "1") {
		err("--dir and --label are the desk steps of up: they need STRAW_BOSS_DESK=1 in the environment that started `herdr server` and in this one, which catches a shell that forgot the switch\n");
		return 2;
	}
	// `prompt` gets its state folder by flag: the pane's environment is the boss's, not the server's.
	const slot = slotOf(deps.stateDir ?? (typeof flags["state-dir"] === "string" ? flags["state-dir"] : stateDirOf(env)), env);
	const version = deps.version ?? VERSION;
	// `restart --by` is how the GUI's Restart button names itself (the server starts this CLI as the requester of its own restart).
	const by = command === "run" ? String(flags.by ?? "detached start") : command === "restart" && typeof flags.by === "string" ? flags.by.replace(/[\r\n]+/g, " ").slice(0, 120) : `cli ${command}`;
	const ctx = makeCtx({ env, slot, version, cli: deps.cli ?? selfPath(), by, ...deps.ctx });
	const json = (value: unknown) => out(`${JSON.stringify(value)}\n`);
	const server = deps.server ?? (async (options) => (await loadMain()).runServer(options));

	try {
		switch (command) {
			case "queue": return await runQueue(ctx, flags, json, err);
			case "tower-inventory": return (json(await legacyInventory(slot, env)), 0);
			case "worktrees": case "prune": return await prune();
			case "status": return (json(await describe(ctx, { url: flags.url === true })), 0);
			case "logs": return await logs();
			case "stop": return await stopCommand();
			case "restart": return await restartCommand();
			case "up": return await up();
			case "serve": return await serve();
			case "run": return await runDetached();
			case "prompt": return await promptCommand();
			case "procs": return await runProcs(ctx, flags, { out: json, err });
			case "owner": return await runOwner((request) => askProcs(ctx, request), String(flags.ticket), flags.json === true, { out, err }, flags.here === true); // who owns a ticket now (ownercli.ts)
			case "pane": return await runPane(ctx, flags, { out, err, env, run: deps.herdrCli ?? hostFor("cli"), ...(deps.pane ? { over: deps.pane } : {}) });
			case "park": case "unpark": return await runParkAll(ctx, command, flags.json === true, { out, err });
			case "ward": return runWard({ err });
			case "doctor": return await runDoctor(flags, { env, run: deps.herdrCli ?? hostFor("cli") }, { out, err });
			case "train": return await runTrain(flags, { clashQueue: project => askProcs(ctx,{cmd:'cars-clash',project}), out, err, env, stateDir: slot.stateDir, ...(deps.out ? {} : { stream: process.stdout }), ...deps.train });
		}
	} catch (error) {
		if (error instanceof ServerError) return fail(error);
		if (error instanceof UsageError) return (err(`${error.message}\n`), 2);
		throw error;
	}
	return 2;

	function fail(error: ServerError) {
		err(`${error.message}\n`);
		return error.startError && CANNOT_RUN.has(error.startError.code) ? 3 : 1;
	}

	/** The tower prompt of a standing pane (towerprompt/): it ends with 0 when the boss wrote, a run starts, the boss left, the server has no tower here, or the process is told to end. */
	async function promptCommand() {
		const workspace = flags.workspace;
		if (typeof workspace !== "string" || !/^[\w.:-]+$/.test(workspace)) throw new UsageError(`prompt needs --workspace <id> (letters, digits, and . : _ -)\n${USAGE}`);
		const ended = new AbortController();
		(deps.signals ?? ((leave) => (["SIGTERM", "SIGINT", "SIGHUP"] as const).forEach((signal) => process.once(signal, leave))))(() => ended.abort());
		return await runPrompt({ workspace, source: serverSource(ctx, workspace), input: deps.stdin ?? process.stdin, output: deps.stdout ?? process.stdout, locale: localeOf(env, slot.stateDir), env, signal: ended.signal });
	}

	async function brokerSessions() {
		if (deps.pruneSessions) return deps.pruneSessions();
		const client = await (await loadIntercom({ env, root: packageRoot(), startBroker: false })).connect();
		client.on("error", () => {});
		try {
			const now = Date.now();
			await client.connect({ name: argv[0] === "pool" ? "sb pool" : "sb prune", cwd: process.cwd(), model: "straw-boss-cli", pid: process.pid, startedAt: now, lastActivity: now });
			return await client.listSessions();
		} finally { await client.disconnect(); }
	}

	async function prune() {
		const run = deps.herdrCli ?? hostFor({ socket: slot.herdr }).run;
		const sessions = brokerSessions;
		if (command === "worktrees") {
			const report = await scanWorktrees({ slot, root: worktreeRoot(env), now: ctx.now, sessions, panes: async () => { worktreeScope(slot); return panes(run); } }, flags.apply === true);
			if (flags.json) json(report); else out(`${formatWorktrees(report)}\n`);
			return report.failures.length || report.problems.length ? 1 : 0;
		}
		json(await pruneState({ slot, env, now: ctx.now, panes: () => panes(run), workspaces: () => workspaces(run), sessions }, true));
		return 0;
	}

	/** The folder's `start-error.json`, read once the folder is judged; nothing where it cannot be judged. */
	async function filed(): Promise<StartError | undefined> {
		if (!existsSync(fileOf(slot, "startError"))) return undefined;
		try {
			await passGate(ctx);
		} catch {
			return undefined;
		}
		return readStartError(slot);
	}

	async function logs() {
		const file = fileOf(slot, "log"), lines = Number(flags.lines ?? 200);
		// The log (and the rotated ones) are files of the folder: read only once the folder is judged, which is once it exists, not once server.log does (b1f-F004, R2-F001).
		let gated = false;
		const gate = async () => {
			if (gated || !existsSync(slot.dir)) return;
			await passGate(ctx);
			gated = true;
		};
		await gate();
		if (gated) for (const line of tailLog(file, lines)) out(`${line}\n`);
		if (!flags.follow) return 0;
		let at = gated ? logSize(file) : 0;
		while (!deps.signal?.aborted) {
			await ctx.sleep(500);
			await gate();
			if (!gated) continue;
			const more = readFrom(file, at);
			at = more.size;
			if (more.text) out(more.text);
		}
		return 0;
	}

	async function stopCommand() {
		// A shell quitting has nobody to ask, so the warning goes on stderr and the stop goes on.
		err("Stopping the sb server on purpose: every workspace loses its live tower, and mains are demoted 15 s later.\n");
		try {
			json(await stop(ctx));
			return 0;
		} catch (error) {
			if (error instanceof ServerError && error.code === "serve") return (err(`${error.message}\n`), 5);
			throw error;
		}
	}

	async function restartCommand() {
		const reason = String(flags.reason ?? "restart from the command line");
		if (!reason.trim() || reason.length > 200 || /[\r\n]/.test(reason)) throw new UsageError("--reason is one line of 1 to 200 characters");
		// A train live across a restart cannot land, and the car slips held come back only as a private resend list (A3): refused unless forced with a reason.
		const trains = flags.force === true ? undefined : trainsRefusal(runningTrains(slot.stateDir, { ...(deps.train?.now ? { now: deps.train.now } : {}), ...(deps.train?.alive ? { alive: deps.train.alive } : {}) }), "give --force with --reason to restart anyway");
		if (trains) return (err(`${trains}\n`), 1);
		const done = await restart(ctx, { reason, downgrade: flags.downgrade === true });
		json({ server: done.server, pid: done.record.pid, version: done.record.version, url: guiUrl(done.record) });
		return 0;
	}

	async function up() {
		// One time limit for the whole call: the lock wait, the start wait, and the wait for another's start together (the start wait itself is the platform's, 60 s on Windows and 20 s elsewhere, within it).
		const steps: Step[] = [], warnings: Warning[] = [], timeoutMs = Number(flags.timeout ?? UP_SECONDS[ctx.platform === "win32" ? "win32" : "other"]) * 1000, deadline = ctx.now() + timeoutMs, desk = env.STRAW_BOSS_DESK === "1";
		let unlock = () => {};
		const stepOf = async <T>(name: string, body: () => Promise<{ value: T; detail?: string }>): Promise<T> => {
			const began = ctx.now();
			try {
				const { value, detail } = await body();
				steps.push({ name, ok: true, ms: ctx.now() - began, ...(detail ? { detail } : {}) });
				return value;
			} catch (error) {
				steps.push({ name, ok: false, ms: ctx.now() - began });
				throw error instanceof StepError ? error : new StepError(name, (error as Error).message, error instanceof ServerError && error.startError && CANNOT_RUN.has(error.startError.code) ? 3 : 1, error instanceof ServerError ? error.wait : undefined, error instanceof ServerError ? error.startError : undefined);
			}
		};
		/** The `base` and `tower` steps of a desk `up`. */
		const homeBase = async (herdr: HerdrRun, dirFlag: string, label: string) => {
			const { workspace, created, dir, made } = await stepOf("base", async () => {
				const release = await deskLockFor(ctx);
				if (!release) throw new Error(`busy: another \`up --dir\` holds ${fileOf(slot, "deskLock")}`);
				unlock = release;
				const known = readDesk(slot);
				if (known === "unreadable") warnings.push({ code: "desk_json_unreadable", text: `${fileOf(slot, "desk")} is no record of the home base; a new base is made` });
				// The recorded id is the base only while that workspace is still the base: Herdr gives a quit base's id to the next workspace it numbers.
				let kept: DeskRecord | undefined;
				if (typeof known === "object" && (await workspaces(herdr)).some((w) => w.workspace_id === known.workspace)) {
					if (await stillBase(herdr, known)) kept = known;
					else warnings.push({ code: "desk_base_replaced", text: `workspace ${known.workspace} is no longer the home base recorded in ${fileOf(slot, "desk")} (not labelled "${known.label}", none of its panes in ${known.dir}); a new base is made` });
				}
				// The folder is judged only for a base that is made; a kept base keeps its own.
				const base = kept ? { record: kept, made: undefined } : await makeBase(herdr, ctx, baseFolder(dirFlag), label);
				return { value: { workspace: base.record.workspace, created: kept === undefined, dir: base.record.dir, made: base.made }, detail: kept === undefined ? "made" : "found" };
			});
			const answer = await stepOf("tower", async () => {
				const found = await ensureTowerVia(ctx, { workspace, cwd: dir, boss: true, ...(made ? { made } : {}), ms: within(ctx, deadline, 30_000) });
				return { value: found, detail: found.opened ? "opened" : "found" };
			});
			return { workspace, pane: answer.pane, tower: answer.id, created: created || answer.opened };
		};
		try {
			await stepOf("herdr", async () => {
				if (!(await (deps.herdrListens ?? herdrListens)(ctx, within(ctx, deadline, 2000)))) throw new StepError("herdr", `no Herdr server answers at ${slot.herdr}`);
				// The folder's owner is judged before its record is read (R13-F003).
				const found = await trusted(ctx, deadline);
				if (found && found.herdr !== slot.herdr) throw new StepError("herdr", `the record in ${slot.dir} serves ${found.herdr}, not ${slot.herdr}`);
				return { value: undefined };
			});
			const cli = deps.herdrCli ?? hostFor("cli"), herdr: HerdrRun = (args, ms) => cli(args, within(ctx, deadline, ms ?? 5000)), deskSteps = flags.dir !== undefined;
			const integration = deskSteps ? await stepOf("integration", async () => {
				const state = await ensureIntegration(herdr, (ms) => within(ctx, deadline, ms)).catch((error: Error) => { throw new StepError("integration", error.message); });
				if (state === "installed") warnings.push({ code: "integration_installed", text: "installed Herdr's pi integration for this agent directory (herdr integration install pi)" });
				return { value: state, detail: state };
			}) : undefined;
			const plan = await stepOf("version", async () => {
				const seen = await probe(ctx, deadline), record = seen.record;
				if (seen.denied && record) {
					warnings.push({ code: "server_unreachable", text: unreachableText(record) });
					return { value: "ensure" as const, detail: "a server runs and refused this process" };
				}
				if (!seen.live || !record) return { value: "ensure" as const, detail: "no server runs" };
				if (newer(version, record.version)) return { value: "upgrade" as const, detail: `server ${record.version}, package ${version}` };
				if (newer(record.version, version)) {
					if (flags.exact) throw new StepError("version", `the server runs ${record.version}, newer than this package's ${version}, and --exact was given`);
					warnings.push({ code: "server_newer", text: `the server runs ${record.version}, this package is ${version}` });
				}
				if (desk && !record.desk) return { value: "desk" as const, detail: "the server runs without the desk switch" };
				if (!desk && record.desk) warnings.push({ code: "desk_on", text: "the server runs with the desk switch (STRAW_BOSS_DESK=1)" });
				return { value: "ensure" as const };
			});
			const { server: how, record } = await stepOf<{ server: "found" | "started" | "restarted" | "upgraded"; record: ServerRecord }>("server", async () => {
				if (plan === "upgrade" || plan === "desk") {
					// SBR-F002: the restart of an upgrade or a desk switch would cut a running train too; `--force --reason` goes ahead.
					const cut = flags.force === true ? undefined : trainsRefusal(runningTrains(slot.stateDir, { ...(deps.train?.now ? { now: deps.train.now } : {}), ...(deps.train?.alive ? { alive: deps.train.alive } : {}) }), "give --force with --reason to restart anyway");
					if (cut) throw new StepError("server", cut);
					const done = await restart(ctx, { reason: `${plan === "upgrade" ? "upgrade" : "desk switch"}${flags.force === true ? ` (forced: ${String(flags.reason).replace(/\s+/g, " ").slice(0, 150)})` : ""}`, upgrade: plan === "upgrade", boss: true, deadline, counts: false });
					return { value: { server: done.server, record: done.record }, detail: `${done.server}: ${plan === "upgrade" ? "upgrade" : "desk switch"}` };
				}
				const done = await ensure(ctx, { boss: true, deadline });
				// A server that runs and was left alone (R13d) has no GUI to ask for: its words name what to do.
				if ("record" in done && done.unreachable) throw new StepError("server", done.unreachable);
				if ("record" in done) return { value: { server: done.server, record: done.record } };
				if (done.skipped.do === "nothing") {
					// A start or restart is under way (its requester held the lock): wait for it.
					const ready = await waitReady(ctx, Math.max(0, deadline - ctx.now()));
					if (ready && "pid" in ready) return { value: { server: "found" as const, record: ready } };
					throw new StepError("server", "a start of the server is under way and did not finish in time", 1, "hello");
				}
				throw new StepError("server", done.skipped.do === "refuse" ? done.skipped.text : "the server was not started");
			});
			const loud = detachWarning(record);
			if (loud) warnings.push({ code: "breakaway_failed", text: loud });
			// The home base and its tower (S5 steps `base` and `tower`), under `desk.lock`: the base in `desk.json` while Herdr lists it, else a new one; its tower is the server's `ensure-tower`,
			// which starts no pi. `created` says whether this run made the base or the tower.
			const base = deskSteps ? await homeBase(herdr, String(flags.dir), String(flags.label)) : undefined;
			unlock();
			const url = await stepOf("gui", async () => ({ value: await guiStep(record, warnings, deadline) }));
			json({
				url, pid: record.pid, started: record.started, version: record.version, package: version, mode: record.mode, desk: record.desk, server: how, log: record.log, steps, warnings,
				...(base ? { workspace: base.workspace, pane: base.pane ?? null, tower: base.tower, created: base.created, integration } : {}),
			});
			return 0;
		} catch (error) {
			if (!(error instanceof StepError)) throw error;
			// A refusal of the folder (`acl`) is the reason; the folder's own `start-error.json` is not read then, and is read otherwise only once the folder is judged (b1f-F004).
			const startError = error.startError?.code === "acl" ? error.startError : (await filed()) ?? error.startError;
			err(`${JSON.stringify({ step: error.step, ...(error.wait ? { wait: error.wait } : {}), reason: error.message, steps, warnings, log: fileOf(slot, "log"), ...(startError ? { startError } : {}) })}\n`);
			return error.exit;
		} finally {
			unlock();
		}
	}

	/**
	 * The GUI of the server: `up` is the boss's own start, so it starts a GUI that was stopped on purpose, then waits for the URL to answer 200. The URL comes from the server's own answer
	 * (it knows the port it bound); a server that cannot be asked (it refused this process) has the one its record names.
	 */
	async function guiStep(record: ServerRecord, warnings: Warning[], deadline: number): Promise<string> {
		let reply: Awaited<ReturnType<typeof callControl>>["reply"];
		try {
			reply = (await callControl(record.socket, record.secret, { cmd: "gui", boss: true }, within(ctx, deadline, 15_000))).reply;
		} catch (error) {
			const known = guiUrl(readRecord(slot));
			if (known && error instanceof ControlError && error.failure === "denied") return known;
			throw new StepError("gui", `the server did not take the request for its GUI: ${(error as Error).message}`);
		}
		if (!reply?.ok) {
			const last = readRecord(slot)?.lastError, tail = tailLog(fileOf(slot, "log"), 20);
			throw new StepError("gui", `the GUI did not start: ${String(reply?.error ?? "no answer")}${last ? ` (${last.code}: ${last.text})` : ""}\n${tail.join("\n")}`);
		}
		// SAFETY: a reply with ok set and no error is the server's answer to gui-start, which carries the port and token.
		const { port, token } = reply as unknown as { port: number; token: string };
		for (;;) {
			if (await (deps.pageAnswers ?? ((gui) => pageAnswers(gui as Parameters<typeof pageAnswers>[0])))({ port, token })) break;
			if (ctx.now() >= deadline) throw new StepError("gui", `the GUI's URL did not answer within the time given`, 1, "start");
			await ctx.sleep(100);
		}
		if (typeof reply.remoteNote === "string") warnings.push({ code: "remote_off", text: reply.remoteNote });
		if (typeof reply.lanNote === "string") warnings.push({ code: "lan_off", text: reply.lanNote });
		return String(reply.url);
	}

	async function serve() {
		const lock = await lockFor(ctx, lockWaitFor(ctx));
		let released = false;
		const release = () => { if (!released) { released = true; lock.release(); } };
		try {
			// A legacy server is ended by signal as every start does it (R13d); one that runs and cannot be asked is not raced by a foreground server either.
			const seen = await settleLegacy(ctx, await probe(ctx));
			const held = heldError(ctx, seen);
			if (held) throw held;
			if (seen.live && seen.record) {
				if (seen.record.mode === "serve") {
					release();
					err(`${JSON.stringify({ error: "a serve server already runs", pid: seen.record.pid, version: seen.record.version, log: seen.record.log })}\n`);
					return 4;
				}
				// A live detached server hands over by the restart path, and this process runs in the foreground in its place: exiting instead would make a supervisor
				// start it again and again while the server that runs is one no supervisor watches.
				await takeOver(ctx, seen.record);
			}
			// A supervisor's start is the infra's explicit choice, and a stop is never left on a `serve` server, so a `stopped` found here is an earlier detached server's.
			clearStopped(slot, true); // the server's stop only: a GUI stopped on purpose stays so
			clearStartError(slot);
			scrubIdentity();
			const handle = await server({ slot, env: serverEnv(env), mode: "serve", by: ctx.by, version });
			const code = await foreground(handle, release);
			return code;
		} finally {
			release();
		}
	}

	async function runDetached() {
		if (flags.detached !== true) throw new UsageError("run is the server's own start: use `up`, or `serve` in the foreground");
		scrubIdentity();
		const via = flags.detach === "wmi" ? "wmi" as const : flags.detach === "wmi-in-job" ? "wmi-in-job" as const : flags.detach === "direct" ? "direct" as const : undefined;
		const detach = via ? { via, ...(typeof flags["detach-reason"] === "string" ? { failure: flags["detach-reason"] } : {}) } : undefined;
		const aclToken = typeof flags["acl-token"] === "string" ? flags["acl-token"] : undefined;
		const handle = await server({ slot, env: serverEnv(env), mode: "detached", by: ctx.by, version, ...(detach ? { detach } : {}), ...(aclToken ? { aclToken } : {}) });
		return foreground(handle, () => {});
	}
	/** The server in this process: signals end it without marking a stop (a kill or a reboot is not a stop), and the exit code is its own. */
	async function foreground(handle: ServerHandle, ready: () => void) {
		(deps.signals ?? ((leave) => (["SIGTERM", "SIGINT", "SIGHUP"] as const).forEach((signal) => process.once(signal, leave))))(() => void handle.shutdown(0).catch(() => {}));
		// A crash that leaves the remote serve entry up lets a process that binds the dead remote port see the paired phones' tokens (RVD27-F002): a fatal JS error takes the entry down on the way out, as a signal does.
		(deps.fatal ?? onFatal)((error) => {
			void handle.shutdown(1).catch(() => {});
			const text = (() => { try { return error instanceof Error ? error.stack ?? error.message : String(error); } catch { return "<unprintable>"; } })();
			err(`fatal: ${text}\n`);
		});
		void handle.ready.then(ready);
		return handle.done;
	}
	/** What the starter's shell may have set and the server must not carry: its intercom identity, so the broker client registers the server's own. */
	function scrubIdentity() {
		for (const key of Object.keys(env)) if (isIdentity(key)) delete env[key];
	}
}

let main: Promise<typeof import("./main.ts")> | undefined;
// SAFETY: main.mjs sits beside cli.mjs in dist/server (main.ts beside cli.ts in a checkout) and exports what main.ts does.
const loadMain = () => (main ??= import(new URL(import.meta.url.endsWith(".ts") ? "./main.ts" : "./main.mjs", import.meta.url).href) as Promise<typeof import("./main.ts")>);
const selfPath = () => fileURLToPath(import.meta.url.split("?")[0]!);

// Run as a script (the path to this file may reach it through a symlink).
const realpath = (path: string) => { try { return realpathSync(path); } catch { return path; } };
if (process.argv[1] && realpath(selfPath()) === realpath(process.argv[1])) {
	// On Windows the reads this process waits on (a PowerShell child for a start time) are unref'd so that pi may leave with one pending, and a process that only waits on them
	// runs out of work and ends with its top-level await unsettled (exit 13, seen in the VM). A timer that is not unref'd holds it until `run` has an answer; `process.exit` ends it.
	setInterval(() => {}, 2 ** 30);
	// A reader that left early (`hold list | grep -q …`) ends the command without a stack trace, with the exit code it always had. The server lives on without its starter's output.
	if (process.argv[2] !== "serve") process.stdout.on("error", (cause: NodeJS.ErrnoException) => { if (cause.code === "EPIPE") process.exit(1); throw cause; });
	const code = await run(process.argv.slice(2));
	await new Promise<void>((resolve) => process.stdout.write("", () => resolve()));
	process.exit(code);
}
