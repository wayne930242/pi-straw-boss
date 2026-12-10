import { forEachChild, parse, type Command, type CommandArgument, type SyntaxNode } from "unbash";

/** One argv (wrappers removed), text visible to custom rules, and assignments for runner caps. */
export interface Call { argv: string[]; text: string; assignments: string[] }
const value = (w: CommandArgument) => w.type === "Word" ? w.value : `${w.name}=${w.value.type === "Word" ? w.value.value : ""}`;
const shell = /(?:^|\/)(?:ba)?sh$/;

/** Only sh/bash with no script operand reads its commands from stdin. For -c, the following word is the script; subsequent words are its positional parameters. */
function script(argv: string[], command: Command): string | undefined {
	const [name, ...args] = argv;
	if (name === "eval") return args.join(" ");
	if (!name || !shell.test(name)) return;
	let stdin = false;
	for (let i = 0; i < args.length; ++i) {
		const arg = args[i]!;
		if (arg === "--" || arg === "-") { if (args[i + 1] && !stdin) return; break; }
		if (!arg.startsWith("-")) { if (!stdin) return; break; }
		if (arg === "-o" || arg === "-O" || arg === "--rcfile" || arg === "--init-file") { i++; continue; }
		if (/^-[^-]*c/.test(arg)) return args[i + 1];
		if (/^-[^-]*s/.test(arg)) stdin = true;
	}
	const input = command.redirects.findLast(r => r.descriptor ? r.descriptor.type === "FileDescriptor" && r.descriptor.value === 0 : r.operator.startsWith("<"));
	if (input?.type === "HereDoc") return input.operator === "<<-" ? input.body.text.replace(/^\t+/gm, "") : input.body.text;
}

/** Parse, never expand or execute. A quoted argument stays one argv entry for a runner's own options; its contents (and substitutions and assignments) are not search text for arbitrary regexes. */
export function shellCalls(source: string, core: (w: string[]) => string[], fallback: (s: string) => Call[]): Call[] {
	const calls: Call[] = [];
	function read(text: string, depth: number) {
		if (depth > 8) { for (const c of fallback(text)) calls.push(c); return; }
		function visit(n: SyntaxNode, level: number) {
			if (level > 160 || (n.type === "Script" && n.errors?.length)) throw new Error("incomplete shell syntax");
			if (n.type === "HereDoc" && !n.closing) throw new Error("unterminated heredoc");
			if (n.type === "HereDoc" || n.type === "Function") return; // data, or a definition rather than an invocation
			if (n.type === "Command") {
				const words = n.name ? [n.name, ...n.args] : [], raw = words.map(value), argv = core(raw), start = raw.length - argv.length;
				const assignments = [...n.prefix.filter(p => p.type === "Assignment").map(value), ...raw.slice(0, start).filter(w => /^[A-Za-z_]\w*=/.test(w)), ...(argv[0] === "export" ? argv.slice(1) : [])];
				const visible = words.slice(start).map((w, i) => i === 0 || (w.type === "Word" && !w.parts?.some(p => p.type !== "Literal" && p.type !== "Glob")) ? value(w) : "");
				calls.push({ argv, text: visible.join(" "), assignments });
				const inner = script(argv, n);
				if (inner) read(inner, depth + 1);
			}
			forEachChild(n, child => visit(child, level + 1));
		}
		const before = calls.length;
		try { visit(parse(text), 0); } catch { calls.length = before; for (const c of fallback(text)) calls.push(c); }
	}
	read(source, 0);
	return calls;
}
