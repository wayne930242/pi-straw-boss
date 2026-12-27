import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { parse, type Word } from "unbash";
import { execFileExe, searchPath } from "../exe.mjs";

// Asked once before a command waits for a heavy slot (heavyguard.ts, server/heavycli.ts) or for its turn on a line (server/turncli.ts): did it pass already on the same inputs? `still-green` (0.2.0 or newer) answers that in about a
// second and starts no test: with `STILL_GREEN=reuse-only` it ends 0 when a pass holds, else 75. The question is the command itself with that variable, so all else it compares is as in the run. A command that does not end in such a
// still-green would run its tests for the question, without a slot. So it is asked only when its text shows that it does: one simple command, which is still-green, or an npm or pnpm script that is nothing but still-green. Any doubt is no answer, and the command waits as ever.

const ASK_MS = 3000;
/** Variables that lead a command elsewhere than its text says, or answer for still-green: set before the command (`LEADS`), or in its environment already (`BENT`). */
const LEADS = /^(?:STILL_GREEN\w*|PATH|HOME|CDPATH|BASH_ENV|ENV|p?npm_config_\w+)$/i, BENT = /^(?:STILL_GREEN|STILL_GREEN_RUN|CDPATH|BASH_ENV|BASH_FUNC_.*|p?npm_config_(?:workspaces?|include_workspace_root|script_shell|dir))$/i;

/** A word the shell takes as it stands, but for file names it fills in. */
const plain = (w: Word) => (w.parts ?? []).every((p) => p.type === "Literal" || p.type === "SingleQuoted" || p.type === "Glob" || (p.type === "DoubleQuoted" && p.parts.every((q) => q.type === "Literal")));
type Node = ReturnType<typeof parse>["commands"][number]["command"];
function wordsOf(n: Node | undefined): string[] | undefined {
	if (n?.type !== "Command" || !n.name) return undefined;
	const words = [n.name, ...n.suffix].map((w) => (w.type === "Word" && plain(w) ? w.value : undefined));
	const set = n.prefix.every((p) => p.type === "Assignment" && !p.append && !p.index && p.value.type === "Word" && plain(p.value) && !LEADS.test(p.name));
	return set && words.every((w) => w !== undefined) ? words : undefined;
}
interface Run { words: string[]; cwd: string }
/** A shell text that is one simple command, after one `cd <folder> &&` at most: its words, and the folder it runs in. */
function simple(text: string, cwd: string, home = ""): Run | undefined {
	const { commands: [only, ...more], errors } = parse(text), n = only?.command;
	if (!only || more.length || only.background || errors?.length) return undefined;
	if (n?.type !== "AndOr") { const words = wordsOf(n); return words && { words, cwd }; }
	const [cd, to, ...rest] = wordsOf(n.commands[0]) ?? [], words = wordsOf(n.commands[1]);
	if (n.commands.length !== 2 || n.operators[0] !== "&&" || cd !== "cd" || !to || to.startsWith("-") || rest.length || !words) return undefined;
	return { words, cwd: resolve(cwd, to.replace(/^~(?=\/|$)/, home)) };
}

/** The nearest folder from `cwd` up that holds one of these. */
function above(cwd: string, ...names: string[]): string | undefined {
	for (let at = cwd; ; at = dirname(at)) {
		if (names.some((name) => existsSync(join(at, name)))) return at;
		if (dirname(at) === at) return undefined;
	}
}
const json = (file: string) => { try { return JSON.parse(readFileSync(file, "utf8")) as { name?: unknown; version?: unknown; scripts?: Record<string, unknown> }; } catch { return undefined; } };
/** Whether this program is a still-green that knows the switch; an older one runs the tests. In a `.bin` folder it is a link to the package or, by pnpm, a script beside it. */
function knows(file: string): boolean {
	const own = [join(dirname(realpathSync(file)), "..", "package.json"), join(dirname(file), "..", "still-green", "package.json")].map(json).find((p) => p?.name === "still-green");
	return /^(?:0\.(?:[2-9]|\d\d+)|[1-9]\d*\.\d+)\.\d+$/.test(String(own?.version));
}
const BIN = join("node_modules", ".bin", "still-green");
/** The still-green that npm, pnpm and npx find for a package. */
const installed = (root: string) => { const at = above(root, BIN); return at !== undefined && knows(join(at, BIN)); };

/** The script a package manager's words run. An option of its own is a doubt: it may name another package. */
function scriptOf(manager: string, words: readonly string[]): string | undefined {
	const end = words.indexOf("--"), own = words.slice(0, end < 0 ? undefined : end).filter((w) => w !== "-s" && w !== "--silent"), [verb = "", name] = own;
	if (own.some((w) => w.startsWith("-"))) return undefined;
	return verb === "run" || verb === "run-script" ? name : /^(?:t|tst|test)$/.test(verb) ? "test" : manager === "pnpm" && verb.startsWith("test") ? verb : undefined;
}
/** Whether this command is surely a still-green that only answers when it is asked. Reads files, starts nothing. */
function sure(program: readonly string[], at: string, env: NodeJS.ProcessEnv): boolean {
	if (Object.keys(env).some((name) => env[name] !== undefined && BENT.test(name))) return false;
	const inShell = /^(?:ba)?sh$/.test(basename(program[0] ?? "")), run = !inShell ? { words: [...program], cwd: at } : program.length === 3 && program[1] === "-c" ? simple(program[2]!, at, env.HOME) : undefined;
	if (!run) return false;
	const [first = "", ...rest] = run.words, root = above(run.cwd, "package.json", "node_modules");
	if (first === "npx") return rest[0] === "still-green" && installed(root ?? run.cwd);
	if (first === "still-green") return (env.PATH ?? "").split(delimiter).every(isAbsolute) && knows(searchPath(first, { env })); // `searchPath` skips a relative folder, a shell does not
	if (basename(first) === "still-green") return knows(resolve(run.cwd, first));
	const name = first === "npm" || first === "pnpm" ? scriptOf(first, rest) : undefined, scripts = root === undefined || name === undefined ? undefined : json(join(root, "package.json"))?.scripts;
	if (!scripts || typeof scripts[name!] !== "string" || scripts[`pre${name}`] !== undefined || scripts[`post${name}`] !== undefined) return false;
	const script = simple(scripts[name!] as string, root!);
	return script?.words[0] === "still-green" && script.cwd === root && installed(root!);
}

/** still-green's own line when this program (its words, or `sh -c` with its text) passed already on the same inputs, so it need not run; undefined on anything else. `terminal`: its output goes to one, which still-green compares and a question cannot have. */
export async function passed(program: readonly string[], o: { cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal | undefined; terminal?: boolean; ms?: number | undefined }): Promise<string | undefined> {
	try {
		if (o.terminal || o.signal?.aborted || !sure(program, o.cwd, o.env)) return undefined;
	} catch { return undefined; }
	// pnpm would first install what is missing. The run gets this variable from pnpm itself, so it is no difference.
	const env = { ...o.env, STILL_GREEN: "reuse-only", ...(/\bpnpm\b/.test(program.join(" ")) ? { pnpm_config_verify_deps_before_run: "false" } : {}) };
	return new Promise((done) => execFileExe(program[0]!, program.slice(1), { cwd: o.cwd, env, deadline: o.ms ?? ASK_MS, ...(o.signal ? { signal: o.signal } : {}) }, (error, _out, err) => done(error ? undefined : /^still-green: not run: .+$/m.exec(err)?.[0])));
}
