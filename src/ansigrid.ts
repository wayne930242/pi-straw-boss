// The screen of one terminal, kept from the frames of `herdr terminal session observe` (screen.ts). Herdr has already interpreted what the program wrote, so a frame holds only the short list in TOKEN:
// cursor moves, SGR (each a whole style: a reset, the attributes, both colours), cursor on or off and its shape, begin and end of a frame, OSC 8 links, one clear at the start, and text. Herdr moves the cursor
// again after every cell that is not one ASCII character, so what follows the ASCII of a run is one cell, however many code points it has; only how many columns it covers is decided here (WIDE).
// Anything not on the list is not guessed at: `write` says false.

const TOKEN = /\x1b\[(?:(\d+);(\d+)H|(0[\d;:]*)m|\?25([hl])|\?2026[hl]|\d q|(2J))|\x1b\]8;[^\x07\x1b]*(?:\x07|\x1b\\)|([ -~]*)([^\x00-\x1f\x7f-\x9f]*)/y;
/** What covers two columns: the wide and full-width East Asian blocks, a half-width kana with its voice mark, and emoji, drawn as such by themselves or by the selector U+FE0F. */
const WIDE = /^(?:[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\ua960-\ua97c\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{17000}-\u{18cff}\u{1b000}-\u{1b2ff}\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}|\p{RI}|[\uff66-\uff9d][\uff9e\uff9f]|.\ufe0f)/u;
const width = (text: string) => ((text.length === 1 && text < "\u1100") || !WIDE.test(text) ? 1 : 2);
const PLAIN = "0", DEFAULT = "0;39;49";
interface Row { text: string[]; style: string[]; line?: string }

export function createGrid(rows: number, cols: number) {
	const blank = (): Row => ({ text: Array(cols).fill(" "), style: Array(cols).fill(PLAIN) });
	let grid = Array.from({ length: rows }, blank), style = PLAIN, y = 0, x = 0, shown = false;
	const put = (text: string) => {
		const row = grid[y];
		if (!row || x >= cols) return false;
		[row.text[x], row.style[x], row.line] = [text, style, undefined];
		x += width(text);
		return true;
	};
	/** One row: a style is written where it changes, the column a wide character covers is not, and the cell at `cursor` is inverse. */
	const line = (row: Row, cursor = -1) => {
		let out = "", now = PLAIN;
		for (let c = 0, w = 1; c < cols; c += w) {
			w = width(row.text[c]!);
			const at = cursor >= c && cursor < c + w ? row.style[c]!.replace(PLAIN, "0;7") : row.style[c]!;
			if (at !== now) out += `\x1b[${(now = at)}m`;
			out += row.text[c];
		}
		return out;
	};
	return {
		/** Applies one frame. False: it holds something this decoder does not know, or a place outside the screen, and the screen kept here is no longer to be trusted. */
		write(frame: string): boolean {
			TOKEN.lastIndex = 0;
			while (TOKEN.lastIndex < frame.length) {
				const at = TOKEN.lastIndex, m = TOKEN.exec(frame);
				if (!m || TOKEN.lastIndex === at) return false;
				const [, row, col, sgr, cursor, clear, ascii, rest] = m;
				if (row) [y, x] = [Number(row) - 1, Number(col) - 1];
				else if (sgr) style = sgr === DEFAULT ? PLAIN : sgr;
				else if (cursor) shown = cursor === "h";
				else if (clear) grid = grid.map(blank);
				else if (ascii !== undefined) {
					for (const c of ascii) if (!put(c)) return false;
					// A mark that combines belongs to the ASCII character before it ("e" and U+0301, the keycap "1" U+FE0F U+20E3).
					const joined = ascii && /^\p{M}/u.test(rest!);
					if (joined) x--;
					if (rest && !put(joined ? ascii.at(-1)! + rest : rest)) return false;
				}
			}
			return true;
		},
		/** Every row as text with SGR, the program's cursor drawn as an inverse cell while it shows one. */
		lines: (): string[] => grid.map((row, i) => (shown && i === y ? line(row, x) : (row.line ??= line(row)))),
	};
}
