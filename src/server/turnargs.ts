import { basename } from "node:path";
import { execFileSyncExe } from "../exe.mjs";
import { projectOf } from "../lead.ts";
import type { Caller } from "../lineops.ts";
import { ownsIn, type TurnRequest } from "../lines.ts";
import { parseAfter, parseAt, parseRange, parseSpan, rangeText, spanText } from "../linetext.ts";
import { tierOf } from "../priority.ts";
import { pidAlive } from "../slotfiles.ts";
import { beganOf } from "../startof.ts";
import { SESSION_PID, SESSION_PROJECT, TOP_SESSION, TURN_BOSS, todoMark } from "../turnmark.ts";
import { isName } from "../train/spec.ts";
import { LOCK_NAME } from "./trainlock.ts";

// The words of `cli.mjs turn …` (turncli.ts, joincli.ts): the usage, the options a turn is asked for with, and who calls.

export const TURN_USAGE = `usage: cli.mjs turn run --line NAME --what TEXT --est 10-20m [--cap 30m] [--key KEY] [--at 08:00 | --after 08:00|ENTRY] [--urgent WHY] [--carries ENTRY,ENTRY] [--session ID] [--name NAME] [--anywhere [--fresh]] -- PROGRAM [ARG...]
       cli.mjs turn list [--line NAME] [--json]
       cli.mjs turn join --line NAME --what TEXT --est 10-20m [--cap 30m] [--key KEY] [--at 08:00 | --after 08:00|ENTRY] [--urgent WHY] [--carries ENTRY,ENTRY]
       cli.mjs turn start|end [ENTRY] [--line NAME]   (end: [--failed | --yield])
       cli.mjs turn extend [ENTRY] --by 10m [--line NAME]
       cli.mjs turn attach [ENTRY] --to ENTRY [--line NAME]
       cli.mjs turn order ENTRY --before ENTRY [--line NAME]
       cli.mjs turn lend --what TEXT --est 80m --words "HIS WHOLE MESSAGE"   (the boss lent you his Mac in his own words; TEXT names no customer or ticket)
       cli.mjs turn lend --by 30m | --until 16:00   (you need it longer)
       cli.mjs turn back   (you are done with it)
  Enter the line when the work is ready, whatever the hour: who is next starts when the one before ends. Work that needs other work
  waits for it with --after ENTRY. A time (--at, --after 08:00) is only for a limit from outside: the boss or a customer set it, or a
  deployment window. An entry of 3 minutes at most, by the high end of --est, goes before longer ones, but before none that has
  waited 15 minutes, is for a high todo, was put in its place by hand, or is at the front; when the last runs of its --key took longer, it counts as long.
  run        for a command: waits for the turn, runs the program and passes the turn on; put it in MonitorCreate
  join       for work that is not one command (a UAT, a dev server, steps with a decision between them): enters the line, and sb wakes
             this session at its turn; start takes it within 5 minutes, end passes it on, and before its start end leaves the line;
             end ENTRY also drops an attached turn run, which has no monitor to stop
  extend     more time for a joined turn, once, up to half its cap; at the cap sb asks you, and never takes the turn itself
  attach     asks another entry to do this one's work in its run. When that session agrees (--carries) and its run ends done, both are done;
             else you get your old place back. A waiting turn run that is attached ends with 125, and sb tells its session how it went
  order      for the project's lead, between entries of its own project, which is that of the session they belong to; for any other order: call_tower why shared, first line "line: NAME"
  --anywhere on a busy mac line, try a configured Skylink host; defaults: --what the command, --est 2m; --fresh rebuilds its warm folder
  --line     the resource: 1 to 32 of a-z, 0-9 and -; the first turn makes the line
  --est      how long the program takes, as a range (10-20m, 90s-5m, 1-2h) or one figure
  --cap      where the program and all it started are stopped, counted from its start (default: 1.5 times the high end);
             what a program that ended by itself left running is not stopped, and holds the turn for a minute at most
             a stop ends a local ssh, not what it runs on the other machine: use ssh -tt, or a timeout there equal to the cap
  --key      names a repeated job: its actual times are kept under it, and its place for 15 minutes (default: --what)
  --at       books a start, at most a day ahead (08:00, or 2026-12-24T08:00): from then on the entry stands first, and before it no turn
             starts whose cap reaches into it; a turn that still runs then is not stopped, and a joined entry that is not started within
             5 minutes gives the slot up. Run again over 5 minutes late, it is an ordinary entry, not tomorrow's booking; a time that
             went by within 4 hours and is no entry's of yours is refused: leave --at out, or name the date. For a start that somebody
             outside set, such as a release window; refused inside a turn this session holds
  --after    after another entry (its id in turn list), or not before a time of day or a date and time; others pass meanwhile
  --urgent   goes to the front, behind the running turn; the reason is shown in turn list
  --carries  the attached entries whose work this run does too, by id: say it only when it is true. To say it later, join again with the
             same --key, or, while it still waits, stop its monitor and run again
exit of run: the program's own, 124 at the cap, 125 attached to another run, or started again elsewhere (the program did not run), 2 usage, 127 program not found,
             143 stopped or dropped
exit of the others: 0, 1 refused or not your turn yet, 2 usage
`;
export const oneLine = (text: string, max: number) => text.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().slice(0, max);

/** Options with a value (`--line box2`), those without (`--json`), and the words between them, up to a `--`; or what is wrong with them. */
export function readOptions(argv: readonly string[], known: readonly string[], plain: readonly string[] = [], words = 0): { flags: Record<string, string>; words: string[]; rest: string[] } | string {
	const flags: Record<string, string> = {}, found: string[] = [];
	let i = 0;
	for (; i < argv.length && argv[i] !== "--"; i++) {
		const name = /^--([a-z]+)$/.exec(argv[i]!)?.[1];
		if (name === undefined && !argv[i]!.startsWith("-") && found.length < words) { found.push(argv[i]!); continue; }
		if (name !== undefined && plain.includes(name)) { flags[name] = ""; continue; }
		if (name === undefined || !known.includes(name)) return `unknown option ${argv[i]}`;
		if (argv[i + 1] === undefined || argv[i + 1] === "--") return `${argv[i]} needs a value`;
		flags[name] = argv[++i]!;
	}
	return { flags, words: found, rest: argv.slice(i + 1) };
}

/** The session a call belongs to, and its intercom id where that is another one (a subagent's run). */
export function sessionOf(env: NodeJS.ProcessEnv, given?: string): { session: string; to?: string } {
	const reached = env.PI_INTERCOM_SESSION_ID || env.PI_SESSION_ID, session = (given || env.PI_SUBAGENT_ID || reached || "terminal").slice(0, 200);
	return { session, ...(!given && reached && reached !== session ? { to: reached.slice(0, 200) } : {}) };
}
const ENTRY_ID = /^[0-9a-f]{8,32}$/;
export interface Asked { line: string; program: string[]; /** The program as it was typed: `turn run` makes its path absolute. */ typed: readonly string[]; req: TurnRequest; anywhere?: { fresh: boolean } }
/** The words after `turn run` or `turn join`; or what is wrong with them. `cwd` names the project where no session does. */
export function parseTurn(sub: "run" | "join", argv: readonly string[], env: NodeJS.ProcessEnv, now: number, cwd?: string): Asked | string {
	const read = readOptions(argv, ["line", "what", "est", "cap", "key", "at", "after", "urgent", "carries", ...(sub === "run" ? ["session", "name"] : [])], sub === "run" ? ["anywhere", "fresh"] : []);
	if (typeof read === "string") return read;
	const { flags, rest: program } = read, { line = "" } = flags;
	if (flags.anywhere !== undefined) { flags.what ??= program.join(" "); flags.est ??= "2m"; }
	const what = oneLine(flags.what ?? "", 120), key = oneLine(flags.key ?? what, 80);
	if (flags.fresh !== undefined && flags.anywhere === undefined) return "--fresh needs --anywhere";
	if (flags.anywhere !== undefined && line !== "mac") return "--anywhere needs --line mac";
	if (!LOCK_NAME.test(line)) return `turn ${sub} needs --line, 1 to 32 of a-z, 0-9 and -`;
	if (!what || !key) return `turn ${sub} needs --what: a few words on what runs`;
	const est = parseRange(flags.est ?? "");
	if (!est) return `turn ${sub} needs --est, a range such as 10-20m`;
	const cap = flags.cap === undefined ? Math.round(est.high * 1.5) : parseSpan(flags.cap);
	if (cap === undefined) return `--cap ${flags.cap} is not a time such as 30m`;
	if (cap < est.low) return `--cap ${spanText(cap)} is under the estimate ${rangeText(est)}: ${sub === "run" ? "the program would always be stopped" : "it would always be passed"}`;
	const after = flags.after === undefined ? undefined : parseAfter(flags.after, now);
	if (flags.after !== undefined && !after) return `--after ${flags.after} is neither a time such as 08:00 or 2026-12-24T08:00 nor an entry's id`;
	const booked = flags.at === undefined ? undefined : parseAt(flags.at, now);
	if (typeof booked === "string") return booked;
	if (booked && after) return "--at or --after, not both: --at books the start, --after only waits";
	const urgent = flags.urgent === undefined ? undefined : oneLine(flags.urgent, 200);
	if (urgent === "") return "--urgent needs its reason";
	const carries = flags.carries?.split(",").map((x) => x.trim());
	if (carries && !carries.every((x) => ENTRY_ID.test(x))) return `--carries ${flags.carries} is not the ids of entries, such as ab12cd34,ef56ab78`;
	if (sub === "run" && !program.length) return "turn run needs a program after --";
	if (sub === "join" && program.length) return "turn join takes no program: turn run runs one";
	const mark = todoMark(env), todo = mark?.uid ?? (mark ? undefined : env.SB_TODO), title = oneLine(mark?.title ?? "", 120); // a main's todo in progress, or the one a subagent was launched for
	const name = oneLine(flags.name ?? env.PI_SUBAGENT_NAME ?? "", 80), slot = Number(env.SB_HEAVY_HELD), project = cwd === undefined ? undefined : projectFor(env, cwd), folder = cwd === undefined ? undefined : projectOf(cwd) ?? "";
	return {
		line, program, typed: [...program], ...(flags.anywhere !== undefined ? { anywhere: { fresh: flags.fresh !== undefined } } : {}),
		req: {
			what, key, ...sessionOf(env, flags.session), ...((top) => (top && top !== sessionOf(env, flags.session).session ? { top: top.slice(0, 200) } : {}))(env[TOP_SESSION]), est, cap, tier: tierOf(mark ? mark.tier : env.SB_TIER), head: oneLine(program[1] === "-c" ? program[2] ?? "" : program.join(" "), 80), ...(name ? { name } : {}), ...(booked ? { booked: booked.at, after: booked, ...(flags.at!.includes("T") ? { dated: true as const } : {}) } : after ? { after } : {}), ...(urgent ? { urgent } : {}), ...(carries ? { carries } : {}),
			...(env[TURN_BOSS] ? { boss: true as const } : {}), ...(todo ? { todo: todo.slice(0, 100) } : {}), ...(title ? { title } : {}), ...(project ? { project, ...(folder !== undefined && folder !== project ? { folder } : {}) } : {}), ...(sub === "run" && Number.isSafeInteger(slot) && slot > 0 ? { slot: { k: slot, ...(env.SB_HEAVY_ID ? { id: env.SB_HEAVY_ID } : {}) } } : {}),
		},
	};
}
/** The project whose lead may order this entry: its session's, wherever the command runs. A shell of no living session has its folder's; none when that does not say. */
const projectFor = (env: NodeJS.ProcessEnv, cwd: string) => ((project, pid) => (isName(project) && pid > 1 && pidAlive(pid) ? project : projectOf(cwd)))(env[SESSION_PROJECT], Number(env[SESSION_PID]));

const SHELL = /^-?(?:ba|z|da|k|c|tc|fi)?sh$|^(?:env|sudo|timeout|login)$/;
/** The pi process this command was called from: the one its session's sb names, else (a session whose sb is older) the nearest process above that is no shell. */
export function callerPid(env: NodeJS.ProcessEnv, from: number = process.ppid): number {
	const named = Number(env[SESSION_PID]);
	if (Number.isSafeInteger(named) && named > 1 && pidAlive(named)) return named;
	if (process.platform === "win32") return from;
	for (let pid = from, hops = 0; pid > 1 && hops < 12; hops++) {
		let row: RegExpExecArray | null;
		try { row = /^\s*(\d+)\s+(.+?)\s*$/.exec(String(execFileSyncExe("ps", ["-o", "ppid=,comm=", "-p", String(pid)], { encoding: "utf8", timeout: 2000, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "ignore"] }))); } catch { break; }
		if (!row) break;
		if (!SHELL.test(basename(row[2]!))) return pid;
		pid = Number(row[1]);
	}
	return from;
}
/** Who calls `turn start` and the like. */
export function callerOf(stateDir: string, env: NodeJS.ProcessEnv): Caller {
	const { session, to } = sessionOf(env), name = oneLine(env.PI_SUBAGENT_NAME ?? "", 80), pid = callerPid(env);
	return { session, pid, ...beganOf(pid), ...(to ? { to } : {}), ...(name ? { name } : {}), owns: (holder) => ownsIn(stateDir)(holder, session) };
}
