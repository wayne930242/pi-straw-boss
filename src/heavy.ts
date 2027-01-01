import { shellCalls, type Call } from "./heavy/commands.ts";
import { localScripts } from "./heavy/local.ts";
import { core, dropFlags, nameOf } from "./heavy/prefix.ts";

// Heavy commands (docs/specs/2026-12-05-load-gate.md §4.1). Only argv from executable shell syntax reaches the table; a long-lived server still vetoes a slot for the batch.

export type HeavyClass = "test" | "build" | "browser";
export interface Heavy { class: HeavyClass; pattern?: string; /** The program and its subcommand, for the board: `vitest`, `dotnet build`, `npm run test:one`. */ program: string }
/** `capacity.heavy` of config.json: regexes a segment (its words joined by one space) is matched against. */
export interface HeavyRules { add?: readonly string[]; skip?: readonly string[] }

const SCRIPT_TEST = /^test/, SCRIPT_BUILD = /^(?:build|check|typecheck|type-check|lint)/;
const CHROME = new Set(["chromium", "chromium-browser", "chrome", "google-chrome", "google-chrome-stable"]);

/** The segments of a command, each as its words with the shell's quotes taken off. A `#` at the start of a word comments out the rest of its line. */
export function segments(command: string): string[][] {
	const out: string[][] = [];
	let words: string[] = [], word = "", has = false, quote: string | undefined;
	const endWord = () => { if (has) words.push(word); word = ""; has = false; };
	const endSegment = () => { endWord(); if (words.length) out.push(words); words = []; };
	for (let i = 0; i < command.length; i++) {
		const c = command[i]!;
		if (quote) {
			if (c === quote) quote = undefined;
			else if (c === "\\" && quote === '"' && i + 1 < command.length) word += command[++i];
			else word += c;
			continue;
		}
		if (c === "'" || c === '"') (quote = c, has = true);
		else if (c === "\\") { if (i + 1 < command.length && command[++i] !== "\n") (word += command[i], has = true); }
		else if (c === "#" && !has) { while (i + 1 < command.length && command[i + 1] !== "\n") i++; }
		else if (c === "&" && (command[i - 1] === ">" || command[i + 1] === ">")) (word += c, has = true); // a redirect (2>&1, &>), not a separator
		else if ("\n;|&()".includes(c)) endSegment();
		else if (/\s/.test(c)) endWord();
		else (word += c, has = true);
	}
	endSegment();
	return out;
}

/** One slot per 4 cores and per 12 GiB of memory, 1 to 8. */
export const autoSlots = (cores: number, memGiB: number) => Math.max(1, Math.min(8, Math.floor(cores / 4), Math.floor(memGiB / 12)));
/** `capacity.heavySlots` when it is a whole number 0 to 64 (0 turns the slots off), else `autoSlots`: heavyslots.ts sizes the table with it, host/jobenv.ts the threads of each job (review F005). */
export function heavySlots(cap: { heavySlots?: unknown }, cores: number, memGiB: number): number {
	const set = cap.heavySlots;
	return typeof set === "number" && Number.isSafeInteger(set) && set >= 0 && set <= 64 ? set : autoSlots(cores, memGiB);
}

const found = (cls: HeavyClass, program: string): Heavy => ({ class: cls, program });
/** Options of the package managers that take no value. */
const BARE = new Set(["--", "-s", "--silent", "-q", "--quiet", "-r", "--recursive", "--if-present", "--ws", "--workspaces"]);
/** `sure`: no option stands before the script that may have it for its value (`pnpm --token testing build`); only the table's own word is shown of one that is not. */
export interface ScriptCall { script: string; via: string; sure: boolean }
/** A package script's class: `test*`, then `build*`, `check*`, `typecheck*`, `lint*`; a dev server's (`dev`, `start`) matches nothing. */
const scriptOf = (tool: string, { script, via, sure }: ScriptCall): Heavy | undefined =>
	((test, build) => (test ? found("test", `${tool} ${via}${sure ? script : test}`) : build ? found("build", `${tool} ${via}${sure ? script : build}`) : undefined))(SCRIPT_TEST.exec(script)?.[0], SCRIPT_BUILD.exec(script)?.[0]);
/** The package script a package manager's words run (`npm run build`, `npm start`, `pnpm dev`, `yarn test:unit`) and how they name it; none for a command of the manager's own (`npm install`). */
export function scriptCall(prog: string, rest: readonly string[]): ScriptCall | undefined {
	const own = prog === "npm" ? ["--prefix", "-C", "-w", "--workspace"] : ["--filter", "-F", "--dir", "-C", "--cwd", ...(prog === "pnpm" ? [] : ["-w", "--workspace"])], w = dropFlags([...rest], own);
	const sure = (left: number) => ((before = "") => !before.startsWith("-") || before.includes("=") || BARE.has(before))(rest[rest.length - left - 1]);
	if (w[0] === "run" || (prog === "npm" && w[0] === "run-script")) {
		const left = dropFlags(w.slice(1), own), [script] = left; // `npm run -s test`
		return script ? { script, via: "run ", sure: sure(left.length) } : undefined;
	}
	if (prog === "npm") return w[0] === "test" || w[0] === "t" || w[0] === "tst" ? { script: "test", via: "", sure: true } : w[0] === "start" ? { script: "start", via: "", sure: true } : undefined;
	return w[0] ? { script: w[0], via: "", sure: sure(w.length) } : undefined;
}

/** `--watch`, `--watchAll`, `--watch-all`, or any of them `=` something other than `false` or `0`. */
const WATCH = /^--watch(?:All|-all)?(?:=(?!(?:false|0)$).*)?$/, SERVE_SCRIPT = /^(?:dev|start|serve|preview)(?:$|[:._-])|watch/;
const composeUp = (w: readonly string[]) => (w.includes("up") || w.includes("watch")) && !w.some((r) => r === "-d" || r === "--detach");
/** Whether a segment's program serves, watches, or waits on a person (review F002): a dev or preview server, a watcher, an interactive UI. It runs until someone stops it, so no command that holds one is heavy. */
function serves(words: readonly string[], visible: string, own?: boolean): boolean {
	const [first, ...rest] = words;
	if (!first) return false;
	const prog = nameOf(first), has = (...flags: string[]) => rest.some((r) => flags.includes(r)), sub = rest.find((r) => !r.startsWith("-"));
	if (has("--version", "--help")) return false;
	if (prog === "bun" && has("--hot")) return true;
	if (rest.some((r) => (WATCH.test(r) || /^--ui(?:=|$)/.test(r)) && (visible.split(" ").includes(r) || match(words)))) return true;
	if (own) return false; // a function of the script: its flags speak, its name is no program
	switch (prog) {
		case "vitest": return rest[0] === "watch" || rest[0] === "dev" || has("-w");
		case "mocha": case "tsc": case "vue-tsc": return has("-w");
		case "next": return sub === undefined || sub === "dev" || sub === "start"; // a bare `next` is `next dev`
		case "vite": return sub !== "build" && sub !== "optimize"; // a bare `vite` (or `vite <root>`), `dev`, `serve`, `preview`
		case "storybook": return sub === "dev";
		case "dotnet": case "cargo": return rest[0] === "run" || rest[0] === "watch";
		case "go": return rest[0] === "run";
		case "playwright": return ["show-report", "show-trace", "codegen", "open"].includes(rest[0] ?? "");
		case "docker": return rest[0] === "compose" && composeUp(rest.slice(1));
		case "docker-compose": return composeUp(rest);
		case "npm": case "pnpm": case "yarn": case "bun": return SERVE_SCRIPT.test(scriptCall(prog, rest)?.script ?? "");
		default: return false;
	}
}

const BROWSE = new Set(["cr", "ff", "wk", "screenshot", "pdf", "install", "install-deps", "uninstall", "merge-reports", "clear-cache"]);
/** One segment's program against the table (a segment that serves never comes here). Its name goes into labels and notices: words of the table and a script's name, never another word of the command, which may be an option's value. */
function match(words: readonly string[]): Heavy | undefined {
	const [first, ...rest] = words;
	if (!first) return undefined;
	const prog = nameOf(first), has = (...flags: string[]) => rest.some((r) => flags.includes(r));
	if (has("--version", "--help")) return undefined;
	const goals = rest.filter((r) => !r.startsWith("-")), goal = (...names: string[]) => names.find((n) => goals.some((g) => g === n || g.endsWith(`:${n}`)));
	switch (prog) {
		case "vitest": case "mocha": case "jest": case "pytest": return found("test", prog);
		case "playwright": return rest[0] === "test" ? found("test", "playwright test") : rest[0] && !rest[0].startsWith("-") ? found("browser", BROWSE.has(rest[0]) ? `playwright ${rest[0]}` : "playwright") : undefined;
		case "go": case "cargo": return rest[0] === "test" ? found("test", `${prog} test`) : rest[0] === "build" ? found("build", `${prog} build`) : undefined;
		case "dotnet": return rest[0] === "test" ? found("test", "dotnet test") : rest[0] === "build" || rest[0] === "publish" ? found("build", `dotnet ${rest[0]}`) : undefined;
		case "mvn": case "mvnw": return goal("test", "verify") ? found("test", `mvn ${goal("test", "verify")}`) : goal("package", "install") ? found("build", "mvn package") : undefined;
		case "gradle": case "gradlew": return goal("test", "check") ? found("test", `gradle ${goal("test", "check")}`) : goal("build", "assemble") ? found("build", "gradle build") : undefined;
		case "node": return has("--test") ? found("test", "node --test") : undefined;
		case "tsc": case "vue-tsc": return has("-v", "-h") ? undefined : found("build", prog);
		case "make": case "gmake": return found("build", "make");
		case "docker": return rest[0] === "build" || (rest[0] === "buildx" && rest[1] === "build") ? found("build", "docker build") : rest[0] === "compose" && goals.includes("build") ? found("build", "docker compose build") : undefined;
		case "docker-compose": return goals.includes("build") ? found("build", "docker compose build") : undefined;
		case "next": case "vite": return rest[0] === "build" ? found("build", `${prog} build`) : undefined;
		case "npm": case "pnpm": case "yarn": case "bun": { const s = scriptCall(prog, rest); return s && scriptOf(prog, s); }
		default: return CHROME.has(prog) && rest.some((r) => r.startsWith("--headless")) ? found("browser", prog) : undefined;
	}
}

/** sb's own `turn run` (server/turncli.ts): it waits for a resource's line, and its program takes a heavy slot of its own once its turn came. As the outer command it is never heavy, whatever its program is. */
const CLI = /(?:^|[\\/])cli\.(?:mjs|ts)$/;
/** Whether a word names sb's cli, also as a variable that `command` itself sets to it (`SB=…/cli.mjs; node $SB turn run …`): such a run once held the one slot while it waited in its line. */
const namesCli = (word: string, command: string) => {
	const name = /^\$\{?(\w+)\}?$/.exec(word)?.[1];
	return CLI.test(word) || (name !== undefined && [...command.matchAll(new RegExp(`(?:^|[\\s;&|(])${name}=("[^"]*"|'[^']*'|[^\\s;&|)]*)`, "g"))].some((m) => CLI.test(m[1]!.replace(/["']/g, ""))));
};
const inLine = (argv: readonly string[], command: string) => { const at = argv.slice(0, 4).findIndex((w) => namesCli(w, command)); return at >= 0 && argv[at + 1] === "turn" && argv[at + 2] === "run"; };

const compile = (list: readonly string[] | undefined) => (list ?? []).slice(0, 50).flatMap((source) => {
	try { return typeof source === "string" && source.length <= 500 ? [new RegExp(source)] : []; } catch { return []; } // a regex that does not compile is left out
});

/** The program of a command that a rule of config.json matches, when the rule names it; another first word may be an option's value (`npx --token … suite.sh`). */
const nameIn = (rule: RegExp, name: string) => (rule.test(name) || rule.source.replaceAll("\\", "").includes(name) ? name : "command");

/** Whether `command` runs something heavy, and what: its first heavy segment; nothing when any segment serves or watches (`npm run build && npm run start`). A segment `rules.skip` matches is not heavy;
 * one `rules.add` matches is a build unless the table says more. `turned`: it is the program of a turn that has come. */
export function runners(command: string, rules: HeavyRules = {}, cwd?: string, turned = false) {
	const add = compile(rules.add), skip = compile(rules.skip);
	const local = cwd === undefined ? undefined : localScripts();
	let readScript = false, source = command;
	const calls = shellCalls(command, core, raw => {
		// On incomplete syntax keep the old segment match and check raw command boundaries without trusting their quotes.
		const old = segments(raw), loose = raw.split(/[\n;|&()'"`]+/).map(s => s.trim().split(/\s+/));
		const calls = [...old, ...loose].map((w, i): Call => ({ argv: core(w), text: w.join(" "), assignments: i < old.length ? w.filter(x => /^\w+=/.test(x)) : [], hitOnly: i >= old.length }));
		const words = raw.match(/[^\s'"`;|&()]+/g) ?? [];
		for (let i = 0; i < words.length; i++) { const argv = words.slice(i, i + 8); if (match(argv)) calls.push({ argv, text: argv.join(" "), assignments: [], hitOnly: true }); }
		return calls;
	}, undefined, local && { cwd: cwd!, read: (name, at, segment) => {
		if (skip.some(r => r.test(segment))) return undefined; // the rule speaks for what the script does, too
		const text = local(at, name);
		if (text !== undefined) (readScript = true, source += `\n${text}`);
		return text;
	} });
	// A script that starts itself again as the program of a turn (`turn run … -- bash "$0" build`) waits in that line first: holding a slot meanwhile would stop everybody. That second run takes one itself (server/turncli.ts).
	const again = (c: Call) => c.disk !== undefined && inLine(c.argv, source) && c.argv.some(w => /^\$\{?(?:0|BASH_SOURCE(?:\[0\])?)\}?$/.test(w) || nameOf(w) === nameOf(c.disk!));
	const lines = new Set(turned ? [] : calls.filter(again).map(c => c.disk));
	const hits = calls.some(c => !c.hitOnly && serves(c.argv, c.text, c.own)) ? [] : calls.flatMap(({ argv, text, disk, own }): Heavy[] => {
		if (!argv[0] || (disk !== undefined && lines.has(disk)) || inLine(argv, source) || skip.some(r => r.test(text))) return [];
		const hit = own ? undefined : match(argv), rule = !hit && add.find(r => r.test(text)); // a rule of config.json is about the words, whatever answers them
		return hit ? [hit] : rule ? [{ class: "build", program: nameIn(rule, nameOf(argv[0])), pattern: rule.source }] : [];
	});
	return { hits, assignments: calls.flatMap(c => c.assignments), readScript };
}
/** Pass null for callers that inspect command text alone (including the monitor's second look for its label). */
export const heavyOf = (command: string, rules?: HeavyRules, cwd: string | null = process.cwd(), turned = false) => runners(command, rules, cwd ?? undefined, turned).hits[0];
export const matched = (h: Heavy) => (h.pattern ? `${h.program} /${h.pattern}/` : h.program).replace(/[\p{Cc}\p{Cf}]/gu, " ").slice(0, 100);
