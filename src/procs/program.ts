import { type ChildProcess, spawn } from "node:child_process";
import { constants } from "node:os";
import type { Writable } from "node:stream";
import { resolveExe } from "../exe.mjs";
import { noteOwned } from "./killguard.ts";
import type { Ref } from "./proc.ts";

// The program a wrapper runs for its caller (`heavy run`, server/heavycli.ts; `turn run`, server/turncli.ts): found through exe.mjs, with the wrapper's own stdio, in a process group of its own where there
// are groups, so the wrapper can end all of it.
// A turn on a resource line must not pass on while its program runs, so there the program is gated and guarded. Gated: a shell in the program's place waits for a word on fd 3 and then becomes the program,
// which gives the caller the pid to write down first; a wrapper that dies before it says the word closes the pipe, and nothing starts. Guarded: a second shell, outside the group, waits on the wrapper's pipe
// and ends all the program started (family.ts) when the wrapper is killed, as pi's bash tool does at Escape or a timeout (SIGKILL to the wrapper's own group, which the program is not in).

export interface Exit { code: number | null; signal: NodeJS.Signals | null; error?: Error }
export interface Program {
	child: ChildProcess; pid: number; /** It leads a process group of its own. */ group: boolean; exited: Promise<Exit>;
	/** Lets a gated program start. */ go(): void; /** Leaves a gated program unstarted: its shell ends. */ drop(): void;
}
export interface ProgramIo { cwd: string; env: NodeJS.ProcessEnv; platform?: NodeJS.Platform | undefined; err(text: string): void; /** The program waits for `go` (not on Windows, which has no `sh`). */ gate?: boolean }

const SH = "/bin/sh"; // a literal absolute path: both run only where there are process groups
const GATE = 'read -r go <&3 || exit 143; exec 3<&-; [ -e "$1" ] || { echo "$1 was not found" >&2; exit 127; }; exec "$@"'; // the sh of macOS says 126 for a file that is not there
// The guard does in `sh` what family.ts does here, and says there why a group is the program's. It reads what the wrapper knew at its last look (`known <pid>@<start time> …`, on Linux
// also `<pid>@<start tick>`, which decides where /proc tells it now: a corrected wall clock changes the start time text, procs/birth.ts), and once the pipe closes with no `ended` it looks itself: `ps`,
// and `awk` for the walk, whose answer is `=<groups that run, inner ones first>|<all that is known>`. A table counts only when `ps` ended well (`end`) and the guard itself is in it: a part of one would read as processes that are gone. Without a table it goes by the
// groups of its last good look that still answer, and before the first by the program's own group, only while the program is among what the wrapper knew. A look without a table never says that all is gone: the program may have ended while a group below it, which only a table shows, runs on. It signals neither number 1 or below nor its own group.
const WALK = `
function seen(p) { return (p in tick) && (p in ticked) ? ((p "@" tick[p]) in was) : (at[p] in was) }
NR == 1 { for (i = 1; i <= NF; i++) { was[$i] = 1; if ($i ~ /^[0-9]+@[0-9]+$/) ticked[substr($i, 1, index($i, "@") - 1)] = 1 } next }
NR == 2 { for (i = 1; i <= NF; i++) held[$i] = 1; next }
$1 == "end" { whole = 1; next }
whole { if (match($0, /[)] [^)]*$/) && split(substr($0, RSTART + 2), stat, " ") > 19 && stat[20] ~ /^[0-9]+$/) tick[$1] = stat[20]; next }
{ n++; pid[n] = $1; up[n] = $2; grp[n] = $3; dead[n] = $4 ~ /^Z/; id[n] = $1 "@" $5 "_" $6 "_" $7 "_" $8 "_" $9; at[$1] = id[n] }
END {
	if (!whole || !(me in at)) exit 1
	for (p in at) if (seen(p)) mine[p] = 1
	for (g in held) if (!(g in at) || seen(g)) ours[g] = 1
	do {
		more = 0
		for (i = 1; i <= n; i++) {
			if (!(pid[i] in mine) && ((up[i] in mine) || (grp[i] in ours))) { mine[pid[i]] = 1; more = 1 }
			if ((pid[i] in mine) && !(grp[i] in ours)) { ours[grp[i]] = 1; more = 1 }
		}
	} while (more)
	for (i = 1; i <= n; i++) if (pid[i] in mine) { all = all " " id[i] ((pid[i] in tick) ? " " pid[i] "@" tick[pid[i]] : ""); of[pid[i]] = grp[i]; if (!dead[i]) runs[grp[i]] = 1 }
	for (most = more = 1; more && most < 50; ) {
		more = 0
		for (i = 1; i <= n; i++) if ((pid[i] in mine) && (up[i] in of) && of[up[i]] != grp[i] && deep[grp[i]] < deep[of[up[i]]] + 1) { deep[grp[i]] = deep[of[up[i]]] + 1; if (deep[grp[i]] > most) most = deep[grp[i]]; more = 1 }
	}
	for (i = most; i >= 0; i--) for (g in runs) if (deep[g] + 0 == i) live = live " " g
	print "=" live "|" all
}`;
const GUARD = `
program=$1 known=$2 walk=$3 groups=
while read -r word rest; do [ "$word" = ended ] && exit 0; known=$rest; done
proof=$known
look() {
	seen=
	[ -n "$proof" ] && seen=$({ printf '%s\n%s\n' "$known" "$groups"; ps -A -o pid=,ppid=,pgid=,stat=,lstart= && echo end; cat /proc/[0-9]*/stat; } | awk -v me=$$ "$walk")
	case $seen in
	=*) groups=\${seen%%|*} groups=\${groups#=} known=\${seen#*|} ;;
	*)
		last=$groups groups=
		[ -z "$last" ] && case " $known" in *" $program@"*) last=$program ;; esac
		for g in $last; do kill -s 0 -- "-$g" && groups="$groups $g"; done ;;
	esac
}
send() { for g in $groups; do [ "$g" -gt 1 ] && [ "$g" -ne $$ ] && for s in "$@"; do kill -s "$s" -- "-$g"; done; done; }
freeze() { was=none n=0; look; while [ -n "$groups" ] && [ "$groups" != "$was" ] && [ $n -lt 20 ]; do was=$groups n=$((n + 1)); send STOP; look; done; }
gone() { i=0; while [ $i -lt "$1" ]; do sleep "$2"; look; [ -n "$seen" ] && [ -z "$groups" ] && exit 0; i=$((i + 1)); done; }
freeze; send TERM CONT; gone 8 0.5
freeze; send KILL; gone 10 0.2`;

/** The exit code a wrapper leaves with for its program's end: its own, or 128 and the signal. */
export const codeOf = (e: Exit) => e.code ?? 128 + (e.signal ? constants.signals[e.signal] : 0);

/** Starts `program`; or the wrapper's exit code when it did not start: 127 for a program that is not found, 1 for another failure, said on `err`. The caller forgets the pid (`forgetOwned`) once it ended. */
export async function startProgram(program: readonly string[], io: ProgramIo): Promise<Program | number> {
	let file: string;
	try {
		file = resolveExe(program[0]!, { env: io.env });
	} catch (error) {
		io.err(`${(error as Error).message}\n`);
		return 127;
	}
	const group = (io.platform ?? process.platform) !== "win32";
	const gated = Boolean(io.gate) && group, args = program.slice(1), options = { cwd: io.cwd, detached: group, env: io.env };
	const child = gated ? spawn(SH, ["-c", GATE, "sh", file, ...args], { ...options, stdio: ["inherit", "inherit", "inherit", "pipe"] }) : spawn(file, args, { ...options, stdio: "inherit" });
	const word = gated ? (child.stdio[3] as Writable) : undefined;
	word?.on("error", () => { /* its shell is gone: `exited` tells */ });
	const exited = new Promise<Exit>((done) => {
		child.once("exit", (code, signal) => done({ code, signal }));
		child.once("error", (error) => done({ code: null, signal: null, error }));
	});
	if (child.pid === undefined) {
		io.err(`could not start ${program[0]}: ${(await exited).error?.message ?? "no process"}\n`);
		return 1;
	}
	noteOwned(child.pid);
	return { child, pid: child.pid, group, exited, go: () => void word?.end("go\n"), drop: () => void word?.destroy() };
}

/** The guard of a program: what the wrapper tells it, and the process it is. */
export interface Guard { pid?: number; /** What of the program was seen, for the guard to know it by. */ tell(known: readonly Ref[]): void; /** Nothing of the program runs: the guard ends and signals nothing. */ ended(): void }
/** Starts the guard of `program`, which leads a group of its own: when this process dies, it ends all the program started (SIGTERM, then SIGKILL after 4 s), and ends itself once that is gone. */
export function guardProgram(program: { pid: number; started?: string; birth?: string }): Guard {
	const word = (r: { pid: number; started?: string; birth?: string }) => [r.started?.trim().replace(/\s+/g, "_"), r.birth?.slice(r.birth.lastIndexOf(":") + 1)].flatMap((x) => (x ? [`${r.pid}@${x}`] : [])).join(" "); // as WALK writes it
	const guard = spawn(SH, ["-c", GUARD, "sh", String(program.pid), word(program), WALK], { cwd: "/", detached: true, stdio: ["pipe", "ignore", "ignore"], env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
	guard.on("error", () => { /* no guard: the line still holds the turn until the program is gone */ });
	guard.stdin.on("error", () => { /* it is gone */ });
	guard.unref();
	let told = "";
	return {
		...(guard.pid !== undefined ? { pid: guard.pid } : {}),
		tell(known) { const line = `known ${known.map(word).join(" ")}\n`; if (known.length && line !== told) guard.stdin.write((told = line)); },
		ended: () => void guard.stdin.end("ended\n"),
	};
}
