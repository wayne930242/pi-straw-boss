import { forEachChild, parse, type CommandArgument, type Function as ShellFunction, type SyntaxNode } from "unbash";
import { consume, type Pipe, shellStreams } from "./streams.ts";

/** hitOnly marks a guess in malformed text: it may find a runner but cannot establish a long-lived server. */
export interface Call { argv: string[]; text: string; assignments: string[]; hitOnly?: boolean }
const value = (w: CommandArgument) => w.type === "Word" ? w.value : `${w.name}=${w.value.type === "Word" ? w.value.value : ""}`;
const shell = /(?:^|\/)(?:bash|sh|zsh)$/;

/** A shell reads either its -c string, a named script, or stdin. Positional arguments after -s do not name a script. */
function script(argv: string[], stdin: string | undefined, file: (name?: string) => string | undefined) {
	const [name, ...args] = argv;
	if (name === "eval") return args.join(" ");
	if (name === "." || name === "source") return file(args[0]);
	if (!name || !shell.test(name)) return file(name);
	let forceStdin = false;
	for (let i = 0; i < args.length; ++i) {
		const arg = args[i]!;
		if (arg === "--" || arg === "-") return !forceStdin && args[i + 1] ? file(args[i + 1]) : stdin;
		if (!arg.startsWith("-")) return forceStdin ? stdin : file(arg);
		if (/^-[^-]*n/.test(arg) || (arg === "-o" && args[i + 1] === "noexec")) return;
		if (arg === "-o" || arg === "-O" || arg === "--rcfile" || arg === "--init-file") { i++; continue; }
		if (/^-[^-]*c/.test(arg)) return args[i + 1];
		if (/^-[^-]*s/.test(arg)) forceStdin = true;
	}
	return stdin;
}

/** Parse, never expand or execute. Only known producer output that reaches a shell is read as source. */
export function shellCalls(source: string, core: (w: string[]) => string[], fallback: (s: string) => Call[], byteBudget = source.length + 512 * 1024, local?: (path: string) => string | undefined): Call[] {
	const calls: Call[] = [], streams = shellStreams(), activeSource = new Set<string>();
	let expansions = 0, remaining = byteBudget;
	const charge = (length: number) => { if (++expansions > 512 || (remaining -= length) < 0) throw new Error("shell expansion limit"); };
	function read(text: string, depth: number, fromDisk = false) {
		const recover = () => { for (const c of fallback(text)) calls.push(c); };
		if (activeSource.has(text)) return;
		if (depth > 0) charge(text.length);
		if (depth > 8) { recover(); return; }
		const functions = new Map<string, ShellFunction>(), active = new Set<ShellFunction>();
		function visit(n: SyntaxNode, level: number, pipe?: Pipe): string | undefined {
			if (level > 160 || (n.type === "Script" && n.errors?.length)) throw new Error("incomplete shell syntax");
			if (n.type === "Function") { functions.set(n.name.value, n); return; }
			if (n.type === "HereDoc") {
				if (!n.closing) throw new Error("unterminated heredoc");
				if (!n.delimiter?.quoted) for (const part of n.body.parts ?? []) visit(part, level + 1);
				return;
			}
			if (n.type === "Pipeline") {
				let output: string | undefined;
				for (const [i, stage] of n.commands.entries()) output = visit(stage, level + 1, i === 0 ? pipe : { text: output });
				return output;
			}
			if (n.type === "Subshell" || n.type === "BraceGroup") return visit(n.body, level + 1, pipe);
			if (n.type === "Statement") return visit(n.command, level + 1, pipe);
			if (n.type === "CompoundList" || n.type === "AndOr") {
				for (const cmd of n.commands) visit(cmd, level + 1, pipe); // same stdin, not a new pipeline between statements
				return;
			}
			if (n.type === "Redirected") {
				for (const r of n.redirects) visit(r, level + 1);
				visit(n.command, level + 1, streams.input(n, pipe)); return;
			}
			forEachChild(n, child => visit(child, level + 1));
			if (n.type !== "Command") return;
			const words = n.name ? [n.name, ...n.args] : [], raw = words.map(value), argv = core(raw), start = raw.length - argv.length;
			const assignments = [...n.prefix.filter(p => p.type === "Assignment").map(value), ...raw.slice(0, start).filter(w => /^[A-Za-z_]\w*=/.test(w)), ...(argv[0] === "export" ? argv.slice(1) : [])];
			const visible = words.slice(start).map((w, i) => i === 0 || (w.type === "Word" && !w.parts?.some(p => p.type !== "Literal" && p.type !== "Glob")) ? value(w) : "");
			calls.push({ argv, text: visible.join(" "), assignments });
			const input = streams.input(n, pipe), stdin = input?.text, fn = functions.get(argv[0] ?? "");
			if (fn && !active.has(fn)) {
				charge(fn.body.end - fn.body.pos);
				active.add(fn); visit(fn.body, level + 1, input); active.delete(fn);
			} else if (!fn) {
				let disk = fromDisk;
				const inner = script(argv, stdin, path => {
					if (!path || fromDisk || !local || streams.written(path)) return streams.file(path);
					if (!shell.test(argv[0] ?? "") && !(path.includes("/") && path.endsWith(".sh") && path === argv[0])) return;
					disk = true;
					return local(path);
				});
				if (inner) read(inner, depth + 1, disk);
				consume(input, argv);
			}
			return streams.output(n, argv, words, stdin);
		}
		const before = calls.length;
		activeSource.add(text);
		try { visit(parse(text), 0); } catch { calls.length = before; recover(); } finally { activeSource.delete(text); }
	}
	read(source, 0);
	return calls;
}
