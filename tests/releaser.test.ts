import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { kindIcon } from "../gui/icons.ts";
import { BOSS_ONLY_KINDS } from "../src/server/delegate.ts";
import { type Agent, World } from "./fakes.ts";

let world: World;
beforeEach(() => { world = new World(); });
afterEach(() => world.stopAll());
async function tab(id: string, n: number, project = "acme", duty?: string, off = false) {
	const cwd = join(world.stateDir, id), pane = `wA:p${n}`;
	mkdirSync(join(cwd, ".straw-boss"), { recursive: true });
	writeFileSync(join(cwd, ".straw-boss", "apps.json"), JSON.stringify({ integration: { project }, apps: [{ name: "web", integration: {} }] }));
	if (n > 2) world.herdr.addTab(`wA:t${n}`, id);
	const a = world.agent({ id, pane, tab: `wA:t${n}`, deps: { cwd: () => cwd }, env: off ? { STRAW_BOSS_INTEGRATION: "off" } : {}, entries: duty ? [{ customType: "straw-boss", data: { duty } }] : [] });
	world.herdr.pane(pane).cwd = a.cwd = cwd;
	await a.start();
	await a.promote();
	return a;
}
const change = (a: Agent, duty = "releaser") => a.tool("boss_duty", { duty, reason: "own the release" });
const guard = (a: Agent, toolName: string, input: Record<string, unknown>) => a.fireResult("tool_call", { toolName, input, toolCallId: "check" }) as Promise<{ block: boolean; reason: string } | undefined>;
const mark = (n: number) => world.herdr.pane(`wA:p${n}`).tokens;

test("/boss releaser and boss_duty share an exclusive project seat, rebrief and publish its own glyph and order", async () => {
	const a = await tab("a", 1), b = await tab("b", 2);
	await a.run();
	await a.command("releaser");
	await world.quiet();
	assert.equal(mark(1).sb_duty, "releaser");
	assert.equal(mark(1).sb_mark, "\uf135");
	assert.match(mark(1).sb_order, /^\d+\.07\./);
	assert.ok(a.sent.some(m => m.content.includes("# Releaser")));
	assert.equal(kindIcon("main", "releaser"), "releaser");
	assert.equal(kindIcon("subagent", "releaser"), undefined);
	assert.ok(BOSS_ONLY_KINDS.has("releaser"));
	await assert.rejects(change(b), /releaser.*acme|acme.*releaser/);
	await change(a, "coordinator");
	await change(b);
	await world.quiet();
	assert.equal(mark(1).sb_duty, "coordinator");
	assert.equal(mark(2).sb_duty, "releaser");
});

test("the slash command promotes an unowned tab, never displaces a main and frees its seat on demotion", async () => {
	const cwd = join(world.stateDir, "solo");
	mkdirSync(join(cwd, ".straw-boss"), { recursive: true });
	writeFileSync(join(cwd, ".straw-boss", "apps.json"), JSON.stringify({ integration: { project: "acme" } }));
	const fresh = (id: string, n: number) => world.agent({ id, pane: `wA:p${n}`, tab: "wA:t1", deps: { cwd: () => cwd } });
	const a = fresh("a", 1), m = fresh("m", 2);
	await a.start();
	await a.command("releaser");
	await m.start();
	await m.command("releaser");
	await world.quiet();
	assert.equal(mark(1).sb_duty, "releaser");
	assert.equal(mark(2).sb_role, "member");
	assert.match(mark(2).sb_order, /^\d+\.07\./);
	await m.command();
	await world.quiet();
	assert.equal(mark(1).sb_role, "member");
	await change(m);
	await world.quiet();
	assert.equal(mark(2).sb_duty, "releaser");
});

test("two simultaneous declarations cannot both win; closing the holder frees its project", async () => {
	const mains = [await tab("a", 1), await tab("b", 2)];
	const results = await Promise.allSettled(mains.map(a => change(a)));
	assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
	const winner = results.findIndex(r => r.status === "fulfilled");
	await mains[winner].stop();
	await change(mains[1 - winner]);
});

test("a restored release main keeps its own prompt, not the coordinator's; no second owner on restore or with integration off", async () => {
	const a = await tab("first", 1, "acme", "releaser");
	const text = (await a.run())["straw-boss"];
	assert.match(text, /# Releaser/);
	assert.doesNotMatch(text, /## Seam bindings|# Integrator/);
	for (const part of ["call_peer", "integrator", "ws01", "deployment ID", "cars", "tickets", "holds", "mpi release", "docs/release-workflow.md", "plan page", "production"]) assert.ok(text.includes(part), part);
	await tab("twin", 2, "acme", "releaser");
	assert.notEqual(mark(2).sb_duty, "releaser");
	const off = await tab("off", 3, "other", "releaser", true);
	assert.equal(mark(3).sb_duty, "coordinator");
	await assert.rejects(change(off), /Integration is off/);
});

test("call_peer delivers the landing and the question only within the project, and re-resolves after a switch", async () => {
	const i = await tab("i", 1, "acme", "integrator"), other = await tab("other", 2, "elsewhere"), a = await tab("a", 3);
	await i.tool("boss_rename", { name: "integ acme" });
	const prompt = (await i.run())["straw-boss"];
	assert.match(prompt, /sb sends the releaser each landing.*On request.*call_peer.*releaser/);
	await change(other);
	const message = "app: web; version: v1; ws01 deployment ID: d12; cars: head; tickets: A-1; holds: none";
	const notify = () => i.tool("call_peer", { to: "releaser", message });
	await assert.rejects(notify(), /no live releaser/i);
	await change(a);
	await world.quiet();
	await notify();
	await a.tool("call_peer", { to: "integrator", message: "Ready?", ask: true });
	assert.deepEqual(world.broker.delivered.filter(m => m.message.includes("kind=call_peer")).map(m => [m.from, m.to, m.message.split("] ")[1]]), [["i", "a", message], ["a", "i", "Ready?"]]);
	await change(a, "standing");
	await assert.rejects(notify(), /no live releaser/i);
});

test("the releaser refuses a cross-project integrator even when its name matches", async () => {
	const i = await tab("foreign", 1, "foreign", "integrator"), r = await tab("r", 2, "acme", "releaser");
	await i.tool("boss_rename", { name: "integ acme" });
	await assert.rejects(r.tool("call_peer", { to: "integrator", message: "Ready?", ask: true }), /verify both release peers/);
	assert.equal(world.broker.delivered.some(m => m.message.includes("Ready?")), false);
});

test("a handover opens a coordinator until its predecessor gives up release duty", async () => {
	const a = await tab("a", 1, "acme", "releaser"), handoff = join(world.stateDir, "handoff.md");
	world.autoMains({ cwd: () => a.cwd! });
	writeFileSync(handoff, "Check the release plan.");
	await a.tool("boss_handover", { handoff, reason: "handoff" });
	const next = world.agents.find(x => x.id.startsWith("opened-"))!;
	assert.equal(world.herdr.pane(next.pane).tokens.sb_duty, "coordinator");
	assert.match(world.broker.delivered.find(m => m.to === next.id)!.message, /Claim boss_duty releaser/);
	await assert.rejects(change(next), /already has a releaser/);
	await change(a, "coordinator");
	await change(next);
});

test("the releaser can plan, not create trains, send departures or change car fates", async () => {
	const a = await tab("r", 1, "acme", "releaser");
	const task = { subject: "depart", metadata: { sb: { kind: "train", v: 1 } } };
	assert.equal(await guard(a, "todo", { action: "create", subject: "check the plan" }), undefined);
	for (const data of [task, { tasks: [task] }]) assert.equal((await guard(a, "todo", { action: "create", ...data }))?.block, true);
	assert.equal((await guard(a, "call_tower", { why: "shared", message: "train:\nproject: acme\ncode: 2026-12-21-a\napp: web" }))?.block, true);
	assert.equal((await guard(a, "call_tower", { why: "shared", message: '{"project":"acme","code":"2026-12-21-a"}' }))?.block, true);
	assert.equal((await guard(a, "train_car", { state: "landed" }))?.block, true);
	assert.equal(await guard(a, "call_tower", { why: "shared", message: "release on hold" }), undefined);
});

test("both release peers require the project's integration target, with ws01 specific to moldplan-center", async () => {
	for (const [n, duty] of ["integrator", "releaser"].entries()) {
		const peer = await tab(duty, n + 1, "acme", duty);
		const prompt = (await peer.run())["straw-boss"];
		assert.match(prompt, /project's integration verification target/);
		assert.match(prompt, /moldplan-center requires `ws01`/);
		assert.match(prompt, /never assume a target/i);
	}
});

test("a blocked report can identify a train without sending a departure", async () => {
	const r = await tab("r", 1, "acme", "releaser");
	const message = "project: acme\ncode: 2026-12-21-a\nmissing: ws01 deployment ID";
	assert.equal(await guard(r, "call_tower", { why: "blocked", message }), undefined);
	assert.equal((await guard(r, "call_tower", { why: "shared", message }))?.block, true);
	assert.equal((await guard(r, "call_tower", { why: "blocked", message: `train:\n${message}` }))?.block, true);
});

test("production anywhere in an environment list blocks integration", async () => {
	const i = await tab("i", 1, "acme", "integrator");
	for (const command of ["scripts/deploy.sh -e staging,production", "scripts/deploy.sh -e production,staging", "scripts/deploy.sh -e 'dev,staging,production'", "mpi deploy acme staging,production web", "mpi batch deploy --env=dev,prod,staging", "scripts/deploy.sh -eproduction,dev"]) {
		assert.equal((await guard(i, "bash", { command }))?.block, true, command);
	}
	assert.equal(await guard(i, "bash", { command: "scripts/deploy.sh -e dev,staging" }), undefined);
});

test("the release lane determines production, not a tenant named prod", async () => {
	const i = await tab("i", 1, "acme", "integrator");
	for (const command of ["mpi release deploy x --lane staging --tenant prod", "mpi release deploy x --tenant=production --lane=staging"]) {
		assert.equal(await guard(i, "bash", { command }), undefined, command);
		assert.equal((await guard(i, "bash", { command: `${command} --lane production` }))?.block, true);
		assert.equal((await guard(i, "bash", { command: `${command} && mpi release deploy x --lane production` }))?.block, true);
	}
});

test("only an integrator is blocked from production deploys; reads and integration staging stay open", async () => {
	const i = await tab("i", 1, "acme", "integrator"), r = await tab("r", 2, "acme", "releaser");
	for (const tool of ["bash", "MonitorCreate"]) {
		for (const command of ["mpi release deploy plan --lane production", "cd app && ./mpi release deploy plan --lane='production' --yes", "mpi deploy tenant prod web", "bash -lc 'scripts/deploy.sh -e production -c customer'", "mpi batch deploy --env production"]) {
			assert.equal((await guard(i, tool, { command }))?.block, true, command);
			assert.equal(await guard(r, tool, { command }), undefined, command);
		}
		for (const command of ["mpi release status", "mpi release deploy --help", "mpi release verify plan --lane production", "echo mpi release deploy plan --lane production", "mpi deploy waydosoft01 staging web", "echo 'mpi release deploy plan --lane production'"]) assert.equal(await guard(i, tool, { command }), undefined, command);
	}
});
