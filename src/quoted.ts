// The check that a quote is what the boss wrote (src/commandseat.ts, src/server/ruleops.ts). No imports: the server loads it too.

/** Where a sentence or a line of his can begin. A list number ends nothing, so "1. yes" stays with its number, and "..." is a pause, not an end. */
const BEGINS = /(?:^|[\n！？]|(?<!。)。|[!?]\s|(?<!\.)\.\s)\s*$/u;
const LIST = /^\s*(?:[a-z]|[ivxlcdm]+|[a-z]?\d+)\.\s*$/iu;
const CLOSER = /^(?:[。！？!?」』”"'’)）】\]》｣]|~~)/u;
function boundary(before: string, piece: string, after: string) {
	if (!BEGINS.test(before)) return false;
	const line = before.slice(before.lastIndexOf('\n') + 1);
	if (LIST.test(line) || /\b(?:e\.g|i\.e|vs)\.\s*$/iu.test(line)) return false;
	if ((line.match(/"/g)?.length ?? 0) % 2 || /[「『“【《｢][^」』”】》｣]*$/u.test(line)) return false;
	if (/^[^\S\n]*(?:\n|$)/.test(after)) return true;
	if (CLOSER.test(after)) return false;
	return /[。！？]$/u.test(piece) || /[.!?]$/u.test(piece) && /^\s/u.test(after);
}
/** Whether what follows `before` stands under a heading ("do none of these:"), up to the next blank line. */
function headed(before: string): boolean {
	const lines = before.split("\n").slice(0, -1).map((x) => x.trim());
	for (let i = lines.length - 1; i >= 0; i--) {
		if (/[:：]$/u.test(lines[i]!)) return true;
		if (!lines[i] && !/[:：]$/u.test(lines[i - 1] ?? "")) return false;
	}
	return false;
}
/** Whether `text` is one or more whole sentences or lines of `message`: `whole` is the message itself. A shorter piece can say the opposite of what he wrote. */
export function quoted(message: string, text: string): 'whole' | 'part' | undefined {
	const t = text.trim();
	if (!t) return undefined;
	if (message.trim() === t) return 'whole';
	for (let i = message.indexOf(t); i >= 0; i = message.indexOf(t, i + 1)) {
		const before = message.slice(0, i), after = message.slice(i + t.length);
		if (headed(before) && !/^(?:~?\/|https?:)\S+$/.test(t)) continue; // a path under "file:" says the same alone
		if (boundary(before, t, after)) return 'part';
	}
	return undefined;
}
