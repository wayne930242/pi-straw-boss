import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { capDir, type MainCap, PAUSE_EVENT, readCaps, writeCap } from "../src/capacity.ts";
import { writeCarry } from "../src/carry.ts";
import { branchTip, type ClaimDeps, elsewhere } from "../src/claimlook.ts";
import { CLAIMS, claimHistory, DAY, HOUR, recordOf } from "../src/claims.ts";
import { heavyDirOf, openTable } from "../src/heavyslots.ts";
import { writeHold } from "../src/hold.ts";
import { leadProject } from "../src/lead.ts";
import { end as endTurn, join as joinLine, start as startTurn, type Caller } from "../src/lineops.ts";
import { lineOf } from "../src/lines.ts";
import { lockDirOf, takeLock } from "../src/server/trainlock.ts";
import { ENTRY } from "../src/state.ts";
import { type Agent, World } from "./fakes.ts";

// The look at claimed work in a main's own session (src/claimlook.ts, docs/specs/2026-12-24-claims.md): what it writes into the capacity file, and the one question of a day.

const MIN = 60_000, HOST = Symbol.for("pi-subagents/runtime"), host = globalThis as Record<symbol, unknown>, before = host[HOST];
const worlds: World[] = [];
afterEach(async () => { host[HOST] = before; for (const w of worlds.splice(0)) await w.stopAll(); });
const uid = (n: number) => `t_${[...n.toString(25)].map((c) => String.fromCharCode(98 + parseInt(c, 25))).join("").padStart(10, "a")}`;
const row = (id: number, more: object = {}) => ({ id, uid: uid(id), subject: `MP-${id} work`, status: "in_progress", ...more });
const children = (...rows: { id: string; name: string; startTime: number; sessionFile?: string }[]) => { host[HOST] = { runningSubagents: new Map(rows.map((r) => [r.id, r])) }; };

/** A main whose minute look the test drives, with the facts it would get from the server and from its host. */
function machine(facts: Partial<ClaimDeps> = {}) {
	const w = new World(), loopsDir = mkdtempSync(join(tmpdir(), "loops-")), asked: Record<string, unknown>[] = [], server: { reply?: object | undefined; during?: () => Promise<void> } = { reply: { ok: true, links: {}, taken: [], ended: [] } };
	worlds.push(w);
	children();
	let now = Date.parse("2026-12-24T00:00:00Z");
	const caps = () => capDir(join(w.stateDir, "board"));
	async function load(o: { id?: string; entries?: Agent["entries"]; transcript?: Agent["transcript"]; duty?: string; tab?: number } = {}) {
		let look: (() => Promise<void>) | undefined;
		const a = w.agent({ id: o.id ?? "main-1", tab: `wA:t${o.tab ?? 1}`, pane: `wA:p${o.tab ?? 1}`, ui: true, entries: o.entries?.length ? [...o.entries, { customType: CLAIMS, data: { off: true }, ...stamped() }] /* pi was there until now */ : [], deps: {
			now: () => now, idleLook: (fn) => (look = fn, () => {}), claims: { cars: () => [], asks: () => [], loopsDir, ...facts },
			ask: async (r) => { if (r.cmd !== "claim-facts") return r.cmd === "watch-list" ? { ok: true, watches: [], snoozes: true } : { ok: false, error: "unavailable" }; asked.push(r); await server.during?.(); return (server.reply ?? { ok: false, error: "no server" }) as { ok: boolean }; },
		} });
		if (o.transcript) a.transcript.push(...o.transcript);
		await a.start();
		await a.promote();
		/** What the look sent since the last call, put into the session as pi does. */
		const questions = () => a.sent.splice(0).flatMap((m) => {
			if (m.customType !== CLAIMS) return [];
			a.transcript.push({ type: "custom_message", customType: CLAIMS, details: (m as { details?: unknown }).details, ...stamped() } as never);
			assert.equal(m.triggerTurn, true);
			return [m.content];
		});
		return { a, bare: async () => look?.(), look: async () => { await look?.(); return questions(); }, cap: () => readCaps(caps(), now, true).find((c) => c.session === a.id)! };
	}
	const stamped = (at = now) => ({ timestamp: new Date(at).toISOString() });
	return { w, load, asked, server, loopsDir, caps, now: () => now, advance: (ms: number) => (now += ms), stamped,
		list: (at: number, tasks: object[], sessionId = "main-1") => ({ customType: "todo/v1", data: { v: 1, sessionId, tasks, nextId: 1000 }, ...stamped(at) }),
		loop: (at: number) => ({ type: "custom_message", customType: "pi-loop-monitor", details: { loopId: "1", todoWaits: [] }, ...stamped(at) }) };
}
const many = Array.from({ length: 60 }, (_, i) => row(i + 1));

test("a main with 60 claimed todos, an hourly loop and turns that change nothing is asked once after a day, with all 60; a standing main as well", async () => {
	for (const duty of [undefined, "standing"]) {
		const m = machine(), t = m.now();
		writeFileSync(join(m.loopsDir, "loops-main-1.json"), JSON.stringify({ nextId: 2, loops: [{ id: "1", waitId: `loop:${"a".repeat(8)}-aaaa-4aaa-8aaa-${"a".repeat(12)}`, status: "active", expiresAt: t + 30 * DAY }] }));
		const r = await m.load({ entries: [...(duty ? [{ customType: ENTRY, data: { duty, dutyFrom: null, dutyWhy: "x", dutyAt: t } }] : []), m.list(t, many)] });
		for (let h = 0; h < 23; h++) { m.advance(HOUR); r.a.transcript.push(m.loop(m.now()) as never, { type: "message", message: { role: "assistant", content: [{ type: "text", text: "Nothing changed." }] }, ...m.stamped() } as never); assert.deepEqual(await r.look(), [], `${h + 1} h`); }
		assert.ok(r.cap().claims!.every((c) => c.state === "worked"));
		m.advance(HOUR);
		const [text, ...more] = await r.look();
		assert.equal(more.length, 0);
		assert.equal(text!.match(/#\d+ MP-\d+ \(1 d\)/g)!.length, 60);
		assert.deepEqual([r.cap().claims!.length, new Set(r.cap().claims!.map((c) => c.state))], [60, new Set(["unworked"])]);
		await r.look();
		assert.equal(r.cap().claims![0]!.asked, m.now(), "the file says that it was asked, and when");
		for (let h = 0; h < 72; h++) { m.advance(HOUR); assert.deepEqual(await r.look(), [], "once"); }
	}
});

test("no question while the pane works, a dialog is open, the quota is out, the box is held or the session hands over; then it comes, and none is lost", async () => {
	const m = machine(), r = await m.load({ entries: [m.list(m.now() - 5 * DAY, [row(1)])] }), { a } = r;
	await a.fire("agent_start"); assert.deepEqual(await r.look(), []); await a.fire("agent_settled");
	a.idle = false; assert.deepEqual(await r.look(), []); a.idle = true;
	a.pending = true; assert.deepEqual(await r.look(), []); a.pending = false;
	await a.fire("ui_prompt_start"); assert.deepEqual(await r.look(), []); await a.fire("ui_prompt_end");
	a.emit(PAUSE_EVENT, { v: 1, state: "paused", reason: "quota" }); assert.deepEqual(await r.look(), []); a.emit(PAUSE_EVENT, { v: 1, state: "resumed", reason: "quota" });
	writeHold(m.caps(), { v: 1, at: m.now(), held: { team: "t", device: "d", label: "mac", short: "s", by: "x", byName: "y", since: m.now() } }); assert.deepEqual(await r.look(), []); writeHold(m.caps(), { v: 1, at: m.now() });
	writeCarry(m.w.stateDir, "main-1", { from: "old", at: m.now() }); assert.deepEqual(await r.look(), [], "its predecessor's list is not in yet"); (await import("../src/carry.ts")).endCarry(m.w.stateDir, "main-1");
	m.server.during = () => a.fire("ui_prompt_start"); m.advance(HOUR); assert.deepEqual(await r.look(), [], "one that opened while the server was asked"); delete m.server.during; await a.fire("ui_prompt_end");
	await r.bare(); await r.bare(); // the second look comes before pi has written the message
	assert.equal((await r.look()).length, 1);
	assert.equal((await r.look()).length, 0);
});

test("the clock stands still in a pause, a hold and an open dialog, and the span is kept for the next start", async () => {
	const pause = (state: string) => ({ v: 1, state, reason: "quota" });
	for (const [name, start, end] of [
		["pause", (m: ReturnType<typeof machine>, a: Agent) => a.emit(PAUSE_EVENT, pause("paused")), (m: ReturnType<typeof machine>, a: Agent) => a.emit(PAUSE_EVENT, pause("resumed"))],
		["hold", (m: ReturnType<typeof machine>) => writeHold(m.caps(), { v: 1, at: m.now() + 20 * HOUR, held: { team: "t", device: "d", label: "mac", short: "s", by: "x", byName: "y", since: m.now() } }), (m: ReturnType<typeof machine>) => writeHold(m.caps(), { v: 1, at: m.now() })],
		["dialog", (_m: unknown, a: Agent) => a.fire("ui_prompt_start"), (_m: unknown, a: Agent) => a.fire("ui_prompt_end")],
	] as [string, (m: ReturnType<typeof machine>, a: Agent) => unknown, (m: ReturnType<typeof machine>, a: Agent) => unknown][]) {
		const m = machine(), r = await m.load({ entries: [m.list(m.now(), [row(1)])] });
		m.advance(10 * HOUR); await r.look();
		await start(m, r.a); await r.look();
		m.advance(20 * HOUR); await r.look();
		assert.equal(r.cap().claims![0]!.state, "worked", `${name}: 30 hours by the wall, 10 by its clock`);
		await end(m, r.a); assert.deepEqual(await r.look(), []);
		assert.equal(r.a.entries.filter((e) => e.customType === CLAIMS && "still" in (e.data as object)).length, 1, `${name}: one mark`);
		const again = await m.load({ entries: [...r.a.entries] });
		m.advance(13 * HOUR); assert.deepEqual(await again.look(), [], name);
		m.advance(HOUR); assert.equal((await again.look()).length, 1, `${name}: 24 hours by its clock`);
	}
});

test("a restart, a reload and a successor repeat no question and lose none", async () => {
	const m = machine(), first = await m.load({ entries: [m.list(m.now() - 3 * DAY, [row(1), row(2)])] });
	assert.equal((await first.look()).length, 1);
	const entries = [...first.a.entries], transcript = [...first.a.transcript];
	const again = await m.load({ entries, transcript });
	m.advance(2 * DAY); assert.deepEqual(await again.look(), [], "a restart");
	// A successor: the record comes beside the list, before the list is in.
	const record = recordOf(claimHistory()([...entries.map((e) => ({ type: "custom", ...e })), ...transcript], m.now()));
	writeCarry(m.w.stateDir, "main-2", { from: "main-1", at: m.now(), claims: record });
	const next = await m.load({ id: "main-2" });
	await next.a.fire("before_agent_start", { systemPromptOptions: { sections: {} } });
	(await import("../src/carry.ts")).endCarry(m.w.stateDir, "main-2");
	next.a.entries.push(m.list(m.now(), [row(1), row(2), row(3)], "main-2"));
	assert.deepEqual(await next.look(), []);
	assert.deepEqual(next.cap().claims!.map((c) => [c.id, c.state, c.asked !== undefined]), [[1, "unworked", true], [2, "unworked", true], [3, "worked", false]], "their age and their question came along");
	m.advance(25 * HOUR);
	assert.match((await next.look())[0]!, /: #3 MP-3 \(1 d\)\./, "a new one alone");
	assert.equal(next.a.entries.filter((e) => e.customType === CLAIMS).length, 1, "taken over once");
});

test("a running child, a launch that waits, a car on its way and an open question to the boss are work; a list that did not answer is not known", async () => {
	const t = Date.parse("2026-12-24T00:00:00Z"), of = async (facts: Partial<ClaimDeps>, md: object = {}, set: () => void = () => {}, owner?: string) => {
		const m = machine(facts); set();
		const r = await m.load({ entries: [m.list(m.now() - 5 * DAY, [row(1, { metadata: md, ...(owner && { owner }) })])] }), said = await r.look();
		return [r.cap().claims![0]!.state, said.length];
	};
	const car = (phase: string, since = t - HOUR) => ({ id: "c", tickets: ["MP-1"], phase, tone: "wait", line: "", since }) as never;
	const wait = { waitsOn: "the boss" }, ask = (item?: object) => ({ id: "A1", subject: "s", asker: "a", where: "w", kind: "boss", since: 0, mine: true, ...(item && { item }) }) as never;
	assert.deepEqual(await of({}), ["unworked", 1]);
	assert.deepEqual(await of({}, {}, () => children({ id: "r1", name: "w-mp1", startTime: t - 3 * DAY })), ["unworked", 1], "a child that has not moved for a day");
	assert.deepEqual(await of({}, {}, () => children({ id: "r1", name: "w-mp1", startTime: t - 3 * HOUR })), ["worked", 0]);
	assert.deepEqual(await of({}, {}, () => { host[HOST] = undefined; }, "w-mp1"), ["unknown", 0], "no host to ask of the child it names");
	assert.deepEqual(await of({ cars: () => [car("riding")] }), ["waiting", 0]);
	assert.deepEqual(await of({ cars: () => [car("riding", t - 8 * DAY)] }), ["waiting", 1], "one that has not moved for a week is asked about");
	assert.deepEqual(await of({ cars: () => [car("returned")] }), ["unworked", 1]);
	assert.deepEqual(await of({ cars: () => undefined }), ["unknown", 0]);
	const m = machine(), r = await m.load({ entries: [m.list(t - 5 * DAY, [row(1)])] });
	m.server.reply = { ok: true, links: {}, taken: [], ended: [{ tickets: ["MP-1"], at: t - HOUR }] };
	assert.deepEqual([await r.look(), r.cap().claims![0]!.state], [[], "worked"], "one that landed an hour ago");
	m.advance(23 * HOUR); assert.equal((await r.look()).length, 1);
	assert.deepEqual(await of({ asks: () => [ask({ session: "main-1", id: 1 })] }, wait), ["waiting", 0]);
	assert.deepEqual(await of({ asks: () => [ask({ session: "main-1", id: 7 })] }, wait), ["unworked", 1], "a question for another todo");
	assert.deepEqual(await of({ asks: () => [ask({ session: "a-child", id: 7 })] }, wait), ["unknown", 0], "a child's question may be this wait's, for a day");
	assert.deepEqual(await of({ asks: () => undefined }, wait), ["unknown", 0]);
});

test("links are read once from the server; without it they are not known and the main is not asked", async () => {
	const link = "ticket:MP-9", m = machine(), r = await m.load({ entries: [m.list(m.now() - 5 * DAY, [row(1, { metadata: { waitsOn: link } }), row(2, { metadata: { waitsOn: link } })])] });
	m.server.reply = undefined;
	assert.deepEqual([await r.look(), r.cap().claims!.map((c) => c.state)], [[], ["unknown", "unknown"]]);
	m.server.reply = { ok: true, links: { [link]: { state: "open" } }, taken: [], ended: [] };
	assert.deepEqual(await r.look(), [], "asked again two minutes later, not each minute");
	assert.equal(r.cap().claims![0]!.state, "unknown");
	m.advance(2 * MIN); m.asked.length = 0; await r.look();
	assert.deepEqual([m.asked, r.cap().claims!.map((c) => c.state)], [[{ cmd: "claim-facts", sessions: ["main-1"], links: [link] }], ["waiting", "waiting"]]);
	m.advance(MIN); await r.look(); assert.equal(m.asked.length, 1, "nothing changed: not judged again");
	m.server.reply = { ok: true, links: { [link]: { state: "ended" } }, taken: [], ended: [] };
	m.advance(HOUR); assert.deepEqual(await r.look(), []);
	assert.equal(r.cap().claims![0]!.state, "unknown", "it ended, and this main has had no word of it yet");
	m.advance(HOUR); assert.equal((await r.look()).length, 1);
});

test("an ended link counts from the word the main got of it", async () => {
	const m = machine(), link = "ticket:MP-9", r = await m.load({ entries: [m.list(m.now() - 5 * DAY, [row(1, { metadata: { waitsOn: link } })])] });
	m.server.reply = { ok: true, links: { [link]: { state: "ended" } }, taken: [], ended: [] };
	mkdirSync(join(m.w.stateDir, "pool"), { recursive: true });
	writeFileSync(join(m.w.stateDir, "pool", "_sent.json"), JSON.stringify({ [`wake:main-1:${uid(1)}:${link}:landed`]: m.now() - 3 * HOUR }));
	assert.deepEqual([await r.look(), r.cap().claims![0]!.state], [[], "worked"], "a day to take it up");
	m.advance(21 * HOUR); assert.equal((await r.look()).length, 1);
});

test("a running monitor and an armed loop hold their todo; one that ended does not, and a runner that did not write after a sleep is not known", async () => {
	const id = (c: string) => `${c.repeat(8)}-${c.repeat(4)}-4${c.repeat(3)}-8${c.repeat(3)}-${c.repeat(12)}`, m = machine(), t = m.now();
	const job = (c: string, status: string, at: number) => { const dir = join(m.loopsDir, "monitor-v1", id(c)); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "state"), JSON.stringify({ entry: { status } })); utimesSync(join(dir, "state"), at / 1000, at / 1000); };
	writeFileSync(join(m.loopsDir, "loops-main-1.json"), JSON.stringify({ loops: [{ id: "1", waitId: `loop:${id("a")}`, status: "active", expiresAt: t + DAY }, { id: "2", waitId: `loop:${id("b")}`, status: "paused", expiresAt: t + DAY }] }));
	job("c", "running", t); job("d", "completed", t);
	const waits = [`loop:${id("a")}`, `loop:${id("b")}`, `monitor:${id("c")}`, `monitor:${id("d")}`, `monitor:${id("e")}`], r = await m.load({ entries: [m.list(t - 5 * DAY, waits.map((waitsOn, i) => row(i + 1, { metadata: { waitsOn } })))] });
	await r.look();
	assert.deepEqual(r.cap().claims!.map((c) => c.state), ["waiting", "unworked", "waiting", "unworked", "unworked"]);
	m.advance(8 * HOUR); await r.look();
	assert.equal(r.cap().claims![2]!.state, "unknown", "eight hours without a word: asleep, or gone");
	m.advance(2 * MIN); await r.look();
	assert.equal(r.cap().claims![2]!.state, "unworked", "still none after two minutes awake");
});

test("the branch is asked only for a todo about to be shown, at most hourly; a commit within the day is work", async () => {
	const asked: string[] = [], bound = (ref: string) => ({ boundBranch: { repo: "/r", ref } });
	const m = machine({ tip: async (_repo, ref) => (asked.push(ref), ref === "new" ? m.now() - HOUR : ref === "dumb" ? undefined : null) });
	const r = await m.load({ entries: [m.list(m.now() - 5 * DAY, [row(1, { metadata: bound("new") }), row(2, { metadata: bound("gone") }), row(3, { metadata: bound("dumb") }), row(4, { metadata: { ...bound("held"), until: new Date(m.now() + DAY).toISOString() } })])] });
	assert.match((await r.look())[0]!, /: #2 MP-2 \(5 d\)\./);
	assert.deepEqual([asked, r.cap().claims!.map((c) => c.state)], [["new", "gone", "dumb"], ["worked", "unworked", "unknown", "waiting"]]);
	m.advance(3 * MIN); r.a.emit("todo:changed", {}); await r.look();
	assert.deepEqual(asked, ["new", "gone", "dumb", "dumb"], "only the one that did not say");
	const dir = mkdtempSync(join(tmpdir(), "tip-")), git = (...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { env: { ...process.env, GIT_COMMITTER_DATE: "2026-12-20T00:00:00Z" } });
	git("init", "-q", "-b", "main"); git("commit", "-q", "--allow-empty", "-m", "x"); git("branch", "feat/x"); git("update-ref", "refs/remotes/origin/feat/y", "HEAD");
	assert.deepEqual([await branchTip(join(dir, ".git"), "feat/x"), await branchTip(dir, "feat/y"), await branchTip(dir, "feat/z"), await branchTip(join(dir, "none"), "x")], [Date.parse("2026-12-20T00:00:00Z"), Date.parse("2026-12-20T00:00:00Z"), null, null]);
});

test("a todo of another main counts as that main's own file says, and two mains that wait on each other wait on nothing", () => {
	const claims = (...states: string[]) => states.map((state, i) => ({ id: i + 1, uid: uid(i + 21), since: 0, state })) as MainCap["claims"];
	const cap = (session: string, more: Partial<MainCap>): MainCap => ({ v: 1, session, updated: 0, doing: [], ready: [], open: 1, ...more });
	const of = (caps: MainCap[], link = `todo:${uid(21)}`) => elsewhere(caps, "main-1xx", { key: uid(1), id: 1 }, link)?.state, b = "bbbbbbbb-1";
	assert.deepEqual(["worked", "waiting", "unworked", "lead", "unknown"].map((s) => of([cap(b, { claims: claims(s) })])), ["open", "open", "idle", "idle", "unknown"]);
	assert.equal(of([cap(b, { claims: claims("unworked", "worked") })], "todo:bbbbbbbb#2"), "open", "by its number");
	assert.deepEqual([of([]), of([cap(b, { waitTodos: [{ id: 1, uid: uid(21) }] })]), of([cap(b, { waitTodos: [{ id: 1, uid: uid(21) }], claims: [] })]), of([cap(b, { closed: [{ id: 1, uid: uid(21) }] })])], [undefined, "unknown", "idle", "ended"], "no file, an older sb, not started, closed");
	const row1 = (n: number, state: string, on?: string[]) => ({ id: 1, uid: uid(n), since: 0, state, ...(on?.length && { on }) }) as NonNullable<MainCap["claims"]>[number], back = (state: string, ...on: string[]) => cap(b, { claims: [row1(21, state, on)] }), c = (state: string, ...on: string[]) => cap("cccccccc-1", { claims: [row1(31, state, on)] });
	for (const state of ["waiting", "unknown"]) {
		assert.deepEqual([of([back(state, `todo:${uid(1)}`)]), of([back(state, "todo:main-1xx#1")])], ["idle", "idle"], `${state}: it waits on this one`);
		assert.equal(of([back(state, `todo:${uid(31)}`), c(state, `todo:${uid(1)}`)]), "idle", `${state}: a circle of three`);
		assert.equal(of([back(state, `todo:${uid(31)}`), c(state, `todo:${uid(21)}`)]), "idle", `${state}: a circle it only leads to`);
		assert.equal(of([back(state, `todo:${uid(1)}`, `todo:${uid(31)}`), c("worked")]), "open", `${state}: one of two is worked on`);
		assert.equal(of([back(state, `todo:${uid(31)}`), { ...c("worked"), claims: [], closed: [{ id: 1, uid: uid(31) }] }]), "unknown", `${state}: what it waited on has closed; its own main judges that within the hour`);
	}
	assert.deepEqual([of([back("waiting", `todo:${uid(5)}`)]), of([back("unknown", `todo:${uid(5)}`)]), of([back("waiting")]), of([back("unknown")])], ["open", "unknown", "open", "unknown"], "a todo no file names, and a wait on something else");
});

test("two mains whose todos wait on each other, one through a blocker, do not keep each other at not known: both are asked", async () => {
	const m = machine(), at = m.now() - 5 * DAY, a = await m.load({ id: "main-1", entries: [m.list(at, [row(1, { blockedBy: [2] }), row(2, { metadata: { waitsOn: `todo:${uid(3)}` } })])] }), b = await m.load({ id: "main-2", tab: 2, entries: [m.list(at, [row(3, { metadata: { waitsOn: `todo:${uid(1)}` } })], "main-2")] });
	const states = () => [...a.cap().claims!, ...b.cap().claims!].map((c) => c.state);
	assert.deepEqual(await a.look(), [], "main-2 has not judged yet");
	assert.deepEqual(a.cap().claims!.map((c) => [c.state, c.on]), [["unknown", [`todo:${uid(2)}`]], ["unknown", [`todo:${uid(3)}`]]]);
	assert.equal((await b.look()).length, 1);
	m.advance(HOUR);
	assert.equal((await a.look()).length, 1);
	assert.deepEqual(states(), ["unworked", "unworked", "unworked"]);
});

test("git is not asked about a todo whose link is still being looked up, and is once the server knows nothing of it", async () => {
	let tips = 0;
	const m = machine({ tip: async () => (tips++, null) }), link = "todo:bbbbbbbb#7", r = await m.load({ entries: [m.list(m.now() - 5 * DAY, [row(1, { metadata: { waitsOn: link, boundBranch: { repo: "/r", ref: "feat/x" } } })])] });
	m.server.reply = { ok: true, links: { [link]: { state: "open" } }, taken: [], ended: [] };
	await r.look(); assert.deepEqual([tips, r.cap().claims![0]!.state], [0, "waiting"]);
	m.server.reply = { ok: true, links: { [link]: { state: "unknown" } }, taken: [], ended: [] };
	m.advance(HOUR); await r.look(); assert.deepEqual([tips, r.cap().claims![0]!.state], [1, "unknown"]);
});

test("a look that fails says not known and leaves the minute's other looks alone", async () => {
	let broken = false;
	const m = machine({ cars: () => { if (broken) throw new Error("x"); return []; } }), r = await m.load({ entries: [m.list(m.now() - 3 * HOUR, [row(1)])] });
	await r.look(); assert.equal(r.cap().claims!.length, 1);
	broken = true; m.advance(2 * HOUR); await r.bare();
	assert.equal(r.cap().claims, undefined);
	assert.equal(r.a.sent.filter((x) => x.customType === "straw-boss-wrap").length, 1, "the idle nudge comes after it");
	broken = false; m.advance(MIN); await r.look(); assert.equal(r.cap().claims!.length, 1);
});

test("a session that is no main writes no claims, and one that takes over from an older sb reads without them", async () => {
	const m = machine(), r = await m.load({ entries: [m.list(m.now() - 5 * DAY, [row(1)])] });
	await r.look(); assert.equal(r.cap().claims!.length, 1);
	const { claims: _gone, ...older } = r.cap();
	writeCap(m.caps(), { ...older, session: "older" });
	assert.equal(readCaps(m.caps(), m.now()).find((c) => c.session === "older")!.claims, undefined);
});

test("a dialog whose end comes before its start leaves the main askable", async () => {
	const m = machine(), r = await m.load({ entries: [m.list(m.now() - 5 * DAY, [row(1)])] });
	await r.a.fire("ui_prompt_end"); await r.a.fire("ui_prompt_start");
	assert.equal((await r.look()).length, 1);
});

test("a main that took over and never told the old one is asked all the same, and so is one whose handed-over list never came", async () => {
	const m = machine(), r = await m.load({ entries: [{ customType: ENTRY, data: { handoverFrom: "old" } }, m.list(m.now() - 5 * DAY, [row(1)])] });
	assert.equal((await r.look()).length, 1);
	const n = machine(), q = await n.load({ entries: [n.list(n.now() - 5 * DAY, [row(1)])] });
	writeCarry(n.w.stateDir, "main-1", { from: "old", at: n.now() });
	assert.deepEqual(await q.look(), [], "the list may still come");
	n.advance(31 * MIN); assert.equal((await q.look()).length, 1, "the carry has lapsed");
});

test("a server that never answers silences a main for a day by its clock, over a reload too; one short silence writes nothing", async () => {
	const m = machine(), entries = [m.list(m.now() - 5 * DAY, [row(1, { metadata: { waitsOn: "the boss" } })])], none = { asks: () => undefined }, marks = (a: Agent) => a.entries.filter((e) => e.customType === CLAIMS && (e.data as { dark?: unknown }).dark).length;
	const n = machine(none), first = await n.load({ entries });
	for (let h = 0; h < 12; h++) { assert.deepEqual(await first.look(), []); n.advance(HOUR); }
	assert.equal(marks(first.a), 1);
	const again = await n.load({ entries: [...first.a.entries] });
	for (let h = 0; h < 12; h++) { assert.deepEqual(await again.look(), [], `${h}`); n.advance(HOUR); }
	assert.equal((await again.look()).length, 1);
	let up = false;
	const o = machine({ asks: () => (up ? [] : undefined) }), r = await o.load({ entries: [o.list(o.now() - 5 * DAY, [row(1)])] });
	assert.deepEqual(await r.look(), []); up = true; o.advance(2 * MIN);
	assert.deepEqual([(await r.look()).length, marks(r.a)], [1, 0]);
});

test("F107: a clock ten days ahead at the question, then put right, keeps nobody silent: the next one comes a day later", async () => {
	const m = machine(), r = await m.load({ entries: [m.list(m.now() - 5 * DAY, [row(1)])] });
	m.advance(10 * DAY);
	assert.equal((await r.look()).length, 1);
	m.advance(-10 * DAY);
	r.a.entries.push(m.list(m.now(), [row(1), row(2)]));
	for (let h = 0; h < 24; h++) { m.advance(HOUR); assert.deepEqual(await r.look(), [], `${h + 1} h`); } // the first look after the turn is an hour later, and the question counts from there
	m.advance(HOUR);
	assert.match((await r.look())[0]!, /: #2 MP-2 \(1 d\)\./);
});

test("F106: a server that does not answer is asked once at each judging, however long ago it last did, and again at the next", async () => {
	const m = machine(), r = await m.load({ entries: [m.list(m.now() - 5 * DAY, [row(1)])] });
	await r.look(); assert.equal(m.asked.length, 1);
	m.server.reply = undefined;
	for (let i = 0; i < 3; i++) { m.advance(i ? 2 * MIN : 2 * HOUR); m.asked.length = 0; await r.look(); assert.equal(m.asked.length, 1, `${i}`); }
	m.server.reply = { ok: true, links: {}, taken: [], ended: [{ tickets: ["MP-1"], at: m.now() }] };
	m.advance(2 * MIN); await r.look();
	assert.equal(r.cap().claims![0]!.state, "worked", "what it says is taken at once");
	const n = machine(), q = await n.load({ entries: [n.list(n.now() - 5 * DAY, [row(1)])] });
	n.server.reply = undefined; await q.look();
	assert.deepEqual([n.asked.length, q.cap().claims![0]!.state], [1, "unknown"], "one that never answered");
});

/** A real line of the computer, by the clock of `m`. */
function box(m: ReturnType<typeof machine>) {
	const line = lineOf(m.w.stateDir, "box2", {}, m.now), by = (session: string): Caller => ({ session, pid: process.pid, name: session, owns: (h) => h === session });
	const turn = { what: "suite", key: "suite", est: { low: 10 * MIN, high: 20 * MIN }, cap: 30 * MIN, tier: "normal" as const, head: "" };
	return { line,
		enter: (session: string, todo?: string) => line.change((t) => joinLine(t, "box2", { ...turn, key: session, session, ...(todo && { todo }) }, by(session), m.now()))!.done.id,
		begin: (session: string, id: string) => line.change((t) => startTurn(t, "box2", by(session), id, m.now())), leave: (session: string, id: string) => line.change((t) => endTurn(t, "box2", by(session), id, "done", m.now())) };
}
test("R1: a todo or its main with a place in a resource line, waiting or running, is worked; a turn of another main is not; tested on the line's own files", async () => {
	const m = machine(), old = [m.list(m.now() - 5 * DAY, [row(1), row(2)])], { line, enter, begin, leave } = box(m);
	const mine = await m.load({ entries: old }), other = await m.load({ id: "main-2", tab: 2, entries: [m.list(m.now(), [row(9)], "main-2")] }), states = () => mine.cap().claims!.map((c) => c.state);
	await other.look();

	const theirs = enter("main-2", uid(1));
	begin("main-2", theirs);
	assert.deepEqual([(await mine.look()).length, states()], [1, ["unworked", "unworked"]], "another main has the turn");
	const place = enter("main-1");
	assert.deepEqual([line.look().waiters.length, line.look().holders.length], [1, 1]);
	m.advance(2 * MIN); await mine.look();
	assert.deepEqual(states(), ["worked", "worked"], "it waits behind that turn");
	leave("main-2", theirs); begin("main-1", place);
	m.advance(2 * MIN); await mine.look();
	assert.deepEqual([line.look().holders[0]!.entry!.state, states()], ["held", ["worked", "worked"]], "it has the turn");
	leave("main-1", place);
	m.advance(2 * MIN); await mine.look();
	assert.deepEqual(states(), ["worked", "worked"], "its end gives a day");
	m.advance(DAY); await mine.look();
	assert.deepEqual(states(), ["unworked", "unworked"]);
	const child = enter("a-child", uid(2));
	m.advance(2 * MIN); await mine.look();
	assert.deepEqual(states(), ["unworked", "worked"], "a subagent's, for the todo it names");
	begin("a-child", child); leave("a-child", child);
});

test("F201: what a main can neither start nor wait for goes to the project's lead by name, and to the tower where there is none or it leads itself", async () => {
	for (const [who, word] of [[undefined, /call_tower \{why: "blocked"/], ["main-1", /call_tower \{why: "blocked"/], ["main-9", /call_peer \{to: "lead"/]] as const) {
		const m = machine(), r = await m.load({ entries: [m.list(m.now() - 5 * DAY, [row(1)])] }), at = leadProject(r.a.cwd ?? process.cwd());
		assert.ok(at.ok);
		writeFileSync(join(m.w.stateDir, "config.json"), JSON.stringify({ pool: { enabled: false } })); // with the pool on it is given back there
		const seat = who && takeLock(join(m.w.stateDir, "leads", at.project), "main", { train: who, step: 0 });
		assert.match((await r.look())[0]!, word, who ?? "nobody");
		if (seat && seat.ok) seat.release();
	}
});

test("F208: an entry that only stays for a word to its session is no place in the line", async () => {
	const m = machine(), { line, enter, begin } = box(m), r = await m.load({ entries: [m.list(m.now() - 5 * DAY, [row(1)])] });
	begin("main-2", enter("main-2"));
	const id = enter("main-1");
	const left = (ago: number) => line.change((t) => t.put({ ...t.find(id)!.entry, left: m.now() - ago, news: "a word" }));
	left(5 * MIN); await r.look();
	assert.deepEqual([line.look().waiters[0]!.parted, r.cap().claims![0]!.state], [undefined, "worked"], "its place is kept for 15 minutes");
	left(20 * MIN); m.advance(2 * MIN);
	assert.equal((await r.look()).length, 1);
	assert.deepEqual([line.look().waiters[0]!.parted, r.cap().claims![0]!.state], [true, "unworked"]);
});

test("F206: a main's own place counts for the todo it names, one that names none for all of them, and each for a week, waiting or with the turn", async () => {
	for (const turn of [false, true]) for (const named of [true, false]) {
		const m = machine(), { enter, begin } = box(m), r = await m.load({ entries: [m.list(m.now() - 5 * DAY, [row(1), row(2)])] }), states = () => r.cap().claims!.map((c) => c.state), what = `${turn ? "the turn" : "waiting"}, ${named ? "for #1" : "for none"}`;
		if (!turn) begin("main-2", enter("main-2"));
		const id = enter("main-1", named ? uid(1) : undefined);
		if (turn) begin("main-1", id);
		const first = await r.look();
		assert.deepEqual([states(), first.length], [["worked", named ? "unworked" : "worked"], named ? 1 : 0], what);
		if (named) assert.doesNotMatch(first[0]!, /#1/);
		m.advance(6 * DAY); assert.deepEqual(await r.look(), [], what);
		m.advance(DAY);
		const [late] = await r.look();
		assert.match(late!, named ? /week: #1 MP-1 \(its place in a line, 7 d\)\./ : /a day: #1 MP-1 \(12 d\), #2 MP-2 \(12 d\)\./, what);
		for (let d = 0; d < 5; d++) { m.advance(DAY); assert.deepEqual(await r.look(), [], "once"); }
	}
});

test("F205: the end of a turn gives its todo a day, a subagent's too, and the end of one that names none gives all of them one", async () => {
	for (const [session, todo, left] of [["main-1", uid(1), ["worked", "unworked"]], ["main-1", undefined, ["worked", "worked"]], ["a-child", uid(1), ["worked", "unworked"]], ["main-2", uid(1), ["unworked", "unworked"]]] as const) {
		const m = machine(), { enter, begin, leave } = box(m), r = await m.load({ entries: [m.list(m.now(), [row(1), row(2)])] }), states = () => r.cap().claims!.map((c) => c.state), what = `${session}, ${todo ? "for #1" : "for none"}`;
		const other = await m.load({ id: "main-2", tab: 2, entries: [m.list(m.now(), [row(9)], "main-2")] });
		m.advance(23 * HOUR); await other.look(); await r.look();
		const id = enter(session, todo); begin(session, id);
		m.advance(2 * HOUR); await r.bare(); r.a.sent.splice(0);
		leave(session, id); m.advance(MIN); await r.look();
		assert.deepEqual(states(), left, what);
		m.advance(DAY - 2 * MIN); await r.look(); assert.equal(states()[0], left[0], what);
		m.advance(HOUR); await r.look(); assert.deepEqual(states(), ["unworked", "unworked"], what);
	}
});

test("F205: the end of a heavy command gives a day, over a reload and to a successor too; a main that runs one each hour still hears of a todo after a week", async () => {
	const m = machine(), table = openTable({ dir: heavyDirOf(lockDirOf(m.w.stateDir)), now: m.now, slots: () => ({ total: 1, inForce: 1, level: "green" }) });
	const run = () => table.ticket({ session: "main-1", name: "x", label: "suite", class: "test", tier: "normal", head: "" }).try().held!;
	let r = await m.load({ entries: [m.list(m.now() - 25 * HOUR, [row(1)])] });
	const state = () => r.cap().claims![0]!.state, again = async () => { r = await m.load({ entries: [...r.a.entries] }); };
	let held = run(); await r.look(); assert.equal(state(), "worked");
	held.release(); m.advance(MIN);
	assert.deepEqual([await r.look(), state()], [[], "worked"]);
	await again(); m.advance(HOUR); assert.deepEqual([await r.look(), state()], [[], "worked"], "a reload");
	const kept = recordOf(claimHistory()(r.a.entries.map((e) => ({ type: "custom", ...e })), m.now()));
	assert.equal(kept.ran, m.now() - HOUR);
	const heir = claimHistory()([{ type: "custom", customType: CLAIMS, data: { carried: { from: "main-1", ...kept } }, ...m.stamped() }], m.now());
	assert.equal(heir.ran, kept.ran);
	held = run(); await r.look(); await r.a.fire("session_shutdown"); held.release();
	await again(); m.advance(HOUR); assert.deepEqual([await r.look(), state()], [[], "worked"], "one that ran when the session ended");
	m.advance(23 * HOUR); assert.equal((await r.look()).length, 1);

	const n = machine(), often = openTable({ dir: heavyDirOf(lockDirOf(n.w.stateDir)), now: n.now, slots: () => ({ total: 1, inForce: 1, level: "green" }) }), q = await n.load({ entries: [n.list(n.now(), [row(1)])] });
	let first: number | undefined;
	for (let h = 1; h <= 9 * 24 && first === undefined; h++) {
		const x = often.ticket({ session: "main-1", name: "x", label: "suite", class: "test", tier: "normal", head: "" }).try().held!;
		await q.bare(); n.advance(MIN); x.release();
		if ((await q.look()).length) first = h;
		n.advance(HOUR - MIN);
	}
	assert.equal(first, 7 * 24 + 1, "a week after its last change");
	assert.ok(q.a.entries.filter((e) => e.customType === CLAIMS && "ran" in (e.data as object)).length <= 7 * 24 + 1, "one word an hour at most in the session's file");
});
