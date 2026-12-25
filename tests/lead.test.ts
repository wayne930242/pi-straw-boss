import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { AUTO_FILE, seal } from "../src/autostate.ts";
import { boardResult } from "../src/boardlevels.ts";
import { ARM_IDLE_MS, ARM_MESSAGE } from "../src/idlewake.ts";
import { KIND_MARK, LEAD_MARK } from "../src/herdr.ts";
import { leadOf, leadProject, leadSessions } from "../src/lead.ts";
import { ARM_TEXT, REARM_TEXT } from "../src/moments.ts";
import { buildNet } from "../src/net.ts";
import { instructions } from "../src/transfer/text.ts";
import { type Agent, settle, until, World } from "./fakes.ts";
import { bob, remoteMessage } from "./link/remote-world.ts";

// The project lead (docs/specs/2026-12-23-lead.md, slice 1): one standing main per project holds the lead seat, after one confirm of the boss.

let world: World;
beforeEach(() => { world = new World(); });
afterEach(() => world.stopAll());

interface TabOptions { project?: string; duty?: string; dir?: string; off?: boolean; apps?: boolean; deps?: Record<string, unknown>; entries?: { customType: string; data: unknown }[]; ui?: boolean; name?: string; /** Its first writes of a seat fail, until `failLead` is set false. */ failLead?: boolean }
/** A promoted main in tab `n` with a checkout of `project`; `apps: false` leaves the checkout without apps.json. */
async function tab(id: string, n: number, o: TabOptions = {}) {
	const cwd = o.dir ?? join(world.stateDir, id), pane = `wA:p${n}`;
	mkdirSync(join(cwd, ".straw-boss"), { recursive: true });
	if (!o.dir && o.apps !== false) writeFileSync(join(cwd, ".straw-boss", "apps.json"), JSON.stringify({ integration: { project: o.project ?? "acme" } }));
	if (n > 2 && !world.herdr.tabs.some((t) => t.tab_id === `wA:t${n}`)) world.herdr.addTab(`wA:t${n}`, id);
	const a = world.agent({ id, name: o.name ?? id, pane, tab: `wA:t${n}`, ui: o.ui !== false, deps: { cwd: () => cwd, ...o.deps }, env: o.off ? { STRAW_BOSS_INTEGRATION: "off" } : {}, entries: o.entries ?? (o.duty ? [{ customType: "straw-boss", data: { duty: o.duty } }] : []) });
	world.herdr.pane(pane).cwd = a.cwd = cwd;
	a.file = join(world.stateDir, `2026-12-23T00-00-00-000Z_${id}.jsonl`);
	const failing = Object.assign(a, { failLead: o.failLead === true });
	if (o.failLead) {
		const push = a.entries.push.bind(a.entries);
		a.entries.push = (...rows) => {
			if (failing.failLead && rows.some((r) => (r.data as { lead?: unknown } | undefined)?.lead)) throw new Error("disk full");
			return push(...rows);
		};
	}
	await a.start();
	await a.promote();
	return failing;
}
const textOf = (r: { content: { type: string; text?: string }[] }) => r.content.map((c) => c.text).join("");
const duty = (a: Agent, params: Record<string, unknown> = {}, call = {}) => a.tool("boss_duty", { duty: "standing", reason: "coordinate acme", ...params }, call);
const asked = (a: Agent) => a.dialogs.filter((d) => d.kind === "confirm");
const settled = <T>(p: Promise<T>) => p.then((value) => ({ value, error: undefined }), (error: Error) => ({ value: undefined, error: error.message }));
/** Takes the seat and answers the confirm. */
async function take(a: Agent, answer: unknown = true) {
	const n = asked(a).length, call = settled(duty(a, { lead: true }));
	await Promise.race([call.then((r) => assert.ok(asked(a).length > n, r.error ?? "no confirm")), until(() => asked(a).length > n, "the confirm")]);
	asked(a).at(-1)!.settle(answer);
	return call;
}
const sessions = () => [...world.broker.sessions.values()].map((x) => ({ id: x.id, name: x.name, status: "idle", herdrLocation: { status: "current" as const, paneId: x.pane, workspace: { id: "wA", label: "Alpha" }, tab: { id: "t", label: "t" } } }));
const lead = (project = "acme") => leadOf(world.stateDir, project, sessions() as never, world.herdr.panes as never)?.session.id;
const mark = (n: number) => world.herdr.pane(`wA:p${n}`).tokens;
const toLead = (a: Agent, message = "ready?") => a.tool("call_peer", { to: "lead", message });
const got = (id: string) => world.broker.delivered.filter((m) => m.to === id && m.message.includes("kind=call_peer")).map((m) => m.message.split("] ")[1]);

test("only a lead carries the coordinator opener to a turn; a stale call after leaving never reaches the server", async () => {
	const sent: Record<string, unknown>[] = [];
	let timeoutMs: number | undefined;
	const a = await tab("open-lead", 1, { deps: { ask: async (q: Record<string, unknown>, options: { timeoutMs?: number }) => {
		if (q.cmd === "cars-register") return { ok: true, secret: "registration" };
		if (q.cmd === "lead-open") { sent.push(q); timeoutMs = options.timeoutMs; }
		return { ok: true, text: "Opened coordinator", details: { main: "new" } };
	} } });
	await a.run(); assert.ok(!a.active?.includes("boss_open_main"));
	assert.ok((await take(a)).value); await a.run();
	assert.ok(a.active?.includes("boss_open_main"));
	assert.match(textOf(await a.tool("boss_open_main", { request: "parser" })), /Opened coordinator/);
	assert.deepEqual(sent, [{ cmd: "lead-open", args: { request: "parser" }, secret: "registration" }]);
	assert.ok(timeoutMs && timeoutMs > 11 * 60_000, "a full trust wait and join fit the control call");
	await duty(a, { lead: false });
	await assert.rejects(a.tool("boss_open_main", { request: "again" }), /lead seat/);
	await a.run(); assert.ok(!a.active?.includes("boss_open_main"));
	assert.equal(sent.length, 1);
});

test("a remote message steered into a lead's local turn blocks even an already active opener", async () => {
	const a = await tab("remote-lead", 1);
	assert.ok((await take(a)).value); await a.run();
	assert.ok(a.active?.includes("boss_open_main"));
	await a.fire("message_start", { message: remoteMessage(bob) });
	await assert.rejects(a.tool("boss_open_main", { request: "parser" }), /Only a local turn/);
	await a.run(); assert.ok(!a.active?.includes("boss_open_main"));
	await a.fire("agent_settled", { aborted: false });
	await a.run(); assert.ok(a.active?.includes("boss_open_main"));
});

test("two standing mains: neither leads until one takes the seat, and the second is refused by the holder's name without asking the boss", async () => {
	const a = await tab("a", 1), b = await tab("b", 2);
	await duty(a);
	await duty(b);
	assert.equal(lead(), undefined);
	assert.equal(asked(a).length + asked(b).length, 0, "a kind alone asks nothing");
	const taken = await take(a);
	assert.match(textOf(taken.value!), /You hold the lead seat of project acme/);
	assert.equal(asked(a).length, 1);
	assert.match(asked(a)[0]!.title, /lead.*acme/i);
	assert.equal(lead(), "a");
	await until(() => mark(1).sb_mark === LEAD_MARK, "the lead's star in the sidebar");
	assert.equal(mark(2).sb_mark, KIND_MARK.standing, "another standing main keeps the plain lighthouse");
	await assert.rejects(duty(b, { lead: true }), /acme already has a lead: a \(session a\)/);
	assert.equal(asked(b).length, 0);
	assert.equal(mark(2).sb_duty, "standing", "the refused one stays standing");
	assert.match(textOf(await duty(a)), /already standing.*lead seat of project acme/s, "declaring the kind again keeps the seat");
	assert.match(textOf(await duty(a, { lead: true })), /lead seat of project acme/);
	assert.equal(asked(a).length, 1, "the holder is not asked again");
	await duty(a, { lead: false });
	assert.equal(lead(), undefined);
	assert.equal(mark(1).sb_duty, "standing");
	await until(() => mark(1).sb_mark === KIND_MARK.standing, "the star goes with the seat");
	await take(b);
	assert.equal(lead(), "b");
});

test("the seat goes with standing only, and a call names a reason as before", async () => {
	const a = await tab("a", 1);
	await assert.rejects(duty(a, { duty: "coordinator", lead: true }), /lead.*standing/);
	await assert.rejects(duty(a, { lead: true, reason: " " }), /reason is required/);
	assert.equal(asked(a).length, 0);
});

test("the confirm: a no, no answer in time, and an interrupted turn leave the kind and the seat as they were", async () => {
	const a = await tab("a", 1, { deps: { leadAskMs: 40 } });
	const no = await take(a, false);
	assert.match(no.error!, /boss said no/);
	assert.equal(mark(1).sb_duty, "coordinator", "the kind did not change either");
	const late = await settled(duty(a, { lead: true }));
	assert.match(late.error!, /did not answer/);
	const stop = new AbortController(), cut = settled(duty(a, { lead: true }, { signal: stop.signal }));
	await until(() => asked(a).length === 3, "the third confirm");
	stop.abort();
	assert.match((await cut).error!, /did not answer/);
	assert.equal(lead(), undefined);
	assert.equal(mark(1).sb_duty, "coordinator");
	assert.ok(!a.entries.some((e) => (e.data as { lead?: unknown }).lead));
});

test("auto mode never answers the confirm: it waits for the boss, and his yes counts", async () => {
	const a = await tab("a", 1);
	writeFileSync(join(world.stateDir, AUTO_FILE), `${JSON.stringify(seal({ v: 1, rev: 1, on: true, since: "2026-12-23T00:00:00Z", by: { via: "pi", name: "test" } }))}\n`);
	void a.fire("tool_execution_start", { toolCallId: "lead-1", toolName: "boss_duty", args: {} }); // what puts a tool in flight (src/intercept.ts), the only time auto mode answers a dialog
	const call = a.call("boss_duty", { duty: "standing", lead: true, reason: "coordinate acme" });
	await until(() => asked(a).length === 1, "the confirm is drawn");
	await settle();
	assert.equal(asked(a)[0]!.settled, false);
	assert.equal(lead(), undefined);
	asked(a)[0]!.settle(true);
	assert.equal((await call).isError, false);
	assert.equal(lead(), "a");
});

test("two calls at once show one confirm, a session with no terminal takes no seat, and the seat taken meanwhile wins", async () => {
	const a = await tab("a", 1), b = await tab("b", 2), blind = await tab("c", 3, { ui: false });
	await assert.rejects(duty(blind, { lead: true }), /no terminal/);
	const first = settled(duty(a, { lead: true })), second = await settled(duty(a, { lead: true }));
	assert.match(second.error!, /already asked/);
	await take(b);
	asked(a)[0]!.settle(true);
	assert.match((await first).error!, /already has a lead: session b/);
	assert.equal(mark(1).sb_duty, "coordinator");
	assert.equal(lead(), "b");
});

test("a project with no integration has a lead too: the train off on this computer, and a checkout with no apps.json", async () => {
	const off = await tab("off", 1, { off: true }), bare = await tab("bare", 2, { apps: false });
	await take(off);
	assert.equal(lead(), "off");
	await take(bare);
	assert.equal(lead("bare"), "bare", "the project is the folder's name");
	assert.deepEqual([...leadSessions(world.stateDir)].sort(), ["bare", "off"]);
});

test("the seat frees on a kind change, a shutdown, a demotion and a crash", async () => {
	const a = await tab("a", 1), b = await tab("b", 2);
	await take(a);
	await a.tool("boss_duty", { duty: "coordinator", reason: "one app now" });
	assert.equal(lead(), undefined);
	await take(b);
	await b.stop();
	assert.equal(lead(), undefined);
	await take(a);
	const m = world.agent({ id: "m", pane: "wA:p8", tab: "wA:t1", deps: { cwd: () => a.cwd! } });
	world.herdr.addPane?.("wA:p8", "wA:t1");
	await m.start();
	await m.command(); // the boss's takeover of the tab
	await world.quiet();
	assert.equal(mark(1).sb_role, "member");
	assert.equal(lead(), undefined);
	// A crash: the lock is there, and its process is gone.
	const dir = join(world.stateDir, "leads", "acme");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "main.lock"), JSON.stringify({ train: "a", step: 0, pid: 2 ** 30, since: "2026-12-23T00:00:00.000Z" }));
	assert.equal(lead(), undefined);
	const c = await tab("c", 3);
	await take(c);
	assert.equal(lead(), "c");
});

test("a restored lead takes its seat again unasked; one whose seat another holds stays standing and is told", async () => {
	const a = await tab("a", 1);
	await take(a);
	const entries = [...a.entries];
	await a.stop("reload");
	assert.equal(lead(), undefined);
	const back = await tab("a", 1, { entries });
	await world.quiet();
	assert.equal(asked(back).length, 0);
	assert.equal(lead(), "a");
	await back.stop();
	const b = await tab("b", 2);
	await take(b);
	const late = await tab("a", 1, { entries });
	assert.equal(mark(1).sb_duty, "standing");
	assert.equal(lead(), "b");
	assert.ok(late.notices.some((n) => /another main took the lead seat of project acme meanwhile \(session b\)/.test(n.text)));
	await b.stop();
	await late.stop();
	await tab("a", 1, { entries: [...late.entries] });
	assert.equal(lead(), undefined, "a seat another main took meanwhile is not taken back later without a word");
});

test("a restore whose project cannot be read keeps the main a main, tells why, and keeps the claim for the next start", async () => {
	const entries = [{ customType: "straw-boss", data: { duty: "standing", dutyAt: 7, lead: { project: "acme", at: 7 } } }], dir = join(world.stateDir, "a"), file = join(dir, ".straw-boss", "apps.json");
	mkdirSync(join(dir, ".straw-boss"), { recursive: true });
	writeFileSync(file, "{ not json");
	const a = await tab("a", 1, { dir, entries });
	assert.equal(mark(1).sb_role, "main");
	assert.ok(a.notices.some((n) => /Cannot restore the lead seat/.test(n.text)), JSON.stringify(a.notices));
	writeFileSync(file, JSON.stringify({ integration: { project: "acme" } }));
	await a.stop("reload");
	await tab("a", 1, { dir, entries: [...a.entries] });
	assert.equal(lead(), "a");
});

test("a kind entry written after the seat's, by an sb that knows no lead, ends the claim", async () => {
	const at = 1_700_000_000_000;
	const entries = [{ customType: "straw-boss", data: { duty: "standing", dutyAt: at, lead: { project: "acme", at } } }, { customType: "straw-boss", data: { duty: "coordinator", dutyAt: at + 1 } }, { customType: "straw-boss", data: { duty: "standing", dutyAt: at + 2 } }];
	await tab("a", 1, { entries });
	assert.equal(mark(1).sb_duty, "standing");
	assert.equal(lead(), undefined);
});

test("a handover passes the seat: the successor leads without a confirm, call_peer reaches it, and the old main holds nothing", async () => {
	const a = await tab("a", 1), c = await tab("c", 2), handoff = join(world.stateDir, "handoff.md");
	await take(a);
	world.autoMains({ cwd: () => a.cwd! });
	writeFileSync(handoff, "Mind acme.");
	await a.tool("boss_handover", { handoff, reason: "long context" });
	const next = world.agents.find((x) => x.id.startsWith("opened-"))!;
	world.herdr.pane(next.pane).cwd = a.cwd;
	assert.match(world.broker.delivered.find((m) => m.to === next.id)!.message, /lead seat of project acme passes to you/);
	assert.equal(lead(), next.id, "from the moment the old main let go");
	await until(() => mark(1).sb_mark === KIND_MARK.standing, "the old lead's star goes with the seat");
	await toLead(c, "before its next turn");
	await next.fire("agent_settled");
	await world.quiet();
	assert.equal(asked(next).length, 0);
	assert.ok(existsSync(join(world.stateDir, "leads", "acme", "main.lock")));
	assert.equal(JSON.parse(readFileSync(join(world.stateDir, "leads", "acme", "main.lock"), "utf8")).train, next.id);
	await toLead(c, "after it");
	assert.deepEqual(got(next.id), ["before its next turn", "after it"]);
	assert.deepEqual(got("a"), []);
	await assert.rejects(duty(a, { lead: true }), /already has a lead/);
	assert.equal(a.entries.map((e) => e.data as { lead?: unknown }).filter((d) => "lead" in d).at(-1)!.lead, null, "the old main's claim is over in its own entries");
	await next.tool("boss_duty", { duty: "standing", lead: false, reason: "no need of a lead" });
	assert.equal(lead(), undefined, "a pass is spent once taken: its heir does not lead again after giving the seat up");
	await next.stop();
	assert.equal(lead(), undefined);
});

test("a pass that cannot be written does not break the handover: the rest of it runs, and the result says the seat did not pass", async () => {
	const a = await tab("a", 1), handoff = join(world.stateDir, "handoff.md"), dir = join(world.stateDir, "leads", "acme");
	await take(a);
	world.autoMains({ cwd: () => a.cwd! });
	writeFileSync(handoff, "Mind acme.");
	chmodSync(dir, 0o500);
	try {
		const said = textOf(await a.tool("boss_handover", { handoff, reason: "long context" }));
		assert.match(said, /Opened your successor/);
		assert.match(said, /lead seat of project acme did not pass.*boss_duty.*lead: true/s);
		assert.ok(a.notices.some((n) => /lead seat.*did not pass/.test(n.text)));
	} finally { chmodSync(dir, 0o700); }
	assert.equal(lead(), "a", "it holds the seat until it gives it up");
});

test("a successor whose entry cannot be written yet keeps its pass, and sits down at its next turn", async () => {
	const b = await tab("b", 1);
	await duty(b);
	mkdirSync(join(world.stateDir, "leads", "acme"), { recursive: true });
	writeFileSync(join(world.stateDir, "leads", "acme", "seat.json"), JSON.stringify({ at: 5, heir: "b" }));
	b.entries.push({ customType: "straw-boss", data: { handoverFrom: { id: "gone" } } });
	const entries = [...b.entries];
	await b.stop("reload");
	const back = await tab("b", 1, { entries, failLead: true });
	const locked = () => existsSync(join(world.stateDir, "leads", "acme", "main.lock"));
	assert.equal(locked(), false, "no lock is kept for a seat its entries do not name");
	assert.equal(lead(), "b", "still the heir");
	back.failLead = false;
	await back.fire("agent_settled");
	assert.equal(locked(), true);
	assert.equal(lead(), "b");
	assert.equal(asked(back).length, 0);
	assert.equal("heir" in JSON.parse(readFileSync(join(world.stateDir, "leads", "acme", "seat.json"), "utf8")), false, "the pass is spent: it names nobody once a later lead leaves");
});

test("the boss's newest yes wins: a former lead that starts before the last one takes nothing back, and the last one does", async () => {
	const a = await tab("a", 1);
	await take(a);
	const older = [...a.entries];
	await a.stop();
	await new Promise((resolve) => setTimeout(resolve, 5)); // the two grants differ in their millisecond
	const b = await tab("b", 2);
	await take(b);
	const newer = [...b.entries];
	await b.stop();
	const again = await tab("a", 1, { entries: older });
	assert.equal(lead(), undefined);
	assert.ok(again.notices.some((n) => /another main took the lead seat/.test(n.text)));
	assert.equal(mark(1).sb_duty, "standing");
	await tab("b", 2, { entries: newer });
	assert.equal(lead(), "b");
});

test("lead: false ends a claim whose restore failed, and a claim for another project takes nothing here", async () => {
	const entries = [{ customType: "straw-boss", data: { duty: "standing", dutyAt: 7, lead: { project: "acme", at: 7 } } }], b = await tab("b", 2);
	const dir = join(world.stateDir, "a"), file = join(dir, ".straw-boss", "apps.json");
	mkdirSync(join(dir, ".straw-boss"), { recursive: true });
	writeFileSync(file, "{ not json");
	const a = await tab("a", 1, { dir, entries });
	writeFileSync(file, JSON.stringify({ integration: { project: "acme" } }));
	await duty(a, { lead: false });
	await a.stop("reload");
	const back = await tab("a", 1, { dir, entries: [...a.entries] });
	assert.equal(lead(), undefined);
	await back.stop();
	writeFileSync(file, JSON.stringify({ integration: { project: "other" } }));
	const moved = await tab("a", 1, { dir, entries });
	assert.deepEqual([lead(), lead("other")], [undefined, undefined]);
	assert.equal(asked(moved).length + asked(b).length, 0);
});

test("the boss is not asked about a seat that would be refused: a holder the net does not show, and an integrator with trains open", async () => {
	const a = await tab("a", 1), dir = join(world.stateDir, "leads", "acme");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "main.lock"), JSON.stringify({ train: "ghost", step: 0, pid: process.pid, since: "2026-12-23T00:00:00.000Z" }));
	assert.match((await settled(Promise.race([duty(a, { lead: true }), until(() => asked(a).length > 0, "no confirm").then(() => { throw new Error("asked"); })]))).error!, /already has a lead: session ghost/);
	rmSync(join(dir, "main.lock"));
	const i = await tab("i", 2, { duty: "integrator" });
	i.entries.push({ customType: "todo/v1", data: { v: 1, nextId: 2, tasks: [{ id: 1, subject: "train", status: "in_progress", metadata: { sb: { kind: "train", name: "2026-12-23-a" } } }] } });
	assert.match((await settled(Promise.race([duty(i, { lead: true }), until(() => asked(i).length > 0, "no confirm").then(() => { throw new Error("asked"); })]))).error!, /trains are forming or departing/);
	assert.equal(asked(a).length + asked(i).length, 0);
});

test("a submodule's folder is its project's: one seat for both, call_peer finds the lead, with an apps.json and without", async () => {
	const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "protocol.file.allow=always", ...args], { stdio: "ignore" });
	const origin = join(world.stateDir, "web-origin");
	mkdirSync(origin);
	git(origin, "init");
	git(origin, "commit", "--allow-empty", "-m", "one");
	let n = 1;
	for (const project of ["mold", "plain"]) {
		const root = join(world.stateDir, project), sub = join(root, "apps", "web");
		mkdirSync(root);
		git(root, "init");
		git(root, "submodule", "add", origin, "apps/web");
		if (project === "mold") (mkdirSync(join(root, ".straw-boss")), writeFileSync(join(root, ".straw-boss", "apps.json"), "{}"));
		assert.deepEqual([leadProject(root), leadProject(sub)].map((p) => p.ok && p.project), [project, project]);
		const l = await tab(`${project}-lead`, n++, { dir: root }), s = await tab(`${project}-sub`, n++, { dir: sub });
		await take(l);
		await toLead(s, "from the app");
		assert.deepEqual(got(`${project}-lead`), ["from the app"]);
		await assert.rejects(duty(s, { lead: true }), new RegExp(`${project} already has a lead`));
	}
	assert.deepEqual([...leadSessions(world.stateDir)].sort(), ["mold-lead", "plain-lead"]);
});

test("call_peer to: integrator and releaser reach the successor of one that handed over", async () => {
	const c = await tab("c", 1), r = await tab("r", 2, { duty: "releaser" }), i = await tab("i", 3, { duty: "integrator", name: "integ acme" }), s = await tab("s", 4), j = await tab("j", 5, { duty: "integrator", name: "integ acme" });
	const { recordPath } = await import("../src/roles.ts");
	const handed = (from: Agent, to: string) => {
		const path = recordPath(world.stateDir, from.file!);
		writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), handedOver: { at: 2, to } }));
	};
	await assert.rejects(c.tool("call_peer", { to: "integrator", message: "x" }), /2 integrators/);
	handed(r, s.id);
	handed(i, j.id);
	await c.tool("call_peer", { to: "releaser", message: "ship?" });
	await c.tool("call_peer", { to: "integrator", message: "landed?" });
	assert.deepEqual([got("s"), got("j"), got("r"), got("i")], [["ship?"], ["landed?"], [], []]);
});

test("call_peer to: lead with no lead sends nothing and names call_tower; from a linked worktree it finds the project's", async () => {
	const repo = join(world.stateDir, "acme-repo"), git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { stdio: "ignore" });
	mkdirSync(join(repo, ".straw-boss"), { recursive: true });
	writeFileSync(join(repo, ".straw-boss", "apps.json"), JSON.stringify({ integration: { project: "acme" } }));
	git("init");
	git("commit", "--allow-empty", "-m", "one");
	const linked = join(world.stateDir, "linked");
	git("worktree", "add", linked);
	const w = await tab("w", 1, { dir: linked }), a = await tab("a", 2, { dir: repo });
	await duty(a);
	await assert.rejects(toLead(w), /acme.*no lead.*call_tower/s);
	assert.deepEqual(got("a"), []);
	await take(a);
	await toLead(w, "from the worktree");
	assert.deepEqual(got("a"), ["from the worktree"]);
	await assert.rejects(toLead(a), /is you/);
});

test("beside an sb that knows no lead: nothing new is published, and its standing main neither leads nor blocks the seat", async () => {
	const old = await tab("old", 1, { entries: [{ customType: "straw-boss", data: { duty: "standing", dutyFrom: null, dutyWhy: "minds it", dutyAt: 1 } }] }), a = await tab("a", 2);
	await take(a);
	await world.quiet();
	assert.equal(lead(), "a");
	const known = new Set(["sb_role", "sb_duty", "sb_order", "sb_mark", "sb_indent", "sb_name", "sb_tab", "sb_main_tab", "sb_member_tab", "sb_step", "sb_opened_by"]);
	assert.deepEqual(Object.keys(mark(2)).filter((k) => !known.has(k)), [], "no pane token an older sb has not seen");
	assert.equal(mark(2).sb_duty, "standing", "it reads as the kind the older sb knows");
	assert.equal(mark(1).sb_duty, "standing");
	assert.ok(!old.entries.some((e) => "lead" in (e.data as object)));
});

test("a solo project: entries, prompt and wakes of a coordinator and of a standing main without the seat are what they were", async () => {
	const a = await tab("a", 1), prompts = join(import.meta.dirname, "..", "prompts");
	await duty(a);
	const [entry] = a.entries.filter((e) => (e.data as { duty?: string }).duty === "standing");
	assert.deepEqual(Object.keys(entry!.data as object).sort(), ["duty", "dutyAt", "dutyFrom", "dutyWhy"]);
	const text = (await a.run())["straw-boss"]!;
	assert.equal(text, readFileSync(join(prompts, "standing.md"), "utf8").trim().replace(/\{\{tab\}\}/g, "work").replace(/\{\{dir\}\}/g, prompts));
	assert.ok(!/lead seat|## Lead/i.test(text));
	const c = await tab("c", 2);
	assert.ok(!/## Lead/.test((await c.run())["straw-boss"]!));
});

test("the lead's section reaches the holder alone, when it takes the seat and at a fresh start, and leaves with it", async () => {
	const a = await tab("a", 1);
	await duty(a);
	await a.run();
	const before = a.sent.length;
	await take(a);
	const steer = a.sent.slice(before).find((m) => /## Lead/.test(m.content))!;
	assert.match(steer.content, /lead seat/);
	assert.match(steer.content, /You are the standing main/, "with the standing main's own prompt");
	const entries = [...a.entries];
	await a.stop("reload");
	const back = await tab("a", 1, { entries });
	const text = (await back.run())["straw-boss"]!;
	assert.match(text, /## Lead/);
	assert.match(text, /boss_open_main/);
	assert.ok(back.active?.includes("boss_open_main"));
	assert.ok(text.includes("wrap list") && text.includes("boss_close_wrapped"));
});

test("C3-F011: the daily claims line reaches a lead whose team_work knows the action, and no other", async () => {
	const section = async (id: string, n: number, actions?: string[]) => {
		const a = await tab(id, n, { project: id });
		if (actions) a.tools.set("team_work", { name: "team_work", description: "Work a ticket", parameters: { properties: { action: { type: "string", enum: actions } } } } as never);
		await duty(a);
		await a.run();
		const before = a.sent.length;
		await take(a);
		return a.sent.slice(before).find((m) => /## Lead/.test(m.content))!.content;
	};
	const without = await section("none", 1), old = await section("old", 2, ["start", "pickup", "close"]), now = await section("now", 3, ["start", "pickup", "close", "claims"]);
	for (const text of [without, old]) assert.doesNotMatch(text, /`claims`|\{\{/);
	assert.match(without, /list of what remains\.\n- Stepping down/);
	assert.match(now, /list of what remains\.\n- Once a day read `team_work` `claims`, [^\n]+\n- Stepping down/);
});

test("the releaser is long-lived too: the nothing-armed wake and the re-arm text reach it; train and car actions stay refused", async () => {
	let off = 0;
	const looks: (() => Promise<void>)[] = [];
	const r = await tab("r", 1, { duty: "releaser", deps: { now: () => Date.now() + off, idleLook: (fn: () => Promise<void>) => (looks.push(fn), () => {}), ask: async (q: { cmd?: string }) => (q.cmd === "watch-list" ? { ok: true, watches: [] } : { ok: false, error: "not in this test" }) } });
	assert.equal(mark(1).sb_duty, "releaser");
	off += ARM_IDLE_MS;
	await looks.at(-1)!();
	await settle();
	assert.deepEqual(r.sent.filter((m) => m.customType === ARM_MESSAGE).map((m) => m.content), [ARM_TEXT]);
	assert.ok(instructions({ handoff: "/h.md", duty: "releaser" }, "handover").includes(REARM_TEXT));
	assert.ok(!instructions({ handoff: "/h.md", duty: "coordinator" }, "handover").includes(REARM_TEXT));
	const guard = (toolName: string, input: object) => r.fireResult("tool_call", { toolName, input, toolCallId: "x" }) as Promise<{ block?: boolean } | undefined>;
	assert.equal((await guard("train_car", { state: "landed" }))?.block, true);
	assert.equal((await guard("call_tower", { why: "shared", message: "train:\nproject: acme\ncode: 2026-12-21-a\napp: web" }))?.block, true);
});

test("board_read and the net mark the lead beside its kind, and only it", async () => {
	const a = await tab("a", 1), b = await tab("b", 2);
	await duty(b);
	await take(a);
	await world.quiet();
	const net = { sessions: sessions() as never, ps: world.herdr.panes as never };
	const read = async (scoped = false) => (await boardResult({ dir: join(world.stateDir, "board"), now: Date.now(), net, link: { boards: async () => [], remoteScope: () => (scoped ? { teams: ["t"], project: world.stateDir, shareTickets: false } : undefined) } as never, scope: "local" }, {}, { towers: async () => [] })).details as { local: { main: string; kind: string; lead?: true }[] };
	assert.deepEqual((await read()).local.map((r) => [r.main, r.kind, r.lead]).sort(), [["a", "standing", true], ["b", "standing", undefined]]);
	assert.ok((await read(true)).local.every((r) => !("lead" in r)), "a teammate's turn reads what it read before");
	const units = buildNet({ sessions: sessions() as never, panes: world.herdr.panes as never, workspaces: [{ workspace_id: "wA", label: "Alpha", tokens: { tower: "t" } }] as never, children: () => [], leads: leadSessions(world.stateDir) }).bases.flatMap((x) => x.tabs.flatMap((t) => t.units));
	assert.deepEqual(units.map((u) => [u.id, u.duty, u.lead]).sort(), [["a", "standing", true], ["b", "standing", undefined]]);
});
