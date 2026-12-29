import assert from "node:assert/strict";
import { test } from "node:test";
import { page } from "./fake-dom.ts";
import { createFixture } from "../gui/fixture.ts";
import { plainError } from "../gui/adeerror.ts";
import { ANSWER_LINES, DIFF_LINES, nearCompact } from "../gui/adelimits.ts";
import { linesOf } from "../gui/adelist.ts";
import { learn, sessionOf } from "../gui/agent.ts";
import { adeFromUrl, adeHistory, adeTodos } from "../gui/demo-ade.ts";
import type { Net } from "../src/contracts/snapshot.ts";
import { m } from "../gui/paraglide/messages.js";

// The demo's `?ade`: what a pass over ADE could not see before. The rest of the demo is untouched without it.
const mains = (net: Net) => net.bases.flatMap((b) => b.tabs.flatMap((t) => t.units));

test("?ade adds an agent an error stopped, a full one with an edit's diff, and one that goes on in a new session; without it nothing", (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
	let net: Net = { bases: [] };
	const change = (edit: (n: Net) => void) => ((net = structuredClone(net)), edit(net), learn(net));
	adeFromUrl(net, change, "?kinds");
	assert.deepEqual([net.bases, adeHistory("a1")], [[], undefined]);
	adeFromUrl(net, change, "?ade=5");
	learn(net);
	assert.notEqual(plainError(adeHistory("ade/error")!.at(-1)!.error).title, m.ade_err_other());
	const near = adeHistory("ade/near")!, full = mains(net).find((u) => u.key === "ade/near")!;
	assert.equal(nearCompact(near.at(-1)!.ctx, full.compact?.at), 170_000);
	const edit = near.find((it) => it.diff)!, signs = (sign: string) => edit.diff!.split("\n").filter((l) => l.startsWith(sign)).length;
	assert.ok(edit.diff!.split("\n").length > DIFF_LINES);
	assert.deepEqual(edit.edits, [signs("+"), signs("-")]);
	const over = mains(net).find((u) => u.key === "ade/done")!, about = adeHistory("ade/done")!.find((it) => it.text && it.text.split("\n").length > ANSWER_LINES);
	assert.deepEqual([over.mark, over.subs.map((s) => [s.ended, typeof s.endedAt])], ["done", Array(3).fill([true, "number"])]);
	assert.ok(about, "a long answer that a question came after");
	for (const n of [1, 2]) {
		t.mock.timers.tick(n === 1 ? 5000 : 3000);
		assert.equal(mains(net).length, 3, "the one before has left");
		t.mock.timers.tick(2000);
		assert.equal(sessionOf("ade/hand")?.key, `ade/hand-${n}`);
		assert.ok(adeHistory(`ade/hand-${n}`)!.at(-1)!.text!.includes(`session ${n + 1} `));
	}
});

test("?ade&rest adds an agent for each reason to rest, with todos for the sheet; ?ade alone does not", (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
	const net: Net = { bases: [] };
	adeFromUrl(net, () => {}, "?ade&rest");
	const rests = mains(net).flatMap((u) => [u, ...u.subs]).filter((u) => u.key.startsWith("ade/rest/"));
	assert.deepEqual([...new Set(rests.map((u) => u.rest?.why))].sort(), ["line", "none", "stopped", "using", "wait", "wake", "watch", undefined]);
	assert.ok(adeTodos("ade/rest/refund")!.length > 3);
	assert.equal(adeTodos("ade/near"), undefined);
});

test("?ade&rest shows every state the list tells apart, and more than five that need him", (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
	const net: Net = { bases: [] };
	adeFromUrl(net, () => {}, "?ade&rest");
	learn(net);
	const { top, need, known } = linesOf(net, { flips: new Set(), query: "", at: Date.now() });
	assert.deepEqual([...new Set(known.flatMap((l) => l.state ?? []))].sort(), ["busy", "done", "error", "idle", "line", "need", "stopped", "term", "unknown", "wait", "wake", "watch"]);
	assert.ok(need > 5 && top.length === 5, `${need} need him`);
	const rows = linesOf(net, { flips: new Set(), query: "", at: Date.now(), all: true }).top;
	for (const l of rows) assert.ok(l.since !== undefined && (l.state === "error" ? !l.told : l.told), `${l.name} says how long, and what unless it failed`);
	assert.match(adeHistory("ade/rest/dupes")!.at(-1)!.text!, /17/);
});

test("in the demo's stream the askers of ?ade&rest keep asking: more stand in 要你處理 than it shows", (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
	const original = globalThis.fetch;
	Object.assign(page, { documentElement: { lang: "en" } });
	Object.assign(globalThis, { location: { search: "?ade&rest", hostname: "demo.example" }, innerWidth: 1440, fetch: async () => new Response(null, { status: 502 }) });
	const source = createFixture({ resume: () => {} }).open(null);
	t.after(() => { source.close(); globalThis.fetch = original; page.body.replaceChildren(); });
	let net: Net = { bases: [] };
	source.listen("message", (json) => { net = JSON.parse(json); });
	t.mock.timers.tick(150);
	learn(net);
	const listed = linesOf(net, { flips: new Set(), query: "", at: Date.now() });
	assert.deepEqual(listed.top.filter((l) => l.state === "need").map((l) => l.told).slice(0, 2), ["Delete the 17 that the merge left over?", "When should this fix go out?"]);
	assert.ok(listed.more > 0, String(listed.need));
});

test("the askers of ?ade&rest can be answered on the page: each has the dialog's form, with the question and choices it asks, and a way to cancel", (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
	let net: Net = { bases: [] };
	adeFromUrl(net, (edit) => edit(net), "?ade&rest");
	const askers = mains(net).filter((u) => u.key.startsWith("ade/rest/") && u.pending);
	assert.equal(askers.length, 2);
	for (const u of askers) {
		const { ask, answer } = u.pending!;
		assert.match(answer?.digest ?? "", /^0{64}$/, u.key);
		assert.deepEqual([answer!.cancel, answer!.questions!.map((q) => [q.question, q.options!.map((o) => o.title)])], [true, [[ask!.question, ask!.options.map((o) => o.title)]]], u.key);
		assert.ok(answer!.dialog);
	}
	assert.equal(new Set(askers.map((u) => u.pending!.answer!.dialog)).size, 2);
});
