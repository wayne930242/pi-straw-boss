import { basename, resolve } from "node:path";
import { homedir } from "node:os";
import { lex } from "../procs/guard.ts";
import { commandAt } from "../topicgate.ts";
import type { Act } from "./record.ts";

/** An act a command line does: where, on which ticket, and whether its own flags say urgent. */
export interface Doing { act: Act; cwd: string; ticket?: string; urgent?: true }
const RUNNERS = new Set(["npx", "bunx", "pnpm", "yarn", "npm", "bun", "xargs", "timeout", "rtk"]);
const TICKET = /^[a-z][a-z0-9_]*-\d+$/i;
const expand = (p: string) => (p === "~" || p.startsWith("~/") ? homedir() + p.slice(1) : p);

/**
 * The tickets a bash command makes or starts: `ttt create`, `ttt claim|start|work-on`, `gh issue create`, `glab issue create`. Best effort, as createTargets (topicgate.ts) reads a line: only the word a simple command
 * runs counts, `cd` is followed, and the string of `bash -c` or `eval` is read as commands of its own. A script the command runs is not read.
 */
export function commandActs(command: string, cwd: string, depth = 0): Doing[] {
	const out: Doing[] = [], saved: string[] = [];
	let here = cwd, words: string[] = [], tick = false;
	const run = () => {
		const t = words;
		words = [];
		let c = commandAt(t);
		const first = t[c] === undefined ? "" : basename(t[c]!);
		if ((first === "cd" || first === "pushd") && t[c + 1] && t[c + 1] !== "-") here = resolve(here, expand(t[c + 1]!));
		if (depth < 3 && ["bash", "sh", "zsh", "dash"].includes(first)) t.forEach((w, at) => at > c && /^-[A-Za-z]*c$/.test(t[at - 1] ?? "") && out.push(...commandActs(w, here, depth + 1)));
		if (depth < 3 && first === "eval") out.push(...commandActs(t.slice(c + 1).join(" "), here, depth + 1));
		if (RUNNERS.has(first)) c = t.findIndex((w, i) => i > c && /^(?:ttt|gh|glab)$/.test(basename(w)));
		if (c < 0 || t[c] === undefined) return;
		const tool = basename(t[c]!), args = t.slice(c + 1).filter((w) => w !== "--json"), rest = args.slice(1);
		if (args.some((w) => w === "--help" || w === "-h" || w === "--dry-run")) return;
		if (tool === "ttt" && args[0] === "create") {
			const at = rest.findIndex((w) => w === "-p" || w === "--priority"), p = at >= 0 ? rest[at + 1] : rest.map((w) => /^(?:--priority=|-p=?)(\d)$/.exec(w)?.[1]).find(Boolean);
			out.push({ act: "ticket.create", cwd: here, ...(p === "1" ? { urgent: true as const } : {}) });
		} else if (tool === "ttt" && ["claim", "start", "work-on"].includes(args[0] ?? "")) {
			const ids = rest.filter((w) => TICKET.test(w));
			out.push(...(ids.length ? ids.map((id) => ({ act: "work.start" as const, cwd: here, ticket: id.toUpperCase() })) : [{ act: "work.start" as const, cwd: here }]));
		} else if ((tool === "gh" || tool === "glab") && args[0] === "issue" && ["create", "new"].includes(args[1] ?? "")) out.push({ act: "ticket.create", cwd: here });
	};
	for (const token of lex(command)) {
		if ("word" in token) { words.push(token.word); continue; }
		run();
		if (token.op === "(" || token.op === "$(") saved.push(here);
		else if (token.op === ")") here = saved.pop() ?? here;
		else if (token.op === "`") (tick ? (here = saved.pop() ?? here) : saved.push(here), (tick = !tick));
	}
	run();
	return out;
}
