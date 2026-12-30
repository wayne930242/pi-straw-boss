import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, test, type TestContext } from "node:test";
import { TOWER_LABEL } from "../src/herdr.ts";
import { REARM_TEXT } from "../src/revive.ts";
import { ARM_MESSAGE } from "../src/idlewake.ts";
import { HOST_STATE_KEY, hostState, setHostState } from "../src/host/state.ts";
import { readRecord } from "../src/stragglerrecord.ts";
import { writeMark } from "../src/workermark.ts";
import { until, World, type Agent } from "./fakes.ts";

// Herdr's restore (`herdr server stop`, then a new server with resume_agents_on_restore): every pane comes back with its pi resumed into the same session
// file, but without STRAW_BOSS_ROLE, without pane or workspace tokens, with new intercom session ids, and, for a session that had no conversation yet, with
// none of the entries the extension wrote (pi writes a session file only once it has a conversation). The roles have to come back by themselves.

let world = new World();
afterEach(async () => {
	await world.stopAll();
	world = new World();
});

const FILES = { tower: "/s/tower.jsonl", main: "/s/main.jsonl", member: "/s/member.jsonl" };
const tokens = (pane: string) => world.herdr.pane(pane).tokens;

/** A pi that has been started on a session file, as pi would: `file` is what its session manager names. */
async function pi(options: Parameters<World["agent"]>[0], file: string): Promise<Agent> {
	const agent = world.agent(options);
	agent.file = file;
	await agent.start();
	return agent;
}

/** The net as the PM left it: a tower, a main, and a member in workspace wA. The tower's tab carries the glyph, as every tab the opener or the sb server makes does: it is what proves the tower after the restore (todo #131; tests/role-proof.test.ts has the tabs that do not). */
async function net() {
	world.herdr.addTab("wA:t7", TOWER_LABEL, "wA:p7");
	const tower = await pi({ id: "tower-1", pane: "wA:p7", tab: "wA:t7", env: { STRAW_BOSS_ROLE: "tower" } }, FILES.tower);
	const main = await pi({ id: "main-1", pane: "wA:p1", tab: "wA:t1" }, FILES.main);
	assert.match(await main.promote(), /the main agent of tab/);
	const member = await pi({ id: "member-1", pane: "wA:p2", tab: "wA:t1" }, FILES.member);
	return { tower, main, member };
}

/** Herdr stops and a new server resumes the panes: the processes end, the panes and tabs stay, the tokens are gone. Resumed sessions start with ids of their own. */
async function restore(resumed: { id: string; pane: string; file: string; deps?: Parameters<World["agent"]>[0]["deps"] }[], afterRestart?: () => void): Promise<Agent[]> {
	const [panes, tabs] = [[...world.herdr.panes], [...world.herdr.tabs]];
	for (const agent of [...world.agents]) await agent.stop("quit");
	[world.herdr.panes, world.herdr.tabs] = [panes, tabs]; // the quit closes a tower's pane through a Herdr that is already gone
	world.herdr.restart();
	afterRestart?.();
	const back: Agent[] = [];
	for (const { id, pane, file, deps } of resumed) back.push(await pi({ id, pane, deps }, file)); // no STRAW_BOSS_ROLE: the resume starts pi in a plain shell
	await world.quiet();
	return back;
}

test("after a Herdr restore the tower is the tower again and a main is the main again, with their tokens", async () => {
	await net();
	assert.equal(tokens("wA:p1").sb_role, "main");
	const [tower, main, member] = await restore([
		{ id: "tower-2", pane: "wA:p7", file: FILES.tower },
		{ id: "main-2", pane: "wA:p1", file: FILES.main },
		{ id: "member-2", pane: "wA:p2", file: FILES.member },
	]) as [Agent, Agent, Agent];

	await until(() => world.herdr.workspace("wA").tokens.tower === "tower-2", "the tower's workspace token is back");
	assert.equal(tokens("wA:p7").sb_role, "tower");
	await until(() => tokens("wA:p1").sb_role === "main", "the main is main again");
	assert.equal(tokens("wA:p2").sb_role, "member");
	assert.deepEqual([tower.tokens, main.tokens, member.tokens].map((t) => t.sb_role), ["tower", "main", "member"]);
	for (const a of [tower, main, member]) {
		await a.run();
		assert.ok(!a.active?.includes("boss_promote"), `no vacancy for ${a.id}`);
	}
	assert.ok(tower.tools.has("boss_open_main"));
	for (const name of ["call_peer", "boss_topic", "sb_ward"]) assert.ok(main.active?.includes(name), name);
	assert.equal(await main.promote(), "You are already the main agent of tab work.");
	assert.match(await member.promote(), /already has a main agent/, "the tab has its main, so the member stays a member");
	assert.equal(world.herdr.commands("tab", "create").length + world.herdr.commands("agent", "start").length, 0, "no second tower opens for the restored main");
});

test("a session resumed in another pane or tab than it held stays a member", async () => {
	await net();
	world.herdr.addPane("wA:p9", "wA:t2");
	const [tower, main] = await restore([
		{ id: "tower-2", pane: "wA:p9", file: FILES.tower }, // the tower's file in an ordinary pane
		{ id: "main-2", pane: "wA:p2", file: FILES.main }, // the main's file in another pane of the same tab
	]) as [Agent, Agent];
	assert.equal(world.herdr.workspace("wA").tokens.tower, undefined);
	assert.equal(tower.tokens.sb_role, "member");
	assert.equal(main.tokens.sb_role, "member");
	assert.equal(world.herdr.pane("wA:p7").tokens.sb_role, undefined);

	const moved = world.agent({ id: "main-3", pane: "wA:p1" });
	moved.file = FILES.main;
	world.herdr.pane("wA:p1").tab_id = "wA:t2"; // the pane moved to another tab
	await moved.start();
	assert.equal(moved.tokens.sb_role, "member");
});

test("a session with no record, or one that was closed on purpose, stays a member", async () => {
	const { main } = await net();
	const roles = join(world.stateDir, "roles");
	const held = () => readdirSync(roles).map((name) => JSON.parse(readFileSync(join(roles, name), "utf8")) as { role: string; pane: string });
	assert.deepEqual(held().map((r) => `${r.role} ${r.pane}`).sort(), ["main wA:p1", "tower wA:p7"], "the tower and the main left records");
	await main.command("close");
	await until(() => main.stopped, "the main closed itself");
	await world.quiet();
	assert.ok(!held().some((r) => r.pane === "wA:p1"), "closing the main dropped its record (the member that took over the tab left its own)");
	world.herdr.addPane("wA:p1", "wA:t1"); // its pane closed with it; pi runs in a new one under the same id
	const [back, other] = await restore([
		{ id: "main-2", pane: "wA:p1", file: FILES.main },
		{ id: "tower-2", pane: "wA:p7", file: "/s/never-seen.jsonl" },
	]) as [Agent, Agent];
	assert.equal(back.tokens.sb_role, "member", "the closed main's file proves nothing");
	assert.equal(other.tokens.sb_role, "member", "a tower pane with another session file proves nothing");
});

test("a record that cannot be read, or one a session of another file left, proves nothing", async () => {
	await net();
	const roles = join(world.stateDir, "roles");
	for (const name of readdirSync(roles)) writeFileSync(join(roles, name), "{not json");
	const [tower, main] = await restore([
		{ id: "tower-2", pane: "wA:p7", file: FILES.tower },
		{ id: "main-2", pane: "wA:p1", file: FILES.main },
	]) as [Agent, Agent];
	assert.equal(tower.tokens.sb_role, "member");
	assert.equal(main.tokens.sb_role, "member");
});

test("writing a new role in another tab does not age out a record the server still needs to check", async () => {
	await net();
	const roles = join(world.stateDir, "roles"), [old] = readdirSync(roles);
	const when = new Date(Date.now() - 91 * 24 * 3600_000);
	utimesSync(join(roles, old!), when, when);
	world.herdr.addTab("wA:t3", "more", "wA:p3");
	const next = await pi({ id: "main-9", pane: "wA:p3", tab: "wA:t3" }, "/s/another.jsonl");
	await next.promote();
	assert.ok(readdirSync(roles).includes(old!), "age alone is not enough to prune a role");
	assert.ok(readdirSync(roles).length >= 2, "the others stay");
});

const roles = () => join(world.stateDir, "roles");
const records = () => readdirSync(roles()).filter((name) => name !== "dangling.json").map((name) => JSON.parse(readFileSync(join(roles(), name), "utf8")) as { role: string; pane: string });

test("a demoted main's record does not win its tab back: the main that took the tab does, whichever pi starts first", async () => {
	for (const order of [["main", "member"], ["member", "main"]] as const) {
		const { main, member } = await net();
		const stale = readdirSync(roles()).map((name) => [name, readFileSync(join(roles(), name), "utf8")] as const).find(([, text]) => text.includes('"pane":"wA:p1"'))!;
		await member.command(""); // /boss: forces the promotion, so the first main is demoted
		await until(() => member.tokens.sb_role === "main" && main.tokens.sb_role === "member", "the member took the tab");
		assert.deepEqual(records().map((r) => `${r.role} ${r.pane}`).sort(), ["main wA:p2", "tower wA:p7"], "one main record for the tab");
		writeFileSync(join(roles(), stale[0]), stale[1]); // and a demoted main's record from before a tab had only one, back beside it
		// Without the guard, which crowns whoever joins a tab first once the tower is back: only the records decide here.
		const deps = { couple: false };
		const files = { main: { id: "main-2", pane: "wA:p1", file: FILES.main, deps }, member: { id: "member-2", pane: "wA:p2", file: FILES.member, deps } };
		const back = await restore([{ id: "tower-2", pane: "wA:p7", file: FILES.tower }, ...order.map((who) => files[who])]);
		const [first, second] = back.slice(1) as [Agent, Agent], [then, now] = order[0] === "main" ? [first, second] : [second, first];
		await until(() => now.tokens.sb_role === "main", `the member is main again (${order.join(", ")} first)`);
		assert.equal(then.tokens.sb_role, "member", "the demoted main stays a member");
		await world.stopAll();
		world = new World();
	}
});

test("a tower comes back only in the pane, tab, and workspace it recorded", async () => {
	await net();
	world.herdr.pane("wA:p7").tab_id = "wA:t2"; // the pane moved to another tab of its workspace
	const [moved] = await restore([{ id: "tower-2", pane: "wA:p7", file: FILES.tower }]) as [Agent];
	assert.equal(moved.tokens.sb_role, "member", "same pane id, other tab");
	assert.equal(world.herdr.workspace("wA").tokens.tower, undefined);
	await world.stopAll();

	world = new World();
	await net();
	world.herdr.pane("wA:p7").tab_id = "wB:t1"; // and to another workspace
	world.herdr.pane("wA:p7").workspace_id = "wB";
	const [other] = await restore([{ id: "tower-3", pane: "wA:p7", file: FILES.tower }]) as [Agent];
	assert.equal(other.tokens.sb_role, "member", "same pane id, other workspace");
	assert.equal(world.herdr.workspace("wB").tokens.tower, undefined);
});

test("a main that quit and is resumed in the same shell takes no role from its record, which a later restore does not honor either", async () => {
	world.herdr.addTab("wA:t7", TOWER_LABEL, "wA:p7");
	await pi({ id: "tower-1", pane: "wA:p7", tab: "wA:t7", env: { STRAW_BOSS_ROLE: "tower" } }, FILES.tower);
	const deps = { couple: false }; // the guard would crown the one member of a tab anyway
	const main = await pi({ id: "main-1", pane: "wA:p1", tab: "wA:t1", deps }, FILES.main);
	await main.promote();
	assert.ok(records().some((r) => r.pane === "wA:p1"), "the main left a record");
	await main.stop("quit"); // /quit: the pane and its shell stay
	const again = await pi({ id: "main-2", pane: "wA:p1", deps }, FILES.main); // `pi --session` (or /resume) in that shell
	assert.equal(again.tokens.sb_role, "member", "no restore brought it, so no claim was made");
	assert.ok(!records().some((r) => r.pane === "wA:p1"), "the record is gone");
	const [back] = await restore([{ id: "tower-2", pane: "wA:p7", file: FILES.tower }, { id: "main-3", pane: "wA:p1", file: FILES.main, deps }]).then((all) => all.slice(1)) as [Agent];
	assert.equal(back.tokens.sb_role, "member", "and the next Herdr restore finds nothing to give back");
});

test("T4 review F001: a standing main a Herdr restore resumes is told to re-arm its watches, monitors, and loops, subagents or none; a coordinator is not", async () => {
	const { main } = await net();
	await main.tool("boss_duty", { duty: "standing", reason: "it minds box 2" });
	const [, back] = await restore([{ id: "tower-2", pane: "wA:p7", file: FILES.tower }, { id: "main-2", pane: "wA:p1", file: FILES.main }]) as [Agent, Agent];
	await until(() => back.sent.some((m) => m.customType === ARM_MESSAGE), "the re-arm text");
	const arms = back.sent.filter((m) => m.customType === ARM_MESSAGE);
	assert.deepEqual(arms.map((m) => [m.content, m.triggerTurn]), [[`Straw Boss: a Herdr restart resumed this standing main. ${REARM_TEXT}`, true]], "the revive's and the successor's text, once");
});
test("a releaser a Herdr restore resumes is told to re-arm too (docs/specs/2026-12-23-lead.md)", async () => {
	const cwd = join(world.stateDir, "acme"), deps = { cwd: () => cwd };
	mkdirSync(join(cwd, ".straw-boss"), { recursive: true });
	writeFileSync(join(cwd, ".straw-boss", "apps.json"), "{}");
	world.herdr.addTab("wA:t7", TOWER_LABEL, "wA:p7");
	await pi({ id: "tower-1", pane: "wA:p7", tab: "wA:t7", env: { STRAW_BOSS_ROLE: "tower" } }, FILES.tower);
	const main = await pi({ id: "main-1", pane: "wA:p1", tab: "wA:t1", deps }, FILES.main);
	await main.promote();
	await main.tool("boss_duty", { duty: "releaser", reason: "it ships" });
	const [, back] = await restore([{ id: "tower-2", pane: "wA:p7", file: FILES.tower }, { id: "main-2", pane: "wA:p1", file: FILES.main, deps }]) as [Agent, Agent];
	await until(() => back.sent.some((m) => m.customType === ARM_MESSAGE), "the re-arm text");
	assert.deepEqual(back.sent.filter((m) => m.customType === ARM_MESSAGE).map((m) => m.content), [`Straw Boss: a Herdr restart resumed this release main. ${REARM_TEXT}`]);
});
test("a coordinator main a Herdr restore resumes gets no re-arm text", async () => {
	await net();
	const [, back] = await restore([{ id: "tower-2", pane: "wA:p7", file: FILES.tower }, { id: "main-2", pane: "wA:p1", file: FILES.main }]) as [Agent, Agent];
	await until(() => tokens("wA:p1").sb_role === "main", "the main is main again");
	await world.quiet();
	assert.equal(back.sent.filter((m) => m.customType === ARM_MESSAGE).length, 0);
});

test("a restored main opens no tower, and opens one the next time it becomes the main", async () => {
	world.herdr.addTab("wA:t1", "work", "wA:p1");
	const main = world.agent({ id: "main-1", pane: "wA:p1", deps: { autoTower: true } });
	main.file = FILES.main;
	await main.start();
	await main.promote();
	await world.quiet();
	assert.equal(world.herdr.commands("tab", "create").length, 1, "the first main of a workspace opens the tower");
	// Herdr stops and a new server resumes the main alone, and the broker still knows its session id.
	const [panes, tabs] = [[...world.herdr.panes], [...world.herdr.tabs]];
	await main.stop("quit");
	[world.herdr.panes, world.herdr.tabs] = [panes.filter((p) => p.pane_id === "wA:p1"), tabs];
	world.herdr.restart();
	const back = world.agent({ id: "main-1", pane: "wA:p1", deps: { autoTower: true } });
	back.file = FILES.main;
	await back.start();
	await world.quiet();
	assert.equal(back.tokens.sb_role, "main", "it is the main again");
	assert.equal(world.herdr.commands("tab", "create").length, 0, "its tower is coming back, so it opens none");
	world.herdr.addPane("wA:p2", "wA:t1");
	const rival = world.agent({ id: "rival-1", pane: "wA:p2" });
	rival.file = FILES.member;
	await rival.start();
	await rival.command(""); // takes the tab
	await until(() => back.tokens.sb_role === "member", "the main was demoted");
	await back.command("");
	await until(() => back.tokens.sb_role === "main", "and took the tab back");
	await world.quiet();
	assert.equal(world.herdr.commands("tab", "create").length, 1, "this time it opens the tower");
});

test("a record directory entry that vanishes during the sweep does not make the write look failed", async () => {
	mkdirSync(roles(), { recursive: true });
	symlinkSync(join(world.stateDir, "nowhere"), join(roles(), "dangling.json")); // statSync of it fails with ENOENT, as a file removed between readdir and stat does
	world.herdr.addTab("wA:t7", TOWER_LABEL, "wA:p7");
	const main = await pi({ id: "main-1", pane: "wA:p1", tab: "wA:t1" }, FILES.main);
	await main.promote();
	assert.ok(records().some((r) => r.pane === "wA:p1"), "the record was written");
	assert.deepEqual(main.notices.filter((n) => /could not record/.test(n.text)), [], "and nothing said it was not");
});

test("the guard leaves a restored tab to the main the restore is bringing back, and crowns the member that is there once it has waited long enough", async () => {
	await net();
	let clock = Date.now();
	const deps = { now: () => clock };
	// The member's pi comes back first, with its tower: the guard would crown it as the tab's only member, but the main's pane is back in a new terminal and its pi is on the way.
	const [, member] = await restore([{ id: "tower-2", pane: "wA:p7", file: FILES.tower, deps }, { id: "member-2", pane: "wA:p2", file: FILES.member, deps }]) as [Agent, Agent];
	await until(() => world.herdr.workspace("wA").tokens.tower === "tower-2", "the tower is back");
	await world.quiet();
	assert.equal(member.tokens.sb_role, "member", "nobody is crowned while the main is expected");
	const main = await pi({ id: "main-2", pane: "wA:p1", deps }, FILES.main);
	await until(() => main.tokens.sb_role === "main", "the main is main again");
	assert.equal(member.tokens.sb_role, "member");

	// A main whose pi never comes back (it was not running when Herdr stopped) holds the tab only for the wait.
	await world.stopAll();
	world = new World();
	await net();
	clock = Date.now();
	const [, other] = await restore([{ id: "tower-3", pane: "wA:p7", file: FILES.tower, deps }, { id: "member-3", pane: "wA:p2", file: FILES.member, deps }]) as [Agent, Agent];
	await until(() => world.herdr.workspace("wA").tokens.tower === "tower-3", "the tower is back");
	await world.quiet();
	assert.equal(other.tokens.sb_role, "member", "waiting");
	clock += 31_000;
	world.herdr.emit("pane.agent_detected", "pane_agent_detected", { pane_id: "wA:p9", workspace_id: "wA" }); // any event of the workspace makes the guard look again
	await until(() => other.tokens.sb_role === "main", "crowned after the wait");
});

test("the wait for a restored main ends by its own timer, with no event to make the guard look again", async () => {
	await net();
	const deps = { restoreMs: 300 };
	const [, member] = await restore([{ id: "tower-2", pane: "wA:p7", file: FILES.tower, deps }, { id: "member-2", pane: "wA:p2", file: FILES.member, deps }]) as [Agent, Agent];
	await until(() => world.herdr.workspace("wA").tokens.tower === "tower-2", "the tower is back");
	assert.equal(member.tokens.sb_role, "member", "waiting for the main");
	await until(() => member.tokens.sb_role === "main", "crowned by the guard's own timer", 5000);
});

test("a pane Herdr reports without a terminal_id restores no main, waits for none, and says so once", async () => {
	await net();
	const [, member, main] = await restore(
		[{ id: "tower-2", pane: "wA:p7", file: FILES.tower }, { id: "member-2", pane: "wA:p2", file: FILES.member }, { id: "main-2", pane: "wA:p1", file: FILES.main }],
		() => world.herdr.panes.forEach((p) => delete (p as { terminal_id?: string }).terminal_id),
	) as [Agent, Agent, Agent];
	await world.quiet();
	assert.equal(main.notices.filter((n) => /no terminal_id/.test(n.text)).length, 1, "the main's session warns once");
	assert.equal(main.tokens.sb_role === "main" && member.tokens.sb_role === "main", false, "no second main");
	assert.equal([main, member].filter((a) => a.tokens.sb_role === "main").length, 1, "the guard crowned one session without waiting");
});

test("a pane list that fails does not stop the guard from crowning", async () => {
	await net();
	const [, member] = await restore([{ id: "tower-2", pane: "wA:p7", file: FILES.tower }, { id: "member-2", pane: "wA:p2", file: FILES.member }]) as [Agent, Agent];
	await until(() => world.herdr.workspace("wA").tokens.tower === "tower-2", "the tower is back");
	await world.quiet();
	assert.equal(member.tokens.sb_role, "member", "waiting for the main");
	world.herdr.failPanes = true;
	world.herdr.emit("pane.agent_detected", "pane_agent_detected", { pane_id: "wA:p9", workspace_id: "wA" });
	await until(() => member.tokens.sb_role === "main", "crowned although the pane list failed");
});

test("the guard does not wait for a pane whose session is another than the recorded main's", async () => {
	await net();
	const [, member] = await restore([{ id: "tower-2", pane: "wA:p7", file: FILES.tower }, { id: "member-2", pane: "wA:p2", file: FILES.member }], () => {
		world.herdr.pane("wA:p1").agent_session = { value: "/s/someone-else.jsonl" }; // the pane id was reused by another session
	}) as [Agent, Agent];
	await until(() => member.tokens.sb_role === "main", "crowned at once");
});

/** `tabMs`: how long Herdr takes to answer `tab create`, as on a loaded machine. */
async function claimTimesOutOpensNoTower(tabMs = 0) {
	if (tabMs) {
		const answer = world.herdr.runFor.bind(world.herdr);
		world.herdr.runFor = (self: string) => {
			const run = answer(self);
			return async (args: string[]) => (args[0] === "tab" && args[1] === "create" && (await new Promise<void>((resolve) => setTimeout(resolve, tabMs))), run(args));
		};
	}
	world.herdr.addTab("wA:t1", "work", "wA:p1");
	world.herdr.addPane("wA:p2", "wA:t1");
	const fast = { autoTower: true, couple: false, sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, Math.min(ms, 2))) };
	const first = world.agent({ id: "main-1", pane: "wA:p1", deps: fast });
	first.file = FILES.main;
	await first.start();
	await first.promote();
	// The first main opens its own tower in the background, after a settings check that reads files: its tab lands when Herdr answers, not when `promote` returns. Wait for it, so that the restart clears it from
	// Herdr's call log; a tab that landed after the restart would be counted below as the restored main's tower.
	await until(() => world.herdr.commands("tab", "create").length === 1, "the first main's own tower tab", 15_000);
	await first.stop("quit");
	world.herdr.restart(); // clears the call log
	world.broker.dropClaims = true;
	const member = await pi({ id: "member-2", pane: "wA:p2", deps: fast }, FILES.member); // the owner of the tab channel
	const back = await pi({ id: "main-2", pane: "wA:p1", deps: fast }, FILES.main);
	await until(() => back.notices.some((n) => /did not confirm/.test(n.text)), "the claim timed out");
	assert.equal(member.tokens.sb_role, "member");
	world.broker.dropClaims = false;
	assert.match(await back.promote(), /the main agent of tab/);
	await world.quiet();
	assert.equal(back.tokens.sb_role, "main");
	assert.equal(world.herdr.commands("tab", "create").length, 0, "the restored main opens no tower, though its claim timed out first");
}

test("a restored main whose claim times out still opens no tower once the owner confirms it later", () => claimTimesOutOpensNoTower());
test("a restored main whose claim times out still opens no tower when Herdr was slow to open the first main's own tower tab", () => claimTimesOutOpensNoTower(100));

// A main the tower opened for a request is closable by that tower (closemain.ts) only while its pane carries `sb_opened_by`, which the main writes from the opener it
// saved in the session, and only for the same pi in the same pane after a /reload. A Herdr restore is a plain startup, so the record has to carry the opener too.
const OPENED = { file: "/s/opened.jsonl", pane: "wA:p101" };
const asOpened = () => {
	world.herdr.onAgentStart = (pane) => {
		const agent = world.agent({ id: "opened-1", name: "main · opened", pane: pane.pane_id, env: { STRAW_BOSS_ROLE: "main" } });
		agent.file = OPENED.file;
		void agent.start();
	};
};
const closeable = (tower: Agent, id: string) => {
	world.herdr.pane(OPENED.pane).agent_status = "idle";
	return tower.tool("boss_close_main", { main: id }).then(() => "closed", (error: Error) => error.message);
};

test("a main the tower opened is closable by the restored tower after a Herdr restore", async () => {
	const { tower } = await net();
	asOpened();
	await tower.tool("boss_open_main", { request: "Fix the export button.", sender: "member-1" });
	await until(() => world.herdr.pane(OPENED.pane).tokens.sb_role === "main", "the opened main is main");
	assert.ok(tokens(OPENED.pane).sb_opened_by, "it is marked as opened");
	assert.ok(records().some((r) => r.pane === OPENED.pane), "and left its record");
	world.herdr.onAgentStart = undefined;
	const [tower2, , back] = await restore([
		{ id: "tower-2", pane: "wA:p7", file: FILES.tower },
		{ id: "main-2", pane: "wA:p1", file: FILES.main },
		{ id: "opened-2", pane: OPENED.pane, file: OPENED.file },
	]) as [Agent, Agent, Agent];
	await until(() => world.herdr.workspace("wA").tokens.tower === "tower-2", "the tower is back");
	await until(() => tokens(OPENED.pane).sb_role === "main", "the opened main is main again");
	await until(() => Boolean(tokens(OPENED.pane).sb_opened_by), "and marked as opened again");
	assert.equal(back.regs.has("straw-boss/control"), true, "it listens for close asks");
	assert.equal(await closeable(tower2, "opened-2"), "closed");
	await until(() => back.stopped, "the restored main quit");
});

test("a restored opened main whose claim times out is closable by the restored tower once the owner confirms late", async () => {
	const fast = { autoTower: true, couple: false, sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, Math.min(ms, 2))) };
	const { tower } = await net();
	asOpened();
	await tower.tool("boss_open_main", { request: "Fix the export button.", sender: "member-1" });
	await until(() => world.herdr.pane(OPENED.pane).tokens.sb_role === "main", "the opened main is main");
	world.herdr.onAgentStart = undefined;
	const tab = world.herdr.pane(OPENED.pane).tab_id as string;
	world.herdr.addPane("wA:p102", tab);
	world.broker.dropClaims = true;
	const [tower2, , owner, back] = await restore([
		{ id: "tower-2", pane: "wA:p7", file: FILES.tower },
		{ id: "main-2", pane: "wA:p1", file: FILES.main, deps: fast },
		{ id: "member-3", pane: "wA:p102", file: "/s/member3.jsonl", deps: fast }, // the owner of the opened main's tab channel
		{ id: "opened-2", pane: OPENED.pane, file: OPENED.file, deps: fast },
	]) as [Agent, Agent, Agent, Agent];
	await until(() => back.notices.some((n) => /did not confirm/.test(n.text)), "the claim timed out");
	assert.equal(tokens(OPENED.pane).sb_opened_by, undefined, "not marked while it is no main");
	world.broker.dropClaims = false;
	assert.match(await back.promote(), /the main agent of tab/);
	await until(() => Boolean(tokens(OPENED.pane).sb_opened_by), "marked as opened once the owner confirms");
	assert.ok((records() as { pane: string; openedBy?: string }[]).some((r) => r.pane === OPENED.pane && r.openedBy), "and the record keeps the opener");
	assert.equal(owner.tokens.sb_role, "member");
	assert.equal(await closeable(tower2, "opened-2"), "closed");
});

test("a restored main restored in another workspace than the one that opened it has no opener", async () => {
	const { tower } = await net();
	asOpened();
	await tower.tool("boss_open_main", { request: "Fix the export button.", sender: "member-1" });
	await until(() => world.herdr.pane(OPENED.pane).tokens.sb_role === "main", "the opened main is main");
	world.herdr.onAgentStart = undefined;
	// The main's pane moved to another workspace: its record means nothing there, and the tower of wA is not that workspace's.
	world.herdr.workspaces.push({ workspace_id: "wB", label: "Beta", tokens: {} });
	const [, , moved] = await restore([
		{ id: "tower-2", pane: "wA:p7", file: FILES.tower },
		{ id: "main-2", pane: "wA:p1", file: FILES.main },
		{ id: "opened-2", pane: OPENED.pane, file: OPENED.file },
	], () => Object.assign(world.herdr.pane(OPENED.pane), { workspace_id: "wB" })) as [Agent, Agent, Agent];
	await world.quiet();
	assert.equal(tokens(OPENED.pane).sb_role, "member");
	assert.equal(tokens(OPENED.pane).sb_opened_by, undefined, "no opener in another workspace");
	assert.equal(moved.regs.has("straw-boss/control"), false);
});

test("a main the boss opened stays the boss's after a Herdr restore", async () => {
	await net();
	assert.equal(tokens("wA:p1").sb_opened_by, undefined);
	const [tower2, , back] = await restore([
		{ id: "tower-2", pane: "wA:p7", file: FILES.tower },
		{ id: "member-2", pane: "wA:p2", file: FILES.member },
		{ id: "main-2", pane: "wA:p1", file: FILES.main },
	]) as [Agent, Agent, Agent];
	await until(() => tokens("wA:p1").sb_role === "main", "the main is main again");
	assert.equal(tokens("wA:p1").sb_opened_by, undefined);
	assert.equal(back.regs.has("straw-boss/control"), false);
	world.herdr.pane("wA:p1").agent_status = "idle";
	await assert.rejects(tower2.tool("boss_close_main", { main: "main-2" }), /was not opened by a tower/);
});

// A train the tower opened (docs/specs/2026-11-07-train-workers.md §3.3, task 3) leaves a role record of its own: after a Herdr restore it comes back as a train, with its project and code and the tower
// that opened it, and with the terminal proof a main needs; it is never crowned, and anywhere else, or after a close on purpose, it stays a member.
const TRAIN = { file: "/s/train.jsonl", pane: "wA:p101" };
const MANIFEST = "train:\n  project: acme\n  app: web\n  code: 2026-11-06-m\n";
const asTrain = () => {
	world.herdr.onAgentStart = (pane) => {
		const agent = world.agent({ id: "train-1", name: "train 1106m", pane: pane.pane_id, env: { STRAW_BOSS_ROLE: "train" } });
		agent.file = TRAIN.file;
		void agent.start();
	};
};
const openTrain = async (tower: Agent) => {
	asTrain();
	await tower.tool("boss_open_main", { role: "train", request: MANIFEST, sender: "member-1" });
	await until(() => world.herdr.pane(TRAIN.pane).tokens.sb_role === "train", "the opened train is a train");
	world.herdr.onAgentStart = undefined;
};
const stateMain = (tab: string) => (world.broker.states.get(`straw-boss/tab/${Buffer.from(tab).toString("hex")}`)?.payload as { main?: string } | undefined)?.main;

test("a train the tower opened leaves a record with its project, code and opener, and a Herdr restore brings it back as a train, never as the tab's main, closable by the restored tower", async () => {
	const { tower } = await net();
	await openTrain(tower);
	const mine = records().find((r) => r.pane === TRAIN.pane) as { role: string; train?: unknown; openedBy?: string } | undefined;
	assert.deepEqual([mine?.role, mine?.train, mine?.openedBy], ["train", { project: "acme", code: "2026-11-06-m" }, "member-1"]);
	const [tower2, , back] = await restore([
		{ id: "tower-2", pane: "wA:p7", file: FILES.tower },
		{ id: "main-2", pane: "wA:p1", file: FILES.main },
		{ id: "train-2", pane: TRAIN.pane, file: TRAIN.file },
	]) as [Agent, Agent, Agent];
	await until(() => world.herdr.workspace("wA").tokens.tower === "tower-2", "the tower is back");
	await until(() => tokens(TRAIN.pane).sb_role === "train", "the train is a train again");
	await until(() => Boolean(tokens(TRAIN.pane).sb_opened_by), "and marked as opened again");
	assert.equal(tokens(TRAIN.pane).sb_train, "acme/2026-11-06-m");
	assert.equal(back.regs.has("straw-boss/control"), true, "it listens for close asks");
	assert.equal(stateMain(world.herdr.pane(TRAIN.pane).tab_id), undefined, "nobody is its tab's main");
	world.herdr.pane(TRAIN.pane).agent_status = "idle";
	await tower2.tool("boss_close_main", { main: "train-2" });
	await until(() => back.stopped, "the restored train quit");
});

test("a train resumed in another pane than it held stays a member and carries no train token", async () => {
	const { tower } = await net();
	await openTrain(tower);
	world.herdr.addPane("wA:p120", "wA:t1");
	const [, , , moved] = await restore([
		{ id: "tower-2", pane: "wA:p7", file: FILES.tower },
		{ id: "main-2", pane: "wA:p1", file: FILES.main },
		{ id: "member-2", pane: "wA:p2", file: FILES.member },
		{ id: "train-2", pane: "wA:p120", file: TRAIN.file },
	]) as [Agent, Agent, Agent, Agent];
	await world.quiet();
	assert.equal(tokens("wA:p120").sb_role, "member");
	assert.equal(tokens("wA:p120").sb_train, undefined);
	assert.equal(moved.regs.has("straw-boss/control"), false);
});

test("a train closed on purpose leaves no record, so a later restore does not bring it back", async () => {
	const { tower } = await net();
	await openTrain(tower);
	world.herdr.pane(TRAIN.pane).agent_status = "idle";
	await tower.tool("boss_close_main", { main: "train-1" });
	await until(() => !records().some((r) => r.pane === TRAIN.pane), "the record is gone");
});

test("a train's pi started again in the same shell after it quit takes no role from the record, which a restore does not honor either", async () => {
	const { tower } = await net();
	await openTrain(tower);
	const first = world.agents.find((a) => a.id === "train-1")!;
	await first.stop("quit");
	// Another pi holds the tab now, so the pi started again stays a member and writes no record of its own over the train's.
	const holder = world.agent({ id: "holder", pane: "wA:p130", tab: world.herdr.pane(TRAIN.pane).tab_id });
	await holder.start();
	await holder.promote();
	assert.equal(holder.tokens.sb_role, "main");
	const again = world.agent({ id: "train-again", pane: TRAIN.pane });
	again.file = TRAIN.file;
	await again.start();
	assert.equal(again.tokens.sb_role, "member");
	assert.equal(records().some((r) => r.role === "train"), false, "the record of the train that quit does not claim the next restore");
});

test("a /reload of the train in its own pane finds it again from its saved entry, with its opener; a /new in that process does not", async () => {
	const { tower } = await net();
	await openTrain(tower);
	const first = world.agents.find((a) => a.id === "train-1")!;
	await first.stop("reload");
	for (const [reason, role] of [["reload", "train"], ["new", "member"]] as const) {
		const again = world.agent({ id: `train-${reason}`, pane: TRAIN.pane, env: { STRAW_BOSS_ROLE: "train" }, entries: reason === "reload" ? first.entries : [], deps: { couple: false } });
		again.file = TRAIN.file;
		await again.fire("session_start", { reason });
		await world.quiet();
		assert.equal(tokens(TRAIN.pane).sb_role, role, reason);
		if (reason === "reload") {
			assert.equal(tokens(TRAIN.pane).sb_train, "acme/2026-11-06-m");
			assert.equal(tokens(TRAIN.pane).sb_opened_by, "member-1");
		}
		await again.stop("reload");
	}
});

// A subagent's pane comes back the same way, and its pi loads all of a main's code (docs/specs/2026-12-01-straggler-rescue.md §4a).
const POLICY = { version: 2, owner: "public", persistent: false, agent: "worker", deniedTools: ["subagent", "subagent_resume"] };
/** What a worker's activity file held after the reboot of 2026-12-29: pi's own shutdown writes `done`, and one that was killed at work stays `active`. */
const SHUTDOWN = { phase: "done", latestEvent: "session_shutdown" }, KILLED = { phase: "active", latestEvent: "turn_start", agentActive: true }, FINISHED = { phase: "done", latestEvent: "agent_end" };
/** A worker of `main-1` in its own pane wA:p5, noted in its terminal of before the restart; `o` spoils one part of the proof. */
function worker(o: { policy?: object | null; note?: boolean; surface?: string; state?: string; autoExit?: boolean; end?: object; activity?: object } = {}) {
	const agentDir = join(world.stateDir, "agent"), folder = join(agentDir, "sessions", "--p--"), art = join(folder, "artifacts", "main-1");
	for (const d of ["subagent-activity", "subagent-scripts"]) mkdirSync(join(art, d), { recursive: true });
	const pane = world.herdr.addPane("wA:p5", "wA:t2"), file = join(folder, "2026-12-29T04-54-12-894Z_r1-aaaaaaaa-bbbbbbbb-cccc.jsonl"), launcher = join(folder, "2026-12-29T00-00-00-000Z_main-1.jsonl");
	writeFileSync(launcher, [{ type: "session", id: "main-1" }, { type: "session_info", name: "billing" }, ...(o.end ? [{ type: "custom_message", customType: "subagent_result", details: { id: "r1", ...o.end } }] : [])].map((e) => `${JSON.stringify(e)}\n`).join(""));
	const says = (stopReason: string) => writeFileSync(file, `${JSON.stringify({ type: "message", timestamp: new Date().toISOString(), message: { role: "assistant", stopReason, content: stopReason === "stop" ? [{ type: "text", text: "done" }] : [{ type: "toolCall", id: "c", name: "bash", arguments: {} }] } })}\n`, { flag: "a" });
	writeFileSync(file, `${JSON.stringify({ type: "session", id: "kid-1" })}\n`);
	says("toolUse");
	if (o.policy !== null) writeFileSync(`${file}.pi-herdr-subagent-policy.json`, JSON.stringify({ ...POLICY, ...o.policy }));
	writeFileSync(join(art, "subagent-scripts", "builder-r1.sh"), `# Session: ${file}\n# Surface: ${o.surface ?? "wA:p5"}\nPI_SUBAGENT_NAME='builder' PI_SUBAGENT_SESSION='${file}' PI_SUBAGENT_ID='r1' PI_SUBAGENT_AUTO_EXIT=${o.autoExit === false ? 0 : 1} pi\n`);
	writeFileSync(join(art, "subagent-activity", "r1.json"), JSON.stringify({ updatedAt: Date.now(), ...(o.activity ?? SHUTDOWN) }));
	writeFileSync(join(art, "straw-boss-stragglers.json"), JSON.stringify({ v: 1, runs: o.state ? { r1: { file, name: "builder", state: o.state, at: "t" } } : {}, notes: o.note === false ? {} : { r1: { pane: "wA:p5", terminal: pane.terminal_id } }, rescues: {} }));
	let skew = 0;
	const open = async (id = "kid-1", reason = "startup") => {
		const agent = world.agent({ id, pane: "wA:p5", env: { PI_CODING_AGENT_DIR: agentDir }, deps: { nudgeMs: 20, now: () => Date.now() + skew } });
		agent.file = file;
		await agent.fire("session_start", { reason });
		await (hostState()?.state === "active" ? until(() => told(agent).length, "it is told that it is a worker") : world.quiet()); // a look at a subagent that still works asks Herdr again and again: never quiet
		return agent;
	};
	return { file, folder, launcher, open, says, later: (ms: number) => void (skew += ms), exit: () => existsSync(`${file}.exit`) };
}
const looks = () => new Promise((done) => setTimeout(done, 120)); // several of the worker's own looks
/** sb's subagent host runs in this process, with `runs` in Maestro's registry. */
function host(t: TestContext, runs: { id: string; name: string; sessionFile: string }[] = []) {
	const slots = globalThis as unknown as Record<symbol, unknown>, keys = [HOST_STATE_KEY, Symbol.for("pi-subagents/runtime")], old = keys.map((k) => slots[k]);
	t.after(() => keys.forEach((k, i) => (slots[k] = old[i])));
	setHostState({ state: "active", from: "test" });
	slots[keys[1]!] = { runningSubagents: new Map(runs.map((r) => [r.id, r])) };
}
/** A subagent of the worker `w` in its own pane wA:p6: its launch files in the worker's folder, its terminal noted, and a call left open. */
function scout(w: ReturnType<typeof worker>, note = true) {
	const art = join(w.folder, "artifacts", w.file.split("_").pop()!.replace(".jsonl", "")), file = join(w.folder, "2026-12-29T05-00-00-000Z_s1-dddddddd-eeeeeeee-ffff.jsonl");
	for (const d of ["subagent-activity", "subagent-scripts"]) mkdirSync(join(art, d), { recursive: true });
	const pane = Object.assign(world.herdr.addPane("wA:p6", "wA:t2"), { agent_status: "working", agent_session: { value: file }, processes: [{ pid: 6, name: "pi", argv0: "pi", argv: ["pi"] }] });
	const says = (stopReason: string, content: object, ago = 0) => writeFileSync(file, `${JSON.stringify({ type: "message", timestamp: new Date(Date.now() - ago).toISOString(), message: { role: "assistant", stopReason, content: [content] } })}\n`, { flag: "a" });
	says("toolUse", { type: "toolCall", id: "c", name: "bash", arguments: {} }, 121_000);
	writeFileSync(join(art, "subagent-scripts", "scout-s1.sh"), `# Session: ${file}\n# Surface: wA:p6\nPI_SUBAGENT_NAME='scout' PI_SUBAGENT_SESSION='${file}' PI_SUBAGENT_ID='s1' PI_SUBAGENT_AUTO_EXIT=1 pi\n`);
	writeFileSync(join(art, "subagent-activity", "s1.json"), JSON.stringify({ updatedAt: Date.now() - 120_000, ...SHUTDOWN }));
	if (note) writeFileSync(join(art, "straw-boss-stragglers.json"), JSON.stringify({ v: 1, runs: {}, notes: { s1: { pane: "wA:p6", terminal: pane.terminal_id } }, rescues: {} }));
	/** What its own sb leaves as it ends itself: its mark, its `.exit`, a closed pane. */
	const ends = (text: string) => {
		says("stop", { type: "text", text });
		writeMark(file, { run: "s1", launcher: "r1", pane: "wA:p6", terminal: pane.terminal_id, at: "t" });
		writeFileSync(`${file}.exit`, JSON.stringify({ type: "done" }));
		world.herdr.panes = world.herdr.panes.filter((p) => p !== pane);
	};
	return { file, pane, ends };
}
const notices = (agent: Agent) => agent.sent.filter((m) => m.customType === "straw-boss-straggler").map((m) => m.content);
const told = (agent: Agent) => agent.sent.filter((m) => m.customType === "straw-boss-worker");

test("a subagent Herdr reopens is its main's worker: no role, no main's tools or text, and told so once", async () => {
	const w = worker();
	world.herdr.restart();
	const kid = await w.open();
	assert.equal(kid.tokens.sb_role, undefined);
	for (const name of ["boss_wrap", "boss_topic", "boss_promote", "call_peer"]) assert.equal(kid.tools.has(name), false, name);
	assert.equal((await kid.run())["straw-boss"], undefined, "no coordinator text");
	assert.equal(told(kid).length, 1);
	assert.match(told(kid)[0]!.content, /still the worker «builder» of main «billing» \(session main-1\)[\s\S]*Do not ask the boss about ticket tracking/);
	assert.match(String(((await kid.fireResult("tool_call", { toolName: "subagent", toolCallId: "c", input: {} })) as { reason?: string }).reason), /your launch gave you no subagents/);
	await kid.stop("reload");
	const again = await w.open("kid-1", "reload");
	assert.equal(again.tokens.sb_role, undefined);
	assert.equal(told(again).length, 0, "a /reload says it no second time");
	await again.stop("quit");
	world.herdr.restart();
	assert.equal(told(await w.open("kid-2")).length, 1, "the next restart does");
	assert.equal(w.exit(), false, "a cut turn ends nothing");
});

test("a reopened worker ends with its report and its pane, not while it works, holds a draft or is interactive", async () => {
	const w = worker();
	world.herdr.restart();
	const kid = await w.open();
	kid.idle = false;
	w.says("stop");
	await new Promise((done) => setTimeout(done, 100));
	assert.equal(w.exit(), false);
	const editor = kid.terminalEditor();
	editor.key("w", "wait");
	kid.idle = true;
	await new Promise((done) => setTimeout(done, 100));
	assert.equal(w.exit(), false, "the boss is typing to it");
	editor.key("\x15", "");
	await until(() => w.exit() && world.herdr.closed.includes("wA:p5"), "it left its .exit and closed its pane");
});

test("an interactive worker reopened stays until its main takes it", async () => {
	const w = worker({ autoExit: false });
	world.herdr.restart();
	const kid = await w.open();
	w.says("stop");
	await new Promise((done) => setTimeout(done, 100));
	assert.equal(w.exit(), false);
	assert.match(told(kid)[0]!.content, /shows it to your main, which takes you back/);
});

test("/boss makes a reopened worker a main for good", async () => {
	const w = worker();
	world.herdr.restart();
	const kid = await w.open();
	await kid.command("");
	await until(() => kid.tokens.sb_role === "main", "promoted");
	w.says("stop");
	await new Promise((done) => setTimeout(done, 100));
	assert.equal(w.exit(), false, "a main ends by nobody's turn");
	await kid.stop("quit");
	world.herdr.restart();
	const back = await w.open("kid-2");
	assert.equal(told(back).length, 0);
	assert.equal(back.tokens.sb_role, "main");
});

for (const [what, o] of [["no policy beside it", { policy: null }], ["a persistent specialist", { policy: { persistent: true } }], ["no terminal noted", { note: false }], ["another pane than its launch's", { surface: "wA:p6" }],
	["a run its launcher rescued", { state: "rescued" }], ["a run already delivered", { state: "delivered" }], ["a run that ended in its launcher's transcript", { end: {} }], ["a run its main cancelled", { end: { error: "cancelled" } }], ["a run that finished before the restart, its report not read yet", { activity: FINISHED }]] as const)
	test(`unknown makes no worker: ${what} joins as today`, async () => {
		const w = worker(o);
		world.herdr.restart();
		const kid = await w.open();
		assert.equal(told(kid).length, 0);
		assert.equal(kid.tokens.sb_role, "member");
	});

test("a pi typed into the worker's old shell, with no restart, joins as today", async () => {
	const kid = await worker().open();
	assert.equal(told(kid).length, 0);
	assert.equal(kid.tokens.sb_role, "member");
});

test("a session whose role record names a main keeps it, whatever run its file was", async () => {
	const w = worker({ policy: { owner: "nobody" } }), old = await w.open("kid-0");
	await old.promote();
	assert.equal(old.tokens.sb_role, "main");
	await old.stop("signal");
	writeFileSync(`${w.file}.pi-herdr-subagent-policy.json`, JSON.stringify(POLICY));
	world.herdr.restart();
	const back = await w.open("kid-1");
	assert.equal(told(back).length, 0);
	await until(() => back.tokens.sb_role === "main", "main again");
});

for (const [what, activity] of [["pi's own shutdown", SHUTDOWN], ["a kill at work", KILLED]] as const)
	test(`RC-F001: a worker that the restart ended by ${what} is still the worker`, async () => {
		const w = worker({ activity });
		world.herdr.restart();
		const kid = await w.open();
		assert.equal(told(kid).length, 1);
		assert.equal(kid.tokens.sb_role, undefined);
		assert.equal((await kid.run())["straw-boss"], undefined, "no coordinator text");
		w.says("stop");
		await until(w.exit, "it reports");
	});

test("RC-F003: a reopened worker waits for its own subagent that goes on, reads its report, and only then ends", async (t) => {
	host(t);
	const w = worker(), s = scout(w);
	world.herdr.restart();
	const kid = await w.open();
	w.says("stop");
	await until(() => notices(kid).length === 1, "it is told that its scout goes on");
	assert.match(notices(kid)[0]!, /^Still running in their panes/);
	await looks();
	assert.equal(w.exit(), false, "its scout still works");
	kid.idle = false;
	s.ends("found it");
	await until(() => notices(kid).length === 2, "the scout's report");
	assert.match(notices(kid)[1]!, /\| found it/);
	assert.equal(w.exit(), false);
	kid.idle = true;
	await until(w.exit, "it ends on its own answer");
});

test("RC-F003: a subagent that rests on a cut turn, or in a pane nobody can prove, holds its worker no longer than the notice", async (t) => {
	host(t);
	const w = worker(), s = scout(w);
	world.herdr.restart();
	s.pane.agent_status = "idle";
	const kid = await w.open();
	w.says("stop");
	await looks();
	assert.equal(w.exit(), false, "it may still go on by itself");
	w.later(61_000);
	await until(() => notices(kid).length === 1 && w.exit(), "offered, and the worker is free to end");
	assert.match(notices(kid)[0]!, /subagent_resume \{/);

	await world.stopAll();
	world = new World();
	const w2 = worker(), s2 = scout(w2, false);
	world.herdr.restart();
	const kid2 = await w2.open();
	w2.says("stop");
	await until(() => notices(kid2).length === 1, "listed as someone else's");
	await looks();
	assert.equal(w2.exit(), false, "that pi still works");
	s2.pane.agent_status = "idle";
	await until(w2.exit, "at rest it holds nobody");
});

test("RC-F003: a monitor whose end wakes the reopened worker holds it; one that wakes nobody does not", async (t) => {
	const w = worker(), loops = join(homedir(), ".pi", "loops"), file = join(loops, "loops-kid-1.json");
	mkdirSync(loops, { recursive: true });
	t.after(() => rmSync(file, { force: true }));
	const waits = (source: string, more = {}) => writeFileSync(file, JSON.stringify({ loops: [{ id: "1", monitorWaitId: "monitor:m1", status: "active", expiresAt: Date.now() + 3600_000, trigger: { type: "event", source, filter: "{}" }, ...more }] }));
	waits("monitor:done");
	world.herdr.restart();
	await w.open();
	w.says("stop");
	await looks();
	assert.equal(w.exit(), false);
	waits("monitor:signal");
	await until(w.exit, "only a done wake is sure to come");
});

test("RC-F003: a worker notes the terminals of its own subagents, so a restart proves them too", async (t) => {
	const w = worker(), s = scout(w, false);
	host(t, [{ id: "s1", name: "scout", sessionFile: s.file }]);
	const kid = world.agent({ id: "kid-1", pane: "wA:p5", env: { PI_SUBAGENT_ID: "r1", PI_SUBAGENT_SESSION: w.file }, deps: { nudgeMs: 20 } });
	kid.file = w.file;
	await kid.start();
	await until(() => readRecord(w.file).notes.s1?.terminal === s.pane.terminal_id, "noted");
	assert.deepEqual(readRecord(w.file).runs, {}, "and nothing else is recorded or told");
	assert.equal(notices(kid).length, 0);
});

for (const [what, set, why] of [
	["a sub workspace", () => Object.assign(world.herdr.workspace("wA"), { worktree: { is_linked_worktree: true } }), /is a sub workspace/],
	["a train's tab", () => (world.herdr.addPane("wA:p8", "wA:t2").tokens = { sb_role: "train", sb_train: "acme/2026-11-06-m" }), /A train .* runs in this tab/],
] as const) test(`RC-F004: /boss in ${what} leaves the worker a worker, which still ends with its report`, async () => {
	const w = worker();
	world.herdr.restart();
	set();
	const kid = await w.open();
	await kid.command("");
	assert.match(kid.notices.at(-1)!.text, why);
	assert.match(kid.notices.at(-1)!.text, /still the worker «builder»/);
	assert.equal(kid.tokens.sb_role, undefined);
	if (what === "a sub workspace") assert.ok(!kid.notices.some((n) => /\/boss makes it/.test(n.text)), "nothing promises what cannot be");
	w.says("stop");
	await until(() => w.exit() && world.herdr.closed.includes("wA:p5"), "it reports and closes");
});

test("RC-F006: a session the boss once made a main is a worker again in a later run of its main", async () => {
	const w = worker();
	writeFileSync(`${w.file}.sb-worker.json`, JSON.stringify({ run: "r0", launcher: "main-1", pane: "wA:p2", terminal: "t0", at: "t", main: true }));
	world.herdr.restart();
	assert.equal(told(await w.open()).length, 1);
});
