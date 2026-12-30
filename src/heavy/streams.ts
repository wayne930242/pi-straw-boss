import type { Command, CommandArgument, Redirection, Word } from "unbash";
import { nameOf } from "./prefix.ts";

const literal = (w?: Word) => w && !w.parts?.some(p => !(p.type === "Literal" || p.type === "SingleQuoted" || p.type === "AnsiCQuoted" || (p.type === "DoubleQuoted" && p.parts.every(c => c.type === "Literal")))) ? w.value : undefined;
const pathKey = (path: string) => path.replace(/^(?:\.\/)+/, "");
const fd = (r: Redirection) => r.descriptor ? (r.descriptor.type === "FileDescriptor" ? r.descriptor.value : -1) : r.operator.startsWith("<") ? 0 : 1;
const maxText = 128 * 1024;
export interface Pipe { text: string | undefined }
/** These commands leave stdin available to the next command in the same list. An unknown reader may have drained it. */
export function consume(pipe: Pipe | undefined, argv: string[]) {
	if (pipe?.text === undefined || !argv.length) return;
	const [name, ...args] = argv, prog = nameOf(name!);
	if (["cd", ":", "true", "false", "pwd", "export", "echo", "printf"].includes(prog) || (prog === "cat" && args.length > 0 && args.every(a => !a.startsWith("-")))) return;
	pipe.text = undefined;
}

/** Render literal printf text, %% and %s only. Never interpret a dynamic argument as source. */
function printed(args: string[]): string | undefined {
	const [fmt, ...values] = args;
	if (!fmt || fmt.startsWith("-") || /%(?![%s])|\\(?![ntr\\])/.test(fmt.replaceAll("%%", ""))) return;
	let i = 0, out = "";
	do {
		const start = i;
		out += fmt.replace(/%%|%s|\\[ntr\\]/g, m => m === "%s" ? (values[i++] ?? "") : m === "%%" ? "%" : m === "\\n" ? "\n" : m === "\\t" ? "\t" : m === "\\r" ? "\r" : "\\");
		if (out.length > maxText) return;
		if (i === start) break;
	} while (i < values.length);
	return out;
}

/** Text from this tool call only. Record a literal producer's stdout when redirected; an unknown writer invalidates that path. Never open files or run commands. */
export function shellStreams() {
	const files = new Map<string, string | undefined>();
	const file = (path: string | undefined) => path === undefined ? undefined : files.get(pathKey(path));
	function store(path: string, body: string | undefined, append: boolean) {
		if (path === "/dev/null") return;
		const key = pathKey(path), previous = append ? files.get(key) : "";
		if (body !== undefined && previous === "") files.set(key, body);
		else if (body !== undefined && previous !== undefined && previous.length + body.length <= maxText) files.set(key, previous + body);
		else files.set(key, undefined); // even an unknown write shadows a pre-existing script
	}
	function input(n: Pick<Command, "redirects">, pipe: Pipe | undefined): Pipe | undefined {
		const r = n.redirects.findLast(r => fd(r) === 0);
		if (!r) return pipe;
		if (r.type === "HereDoc") return { text: r.operator === "<<-" ? r.body.text.replace(/^\t+/gm, "") : r.body.text };
		if (r.type === "HereString") return { text: literal(r.target) };
		if (r.operator === "<") return { text: file(literal(r.target)) };
	}
	function output(n: Command, argv: string[], words: CommandArgument[], stdin: string | undefined) {
		const [name, ...args] = argv, prog = nameOf(name ?? "");
		const known = words.slice(words.length - args.length).every(w => w.type === "Word" && literal(w) !== undefined);
		let text: string | undefined;
		if (prog === "cat" && (!args.length || args.length === 1 && args[0] === "-")) text = stdin;
		else if (known && prog === "cat" && args.length === 1 && !args[0]!.startsWith("-")) text = file(args[0]);
		else if (prog === "tee") {
			text = stdin;
			if (known && args.every(a => !a.startsWith("-"))) for (const path of args) store(path, stdin, false);
		}
		else if (known && prog === "echo" && (args[0] === "-n" || !args[0]?.startsWith("-"))) text = args[0] === "-n" ? args.slice(1).join(" ") : args.join(" ") + "\n";
		else if (known && prog === "printf") text = printed(args);
		const outs = n.redirects.filter(r => fd(r) === 1 || r.operator === "&>" || r.operator === "&>>");
		for (const r of outs) {
			if (r.type !== "Redirect" || ![">", ">|", ">>", "&>", "&>>"].includes(r.operator)) continue;
			const path = literal(r.target); if (!path) continue;
			store(path, r !== outs.at(-1) ? "" : text, r.operator.endsWith(">>"));
		}
		return outs.length ? undefined : text;
	}
	return { file, written: (path: string) => files.has(pathKey(path)), input, output };
}
