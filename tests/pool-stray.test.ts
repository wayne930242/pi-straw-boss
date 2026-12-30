import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { Value } from "typebox/value";
import { peerParameters } from "../src/callpeer.ts";
import { callTowerParameters } from "../src/link/waitcall.ts";
import { selectMains } from "../src/peertargets.ts";
import { type Dispatched, newDispatch, withOffer } from "../src/pool/dispatch.ts";
import { current, poolMark } from "../src/pool/fence.ts";
import { handOnClaims, holdsFor } from "../src/pool/lineage.ts";
import type { Item } from "../src/pool/rule.ts";
import { claimItem, finishItem, postItem, postItemOnce, readItem, returnItem, storeDir, updateItem } from "../src/pool/store.ts";
import { strayWord } from "../src/pool/stray.ts";
import { HOUR, type Main, main, MIN, scene, type Scene } from "./car-scene.ts";
import { COORD } from "./train-car-rig.ts";

// What a main whose todo came back is told of its pool item (src/pool/stray.ts), for each state of the item and each reader: that the sentence is true, and that the call it names is accepted (docs/specs/2026-12-23-car-settle.md, "Work whose
// holder has left").

const scenes: Scene[] = [], Z = "sess-second-1", HEIR = "sess-rot-1";
afterEach(() => scenes.splice(0).forEach((t) => t.w.done()));

/** An item that X claimed as its todo `id`; `reader` is who is told, of the todo with X's first `uid`. */
interface Case { t: Scene; x: Main; item: string; id: number; uid: string; reader: Main; /** The session the claim is taken under. */ who?: string }
const change = (c: Case, fn: (it: Item) => Item) => void updateItem(c.t.w.stateDir, c.t.key, c.item, undefined, fn);
const it = (c: Case) => readItem(c.t.w.stateDir, c.t.key, c.item)!;
const back = (c: Case, n = 1) => { c.t.w.tick(MIN); returnItem(c.t.w.stateDir, c.t.key, c.item, { n, now: c.t.w.now(), why: "its car came back" }); };
const finish = (c: Case, n = 1) => { c.t.w.tick(MIN); finishItem(c.t.w.stateDir, c.t.key, c.item, { n, now: c.t.w.now() }); };
const claimedBy = async (c: Case, id = Z) => { await (await main(c.t, id)).claim(c.item); };
const again = async (c: Case) => { back(c); await c.x.claim(c.item); };
const drop = (c: Case) => change(c, (x) => ({ ...x, state: "dropped", history: [...x.history, { at: c.t.w.now(), what: "dropped", by: "boss", why: "not wanted" }] }));
/** X rotates, and its heir has the list. */
const rotate = async (c: Case) => {
	c.x.record({ handedOver: { at: c.t.w.now(), to: HEIR, rotated: true } }); c.t.heirs[c.x.id] = HEIR;
	const heir = await main(c.t, HEIR);
	await heir.call({ action: "import", session: c.x.file });
	return heir;
};
const heirReads = async (c: Case) => { c.reader = await rotate(c); };
/** The record as another writer leaves it: ttt, or a crash. */
const record = (c: Case, fn: (r: any) => unknown) => { const file = join(storeDir(c.t.project), "records", `${c.item}.json`), next = fn(JSON.parse(readFileSync(file, "utf8"))); writeFileSync(file, typeof next === "string" ? next : JSON.stringify(next)); };
const ticket = (c: Case) => record(c, (r) => ({ ...r, remote: { source: "linear", target: "MP", id: "MP-1", created: "2026-12-01T00:00:00Z", cache: { type: "unstarted" } } }));
const dispatched = (t: Scene) => postItemOnce(t.w.stateDir, withOffer(newDispatch({ event: "e1", requester: { id: "sess-asks-1" }, tower: "sb-tower-wa", body: "T-15 the fix", cwd: t.project, project: t.project, now: t.w.now(), uid: "t_abcdefghij" }), { to: COORD, at: t.w.now(), by: "sb", dlv: "d1", tower: "sb-tower-wa" })).item.id;
const standing = (t: Scene) => postItem(t.w.stateDir, { project: t.project, task: { subject: "T-15 the fix" }, by: "boss", now: t.w.now(), every: HOUR }).id;
const offerTo = (c: Case, to: string) => change(c, (x) => withOffer(x as Dispatched, { to, at: c.t.w.now(), by: "run", dlv: "d2", tower: "sb-tower-wa" }));

/**
 * What the words say, and so what must hold. `rework`: nothing is said, the copy may be worked on. `claim`: the call is accepted, and the copy it gives may be worked on. `leave`: the copy is stale, no claim is accepted, and to delete it changes
 * nothing of the item. `newer`: the reader holds the item in another copy. `heir`: the work is with the session the reader handed over to, and nothing is to be deleted.
 */
type Says = "rework" | "claim" | "leave" | "newer" | "heir";
const rows: [state: string, reader: string, says: Says, words: RegExp | undefined, make: (c: Case) => unknown, post?: (t: Scene) => string][] = [
	["open", "its last holder", "claim", /is on offer again/, (c) => back(c)],
	["open", "the heir of its last holder", "claim", /is on offer again/, async (c) => { await heirReads(c); back(c); }],
	["open", "its last holder, which handed over", "heir", /went on to sess-rot-1/, async (c) => { await rotate(c); back(c); }],
	["open, directed at another main", "its last holder", "leave", /open again, but not yours to claim now/, (c) => { back(c); change(c, (x) => ({ ...x, for: { session: Z, until: c.t.w.now() + HOUR } })); }],
	["open, directed at its last holder", "that one's heir", "claim", /is on offer again/, async (c) => { await heirReads(c); back(c); change(c, (x) => ({ ...x, for: { session: COORD, until: c.t.w.now() + HOUR } })); c.who = COORD; }],
	["open, blocked until later", "its last holder", "leave", /not yours to claim now/, (c) => { back(c); change(c, (x) => ({ ...x, until: c.t.w.now() + HOUR })); }],
	["open, a person's", "its last holder", "leave", /not yours to claim now/, (c) => { back(c); record(c, (r) => ({ ...r, local: { ...r.local, for: { user: "alice" } } })); }],
	["offered: with its tower", "its last holder", "leave", /is with its tower again, which places it/, (c) => back(c), dispatched],
	["offered to another main", "its last holder", "leave", /is with its tower again/, (c) => { back(c); offerTo(c, Z); }, dispatched],
	["offered to the reader", "its last holder", "claim", /is on offer again/, (c) => { back(c); offerTo(c, COORD); }, dispatched],
	["offered to its last holder", "that one's heir", "claim", /is on offer again/, async (c) => { await heirReads(c); back(c); offerTo(c, COORD); c.who = COORD; }, dispatched],
	["open, standing, its run done", "who did it", "rework", undefined, (c) => finish(c), standing],
	["open, standing, a later run done by another main", "who had a run before", "leave", /was finished by sess-second-1/, async (c) => { finish(c); c.t.w.tick(2 * HOUR); await claimedBy(c); finish(c, 2); }, standing],
	["claimed", "its holder", "rework", undefined, () => {}],
	["claimed, still under the old session", "the heir of its holder", "rework", undefined, heirReads],
	["claimed, moved to the heir", "the heir of its holder", "rework", undefined, async (c) => { await heirReads(c); handOnClaims(c.t.w.stateDir, c.x.id, HEIR, c.t.w.now()); }],
	["claimed, still under the old session", "its forebear", "heir", /went on to sess-rot-1/, rotate],
	["claimed, moved to the heir", "its forebear", "heir", /went on to sess-rot-1/, async (c) => { await rotate(c); handOnClaims(c.t.w.stateDir, c.x.id, HEIR, c.t.w.now()); }],
	["claimed", "its holder, of an older copy", "newer", /you hold its pool item .* in a newer copy/, again],
	["claimed", "another main", "leave", /is with sess-second-1 now/, async (c) => { back(c); await claimedBy(c); }],
	["claimed by a main that handed it on", "another main", "leave", /is with sess-second-1 now.*"of":"sess-second-2"/, async (c) => { back(c); const z = await main(c.t, Z); await z.claim(c.item); z.record({ handedOver: { at: c.t.w.now(), to: "sess-second-2", rotated: true } }); }],
	["claimed by a script", "another main", "leave", /is with script:nightly now/, async (c) => { back(c); await claimedBy(c); change(c, (x) => ({ ...x, claim: { ...x.claim!, by: "script:nightly" } })); }],
	["claimed by another main", "a main that handed over", "leave", /is with sess-second-1 now/, async (c) => { await rotate(c); back(c); await claimedBy(c); }],
	["claimed by a person", "another main", "leave", /is with user alice now/, (c) => { back(c); record(c, (r) => ({ ...r, local: { ...r.local, state: "claimed", holder: { kind: "user", user: "alice" } } })); }],
	["sent to a device", "another main", "leave", /is with device k3f9qa now/, (c) => { back(c); change(c, (x) => ({ ...x, state: "sent", away: { device: "d".repeat(64), label: "k3f9qa", at: c.t.w.now(), acked: c.t.w.now(), pushId: "p" } as never })); }],
	["done", "who did it", "rework", undefined, (c) => finish(c)],
	["done", "the heir of who did it", "rework", undefined, async (c) => { finish(c); await heirReads(c); }],
	["done", "who did it, and handed over", "heir", /went on to sess-rot-1/, async (c) => { finish(c); await rotate(c); }],
	["done", "who did it in a newer copy", "leave", /you finished its pool item .* in a newer copy/, async (c) => { await again(c); finish(c, 2); }],
	["done", "another main", "leave", /was finished by sess-second-1/, async (c) => { back(c); await claimedBy(c); finish(c, 2); }],
	["dropped", "its holder", "leave", /was dropped \(not wanted\)/, drop],
	["dropped", "its last holder", "leave", /was dropped \(not wanted\)/, (c) => { back(c); drop(c); }],
	["dropped", "the heir of its holder", "leave", /was dropped \(not wanted\)/, async (c) => { await heirReads(c); drop(c); }],
	["dropped, of a ticket", "its last holder", "leave", /was dropped \(not wanted\)/, (c) => { back(c); ticket(c); drop(c); }],
	["unreadable", "its holder", "rework", undefined, (c) => record(c, () => "{ torn")],
];
/** Whom the words ask it to tell of the car, in order, by calls that the tools take. */
const told = (said = "", me: string) => [...said.matchAll(/(call_peer|call_tower) (\{.*?\})/g)].map(([, tool, json]) => {
	const args = JSON.parse(json!) as { of: string };
	assert.ok(Value.Check(tool === "call_peer" ? peerParameters() : callTowerParameters(false), args), json);
	if (tool === "call_tower") return "tower";
	const mains = [Z, "sess-second-2", HEIR].map((id) => ({ id, name: id, tab: { id: `tab ${id}`, label: id } })), hit = selectMains(args.of, mains, new Map(), me, () => []);
	assert.ok(hit !== "ambiguous" && hit.length === 1, json);
	return hit[0]!.id;
});
for (const [state, who, says, words, make, post] of rows) test(`${state}; ${who} reads: ${says}`, async () => {
	const t = await scene(), item = (scenes.push(t), post ? post(t) : t.post("T-15 the fix")), x = await main(t), id = await x.claim(item), c: Case = { t, x, item, id, uid: x.task(id).uid!, reader: x };
	x.record(); await make(c);
	const { reader } = c, dir = t.w.stateDir, said = strayWord(dir, c.uid, reader.id, t.w.now()), mark = poolMark(reader.task(id))!, may = (m = mark) => current(dir, it(c), m, reader.id);
	const take = () => claimItem(dir, t.key, item, { by: reader.id, who: c.who ?? reader.id, now: t.w.now(), uids: new Set(reader.tasks().flatMap((y) => y.uid ?? [])) }), was = JSON.stringify(it(c));
	assert.equal(says === "rework", said === undefined, said ?? "nothing was said");
	if (words) assert.match(said ?? "", words);
	assert.doesNotMatch(strayWord(dir, c.uid, reader.id, t.w.now(), false) ?? "", /delete/, "a list without the todo is told to delete nothing");
	assert.deepEqual(told(said, reader.id), says === "heir" ? [HEIR, "tower"] : says !== "leave" || /^dropped/.test(state) || /newer copy/.test(who) ? [] : /^claimed by a main/.test(state) ? ["sess-second-2", "tower"] : it(c).claim?.by === Z ? [Z, "tower"] : ["tower"]);
	if (says === "rework") return void assert.equal(may(), true);
	assert.equal(/delete this/.test(said!), says !== "heir");
	assert.equal(/do not rework it/.test(said!), says === "leave");
	if (says === "heir") return void assert.ok(it(c).state === "open" || holdsFor(dir, (it(c).claim ?? it(c).last)!.by!, HEIR));
	assert.equal(may(), false, "the copy is stale");
	if (says === "leave") assert.ok("refusal" in take());
	if (says === "claim") {
		assert.deepEqual(JSON.parse(/pool (\{.*?\})/.exec(said!)![1]!), { action: "claim", item });
		const got = take();
		assert.ok(!("refusal" in got), "refusal" in got ? got.refusal : "");
		await reader.call({ action: "import", path: got.file, append: true });
	}
	if (says !== "leave") assert.equal(may(poolMark(reader.tasks().at(-1)!)!), true, "the copy it is sent to may be worked on");
	const before = says === "claim" ? JSON.stringify(it(c)) : was;
	await reader.call({ action: "delete", id });
	assert.equal(JSON.stringify(it(c)), before, "to delete the old copy changes nothing of the item");
});

test("a todo that its main moved to the pool: the item is on offer to that main too", async () => {
	const t = await scene(), item = (scenes.push(t), postItem(t.w.stateDir, { project: t.project, task: { subject: "T-15 the fix", uid: "t_abcdefghij" }, by: `session:${COORD}`, now: t.w.now() }).id);
	assert.match(strayWord(t.w.stateDir, "t_abcdefghij", COORD, t.w.now())!, new RegExp(`${item} is on offer`));
	assert.ok(!("refusal" in claimItem(t.w.stateDir, t.key, item, { by: COORD, now: t.w.now() })));
});

test("known limit: nothing is said of a ticket's record", async () => {
	const t = await scene(), item = (scenes.push(t), t.post("T-15 the fix")), x = await main(t), id = await x.claim(item), c: Case = { t, x, item, id, uid: x.task(id).uid!, reader: x };
	back(c); ticket(c);
	assert.equal(it(c).source?.id, "MP-1");
	assert.equal(strayWord(t.w.stateDir, c.uid, x.id, t.w.now()), undefined);
});
