import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { PoolIn, PoolSink } from "../src/link/holdertypes.ts";
import type { PoolTarget, PoolWire } from "../src/link/pool.ts";
import { createPoolLink } from "../src/pool/away.ts";
import { AUTO_AFTER_MS, autoLook, homeRefusal, pickAuto, placeItem, targetOf, targetRefusal } from "../src/pool/place.ts";
import type { Item } from "../src/pool/rule.ts";
import { poolKey, postItem, readItem, updateItem } from "../src/pool/store.ts";
import { dropPost } from "../src/pool/drop.ts";
import { bossPool } from "../src/pool/boss.ts";
import { createBoardPanel } from "../src/server/boardpanel.ts";
import { syncRemote } from "../src/pool/place.ts";

// Phase C of the work pool, C2 (docs/specs/2026-12-02-todo-pool.md §3 "Who may post, and where", §7 `device: "auto"`): posting to a teammate's device keeps today's trust rules. The target's policy must trust
// the home at `dispatch`, and a box held by another controller refuses; the home refuses what it can see itself (an unattended home, the target's hold echo, a teammate without pool.v1). `auto` pushes only to
// an unattended, unheld box whose fresh capacity row has room for the item, after 5 minutes nobody here claimed it. A target refuses a project it does not hold, and the item comes home with the reason.

const NOW = 1_764_633_600_000, MIN = 60_000, ALICE = "a".repeat(26), DAVE = "d".repeat(26), EVE = "e".repeat(26), MALLORY = "m".repeat(26), TEAM = "0f".repeat(16);
const item = (o: Partial<Item> = {}): Item => ({ v: 1, id: "p_aaaaaaaaaa", project: "/r/app", kind: "once", task: { subject: "Port the parser", points: 2 }, posted: { by: "session:s0", name: "api work", at: NOW - 12 * MIN }, state: "open", runs: 0, history: [], ...o });
const target = (o: Partial<PoolTarget> = {}): PoolTarget => ({ team: TEAM, device: DAVE, label: "ci-box", short: "dddddd", attended: false, poolOk: true, cap: { points: 1, budget: 6, load1: 0.5, cores: 8, at: NOW - MIN }, ...o });

test("the home refuses what it can see: an unattended home, a standing item, a box held by another controller, a teammate without pool.v1, a project outside the team's", () => {
	const here = process.cwd(), ok = { attended: true, self: ALICE, target: target(), item: item({ project: here }), teamProject: join(here, "..") };
	assert.equal(homeRefusal(ok), undefined);
	assert.match(homeRefusal({ ...ok, attended: false })!, /unattended.*own pool/, "a box posts no work to another device (boss decision 3)");
	assert.match(homeRefusal({ ...ok, item: item({ project: here, kind: "standing", every: 3_600_000, due: NOW }) })!, /standing/);
	assert.match(homeRefusal({ ...ok, target: target({ heldBy: MALLORY }) })!, /held by another controller/);
	assert.equal(homeRefusal({ ...ok, target: target({ heldBy: ALICE }) }), undefined, "a box this computer holds takes its items");
	assert.match(homeRefusal({ ...ok, target: target({ poolOk: false }) })!, /pool\.v1/);
	assert.match(homeRefusal({ ...ok, teamProject: tmpdir() })!, /project/);
});

test("the target refuses a push without dispatch trust, from an unattended sender, or while another controller holds it", () => {
	const m = { from: ALICE, fromLabel: "alice-mac", fromAttended: true, level: "dispatch" };
	assert.equal(targetRefusal(m, undefined), undefined);
	assert.match(targetRefusal({ ...m, level: "forward" }, undefined)!, /trusts alice-mac at forward.*dispatch/);
	assert.match(targetRefusal({ ...m, level: "none" }, undefined)!, /dispatch/);
	assert.match(targetRefusal({ ...m, fromAttended: false }, undefined)!, /attended controller/);
	assert.match(targetRefusal(m, MALLORY)!, /held by another controller/);
	assert.equal(targetRefusal(m, ALICE), undefined, "its own holder's items pass");
});

test("auto picks the first unattended, unheld box with fresh room for the item's points, and none that refused it in the last hour", () => {
	const full = target({ device: EVE, label: "eve-box", cap: { points: 6, budget: 6, load1: 0.1, cores: 8, at: NOW - MIN } }), room = target();
	assert.equal(pickAuto(item(), [full, room], ALICE, NOW)?.device, DAVE);
	assert.equal(pickAuto(item(), [full], ALICE, NOW), undefined, "no box has room");
	assert.equal(pickAuto(item({ task: { subject: "s", points: 6 } }), [room], ALICE, NOW), undefined, "5 points free, 6 wanted");
	assert.equal(pickAuto(item(), [target({ attended: true })], ALICE, NOW), undefined, "an attended device is no box");
	assert.equal(pickAuto(item(), [target({ heldBy: MALLORY })], ALICE, NOW), undefined, "held by another controller");
	assert.equal(pickAuto(item(), [target({ heldBy: ALICE })], ALICE, NOW)?.device, DAVE, "held by this computer");
	assert.equal(pickAuto(item(), [target({ cap: { points: 1, budget: 6, load1: 7, cores: 8, at: NOW - MIN } })], ALICE, NOW), undefined, "loaded past 0.7 a core");
	assert.equal(pickAuto(item(), [target({ cap: { points: 1, budget: 6, load1: 0.1, cores: 8, at: NOW - 60 * MIN } })], ALICE, NOW), undefined, "a capacity row an hour old");
	assert.equal(pickAuto(item(), [target({ cap: undefined })], ALICE, NOW), undefined, "no capacity row");
	assert.equal(pickAuto(item(), [target({ poolOk: false })], ALICE, NOW), undefined);
	const refused = item({ history: [{ at: NOW - 20 * MIN, what: "returned", by: "ci-box", why: "refused by ci-box: no" }] });
	assert.equal(pickAuto(refused, [room], ALICE, NOW), undefined, "it refused this item 20 minutes ago");
	assert.equal(pickAuto(refused, [target({ cap: { points: 1, budget: 6, load1: 0.5, cores: 8, at: NOW + 49 * MIN } })], ALICE, NOW + 50 * MIN)?.device, DAVE, "an hour later it is asked again");
});

test("a device shared by teams resolves by the post's project, not roster order", () => {
	const a = target({ team: "alpha" }), b = target({ team: "beta" }), project = process.cwd();
	const bound = (team: string) => team === "beta" ? project : tmpdir();
	for (const name of [a.label, a.short, a.device]) assert.equal(targetOf([a, b], name, project, bound), b);
	for (const folder of [undefined, project]) {
		const result = targetOf([a, b], a.device, project, () => folder);
		assert.ok("refusal" in result && /alpha/.test(result.refusal) && /beta/.test(result.refusal));
	}
	assert.deepEqual(targetOf([a, { ...b, device: EVE }], a.label, project, bound), { refusal: '"ci-box" names several teammates: give its id' });
});

// ---- two computers, their sinks wired to each other -------------------------------------------------------------------------------------------------------------

let root = "";
beforeEach(() => void (root = mkdtempSync(join(tmpdir(), "psb-pool-place-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));
/** alice (an attended controller) and dave (a box): each a state folder and a bound folder holding `app`; dave's sink judges a push with `targetRefusal` against its trust of alice and its hold. */
function world(o: { level?: string; heldBy?: string; davesRepos?: string[] } = {}) {
	const dirs = (who: string, repos: string[]) => { const bound = join(root, `${who}-projects`); for (const r of repos) mkdirSync(join(bound, r), { recursive: true }); mkdirSync(join(root, who), { recursive: true }); return { bound, state: join(root, who) }; };
	const a = dirs("alice", ["app"]), d = dirs("dave", o.davesRepos ?? ["app"]);
	let now = NOW;
	const sinks: Record<string, PoolSink> = {};
	sinks[ALICE] = createPoolLink({ stateDir: a.state, now: () => now, log: () => {}, project: () => a.bound });
	sinks[DAVE] = createPoolLink({ stateDir: d.state, now: () => now, log: () => {}, project: () => d.bound, refuse: (m) => targetRefusal(m, o.heldBy) });
	const meta: Record<string, Omit<PoolIn, "team" | "message">> = { [ALICE]: { from: ALICE, fromLabel: "alice-mac", fromAttended: true, level: o.level ?? "dispatch" }, [DAVE]: { from: DAVE, fromLabel: "ci-box", fromAttended: false, level: "none" } };
	const deliver = (from: string, to: string, message: PoolWire): void => { for (const r of sinks[to]!.take({ team: TEAM, ...meta[from]!, message })) deliver(to, from, r); };
	const send = async (_team: string, device: string, m: PoolWire) => deliver(ALICE, device, m);
	const posted = postItem(a.state, { project: join(a.bound, "app"), task: { subject: "Port the parser", points: 2 }, by: "session:s0", name: "api work", now });
	return { a, d, send, posted, key: poolKey(join(a.bound, "app")).key, there: () => readItem(d.state, poolKey(join(d.bound, "app")).key, posted.id), clock: (t: number) => void (now = t) };
}
const deps = (w: ReturnType<typeof world>, targets: PoolTarget[], at = NOW) => ({ stateDir: w.a.state, now: () => at, self: () => ALICE, attended: () => true, targets: () => targets, teamProject: () => w.a.bound, send: w.send, log: () => {} });

test("dropping a worker warns once per caller and observed claim before canceling", async () => {
	const w = world(), dir = w.a.state, id = w.posted.id, d = deps(w, [target()]);
	updateItem(dir, w.key, id, undefined, it => ({ ...it, device: { to: DAVE, worker: { branch: 'fix/parser' } } }));
	await placeItem(d, w.key, id, target());
	const observe = (holder: string, at: number) => syncRemote({ ...d, now: () => at, remote: () => [{ item: id, state: 'claimed', holder }] });
	await observe('alpha', NOW);
	const drop = () => dropPost(dir, w.key, id, { by: 's0', now: NOW + MIN });
	assert.throws(drop, (e: Error) => {
		for (const text of ['this device', 'ci-box', `observed since ${new Date(NOW).toISOString()}`, 'fix/parser', 'uncommitted files', 'expected', '~/.herdr/worktrees/app/fix-parser', 'again']) assert.ok(e.message.includes(text), e.message);
		return true;
	});
	assert.equal(readItem(dir, w.key, id)?.state, 'sent');
	await observe('beta', NOW + MIN);
	assert.throws(drop, /beta/);
	assert.match(bossPool(`drop ${id}`, dir, w.posted.project, NOW), /observed since/);
	await observe('gamma', NOW + 2 * MIN);
	const panel = createBoardPanel({ dir: join(dir, 'capacity') } as never);
	assert.equal((await panel.drop({ item: id })).status, 409);
	assert.throws(drop, /gamma/);
	await observe('gamma', NOW + 3 * MIN);
	assert.match(drop().text, /Dropped/);
	assert.equal(readItem(dir, w.key, id)?.state, 'dropped');
});

test("a push to a box that trusts this computer at dispatch lands there, confirmed; one at forward is refused there and the item comes home with the reason", async () => {
	const w = world();
	await placeItem(deps(w, [target()]), w.key, w.posted.id, target());
	assert.equal(readItem(w.a.state, w.key, w.posted.id)?.state, "sent");
	assert.notEqual(w.there()?.from?.confirmed, undefined);
	const low = world({ level: "forward" });
	await placeItem(deps(low, [target()]), low.key, low.posted.id, target());
	const home = readItem(low.a.state, low.key, low.posted.id)!;
	assert.equal(home.state, "open", "refused there: open at home again");
	assert.match(home.history.at(-1)!.why!, /refused by ci-box: this computer trusts alice-mac at forward/);
	assert.equal(low.there(), undefined, "nothing was kept on the box");
});

test("a post is refused at home on a box held by another controller, and refused by the box itself when its hold is not on its board yet", async () => {
	const w = world();
	await assert.rejects(placeItem(deps(w, [target({ heldBy: MALLORY })]), w.key, w.posted.id, target({ heldBy: MALLORY })), /held by another controller/);
	assert.equal(readItem(w.a.state, w.key, w.posted.id)?.state, "open", "nothing went");
	const held = world({ heldBy: MALLORY });
	await placeItem(deps(held, [target()]), held.key, held.posted.id, target());
	assert.match(readItem(held.a.state, held.key, held.posted.id)!.history.at(-1)!.why!, /held by another controller/);
});

test("the target refuses a project it does not hold, and the item returns home with the reason", async () => {
	const w = world({ davesRepos: ["web"] });
	await placeItem(deps(w, [target()]), w.key, w.posted.id, target());
	const home = readItem(w.a.state, w.key, w.posted.id)!;
	assert.equal(home.state, "open");
	assert.match(home.history.at(-1)!.why!, /refused by ci-box: this computer holds no project app/);
});

test("the target's project stays inside the folder its team binds: a symlinked repo that leads out, or a bound subfolder whose repository is its parent, is refused", async () => {
	const { execFileSync } = await import("node:child_process");
	const { symlinkSync } = await import("node:fs");
	const { mapProject } = await import("../src/pool/away.ts");
	const bound = join(root, "bound"), outside = join(root, "elsewhere", "app");
	mkdirSync(join(bound, "web"), { recursive: true });
	mkdirSync(outside, { recursive: true });
	symlinkSync(outside, join(bound, "app"));
	assert.match((mapProject(bound, "app") as { refusal: string }).refusal ?? "", /outside the folder its team binds/, "a link inside the bound folder that leads out is out");
	assert.ok("project" in mapProject(bound, "web"), "a real folder of that name inside it is the project");
	const repo = join(root, "repos", "app"), sub = join(repo, "packages");
	mkdirSync(sub, { recursive: true });
	execFileSync("git", ["init", "-q", repo]);
	assert.match((mapProject(sub, "app") as { refusal: string }).refusal ?? "", /outside the folder its team binds/, "the repository above a bound subfolder is not the team's");
	assert.ok("project" in mapProject(repo, "app"), "the bound folder that is the repository itself is the project");
});

test('auto waits quietly until the deadline and leaves five minutes for local claimants',async()=>{
 const w=world(),until=NOW+10*MIN, {updateItem}=await import('../src/pool/store.ts');updateItem(w.a.state,w.key,w.posted.id,undefined,it=>({...it,device:{to:'auto'},until}));
 for(const at of [until-1,until,until+AUTO_AFTER_MS-1]) {const logs:string[]=[];assert.equal(await autoLook({...deps(w,[target()],at),log:(s)=>{logs.push(s);}}),0);assert.deepEqual(logs,[]);}
 assert.equal(await autoLook(deps(w,[target()],until+AUTO_AFTER_MS)),1);
});
test("auto: after 5 minutes nobody here took it, the look pushes it to the box with room, and to none when no box has room", async () => {
	const w = world(), full = target({ device: EVE, label: "eve-box", cap: { points: 6, budget: 6, load1: 0.1, cores: 8, at: NOW } });
	w.posted.device = { to: "auto" };
	const { updateItem } = await import("../src/pool/store.ts");
	updateItem(w.a.state, w.key, w.posted.id, undefined, (it) => ({ ...it, device: { to: "auto" } }));
	assert.equal(await autoLook(deps(w, [full, target()], NOW + AUTO_AFTER_MS - 1)), 0, "not before 5 minutes");
	assert.equal(await autoLook(deps(w, [full], NOW + AUTO_AFTER_MS)), 0, "no box has room");
	assert.equal(readItem(w.a.state, w.key, w.posted.id)?.state, "open");
	assert.equal(await autoLook(deps(w, [full, target()], NOW + AUTO_AFTER_MS)), 1);
	assert.equal(readItem(w.a.state, w.key, w.posted.id)?.state, "sent");
	assert.equal(readItem(w.a.state, w.key, w.posted.id)?.away?.device, DAVE, "the box with room, not the full one");
});
