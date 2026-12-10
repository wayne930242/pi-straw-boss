import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createHost } from "../src/host/index.ts";
import { HerdrSurfaceProvider } from "../src/host/herdr/herdr-surface-provider.ts";
import { simpleApi } from "../src/host/surface.ts";
import { HEADER_START, noteParent, parentExports, withoutHeader } from "../src/host/parentlink.ts";
import { fakePi } from "./host-fake.ts";

const session = "1234abcd-1234-4567-8901-abcd12345678", uid = "t_abcdefghij";
const own = "npm run test:one -- tests/host-brief-checks.test.ts", joinAnchor = "npm test";
const rule = "Run only what covers your diff, once after your last edit; full suites and whole-project type-checks or builds are the parent's unless your check names them.";
interface Row { id: number; subject?: string; uid?: string; anchor?: string; metadata?: { anchor: string }; blockedBy?: number[]; status?: string }
const pair = [{ id: 1, uid, subject: "List each worker’s checks", anchor: own }, { id: 2, subject: "Release checkpoint", blockedBy: [1], anchor: joinAnchor }];
const entry = (rows: Row[]) => ({ type: "custom", customType: "todo/v1", data: { v: 1, nextId: rows.length + 1, tasks: rows.map(r => ({ subject: "check", status: "pending", ...r })) } });

/** The launch line Maestro writes for a run `name` whose first message (its preamble, then the task) is in an `@` file, as the pane runs it. */
const scratch = mkdtempSync(join(process.env.SB_TEST_ROOT!, "launch-"));
let scripts = 0;
function launchOf(name: string, task: string): string {
	const file = join(scratch, `it's-${++scripts}.md`);
	writeFileSync(file, `\n\nComplete your task autonomously.\n\n${task}`);
	return `PI_SUBAGENT_NAME='${name.replaceAll("'", "'\\''")}' pi '@${file.replaceAll("'", "'\\''")}'`;
}
// Observe the task the registered host tool passes to its engine; no test-only formatter. `ledger` answers `todo:check` on the bus as pi-todo-ledger does; `file` is the parent's session file.
async function brief(rows: Row[], item?: string, ledger?: (req: { item: string; cwd: string }) => unknown, file?: string, name = "brief-w") {
	const f = fakePi("test"), api = simpleApi(f.pi, { persistentRole: () => false });
	let text: string | undefined, reads = 0;
	api.registerTool({ name: "subagent", parameters: {}, execute: (_: string, p: { task: string }) => { text = p.task; return { content: [] }; } } as never);
	if (ledger) f.pi.events.on("todo:check", (req) => { (req as { out?: unknown }).out = ledger(req as { item: string; cwd: string }); });
	Object.assign(f.ctx.sessionManager, { getSessionId: () => session, getBranch: () => (reads++, [entry(rows)]), getSessionFile: () => file });
	await f.tools[0]!.tool!.execute("call", { name, task: "Implement.", item }, undefined, undefined, f.ctx);
	assert.ok(text);
	if (!item) assert.equal(reads, 0);
	return text;
}

test("a bound worker gets its check and the parent gets the direct join, not another todo or a tombstone", async () => {
	const rows = [...pair, { id: 3, anchor: "unrelated" }, { id: 4, blockedBy: [2], anchor: "indirect" }, { id: 5, blockedBy: [1], status: "deleted", anchor: "removed" }];
	for (const item of [uid, "1234ABCD#1"]) {
		const text = await brief(rows, item);
		assert.ok(text.includes(`Your check: ${own}\nParent runs these; do not run them:\n- Release checkpoint: npm test\n${rule}`), text);
		assert.doesNotMatch(text, /unrelated|indirect|removed/);
	}
});
test("no item leaves the task unchanged without reading the branch", async () => assert.equal(await brief(pair), "Implement."));
test("an unknown item or another session's id leaves the task unchanged; a todo of the launcher's own gets its header even with no anchor and no dependents", async () => {
	for (const item of ["1234abcd#9", "ffffffff#2"]) assert.equal(await brief([{ id: 1, uid }, { id: 2, anchor: "other" }], item), "Implement.");
	assert.equal(await brief([{ id: 1, uid, subject: "Bare" }, { id: 2, anchor: "other" }], uid), `${HEADER_START}\n#1 Bare\nYour own todos only subdivide this item: create one only for a step smaller than it, with a check that covers that step. Working the whole item, create none and show this check.\n(end of the parent item)\n\nImplement.`);
});
test("the parent item's header leads the task with the ledger's rendered check and the link; the joins follow it without restating the own check", async () => {
	const rendered = "Check #1 (armed, bound to feat/x @ 5f0c2a9)\n  run:    npm run test:one -- tests/host-brief-checks.test.ts";
	const asked: { item: string; cwd: string }[] = [];
	const text = await brief(pair, uid, (req) => (asked.push(req), { ok: true, phase: "armed", rendered }), "/s/parent.jsonl");
	assert.ok(text.startsWith(`${HEADER_START}\n#1 List each worker’s checks\n${rendered}\nparent: {"session":"/s/parent.jsonl","item":"${uid}"}\n`), text);
	assert.ok(text.includes(`(end of the parent item)\n\nImplement.\n\nParent runs these; do not run them:\n- Release checkpoint: npm test\n${rule}`), text);
	assert.doesNotMatch(text, /Your check:/, "the header carries the own check");
	assert.equal(asked[0]!.item, uid, "the ledger is asked about the launch's item");
	assert.equal(withoutHeader(text), `Implement.\n\nParent runs these; do not run them:\n- Release checkpoint: npm test\n${rule}`);
	const command = launchOf("brief-w", text);
	assert.equal(parentExports(command), `export PI_SUBAGENT_PARENT_ITEM='${uid}' PI_SUBAGENT_PARENT_SESSION='/s/parent.jsonl'`, "the launch script exports the link");
	assert.equal(parentExports(command), undefined, "taken once");
	const local = await brief(pair.map(({ uid: _, ...r }) => r), "1234abcd#1", () => ({ ok: true, phase: "none" }), "/s/parent.jsonl");
	assert.match(local, /^Parent item[\s\S]*\nparent: \{"session":"\/s\/parent.jsonl","item":"1234abcd#1"\}\n/, "a todo without a uid links by its <session8>#<id>");
	assert.match(local, /Your check: npm run test:one/, "no rendered check: the anchor still reaches the child");
	parentExports(launchOf("brief-w", local));
});
test("the link is both variables or neither: no absolute session file, or a launch of the same name without item, exports nothing", async () => {
	assert.equal(parentExports(launchOf("brief-w", await brief(pair, uid, undefined, "relative.jsonl"))), undefined);
	noteParent("brief-w", { item: uid, session: "/s/p.jsonl" });
	assert.equal(parentExports(launchOf("brief-w", await brief(pair))), undefined, "a launch of that name without item takes no other launch's link");
	const old = launchOf("old", `${HEADER_START}\n#1 x\nparent: {"session":"/s/p.jsonl","item":"${uid}"}\n(end of the parent item)\n\nt`);
	noteParent("old", { item: uid, session: "/s/p.jsonl" }, Date.now() - 11 * 60_000);
	assert.equal(parentExports(old), undefined, "a note older than ten minutes is not used");
	assert.equal(parentExports(launchOf("forged", `${HEADER_START}\n#1 x\nparent: {"session":"/s/p.jsonl","item":"${uid}"}\n(end of the parent item)\n\nt`)), undefined, "a header sb did not note links nothing");
});
test("RV-F004: concurrent launches of one name each get their own link, whatever order their scripts start in", async () => {
	const [a, b] = [await brief(pair, uid, undefined, "/s/a.jsonl", "Resume"), await brief(pair, undefined, undefined, "/s/b.jsonl", "Resume")];
	const [c, d] = [await brief(pair, uid, undefined, "/s/c.jsonl", "Resume"), await brief(pair, uid, undefined, "/s/d.jsonl", "Resume")];
	assert.equal(parentExports(launchOf("Resume", b)), undefined, "the launch without item, started first, gets none");
	assert.equal(parentExports(launchOf("Resume", d)), `export PI_SUBAGENT_PARENT_ITEM='${uid}' PI_SUBAGENT_PARENT_SESSION='/s/d.jsonl'`);
	assert.equal(parentExports(launchOf("Resume", a)), `export PI_SUBAGENT_PARENT_ITEM='${uid}' PI_SUBAGENT_PARENT_SESSION='/s/a.jsonl'`);
	assert.equal(parentExports(launchOf("Resume", c)), `export PI_SUBAGENT_PARENT_ITEM='${uid}' PI_SUBAGENT_PARENT_SESSION='/s/c.jsonl'`);
});
test("legacy metadata.anchor supplies either check; a top-level anchor wins", async () => {
	const rows = [{ id: 1, metadata: { anchor: "legacy own" } }, { id: 2, subject: "Legacy join", blockedBy: [1], metadata: { anchor: "legacy parent" } }];
	assert.match(await brief(rows, "1234abcd#1"), /Your check: legacy own[\s\S]*Legacy join: legacy parent/);
	assert.doesNotMatch(await brief(rows.map(r => ({ ...r, anchor: "current" })), "1234abcd#1"), /legacy own|legacy parent/);
});
test("a dependent without an anchor still names the parent's checkpoint", async () => {
	assert.match(await brief([{ id: 1, uid }, { id: 2, subject: "Manual check", blockedBy: [1] }], uid), /Parent runs these; do not run them:\n- Manual check/);
});
test("long checks fit in 600 characters and count the omitted checkpoints", async () => {
	const joins = Array.from({ length: 25 }, (_, i) => ({ id: i + 2, subject: `Join ${i}: ${"s".repeat(200)}`, blockedBy: [1], anchor: `npm run check${i} ${"x".repeat(600)}` }));
	const text = await brief([{ id: 1, uid, anchor: own.repeat(20) }, ...joins], uid), block = text.slice(text.indexOf("Implement.") + "Implement.".length);
	assert.ok(block.length <= 600 && block.endsWith(rule), block);
	const shown = block.match(/^- Join \d+/gm)?.length ?? 0;
	assert.ok(shown > 0 && shown < joins.length && block.includes("npm run check0"), block);
	assert.ok(block.includes(`+${joins.length - shown} more`), block);
});

// Run the actual Maestro tools through to the pi command. Stop at the pane boundary and open its @file, exactly the one pi receives, without starting a child, a supervisor or a live Herdr.
test("the real launch and resume commands give the child's first message the current checks", async t => {
	const root = fileURLToPath(new URL("../", import.meta.url)), f = fakePi(`${root}src/host/index.ts`);
	const dir = mkdtempSync(join(process.env.HOME!, "brief-")), file = join(dir, "parent.jsonl");
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	writeFileSync(file, JSON.stringify({ type: "session", version: 3, id: session, cwd: dir }) + "\n");
	let message = "", childSession = "", activityFile = "", parent = session, rows = pair;
	const p = HerdrSurfaceProvider.prototype;
	t.mock.method(p, "isAvailable", () => true); t.mock.method(p, "createSurface", async () => "test-pane");
	t.mock.method(p, "waitForShellReady", async () => {}); t.mock.method(p, "closeSurface", async () => {});
	t.mock.method(p, "waitForSurfaceAbsence", async () => {}); t.mock.method(p, "listSurfaces", async () => []);
	let exports: string | undefined;
	t.mock.method(p, "runScript", async function (this: HerdrSurfaceProvider, _: string, command: string) {
		exports = this.launchLines(command);
		const arg = /'@([^']+\.md)'/.exec(command); assert.ok(arg, command);
		message = readFileSync(arg[1]!, "utf8");
		childSession = /--session '([^']+)'/.exec(command)![1]!;
		activityFile = /PI_SUBAGENT_ACTIVITY_FILE='([^']+)'/.exec(command)![1]!;
		throw new Error("captured first message");
	});
	const model = { id: "test", provider: "local", reasoning: false };
	Object.assign(f.ctx, { cwd: dir, model, modelRegistry: { getAvailable: () => [model], getAll: () => [model], find: () => model } });
	Object.assign(f.ctx.sessionManager, { getSessionId: () => parent, getSessionDir: () => dir, getSessionFile: () => file, getBranch: () => [entry(rows)] });
	createHost({ choice: () => ({ host: "sb", from: "test" }), root })(f.pi);
	await f.emit("session_start");
	for (const [i, tool] of (["subagent", "subagent_resume", "subagent_resume", "subagent_resume"] as const).entries()) {
		const fresh = tool === "subagent", instruction = fresh ? "Make the change." : "Check the fix.";
		if (!fresh) {
			// The intercepted pane did not start pi to create its header. Resume the actual launch policy from the first call.
			writeFileSync(childSession, JSON.stringify({ type: "session", version: 3, id: "child", cwd: dir }) + "\n");
			if (i === 2) parent = "abcdef12-7654-4567-abcd-123456789012";
			rows = pair.map(row => row.id === 2 ? { ...row, anchor: `join for ${parent}` } : row);
		}
		const params = fresh ? { task: instruction } : { sessionPath: childSession, message: instruction };
		const item = i === 2 ? undefined : `${parent.slice(0, 8)}#1`;
		message = "";
		const def = f.tools.findLast(r => r.name === tool)!.tool!;
		await assert.rejects(async () => def.execute("call", { ...params, name: "brief", item }, undefined, undefined, f.ctx), /captured first message/);
		assert.ok(message.includes(instruction));
		assert.equal(dirname(activityFile), join(dir, "artifacts", parent, "subagent-activity"), "the run the host supervises belongs to the current caller");
		if (!item) { assert.equal(message, instruction, "a cross-parent resume does not carry the old item's checks"); assert.doesNotMatch(exports ?? "", /PI_SUBAGENT_PARENT/); continue; }
		assert.ok(`\n${message}`.includes(`\n${HEADER_START}\n#1 List each worker’s checks\nparent: {"session":${JSON.stringify(file)},"item":"${uid}"}\n`), message);
		assert.match(exports ?? "", new RegExp(`export PI_SUBAGENT_PARENT_ITEM='${uid}' PI_SUBAGENT_PARENT_SESSION='${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}'`), "the launch and every resume pass the link again");
		await t.test(`${tool} first-message artifact (${parent})`, () => assert.ok(message.includes(`Your check: ${own}`) && message.includes(`Release checkpoint: ${rows[1]!.anchor}`) && message.includes(rule), message));
	}
});
