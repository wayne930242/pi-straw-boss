import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import type { MainCap } from "../src/capacity.ts";
import type { Pane, Session } from "../src/herdr.ts";
import { LinkHolder } from "../src/link/holder.ts";
import type { NetView } from "../src/link/routing.ts";
import { LinkStore } from "../src/link/store.ts";
import { mainFacts } from "../src/server/capops.ts";
import { createWorked } from "../src/server/worked.ts";
import { FakeRelay } from "./link/fake-relay.ts";
import { alice, bob, clientFor, config, netOf, rosterOf, writeDevice, writeTeam } from "./link/holder-world.ts";
import { TEAM } from "./link/scenario.ts";
import { boxWorld, HOUR, MIN, NEVER, standingReader } from "./box-world.ts";

// Two days and more of an unattended device whose mains rest (boss 2026-12-25: 「而且兩個無人塔台都直接閒置」), built from what kept it silent: a coordinator with 13 open todos, 12 of them waiting in words, a loop each hour and one
// each 20 minutes that only read, the pane of a worker that a Herdr restart brought back days ago, another main that is done, and a tower that has no pane and no run (`towerRuns.headless` off). The mains' facts are read from
// session files and panes as the server reads them, and the notices leave through a real link holder.

const holders: LinkHolder[] = [];
afterEach(async () => { for (const h of holders.splice(0)) await h.stop(); });

test("each notice of an idle box comes once, at its time, to the main, this device's standing main and the controller's side", async () => {
	const relay = new FakeRelay();
	relay.addTeam(TEAM, [alice.id, bob.id], rosterOf(["bob"]));
	const world: ReturnType<typeof boxWorld> = boxWorld({ unattended: true, budget: 16, over: ({ root }) => {
		const project = join(root, "work"), store = new LinkStore(join(root, "link"), { alive: () => true });
		mkdirSync(join(project, "alpha"), { recursive: true });
		store.ensure();
		writeDevice(store, alice, "box");
		writeTeam(store, rosterOf(["bob"]), alice);
		// The broker lists the tower identity with no pane, and no pane of Herdr's is a tower's: only the server's own record says that it stands.
		const net = async (): Promise<NetView> => ({ ...netOf([]), sessions: [{ id: "sb-tower-w1" }] as never, panes: [], workspaces: [{ workspace_id: "w1", label: "Alpha" }] as never, served: [{ id: "sb-tower-w1", workspace: "w1", cwd: join(project, "alpha"), sends: true }] });
		const h = new LinkHolder({ runsOn: () => true, store, isHolder: () => true, config: config(project), net, relay: clientFor(relay), offer: () => {}, notify: () => {}, backoff: () => 5, drainMs: 20, presenceMs: 60_000, postWaitMs: 2000 }), ready = h.start();
		holders.push(h);
		return {
			toDelegate: async (text, what) => {
				await ready;
				const r = await h.send({ fromSession: "sb-tower-w1", served: true, device: bob.id, text, reply: false }) as { ok: boolean; error?: string };
				return r.ok ? void delegate.push({ min: min(), what, text }) : (refused.push(String(r.error)), r.error);
			},
			mains: async () => mainFacts(sessions, panes, join(world.w.root, "board"), world.w.clock.now(), (f) => mtimes.get(f), (id) => id === "m1", undefined, undefined, worked, () => []),
		};
	} });
	const { w, make, pass, rowOf } = world, t0 = w.clock.now(), min = () => (w.clock.now() - t0) / MIN, delegate: { min: number; what: string; text: string }[] = [], refused: string[] = [], mtimes = new Map<string, number>(), worked = createWorked("sb-server-1", w.clock.now, undefined, () => true);
	const folder = join(w.root, "sessions"), kids = join(folder, "artifacts", "m1"), file = (id: string) => join(folder, `t_${id}.jsonl`);
	for (const f of ["subagent-activity", "subagent-scripts"]) mkdirSync(join(kids, f), { recursive: true });
	writeFileSync(join(kids, "subagent-activity", "kid-1.json"), JSON.stringify({ phase: "active" }));
	writeFileSync(join(kids, "subagent-scripts", "old-build-kid-1.sh"), `PI_SUBAGENT_NAME='old-build' PI_SUBAGENT_ID='kid-1' PI_SUBAGENT_SESSION='${file("kid-1")}' pi`);
	mtimes.set(file("kid-1"), t0 - 12 * 24 * HOUR);
	const NAMES = { m1: "coordinator", m2: "export", st: "standing" } as Record<string, string>;
	const sessions = Object.keys(NAMES).map((id) => ({ id, name: NAMES[id], status: "idle", herdrLocation: { status: "current", paneId: `p-${id}`, workspace: { id: "w1", label: "Alpha" }, tab: { id: `t-${id}`, label: id } } }) as unknown as Session);
	const pane = (id: string, session: string, tokens: Record<string, string> = {}): Pane => ({ pane_id: id, tab_id: `t-${id}`, workspace_id: "w1", agent: "pi", agent_status: "idle", tokens, agent_session: { value: session } as never });
	const panes = [pane("p-m1", file("m1"), { sb_role: "main" }), pane("p-m2", file("m2"), { sb_role: "main" }), pane("p-st", file("st"), { sb_role: "main", sb_duty: "standing" }), pane("p-kid", file("kid-1"))];
	let n = 0;
	const write = (id: string, ...entries: Record<string, unknown>[]) => { appendFileSync(file(id), entries.map((e) => `${JSON.stringify({ timestamp: new Date(w.clock.now()).toISOString(), ...e })}\n`).join("")); mtimes.set(file(id), w.clock.now()); };
	const message = (role: string, content: unknown, more: object = {}) => ({ type: "message", message: { role, content, ...more } });
	const turn = (name: string, args: object = {}) => { const id = `c${n++}`; return [message("assistant", [{ type: "toolCall", id, name, arguments: args }]), message("toolResult", [], { toolCallId: id }), message("assistant", [{ type: "text", text: "Done." }], { stopReason: "stop" })]; };
	const loop = (id: string) => write("m1", { type: "custom_message", customType: "pi-loop-monitor", content: "look at the pool", details: { loopId: id, trigger: { type: "cron" } } }, ...turn("bash", { command: "git fetch" }));
	for (const id of Object.keys(NAMES)) write(id, message("user", "go on"), message("assistant", [{ type: "text", text: "Yes." }], { stopReason: "stop" }));
	const waits = Array.from({ length: 12 }, (_, i) => ({ id: i + 2, subject: `Part ${i + 2}`, until: NEVER, on: i ? "the duty main on the Mac" : "acme's answer" })), none = { doing: [], ready: [] } satisfies Partial<MainCap>;
	w.cap("m1", [{ id: 1, subject: "Write the notes" }, ...waits], { ready: [{ todo: 1, points: 1 }] });
	w.cap("m2", []); w.cap("st", []);

	const watch = make(), minute = () => { if (min() % 60 === 0) loop("1"); if (min() % 20 === 0) loop("2"); };
	await pass(watch, 5 * 60, minute);
	assert.equal(w.row!.points, 0, "the worker that ended days ago takes no room");
	assert.deepEqual(rowOf("m1").hold, undefined);
	// It takes the hint: the free todo is done, and what is left waits.
	write("m1", message("user", "New intercom message above."), ...turn("todo", { action: "update", id: 1, status: "completed" }));
	w.cap("m1", waits, none);
	const acted = min();
	await pass(watch, 49 * 60, minute);

	assert.deepEqual(refused, [], "a tower with no pane and no run sends");
	const idle = delegate.filter((d) => /1 idle/.test(d.what)).map((d) => d.min - acted);
	assert.equal(idle[0], 30, "what is left waits: named after 30 minutes");
	assert.ok(idle.slice(1).every((at, i) => at - idle[i]! === 4 * 60), "and every 4 hours");
	assert.deepEqual(delegate.filter((d) => !/1 idle$/.test(d.what)).map((d) => [d.min, d.what.replace("1 main of this unattended device: ", "")]), [[41, "1 under-30m"], [46, "1 stale"], [120, "1 finished"], [acted + 24 * 60 + 1, "1 waits"], [acted + 48 * 60 + 1, "1 waits"]]);
	assert.match(delegate[1]!.text, /capacity stale · main "coordinator" · 1 open todo unanswered: #1 "Write the notes"/);
	assert.match(delegate[2]!.text, /finished, can be closed: .*"export" \(session m2\)/);
	assert.match(delegate.find((d) => /waits/.test(d.what))!.text, /#2 "Part 2" waits for "acme's answer", #3 "Part 3" waits for "the duty main on the Mac", #4 .*, \+9 more/);
	const here = (kind: string) => w.told.filter((e) => e.kind === kind && e.key === "m1"), at = (kind: string) => here(kind).map((e) => (e.at - t0) / MIN);
	assert.deepEqual(at("stale"), [16, 46, 76, 106, 136, 166, 196, 226, 256, 286], "the main after 15 minutes and then each interval, until it moved");
	assert.deepEqual(here("stale").map((e) => e.mainOnly === true), [true, false, ...Array.from({ length: 8 }, () => true)], "its tower and the standing main once per episode, when it slept through its wake");
	assert.deepEqual(at("waits"), [acted + 24 * 60 + 1, acted + 48 * 60 + 1]);
	assert.deepEqual(here("waits").map((e) => [e.main, e.standing]), [["m1", "st"], ["m1", "st"]]);
	assert.deepEqual([...new Set(w.told.map((e) => `${e.kind} ${e.key}`))].sort(), ["stale m1", "under m1", "under-30m m1", "waits m1"], "and nothing else");
	assert.deepEqual(w.logs.filter((l) => l.event === "worker-not-counted").map((l) => l.worker), ["old-build"]);
});

test("a morning after nine hours without the delegate: 8 mains at rest and 8 finished ones, each read whole by its standing main, each once", async () => {
	const sent: { text: string; what: string }[] = [], read = standingReader(), out = { online: false };
	const { w, make, pass } = boxWorld({ unattended: true, over: () => ({ toDelegate: async (text, what) => (out.online ? void sent.push({ text, what }) : "mac is offline") }) }), watch = make();
	const ids = (kind: string) => Array.from({ length: 8 }, (_, i) => `01a2a7b1-${kind}${i + 1}-4eee-8fff-000000000000`), rest = ids("aaa"), done = ids("ddd");
	w.mains = [w.main("st", { name: "standing", duty: "standing" }), ...rest.map((id, i) => w.main(id, { name: `訂單匯入與對帳 ${i + 1}` })), ...done.map((id, i) => w.main(id, { name: `報表輸出 ${i + 1}` }))];
	for (const id of rest) w.cap(id, [1, 2, 3, 4].map((n) => ({ id: n, subject: `第 ${n} 項：把訂單明細的單價改成先四捨五入再加總，並補上測試、說明文件與畫面上的提示文字` })));
	for (const id of done) w.cap(id, []);
	await pass(watch, 9 * 60);
	assert.equal(sent.length, 0);
	out.online = true;
	await pass(watch, 60);
	const shown = await Promise.all(sent.map(async (m) => { const text = await read(m.text, m.what); assert.equal(text, m.text, "nothing is cut where it is read"); return text; })), all = shown.join("\n");
	for (const [i, id] of rest.entries()) {
		const lines = all.split("\n").filter((l) => l.includes(`main "訂單匯入與對帳 ${i + 1}"`));
		assert.equal(lines.length, 1, id);
		assert.match(lines[0]!, /^- capacity stale · .*#1 "第 1 項.*#2 "第 2 項.*#3 "第 3 項.*, \+1 more · .* · state of the device: .*\(found 8 h ago\)$/);
	}
	for (const id of done) assert.equal(all.split(id).length, 2, id);
	assert.ok(sent.length > 1 && sent.length < 8, `${sent.length} messages`);
});
