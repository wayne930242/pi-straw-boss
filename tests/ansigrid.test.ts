import assert from "node:assert/strict";
import { test } from "node:test";
import { createGrid } from "../src/ansigrid.ts";

// The decoder of Herdr's live stream (src/ansigrid.ts).

const at = (row: number, col: number) => `\x1b[${row};${col}H`;
const written = (frames: string[], rows = 2, cols = 10) => {
	const grid = createGrid(rows, cols);
	for (const frame of frames) assert.equal(grid.write(frame), true, JSON.stringify(frame));
	return grid.lines().map((row) => row.trimEnd());
};

test("a wide character covers two columns, until something narrow is written over it", () => {
	assert.deepEqual(written([`${at(1, 1)}a中${at(1, 4)}b`]), ["a中b", ""]);
	assert.deepEqual(written([`${at(1, 1)}abcd`, `${at(1, 2)}中`]), ["a中d", ""], "the column it covers does not show what was there");
	assert.deepEqual(written([`${at(1, 1)}a中${at(1, 4)}b`, `${at(1, 2)}xy`]), ["axyb", ""]);
	for (const wide of ["，", "🎉", "👩‍💻", "🇹🇼", "✔️", "1️⃣", "한", "ｶﾞ"]) assert.deepEqual(written([`${at(1, 1)}......`, `${at(1, 1)}${wide}`]), [`${wide}....`, ""], wide);
	for (const narrow of ["─", "é", "é", "✔", "ｱ", "…"]) assert.deepEqual(written([`${at(1, 1)}......`, `${at(1, 1)}${narrow}`]), [`${narrow}.....`, ""], narrow);
});

test("the cursor is drawn as an inverse cell while the program shows it, and moves without leaving a trace", () => {
	const grid = createGrid(2, 4);
	const lines = (frame: string) => (assert.equal(grid.write(frame), true), grid.lines());
	assert.deepEqual(lines(`${at(1, 1)}ab${at(1, 2)}\x1b[?25l`), ["ab  ", "    "], "hidden");
	assert.deepEqual(lines(`${at(1, 2)}\x1b[2 q\x1b[?25h`), ["a\x1b[0;7mb\x1b[0m  ", "    "]);
	assert.deepEqual(lines(`${at(2, 1)}\x1b[0;31;49m中\x1b[0m${at(2, 2)}`), ["ab  ", "\x1b[0;7;31;49m中\x1b[0m  "], "on the second half of a wide one, and in a colour");
	assert.deepEqual(lines("\x1b[?25l"), ["ab  ", "\x1b[0;31;49m中\x1b[0m  "]);
});

test("what is not on the list is refused, wherever it stands: other sequences and controls, half ones, and a place outside the screen", () => {
	for (const bad of ["\x1b[5n", "\x1b[3G", "\x1b[K", "\x1b[1mx", "\x1b[31m", "\x1b[?1049h", "\x1b]0;title\x07", "\x1bPq\x1b\\", "\x1b7", "\x1b[", "\x1b", "a\nb", "\t", "\x7f", "\u009b1m", "\x1b]8;;http://x"])
		for (const frame of [bad, `${at(1, 1)}ok${bad}`]) assert.equal(createGrid(2, 10).write(frame), false, JSON.stringify(frame));
	assert.equal(createGrid(2, 10).write(`${at(3, 1)}x`), false);
	assert.equal(createGrid(2, 10).write(`${at(1, 9)}xyz`), false);
	assert.equal(createGrid(2, 10).write(`\x1b[?2026h\x1b[?25l\x1b]8;;http://x\x1b\\${at(1, 1)}x\x1b]8;;\x1b\\\x1b[0m\x1b[?2026l`), true);
});
