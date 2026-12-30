import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { type Command, forEachChild, parse, type SyntaxNode, type Word } from "unbash";
import { execFileExe, searchPath } from "../exe.mjs";
import { type HeavyRules, runners } from "../heavy.ts";

// Asked once before a command waits for a heavy slot (heavyguard.ts, server/heavycli.ts) or for its turn on a line (server/turncli.ts): did it pass already on the same inputs? `still-green` (0.2.0 or newer) answers that in about a
// second and starts no test: with `STILL_GREEN=reuse-only` it ends 0 when a pass holds, else 75. The question is the command itself with that variable, so all else it compares is as in the run. A command that does not end in such a
// still-green would run its tests for the question, without a slot. So it is asked only when its text shows that it does: one simple command, which is still-green, or an npm or pnpm script that is nothing but still-green. Any doubt is no answer, and the command waits as ever.
// A `bash` call runs its text as written whatever the answer is, so there more shapes are read (`questions`): each heavy command of the text is asked by itself.

const ASK_MS = 3000;
/** Settings of npm and pnpm that send a script to another package or shell. */
const BENDS = "workspaces?|(?:include[-_]?)?workspace[-_]?root|script[-_]?shell|shell[-_]?emulator|dir|global|location|package|call";
/** Variables that lead a command elsewhere than its text says, or answer for still-green: set before the command (`LEADS`), or in its environment already (`BENT`); and those settings in a file (`SETS`). */
const LEADS = /^(?:STILL_GREEN\w*|PATH|HOME|CDPATH|PREFIX|BASH_ENV|ENV|p?npm_config_\w+)$/i, BENT = new RegExp(`^(?:STILL_GREEN|STILL_GREEN_RUN|CDPATH|BASH_ENV|BASH_FUNC_.*|p?npm_config_(?:${BENDS}))$`, "i"), SETS = new RegExp(`^\\s*["']?(?:${BENDS})["']?[^\\S\\n]*(?:\\[\\][^\\S\\n]*)?(?:[=:]|$)`, "im");

/** Whether text outside single quotes holds what the shell fills in, or (`runs`) may run. The parser gives that as a part of its own, but inside a Glob it is easy to miss. */
const hides = (text: string, runs = false) => (runs ? /`|\$[({[]|[<>]\(/ : /`|\$[^\s|)]|[<>]\(/).test(text.replace(/\\[^]/g, ""));
/** A word the shell takes as it stands, but for file names it fills in. */
const plain = (w: Word) => (w.parts ?? [w]).every((p) => p.type === "SingleQuoted" || (p.type === "DoubleQuoted" ? p.parts.every((q) => q.type === "Literal" && !hides(q.text)) : (p === w || p.type === "Literal" || p.type === "Glob") && !hides(p.text)));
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
	const to = moved(n.commands[0], cwd, home), words = wordsOf(n.commands[1]);
	return n.commands.length === 2 && n.operators[0] === "&&" && to !== undefined && words ? { words, cwd: to } : undefined;
}
/** Where `cd <folder>` leads; none for a folder only the shell knows, or where a `..` behind a link may lead to two. */
function moved(n: Node | undefined, cwd: string, home = ""): string | undefined {
	const [cd, to = "", ...rest] = wordsOf(n) ?? [], word = n?.type === "Command" ? n.suffix[0] : undefined;
	if (cd !== "cd" || !to || to.startsWith("-") || rest.length || word?.type !== "Word" || word.parts?.some((p) => p.type === "Glob")) return undefined;
	const own = /^~(?:\/|$)/.test(word.text); // a quoted `~` is a folder of that name
	if (to.startsWith("~") && !(own && home)) return undefined;
	const path = own ? home + to.slice(1) : to;
	try { return realpathSync(resolve(cwd, path)) === realpathSync(resolve(realpathSync(cwd), path)) ? resolve(cwd, path) : undefined; } catch { return undefined; }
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

/** Whether a settings file that npm or pnpm may read in this folder has one of `BENDS`: the project's and those above it, the user's, and the global ones beside node and npm. */
function bent(at: string, env: NodeJS.ProcessEnv): boolean {
	const set = (name: string) => Object.keys(env).filter((key) => RegExp(`^p?npm_config_${name}$`, "i").test(key)).map((key) => env[key]!).filter(Boolean), home = env.HOME ?? "/", node = searchPath("node", { env }), folders = [at];
	while (dirname(folders[0]!) !== folders[0]) folders.unshift(dirname(folders[0]!));
	return [
		...folders.flatMap((f) => [join(f, ".npmrc"), join(f, "pnpm-workspace.yaml")]), join(home, ".npmrc"), ...set("userconfig"), ...set("globalconfig"),
		...[node, realpathSync(node)].map((file) => dirname(dirname(file))).concat(set("prefix"), env.PREFIX ?? []).map((f) => join(f, "etc/npmrc")),
		...[env.XDG_CONFIG_HOME ?? join(home, ".config"), join(home, "Library/Preferences")].flatMap((f) => [join(f, "pnpm/rc"), join(f, "pnpm/config.yaml")]),
	].some((file) => existsSync(file) && SETS.test(readFileSync(file, "utf8")));
}
/** The script a package manager's words run. An option of its own is a doubt: it may name another package. */
function scriptOf(manager: string, words: readonly string[]): string | undefined {
	const end = words.indexOf("--"), own = words.slice(0, end < 0 ? undefined : end).filter((w) => w !== "-s" && w !== "--silent"), [verb = "", name] = own;
	if (own.some((w) => w.startsWith("-"))) return undefined;
	return verb === "run" || verb === "run-script" ? name : /^(?:t|tst|test)$/.test(verb) ? "test" : manager === "pnpm" && verb.startsWith("test") ? verb : undefined;
}
/** Whether `PWD` names this folder through a link: a shell started here then takes `..` by that name, and lands elsewhere than the path says. */
const linked = (cwd: string, { PWD }: NodeJS.ProcessEnv) => { try { return !!PWD && PWD !== cwd && realpathSync(PWD) === realpathSync(cwd); } catch { return false; } };
/** Whether this command is surely a still-green that only answers when it is asked. Reads files, starts nothing. */
function sure(program: readonly string[], at: string, env: NodeJS.ProcessEnv): boolean {
	if (Object.keys(env).some((name) => env[name] !== undefined && BENT.test(name))) return false;
	const inShell = /^(?:ba)?sh$/.test(basename(program[0] ?? "")), run = !inShell ? { words: [...program], cwd: at } : program.length === 3 && program[1] === "-c" ? simple(program[2]!, at, env.HOME) : undefined;
	if (!run) return false;
	const [first = "", ...rest] = run.words, here = realpathSync(run.cwd), root = above(here, "package.json", "node_modules"); // npm starts from the folder itself, not from a link to it
	if (first === "npx") return rest[0] === "still-green" && installed(root ?? here) && !bent(here, env);
	if (first === "still-green") return (env.PATH ?? "").split(delimiter).every(isAbsolute) && knows(searchPath(first, { env })); // `searchPath` skips a relative folder, a shell does not
	if (basename(first) === "still-green") return knows(resolve(here, first));
	const name = first === "npm" || first === "pnpm" ? scriptOf(first, rest) : undefined, scripts = root === undefined || name === undefined ? undefined : json(join(root, "package.json"))?.scripts;
	if (!scripts || typeof scripts[name!] !== "string" || scripts[`pre${name}`] !== undefined || scripts[`post${name}`] !== undefined) return false;
	if (first === "pnpm" && above(here, "package.yaml", "package.json5")) return false; // pnpm reads these too
	const script = simple(scripts[name!] as string, root!);
	return script?.words[0] === "still-green" && script.cwd === root && installed(root!) && !bent(here, env);
}

/** still-green's own line when this program (its words, or `sh -c` with its text) passed already on the same inputs, so it need not run; undefined on anything else. `terminal`: its output goes to one, which still-green compares and a question cannot have. Windows is never asked: npm is a `.cmd` there, and paths and shells differ. `waits`: whether the run would have to wait now, looked at only when there is something to ask; else it runs at once and still-green answers in it. */
export async function passed(program: readonly string[], o: { cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal | undefined; terminal?: boolean; ms?: number | undefined; platform?: NodeJS.Platform | undefined; waits?: (() => boolean) | undefined }): Promise<string | undefined> {
	try {
		if ((o.platform ?? process.platform) === "win32" || o.terminal || o.signal?.aborted || linked(o.cwd, o.env) || !sure(program, o.cwd, o.env) || o.waits?.() === false) return undefined;
		// pnpm would first install what is missing. The run gets this variable from pnpm itself, so it is no difference.
		const env = { ...o.env, STILL_GREEN: "reuse-only", ...(/\bpnpm\b/.test(program.join(" ")) ? { pnpm_config_verify_deps_before_run: "false" } : {}) };
		return await new Promise((done) => execFileExe(program[0]!, program.slice(1), { cwd: o.cwd, env, deadline: o.ms ?? ASK_MS, ...(o.signal ? { signal: o.signal } : {}) }, (error, _out, err) => done(error ? undefined : /^still-green: not run: .+$/m.exec(err)?.[0])));
	} catch { return undefined; }
}

/** Programs that change no input of a test run, so what still-green says before them holds after them. */
const QUIET = /^(?:echo|printf|ls|rg|grep|cat|head|tail|wc|cut|sort|date|mktemp|sed|git|set|true|exit)$/, SEEN = /^(?:Statement|Script|AndOr|Pipeline|Command|Time|Negation|Word|Literal|SingleQuoted|DoubleQuoted|AnsiCQuoted|Glob|BraceExpansion|SimpleExpansion|ParameterExpansion|CommandExpansion|Assignment|Redirect|FileDescriptor)$/;
/** A sed script that only prints, deletes and replaces: `w`, `e` and `s///w` write or run something. No two parts beside each other take the same space, or a long script would hold pi for minutes. */
const LINE = String.raw`(?:\d+|\$|/(?:[^/\\\n]|\\.)*/)`, SED = new RegExp(String.raw`^(?:\s*(?:${LINE}(?:,\+?${LINE})?[^\S\n]*)?!?(?:[pdq=]|s([/|#,])(?:(?!\1)[^\\\n]|\\.)*\1(?:(?!\1)[^\\\n]|\\.)*\1[gpI\d]*)[^\S\n]*(?:[;\n]|$))+\s*$`);
/** What makes a quiet program write or run something, or changes how the shell reads on: by its words in one text, each after a space, and by the words. */
const LOUD: Readonly<Record<string, (args: string, words: readonly string[], cwd: string) => boolean>> = {
	sed: (_, words) => { const i = words.findIndex((w) => !/^-[nEr]*e?$/.test(w)); return !SED.test(words[i] ?? "") || words.slice(i + 1).some((w) => w.startsWith("-")); },
	mktemp: (_, words, cwd) => words.some((w, i) => !/^-[dqu]*t?$/.test(w) && !/^-[dqu]*t$/.test(words[i - 1] ?? "") && (!w.startsWith("/") || within(w, cwd))),
	sort: (a) => / (?:-[a-zA-Z]*o|--o|--comp)/.test(a), rg: (a) => / --(?:pre|hostname-bin)\b/.test(a), printf: (_, [first = ""]) => first.startsWith("-"),
	git: (a) => !/^ (?:-C \S+ )?(?:status|log|diff|show|rev-parse)\b/.test(a) || / --(?:o(?!neline\b)|ext)/.test(a), set: (a) => !/^(?: [-+][eux]+| [-+][eux]*o (?:pipefail|errexit|nounset|xtrace))+$/.test(a),
};
type Env = NodeJS.ProcessEnv;
/** Whether an absolute path lies in the checkout of `cwd`, by its name or by where its links lead. */
function within(path: string, cwd: string): boolean {
	const real = (p: string): string => { try { return realpathSync(p); } catch { return dirname(p) === p ? p : join(real(dirname(p)), basename(p)); } }, to = [resolve(path), real(resolve(path))], here = real(cwd);
	return [cwd, here, above(here, ".git") ?? above(here, "package.json") ?? here].some((top) => to.some((p) => `${p}/`.startsWith(`${top}/`)));
}
/** Whether a part of a shell text changes nothing that a still-green after it compares: quiet programs, also in substitutions, variables the environment does not have, and output that goes outside the checkout of `cwd`. */
function quiet(n: SyntaxNode, cwd: string, env: Env): boolean {
	if (!SEEN.test(n.type)) return false;
	if ((n.type === "Literal" || n.type === "Glob" || (n.type === "Word" && !n.parts)) && hides(n.text, true)) return false;
	if (n.type === "ParameterExpansion" && !/^\$\{#?\w+\}$/.test(n.text)) return false; // an index, `!` and `@P` read a value again, and may run what it holds
	if (n.type === "Assignment" && (n.index || (n.value?.type === "Word" && n.value.value.startsWith("-")))) return false; // `x=-i; sed $x`
	if (n.type === "Command") {
		const name = n.name?.value, words = n.args.map((w) => (w.type === "Word" ? w.value : w.text));
		if (name === undefined ? n.prefix.some((p) => p.type === "Assignment" && (env[p.name] !== undefined || LEADS.test(p.name))) : !QUIET.test(name) || LOUD[name]?.(words.map((w) => ` ${w}`).join(""), words, cwd)) return false;
	}
	if (n.type === "Redirect") {
		const to = n.target?.value ?? "", path = to.replace(/^~/, env.HOME ?? "").replace(/^\$(?:PWD\b|\{PWD\})/, cwd);
		const outside = /^(?:["']?\/|~\/|"?\$)/.test(n.target?.text ?? "") && !(path.startsWith("/") && within(path, cwd)); // another variable is taken for a folder elsewhere
		if (!outside && n.operator !== "<" && !(/^[<>]&$/.test(n.operator) && /^(?:\d+|-)$/.test(to))) return false;
	}
	let still = true;
	forEachChild(n, (child) => void (still &&= quiet(child, cwd, env)));
	return still;
}
/** A heavy command as it is asked: its own words, without `nice -n N` and its redirections. */
function asked(n: Command): string {
	const words = [n.name!, ...n.suffix].filter((w) => w.type === "Word" || w.type === "Assignment").map((w) => w.text);
	return [...n.prefix.filter((p) => p.type === "Assignment").map((p) => p.text), ...words.slice(/^nice -n \d+ /.test(words.join(" ")) ? 3 : 0)].join(" ");
}
/** The questions that settle whether a `bash` call needs a slot, each with its folder; none on any doubt. Each heavy command must be a sure one, alone or before a pipe, and before it only `cd <folder>` and quiet programs. What comes after the last one does not matter. Starts nothing. */
export function questions(text: string, cwd: string, env: Env, rules?: HeavyRules): { text: string; cwd: string }[] {
	const { commands, errors } = parse(text), found: { text: string; cwd: string }[] = [];
	/** The folder; undefined once something ran that may have changed an input. */
	let at: string | undefined = cwd, hits = 0;
	for (const { command, background } of commands) for (const [i, link] of (command.type === "AndOr" ? command.commands : [command]).entries()) {
		const stages = link.type === "Pipeline" ? link.commands : [link];
		for (const [j, n] of stages.entries()) {
			if (at === undefined || background) { at = undefined; break; }
			const here: string = at, own = n.type === "Command" ? runners(text.slice(n.pos, n.end), rules).hits.length : 0;
			if (n.type === "Command" && own && j === 0 && n.redirects.every((r) => quiet(r, here, env))) (found.push({ text: asked(n), cwd: here }), (hits += own));
			else if (own || !quiet(n, here, env)) at = i === 0 && stages.length === 1 ? moved(n, here, env.HOME) : undefined; // a `cd` behind `&&` or `||` may not happen
		}
	}
	// A heavy command that was not taken above, or that only the whole text shows, such as a script it writes and runs, is missing in `hits`.
	return !errors?.length && !linked(cwd, env) && hits === runners(text, rules).hits.length && found.length <= 3 && found.every((q) => sure(["bash", "-c", q.text], q.cwd, env)) ? found : [];
}
/** Whether every heavy command of a `bash` call passed already on the same inputs, so the call needs no slot. No promise when there is nothing to ask: the call then goes to its place in the queue at once. */
export function allPassed(text: string, o: Parameters<typeof passed>[1] & { rules?: HeavyRules | undefined }): Promise<boolean> | false {
	let list: ReturnType<typeof questions> = [];
	try { list = questions(text, o.cwd, o.env, o.rules); } catch { /* a doubt */ }
	return list.length > 0 && Promise.all(list.map((q) => passed(["bash", "-c", q.text], { ...o, cwd: q.cwd }))).then((lines) => lines.every((line) => line !== undefined));
}
