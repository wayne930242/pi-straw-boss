import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { Taken } from "../src/claims.ts";
import { slipsOf } from "../src/server/carplace.ts";
import { claimsReply } from "../src/server/claimops.ts";
import type { LinkWait } from "../src/server/linkwaits.ts";
import { slotOf, type Slot } from "../src/server/record.ts";
import { callControl } from "../src/server/socket.ts";
import { towerDir } from "../src/server/towerstore.ts";
import type { CarFile, StateEntry } from "../src/train/cars.ts";
import { ServerWorld } from "./server-world.ts";

// What the sb server answers a main's own look (src/server/claimops.ts, docs/specs/2026-12-24-claims.md): the state of the links its todos wait on, and R9's link waits that were taken and then left.

let root = "", slot: Slot;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "psb-claimops-"));
	slot = slotOf(join(root, "state"), { HOME: join(root, "home"), PI_CODING_AGENT_DIR: join(root, "agent") });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const T = Date.parse("2026-12-22T00:00:00Z"), iso = (ms: number) => new Date(ms).toISOString(), head = (c: string) => c.repeat(40);
const by = { role: "main" as const, session: "integ", name: "integrator" };
const car = (c: string, ...states: Partial<StateEntry>[]): CarFile => ({ v: 1, project: "acme", app: "web", car: { tickets: ["T-1"], branch: "fix", head: head(c) }, coordinator: "coord", states: states.map((s) => ({ state: "received", at: iso(T), by, ...s }) as StateEntry) });
const facts = async (cars: CarFile[] | undefined, links: string[], sessions = ["s-1"], caps?: string[]) => claimsReply({ slot, cars: () => cars, ...(caps && { caps: () => caps }) }, { cmd: "claim-facts", sessions, links } as never) as Promise<{ ok: boolean; error?: string; links: Record<string, unknown>; taken: unknown[] }>;

test("a car on its way is open, one that came back or landed ended at its own time; what the server knows nothing of is unknown, never open", async () => {
	const cars = [car("a", {}), car("b", {}, { state: "returned", at: iso(T + 5), reason: "tests are red" })], [a, b, c] = ["a", "b", "c"].map((x) => `car:${head(x).slice(0, 12)}`) as [string, string, string];
	const r = await facts(cars, [a, b, c, "train:2026-12-22-a", "ticket:T-1", "todo:t_aaaaaaaaaa", "todo:12345678#3"]);
	assert.deepEqual(r, { ok: true, taken: [], ended: [], links: {
		[a]: { state: "open" }, [b]: { state: "ended", at: T + 5 }, [c]: { state: "unknown" }, "train:2026-12-22-a": { state: "unknown" }, "ticket:T-1": { state: "open" }, "todo:t_aaaaaaaaaa": { state: "unknown" }, "todo:12345678#3": { state: "unknown" },
	} });
	assert.deepEqual((await facts(undefined, [a])).links, { [a]: { state: "unknown" } }, "a server that still starts has no cars yet");
	assert.deepEqual((await facts([car("a", {}), { ...car("a", {}), app: "api" }], [a])).links, { [a]: { state: "unknown" } }, "two cars of one head");
});

test("R9: a taken wait goes to the one who took it here, or to the one who raised it, dated by the last word in its thread; no other state, no other session and no word of the teammate's", async () => {
	const wait = (n: number, more: Partial<LinkWait>): LinkWait => ({ n, dir: "in", kind: "wait", team: "t1", device: "d1", label: "box", short: "d1", owner: "", what: "SECRET what", text: "SECRET text", since: T, at: T, state: "taken", wait: `w${n}`, ...more }) as LinkWait;
	const me = { id: "s-1", name: "me" }, entries = [
		wait(1, { claimedBy: me }), wait(2, { claimedBy: me, noted: T + 9 }), wait(3, { claimedBy: { id: "s-2", name: "other" } }), wait(4, { claimedBy: me, state: "done" }), wait(5, { claimedBy: me, state: "told" }),
		wait(6, { dir: "out", raiser: me, claimedBy: { id: "far", name: "far" } }), wait(7, { dir: "out", raiser: me, at: T + 1 }), wait(8, { kind: "notice", re: 6, since: T + 7, state: "done" }), wait(9, { dir: "out", raiser: me, state: "open" }), wait(10, { claimedBy: { id: "old-1", name: "me before" } }),
	];
	const dir = towerDir(slot, "wA");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "service.json"), JSON.stringify({ v: 1, workspace: "wA", label: "Alpha", id: "sb-tower-wa", name: "tower", pane: "wA:p0", tab: "wA:t0", created: iso(T), seq: 1 }));
	writeFileSync(join(dir, "linkwaits.json"), JSON.stringify({ v: 1, next: 11, entries }));
	const row = (n: number, side: string, at: number) => ({ id: `L${n}`, key: `wA:L${n}`, side, label: "box", at, ...(side === "raiser" && { device: "d1" }) }), r = await facts([], []);
	assert.deepEqual(r.taken, [row(1, "holder", T), row(2, "holder", T + 9), row(6, "raiser", T + 7), row(7, "raiser", T + 1)]);
	assert.doesNotMatch(JSON.stringify(r), /SECRET/);
	assert.deepEqual((await facts([], [], ["s-1", "old-1"])).taken.length, 5, "a successor asks for its predecessor's too");
	// F102: what the holder can say, and which waits the asking session can withdraw itself.
	assert.deepEqual((await facts([], [], ["new-1", "s-1"])).taken.map((t) => (t as Taken).device), [undefined, undefined, undefined, undefined], "its predecessor raised them: only that session's name takes them back");
	const said = async (more: Partial<LinkWait>, caps?: string[]) => { writeFileSync(join(dir, "linkwaits.json"), JSON.stringify({ v: 1, next: 2, entries: [wait(1, { claimedBy: me, ...more })] })); return ((await facts([], [], ["s-1"], caps)).taken[0] as Taken).say; };
	assert.deepEqual([await said({}), await said({}, []), await said({}, ["tower.note"]), await said({}, ["tower-reply"])], [undefined, undefined, undefined, "answer"], "an older sb there takes no note");
	assert.deepEqual([await said({ wait: undefined }), await said({ kind: "approval" }), await said({ kind: "reply" }), await said({ kind: "notice" })], ["answer", "answer", "close", "close"]);
});

test("the cars of the asking main that ended in the last three days come along, each at its own time", async () => {
	const ended = [car("a", {}, { state: "landed", at: iso(T) }), car("b", {}, { state: "returned", at: iso(T + 5), reason: "red" }), car("c", {}), { ...car("d", {}, { state: "landed", at: iso(T) }), coordinator: "another" }];
	assert.deepEqual((await facts(ended, [], ["coord", "s-1"]) as { ended?: unknown }).ended, [{ tickets: ["T-1"], at: T }, { tickets: ["T-1"], at: T + 5 }]);
});

test("another command is not its own; a request that is no such question is refused", async () => {
	assert.equal(claimsReply({ slot, cars: () => [] }, { cmd: "owner" } as never), undefined);
	for (const [sessions, links] of [[[], []], [["../x"], []], [["s-1"], ["not a link"]], [["s-1"], ["car:"]], [["s-1"], [1]], [["s-1"], "car:abcdef1"], [["s-1"], Array(201).fill("ticket:T-1")], [Array(17).fill("s-1"), []]])
		assert.deepEqual(await facts([], links as string[], sessions as string[]), { ok: false, error: "sb: claim-facts takes sessions, and at most 200 links" }, JSON.stringify([sessions, links]).slice(0, 60));
});

test("the sb server answers it over its control socket", async () => {
	const w = new ServerWorld();
	try {
		await w.start();
		const r = w.record()!;
		assert.deepEqual((await callControl(r.socket, r.secret, { cmd: "claim-facts", sessions: ["s-1"], links: ["ticket:T-1"] }, 5000)).reply, { ok: true, links: { "ticket:T-1": { state: "open" } }, taken: [], ended: [], flying: [] });
	} finally { await w.close(); }
});

test("what flies: a slip nobody answered and a car that rides, by the todo whoever sent it and by the ticket of the asking main's own; not one that landed or came back; a start that cannot say says so", async () => {
	const lives = (...c: CarFile[]) => c.map((file) => ({ project: "acme", key: "", file })), todo = (n: string) => `t_aaaaaaaaa${n}`;
	const slips = (files: CarFile[], forwards: object[] = []) => slipsOf(lives(...files), forwards as never), of = async (list: ReturnType<typeof slips> | undefined, sessions = ["coord"]) => (await (claimsReply({ slot, cars: () => [], slips: () => list }, { cmd: "claim-facts", sessions, links: [] } as never) as Promise<{ flying?: unknown }>)).flying;
	const waits = { from: "coord", at: T, slips: [{ app: "web", branch: "x", head: head("e"), tickets: ["T-9"], todo: todo("b") }] };
	assert.deepEqual(await of(slips([{ ...car("a", {}), todo: todo("a") } as CarFile, car("b", {}, { state: "landed", at: iso(T) }), { ...car("c", {}, { state: "returned", at: iso(T + 5), reason: "red" }), app: "api" }], [waits])), [{ todos: [todo("a")], tickets: ["T-1"] }, { todos: [todo("b")], tickets: ["T-9"] }]);
	assert.deepEqual(await of(slips([{ ...car("a", {}), todo: todo("a") } as CarFile]), ["another"]), [{ todos: [todo("a")], tickets: [] }]);
	assert.equal(await of(undefined), undefined);
	assert.deepEqual(await of([{ from: "coord", app: "web", branch: "x", head: head("e"), tickets: ["T-1"], at: T, unread: true }]), [{ todos: [], tickets: ["T-1"] }], "how it ended is not known: it may still ride");
});

test("park-links refuses a pause that would drop a wait with a teammate's device; a report's question about its links closes nothing, so it is not refused", async () => {
	const dir = towerDir(slot, "w1"); mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "linkwaits.json"), JSON.stringify({ v: 1, next: 2, entries: [{ n: 1, dir: "out", kind: "wait", team: "t1", device: "d1", label: "box", short: "d1", owner: "", what: "x", text: "", since: T, at: T, state: "taken", wait: "w1", raiser: { id: "s-1", name: "me" } }] }));
	const ask = async (more: object = {}, session = "s-1") => (await claimsReply({ slot, cars: () => [] }, { cmd: "park-links", sessions: [session], links: [], ...more } as never))!.refusal;
	assert.match(String(await ask()), /L1/); assert.equal(await ask({ box: true }), undefined); assert.equal(await ask({}, "s-2"), undefined);
});
