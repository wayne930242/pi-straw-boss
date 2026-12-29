import { basename, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { lex } from "../procs/guard.ts";
import { commandAt } from "../topicgate.ts";
import type { Act } from "./record.ts";
import { pull } from "./shell.ts";

/** An act a command line does: where, on which ticket, and whether its own flags say urgent. */
export interface Doing { act: Act; cwd: string; ticket?: string; urgent?: true }
const RUNNERS = new Set(["npx", "bunx", "pnpm", "yarn", "npm", "bun", "xargs", "timeout", "rtk"]);
/** Words of the shell that stand before a command. */
const BEFORE = new Set(["if", "then", "elif", "else", "while", "until", "do", "!", "{", "coproc"]);
const TICKET = /^[a-z][a-z0-9_]*-\d+$/i;
/** The options a tool takes before its subcommand that hold a value. */
const GLOBALS: Record<string, RegExp> = { ttt: /^(?:--dir|-d)$/, gh: /^(?:--repo|-R|--hostname)$/, glab: /^(?:--repo|-R|--group|-g)$/ };
const expand = (p: string) => (p === "~" || p.startsWith("~/") ? homedir() + p.slice(1) : p);

/** The subcommand and what follows it, past a tool's own options; ttt's `--dir` names another project's folder. */
function subcommand(tool: string, t: readonly string[], here: string): { args: string[]; at: string } {
	let i = 0, at = here;
	for (; i < t.length && t[i]!.startsWith("-"); i++) {
		const eq = t[i]!.indexOf("="), name = eq > 0 ? t[i]!.slice(0, eq) : t[i]!;
		if (!GLOBALS[tool]?.test(name)) continue;
		const value = eq > 0 ? t[i]!.slice(eq + 1) : (t[++i] ?? "");
		if (tool === "ttt" && value) at = ((p) => (basename(p) === ".ttt" ? dirname(p) : p))(resolve(here, expand(value)));
	}
	return { args: t.slice(i).filter((w) => w !== "--json"), at };
}

/**
 * The tickets a bash command makes or starts: `ttt create`, `ttt claim|start|work-on`, `gh issue create`, `glab issue create`. Best effort, as createTargets (topicgate.ts) reads a line: only the word a simple command
 * runs counts, wherever it stands (a loop, a condition, a group, a function's body, `$(…)` also in double quotes); `cd` is followed, and the string of `bash -c` or `eval` is read as commands of its own. A quoted text,
 * a heredoc's body and a script the command runs are not read.
 */
export function commandActs(command: string, cwd: string, depth = 0): Doing[] {
	const out: Doing[] = [], saved: string[] = [], line = pull(command), inner = (text: string, at: string) => { if (depth < 4) out.push(...commandActs(line.bare(text), at, depth + 1)); };
	let here = cwd, words: string[] = [];
	const run = () => {
		let t = words;
		words = [];
		const subs = t.flatMap(line.subsOf), at = here;
		while (BEFORE.has(t[0]!) || t[0] === "function") t = t.slice(t[0] === "function" ? 2 : 1);
		for (const sub of subs) inner(sub, at); // bash runs these first
		act(t);
	};
	const act = (t: readonly string[]) => {
		let c = commandAt(t);
		const first = t[c] === undefined ? "" : basename(t[c]!);
		if ((first === "cd" || first === "pushd") && t[c + 1] && t[c + 1] !== "-") here = resolve(here, expand(t[c + 1]!));
		if (["bash", "sh", "zsh", "dash"].includes(first)) t.forEach((w, at) => at > c && /^-[A-Za-z]*c$/.test(t[at - 1] ?? "") && inner(w, here));
		if (first === "eval") inner(t.slice(c + 1).join(" "), here);
		if (RUNNERS.has(first)) c = t.findIndex((w, i) => i > c && /^(?:ttt|gh|glab)$/.test(basename(w)));
		if (c < 0 || t[c] === undefined) return;
		const tool = basename(t[c]!), { args, at } = subcommand(tool, t.slice(c + 1), here), rest = args.slice(1);
		if (args.some((w) => w === "--help" || w === "-h" || w === "--dry-run")) return;
		if (tool === "ttt" && args[0] === "create") {
			const n = rest.findIndex((w) => w === "-p" || w === "--priority"), p = n >= 0 ? rest[n + 1] : rest.map((w) => /^(?:--priority=|-p=?)(\d)$/.exec(w)?.[1]).find(Boolean);
			out.push({ act: "ticket.create", cwd: at, ...(p === "1" ? { urgent: true as const } : {}) });
		} else if (tool === "ttt" && ["claim", "start", "work-on"].includes(args[0] ?? "")) {
			const ids = rest.filter((w) => TICKET.test(w));
			out.push(...(ids.length ? ids.map((id) => ({ act: "work.start" as const, cwd: at, ticket: id.toUpperCase() })) : [{ act: "work.start" as const, cwd: at }]));
		} else if ((tool === "gh" || tool === "glab") && args[0] === "issue" && ["create", "new"].includes(args[1] ?? "")) out.push({ act: "ticket.create", cwd: at });
	};
	for (const token of lex(line.text)) {
		if ("word" in token) { words.push(token.word); continue; }
		run();
		if (token.op === "(" || token.op === "$(") saved.push(here);
		else if (token.op === ")") here = saved.pop() ?? here;
	}
	run();
	return out;
}
