// The command substitutions of a bash line (src/rules/acts.ts): `$(…)` and backquotes run commands, also inside double quotes, where the lexer of src/procs/guard.ts sees one word. Pulled out first, they are read as
// lines of their own and the command around them stays whole. No imports.

const MARK = "\u0001";
/** Where the substitution that starts after `i` ends: the index of its closing bracket, or the end of the text. */
function close(text: string, i: number): number {
	for (let depth = 0; i < text.length; i++) {
		const c = text[i]!;
		if (c === ")" && depth-- === 0) return i;
		if (c === "(") depth++;
		else i = skip(text, i);
	}
	return text.length;
}
/** Whether a `#` here begins a comment. */
const comment = (text: string, i: number) => text[i] === "#" && (i === 0 || /[\s;&|()]/.test(text[i - 1]!));
/** The last index of what begins at `i` and hides brackets: a quoted text, an escape, a comment, a heredoc with its body, a substitution. `i` itself for a plain character. */
function skip(text: string, i: number): number {
	const c = text[i]!, end = (at: number) => (at < 0 ? text.length : at);
	if (c === "\\") return i + 1;
	if (c === "'") return end(text.indexOf("'", i + 1));
	if (c === '"') {
		for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++; else if (text[i] === "$" && text[i + 1] === "(") i = close(text, i + 2);
		return i;
	}
	if (comment(text, i)) return end(text.indexOf("\n", i)) - 1;
	if (c === "$" && text[i + 1] === "(") return close(text, i + 2);
	if (c === "<" && text[i + 1] === "<" && text[i + 2] !== "<" && text[i - 1] !== "<") return heredoc(text, i) ?? i;
	return i;
}
/** The last index of a heredoc's body, whose first line may hold more of the command; undefined when it has no end, so its lines are read as commands. */
function heredoc(text: string, i: number): number | undefined {
	const m = /^<<(-?)[ \t]*(?:'([^']*)'|"([^"]*)"|\\?([^\s;&|()<>'"]+))/.exec(text.slice(i)), line = text.indexOf("\n", i);
	if (!m || line < 0) return undefined;
	const end = m[2] ?? m[3] ?? m[4] ?? "";
	for (let at = line + 1; at <= text.length;) {
		const next = text.indexOf("\n", at), row = text.slice(at, next < 0 ? undefined : next);
		if ((m[1] ? row.replace(/^\t+/, "") : row) === end) return at + row.length - 1;
		if (next < 0) return undefined;
		at = next + 1;
	}
	return undefined;
}

/** `text` with each substitution replaced by a mark, and the substitutions: `subsOf(word)` gives those a word of it holds, `bare(word)` the word without its marks. */
export function pull(text: string): { text: string; subsOf(word: string): string[]; bare(word: string): string } {
	const subs: string[] = [];
	let out = "", quoted = false;
	const take = (from: number, to: number) => { out += `${MARK}${subs.push(text.slice(from, to)) - 1}${MARK}`; };
	for (let i = 0; i < text.length; i++) {
		const c = text[i]!;
		if (c === "\\") { out += text.slice(i, i + 2); i++; }
		else if (c === '"') { quoted = !quoted; out += c; }
		else if (c === "$" && text.startsWith("((", i + 1)) { const end = text.indexOf("))", i + 3), to = end < 0 ? text.length : end + 2; out += text.slice(i, to); i = to - 1; }
		else if (c === "$" && text[i + 1] === "(") { const to = close(text, i + 2); take(i + 2, to); i = to; }
		else if (c === "`") { let to = i + 1; while (to < text.length && text[to] !== "`") to += text[to] === "\\" ? 2 : 1; take(i + 1, to); i = to; }
		else if (!quoted && (c === "'" || c === "<" || comment(text, i))) { const to = skip(text, i); out += text.slice(i, to + 1); i = to; }
		else out += c;
	}
	return { text: out, bare: (word) => word.replace(/\u0001\d+\u0001/g, ""), subsOf: (word) => [...word.matchAll(/\u0001(\d+)\u0001/g)].flatMap(([, n]) => subs[Number(n)] ?? []) };
}
