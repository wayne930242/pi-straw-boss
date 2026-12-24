import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { getPackageDir } from "@earendil-works/pi-coding-agent";
import { checkCommands, listCommands, MAX_COMMANDS } from "../src/commands.ts";
import { ENDING } from "../src/ending.ts";
import { inPi, PI_COMMANDS } from "../src/picommands.ts";
import { checkProbe, cleanRefusal, probeEditor } from "../src/probe.ts";

// pi's own commands on the page (docs/specs/2026-12-24-ade.md, "2. Command buttons"): the table, what a bridge lists, and the empty-editor check of a press.

const pi = (list: unknown[]) => ({ getCommands: () => list }) as never;
/** They take a path or send data out. */
const LEFT_OUT = ["import", "export", "share", "bug"];
const source = readFileSync(join(getPackageDir(), "dist/core/slash-commands.js"), "utf8");

test("the table and what is left out are the installed pi's built-in commands, each once", () => {
	const theirs = [...source.matchAll(/\bname: "([^"]+)"/g)].map((m) => m[1]!);
	assert.deepEqual([...Object.keys(PI_COMMANDS), ...LEFT_OUT].sort(), theirs.sort());
	assert.deepEqual(inPi(source), Object.keys(PI_COMMANDS));
	assert.deepEqual(inPi('[{ name: "new" }, { name: "newer" }]'), ["new"], "a pi without a command does not offer it: it would go to the model as a message");
	for (const name of ["reload", "new", "quit", "clone", "resume", "fork"]) assert.match(`/${name}`, ENDING, "asks first");
});

test("a bridge adds the built-ins only when asked, before the session's own of the same kind of match, and one name is listed once", () => {
	const own = pi([{ name: "review", source: "prompt" }, { name: "new", source: "extension" }, { name: "prereview", source: "prompt" }]);
	assert.deepEqual(listCommands(own, "re").map((c) => c.name), ["review", "prereview"], "an older server does not ask");
	assert.deepEqual(listCommands(own, "re", { builtins: ["reload", "tree", "new", "resume"] }).map((c) => `${c.name}:${c.source}`), ["reload:builtin", "resume:builtin", "review:prompt", "tree:builtin", "prereview:prompt"]);
	assert.deepEqual(listCommands(own, "", { builtins: ["reload", "new"], names: ["new", "review", "gone"] }).map((c) => `${c.name}:${c.source}`), ["new:builtin", "review:prompt"], "the row's names, without the one the session does not offer");
	const many = listCommands(pi(Array.from({ length: 50 }, (_, i) => ({ name: `c${i}`, source: "skill", description: "d" }))), "", { builtins: Object.keys(PI_COMMANDS) });
	assert.equal(many.length, MAX_COMMANDS + Object.keys(PI_COMMANDS).length, "the built-ins take no room from the others");
	assert.deepEqual(checkCommands(many), many);
	assert.equal(checkCommands([{ name: "share", source: "builtin" }]), undefined, "only a built-in of the table");
});

test("a full list stays under the broker's 16 KB whatever its descriptions are written in", () => {
	for (const [what, text] of [["Chinese", "說".repeat(400)], ["quotes and line ends", '"\n'.repeat(200)], ["control characters", "\u0001".repeat(400)], ["emoji", "🐴".repeat(200)]] as const) {
		const list = listCommands(pi(Array.from({ length: 40 }, (_, i) => ({ name: `skill:${"n".repeat(60)}${i}`, source: "extension", description: text }))), "", { builtins: Object.keys(PI_COMMANDS) });
		assert.ok(Buffer.byteLength(JSON.stringify(list)) < 13 * 1024, `${what}: ${Buffer.byteLength(JSON.stringify(list))}`);
		assert.ok(list.at(-1)!.description!.isWellFormed() && list.at(-1)!.description!.length >= 20, what);
		assert.deepEqual(checkCommands(list), list);
	}
	assert.equal(listCommands(pi([{ name: "a", source: "skill", description: "d".repeat(400) }]), "")[0]!.description!.length, 160, "English keeps its 160 characters");
});

test("only an empty editor that has the keyboard takes a command; every other class of the probe, and no answer, refuses it", () => {
	assert.equal(cleanRefusal({ editor: "empty", covered: false }), undefined);
	assert.equal(cleanRefusal({ editor: "empty", raw: true, covered: false }), undefined);
	assert.equal(cleanRefusal({ editor: "empty", raw: true })!.error, "unread", "a session that cannot tell what has the keyboard");
	assert.equal(cleanRefusal({ editor: "text" })!.error, "draft");
	assert.equal(cleanRefusal({ editor: "text", ending: "quit" })!.error, "draft");
	assert.equal(cleanRefusal({ editor: "command" })!.error, "draft");
	assert.equal(cleanRefusal({ editor: "unknown" })!.error, "unread");
	assert.equal(cleanRefusal(undefined)!.error, "unread");
	assert.equal(cleanRefusal({ editor: "empty", covered: true })!.error, "covered", "a selector is open");
	assert.equal(cleanRefusal({ editor: "empty", raw: false })!.error, "covered", "another program has the terminal");
});

test("the probe says when something other than the editor has the keyboard, only when asked for the flags", () => {
	const ui = (focus: unknown) => ({ hasUI: true, ui: { getEditorText: () => "", setWidget: (_: string, make?: (tui: unknown) => unknown) => void make?.({ getFocusedComponent: () => focus }) } }) as never;
	assert.deepEqual(probeEditor(ui({ handleInput() {} }), undefined, true), { editor: "empty", covered: true });
	assert.deepEqual(probeEditor(ui({ getText: () => "" }), undefined, true), { editor: "empty", covered: false });
	assert.deepEqual(probeEditor(ui(null), undefined, true), { editor: "empty" }, "nothing has the keyboard: it cannot tell");
	assert.deepEqual(probeEditor({ hasUI: true, ui: { getEditorText: () => "", setWidget: (_: string, make?: (tui: unknown) => unknown) => void make?.({}) } } as never, undefined, true), { editor: "empty" }, "a pi that cannot say");
	assert.deepEqual(probeEditor(ui({ handleInput() {} })), { editor: "empty" });
	assert.deepEqual(checkProbe({ editor: "empty", covered: true }), { editor: "empty", covered: true });
	assert.deepEqual(checkProbe({ editor: "empty", covered: false }), { editor: "empty", covered: false });
	assert.deepEqual(checkProbe({ editor: "empty", covered: "x" }), { editor: "empty" });
});

test("the probe says that the session is busy, a compaction included, only when asked for the flags; a context that cannot say tells nothing", () => {
	const ctx = (isIdle: () => boolean) => ({ hasUI: true, isIdle, ui: { getEditorText: () => "" } }) as never;
	assert.deepEqual(probeEditor(ctx(() => false), undefined, true), { editor: "empty", busy: true });
	assert.deepEqual(probeEditor(ctx(() => true), undefined, true), { editor: "empty" });
	assert.deepEqual(probeEditor(ctx(() => false)), { editor: "empty" });
	assert.deepEqual(probeEditor(ctx(() => { throw new Error("replaced"); }), undefined, true), { editor: "empty" });
	assert.deepEqual(checkProbe({ editor: "empty", busy: true }), { editor: "empty", busy: true });
	assert.deepEqual(checkProbe({ editor: "empty", busy: "x" }), { editor: "empty" });
});
