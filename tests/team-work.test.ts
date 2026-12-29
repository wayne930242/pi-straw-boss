import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { World } from "./fakes.ts";
import { attachLedger } from "./ledger-fake.ts";
import { repos } from "./topic-fixture.ts";

async function source(t: TestContext, installed = true) {
	const w = new World();
	t.after(() => w.stopAll());
	w.autoMains();
	const m = w.agent({ id: "source", name: "source", pane: "wA:p1", tab: "wA:t1" });
	m.cwd = repos().sb;
	attachLedger(m, join(w.stateDir, "moves"));
	if (installed) m.tools.set("team_work", { ...m.tools.get("todo")!, name: "team_work" });
	await m.start();
	await m.promote();
	await m.run();
	return { w, m };
}
const textOf = (r: { content: { type: string; text?: string }[] }) => r.content.map((c) => c.text).join("");

for (const bound of [true, false]) test(`handover before writing a handoff: ${bound ? "name each open ticket once" : "no reminder for unbound work"}`, async (t) => {
	const { w, m } = await source(t);
	const task = bound ? { subject: "implement feature", metadata: { ticket: "MP-123", ticketSource: "linear" } } : { subject: "MP-123: implement feature" };
	await m.tool("todo", { action: "create", tasks: [task, task, { subject: "settled", metadata: { ticket: "MP-777" } }, { subject: "abandoned", metadata: { ticket: "MP-888" } }, { subject: "local work", metadata: { note: "see MP-999" } }] });
	await m.tool("todo", { action: "update", id: 3, status: "completed" });
	await m.tool("todo", { action: "update", id: 4, status: "deleted" });
	const params = { reason: "rotate" };
	const advice = textOf(await m.tool("boss_handover", params));
	assert.equal(w.herdr.commands("tab", "create").length, 0, "preparation never opens a successor");
	if (bound) {
		assert.match(advice, /no tracker post is needed/);
		assert.equal(advice.match(/MP-123/g)?.length, 1);
	} else assert.doesNotMatch(advice, /team_work|MP-123/);
	assert.doesNotMatch(advice, /MP-777|MP-888|MP-999/);
	mkdirSync(w.stateDir, { recursive: true });
	const handoff = join(w.stateDir, "rotation.md");
	writeFileSync(handoff, "Handoff");
	const finished = textOf(await m.tool("boss_handover", { ...params, handoff }));
	assert.match(finished, /Opened your successor/);
	assert.equal(finished.includes("team_work handoff"), bound, "a caller with a ready file still sees the applicable tickets");
});

test("fork reminds the source only for tickets it actually moved, including recovery", async (t) => {
	const { m } = await source(t);
	await m.tool("todo", { action: "create", tasks: [{ subject: "keep here", metadata: { ticket: "MP-11" } }, { subject: "move", metadata: { ticket: "MP-22" } }, { subject: "see MP-33 in release notes" }] });
	const fork = (ids: number[]) => m.tool("boss_fork", { ids, topic: { name: "docs", scope: "guides" }, why: "split work" });
	for (const result of [await fork([2]), await fork([2])]) {
		const advice = textOf(result);
		assert.match(advice, /team_work handoff/);
		assert.match(advice, /MP-22/);
		assert.doesNotMatch(advice, /MP-11|MP-33/);
	}
	assert.doesNotMatch(textOf(await fork([3])), /team_work/);
});

test("uninstalled: handover and fork omit ticket reminders", async (t) => {
	const { m } = await source(t, false);
	await m.tool("todo", { action: "create", tasks: [{ subject: "MP-22: move", metadata: { ticket: "MP-22" } }, { subject: "other" }] });
	assert.doesNotMatch(textOf(await m.tool("boss_handover", { reason: "rotate" })), /team_work/);
	assert.doesNotMatch(textOf(await m.tool("boss_fork", { ids: [1], topic: { name: "docs", scope: "guides" }, why: "split" })), /team_work/);
});

for (const installed of [false, true]) test(`integrator close instruction: registered=${installed}`, async (t) => {
	const { m } = await source(t, installed);
	await m.tool("boss_duty", { duty: "integrator", reason: "manage trains" });
	const prompt = String(m.sent.at(-1)?.content).split("- After landing, the work order's writer");
	assert.equal(prompt.length, installed ? 2 : 1);
	if (installed) assert.match(prompt[1], /team_work close` once per work order[^\n]*one merged ticket[^\n]*`mergedSha`/);
	assert.match(prompt[0], /Handoff route:[^\n]*With team-work installed[^\n]*`team_work close`/);
	assert.equal(prompt.join("").match(/- Handoff route:/g)?.length, 1);
});
