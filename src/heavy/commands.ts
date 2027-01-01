import { forEachChild, parse, type CommandArgument, type Function as ShellFunction, type SyntaxNode } from "unbash";
import { pathAt } from "./local.ts";
import { nameOf } from "./prefix.ts";
import { consume, type Pipe, shellStreams } from "./streams.ts";

/** hitOnly marks a guess in malformed text: or a call of a function that passes its words to the program of its name: it may find a runner but cannot establish a long-lived server. `own`: the words call a function of that script, not a program. */
export interface Call { argv: string[]; text: string; assignments: string[]; hitOnly?: boolean; own?: boolean; /** The script, there before the command, that it stands in. */ disk?: string }
/** Reads an existing script `name` that the segment `text` runs in the folder `cwd`. */
export interface Local { cwd: string; read(name: string, cwd: string | undefined, text: string): string | undefined }
/** Where a `cd` leads. Where only the shell knows (`cd "$(git rev-parse --show-toplevel)"`), the folder the command began in is the likeliest. */
function moved(local: Local | undefined, cwd: string | undefined, args: string[]) {
	const [to = "~", ...rest] = args.filter(a => !/^-[LP-]+$/.test(a));
	return (rest.length || /^[-+]/.test(to) ? undefined : pathAt(cwd, to)) ?? local?.cwd;
}
const value = (w: CommandArgument) => w.type === "Word" ? w.value : `${w.name}=${w.value.type === "Word" ? w.value.value : ""}`;
const shell = /(?:^|\/)(?:bash|sh|zsh)$/;
/** The words `core` takes off that leave the name to a function: any other (`command`, `env`, `sudo`, `xargs`…) runs the program past it. */
const KEEPS_FUNCTION = /^(?:[{}!]|time|-p|[A-Za-z_]\w*=[\s\S]*)$/;
/** `$@`, `$*` or `$1` as a word of its own: in a function's body it stands for what the call gave. */
const GIVEN = /^\$(?:([@*1-9])|\{([@*1-9])\})$/;
/** Where a definition may not be reached: what it defines may be the program after all. */
const BRANCHES = new Set(["If", "Elif", "For", "While", "Case", "CaseItem", "Select", "ArithmeticFor"]);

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
export function shellCalls(source: string, core: (w: string[]) => string[], fallback: (s: string) => Call[], byteBudget = source.length + 512 * 1024, local?: Local): Call[] {
	const calls: Call[] = [], streams = shellStreams(), activeSource = new Set<string>();
	let expansions = 0, remaining = byteBudget, cwd = local?.cwd;
	/** A subshell, or a shell of its own, leaves the folder as it was. */
	const apart = <T>(run: () => T): T => { const at = cwd; try { return run(); } finally { cwd = at; } };
	const charge = (length: number) => { if (++expansions > 512 || (remaining -= length) < 0) throw new Error("shell expansion limit"); };
	function read(text: string, depth: number, fromDisk?: string) {
		const recover = () => { for (const c of fallback(text)) calls.push(fromDisk !== undefined ? { ...c, disk: fromDisk } : c); };
		if (activeSource.has(text)) return;
		if (depth > 0) charge(text.length);
		if (depth > 8) { recover(); return; }
		let functions = new Map<string, { fn: ShellFunction; sure: boolean }>(), given: CommandArgument[] | undefined, branches = 0;
		const active = new Set<ShellFunction>();
		/** What a subshell defines ends with it, as its folder does. */
		const inner = <T>(run: () => T): T => { const was = functions; functions = new Map(was); try { return apart(run); } finally { functions = was; } };
		const maybe = (run: () => void) => { branches++; try { run(); } finally { branches--; } };
		function visit(n: SyntaxNode, level: number, pipe?: Pipe): string | undefined {
			if (level > 160 || (n.type === "Script" && n.errors?.length)) throw new Error("incomplete shell syntax");
			if (n.type === "Function") { functions.set(n.name.value, { fn: n, sure: !branches }); return; }
			if (n.type === "HereDoc") {
				if (!n.closing) throw new Error("unterminated heredoc");
				if (!n.delimiter?.quoted) for (const part of n.body.parts ?? []) visit(part, level + 1);
				return;
			}
			if (n.type === "Pipeline") {
				let output: string | undefined;
				for (const [i, stage] of n.commands.entries()) output = inner(() => visit(stage, level + 1, i === 0 ? pipe : { text: output }));
				return output;
			}
			if (n.type === "Subshell") return inner(() => visit(n.body, level + 1, pipe));
			if (n.type === "BraceGroup") return visit(n.body, level + 1, pipe);
			if (n.type === "Statement") return n.background ? inner(() => visit(n.command, level + 1, pipe)) : visit(n.command, level + 1, pipe);
			if (n.type === "CompoundList" || n.type === "AndOr") {
				for (const [i, cmd] of n.commands.entries()) i > 0 && n.type === "AndOr" ? maybe(() => visit(cmd, level + 1, pipe)) : visit(cmd, level + 1, pipe); // same stdin, not a new pipeline between statements
				return;
			}
			if (n.type === "Redirected") {
				for (const r of n.redirects) visit(r, level + 1);
				visit(n.command, level + 1, streams.input(n, pipe)); return;
			}
			const children = () => forEachChild(n, child => visit(child, level + 1));
			if (n.type === "CommandExpansion" || n.type === "ProcessSubstitution") return void inner(children);
			if (BRANCHES.has(n.type)) return void maybe(children);
			children();
			if (n.type !== "Command") return;
			const words = (n.name ? [n.name, ...n.args] : []).flatMap((w): CommandArgument[] => {
				const all = given && w.type === "Word" ? GIVEN.exec(w.value) : null, which = all?.[1] ?? all?.[2];
				if (!which) return [w];
				const put = which === "@" || which === "*" ? given! : given!.slice(+which - 1, +which);
				if ((remaining -= put.reduce((sum, x) => sum + value(x).length + 1, 0)) < 0) throw new Error("shell expansion limit");
				return put;
			});
			const raw = words.map(value), argv = core(raw), start = raw.length - argv.length;
			const assignments = [...n.prefix.filter(p => p.type === "Assignment").map(value), ...raw.slice(0, start).filter(w => /^[A-Za-z_]\w*=/.test(w)), ...(argv[0] === "export" ? argv.slice(1) : [])];
			const visible = words.slice(start).map((w, i) => i === 0 || (w.type === "Word" && !w.parts?.some(p => p.type !== "Literal" && p.type !== "Glob")) ? value(w) : "");
			// A function of the script answers to its name, unless a word before it runs the program past functions. `\name` counts as the program too: it is written to get past an alias.
			const known = words[start] && !(words[start] as { text?: string }).text?.startsWith("\\") && raw.slice(0, start).every(w => KEEPS_FUNCTION.test(w)) ? functions.get(argv[0] ?? "") : undefined, fn = known?.fn;
			calls.push({ argv, text: visible.join(" "), assignments, ...(fromDisk !== undefined ? { disk: fromDisk } : {}), ...(known?.sure ? { own: true } : {}) });
			if (argv[0] === "unset") for (const name of argv.slice(1)) { const f = functions.get(name); if (f) functions.set(name, { ...f, sure: false }); }
			if (argv[0] === "cd" || argv[0] === "pushd") cwd = moved(local, cwd, argv.slice(1));
			if (argv[0] === "popd") cwd = local?.cwd;
			const input = streams.input(n, pipe), stdin = input?.text;
			if (fn && !active.has(fn)) {
				const was = given, from = calls.length, name = argv[0]!;
				charge(fn.body.end - fn.body.pos);
				active.add(fn); given = words.slice(start + 1);
				try { visit(fn.body, level + 1, input); } finally { given = was; active.delete(fn); }
				// `pnpm() { corepack pnpm "$@"; }`, `docker() { command docker --context ci "$@"; }`: its body runs the program of that name by words the table does not know, so the call says what it does, and without words of its own only that it may be heavy.
				if (known.sure && calls.slice(from).some((c) => !c.own && !/^(?:echo|printf)$/.test(c.argv[0] ?? "") && c.argv.some((w, i) => (i ? w : nameOf(w)).replace(/@.*$/, "") === name))) calls.push({ argv, text: visible.join(" "), assignments: [], ...(argv.length > 1 ? {} : { hitOnly: true }), ...(fromDisk !== undefined ? { disk: fromDisk } : {}) });
			}
			if (!known?.sure) {
				let disk = fromDisk;
				const body = script(argv, stdin, path => {
					if (!path || fromDisk !== undefined || !local || streams.written(path)) return streams.file(path);
					if (!shell.test(argv[0] ?? "") && !(path.includes("/") && path.endsWith(".sh") && path === argv[0])) return;
					disk = path;
					return local.read(path, cwd, visible.join(" "));
				});
				if (body) argv[0] === "eval" || argv[0] === "." || argv[0] === "source" ? read(body, depth + 1, disk) : apart(() => read(body, depth + 1, disk));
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
