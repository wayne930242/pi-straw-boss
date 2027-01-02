import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { waitAlertSince } from "../gui/attention.ts";
import type { BackReport } from "../gui/autoback.ts";
import { readAuto } from "../src/autostate.ts";
import type { Net } from "../src/net.ts";
import { releaseParked } from "../src/server/autotower.ts";
import { callControl } from "../src/server/socket.ts";
import { addCardWait, addWait, type Entry, loadMemory, memorySummary, updateMemory } from "../src/server/towermemory.ts";
import { checkCard } from "../src/server/waitcard.ts";
import { pressRequest } from "../src/server/waitpress.ts";
import { type El, page, sessionGlobals } from "./fake-dom.ts";
import type { Running } from "./server-world.ts";
import { TowerWorld } from "./tower-world.ts";

// The handback at the end of auto mode, across workspaces (boss 2026-12-22: 「這張決策卡沒有隨著 boss auto off 帶回來給我」): auto mode is ended from a pi of Beta, and a card of Alpha that still waits for the boss, one an earlier
// return list named included, comes back to him once per handback. The marks `parked` and `listed` keep a card silent, so a card that carries one and is on no list reaches him nowhere. Fixtures only: no card, state, or page of a
// real computer is read.

sessionGlobals();
Object.defineProperty(globalThis, "navigator", { value: { platform: "Linux" }, configurable: true });
Object.assign(globalThis, { requestAnimationFrame: (run: () => void) => run(), innerWidth: 1000 });
const { mountBack } = await import("../gui/autoback.ts");

let world: TowerWorld;
beforeEach(() => {
	world = new TowerWorld();
	world.setFlag(true);
	world.env.LANG = "en_US.UTF-8";
});
afterEach(() => world.close());

type Reply = Record<string, unknown> & { ok: boolean; error?: string };
const TOWERS = [["wA", "Alpha"], ["wB", "Beta"]] as const;
/** The pi of Beta the boss types `/boss auto` in. */
const BETA = { name: "beta-main", session: "main-b", pane: "wB:p1", pid: 42 };
const ask = (s: Running, cmd: Record<string, unknown>) => callControl(s.handle.endpoint, world.record()!.secret, cmd as { cmd: string }).then((x) => x.reply as Reply);
const stand = async (s: Running, workspace: string) => assert.equal((await ask(s, { cmd: "ensure-tower", workspace })).ok, true);
const setup = async () => {
	const s = await world.start();
	await s.handle.ready;
	for (const [ws] of TOWERS) await stand(s, ws);
	return s;
};
const autoOn = async (s: Running) => {
	const staged = await ask(s, { cmd: "auto-on", ...BETA });
	assert.equal((await ask(s, { cmd: "auto-confirm", id: (staged.pending as { id: string }).id, ...BETA })).ok, true);
};
/** `/boss auto off` typed in Beta: the text it prints. */
const autoOff = async (s: Running) => {
	const done = await ask(s, { cmd: "auto-off", ...BETA });
	assert.deepEqual([done.ok, done.changed], [true, true]);
	return String(done.report);
};
/** A card for the boss in a tower's memory, as a run records it. */
const raise = (ws: string, text: string, extra: Partial<Entry> = {}) => updateMemory(world.slot, ws, Date.now(), (m) => void Object.assign(addWait(m, Date.now(), "r1", { text, for: "boss" }), { card: { type: "action", lang: "en", happened: "The work stops here.", do: text, after: "The main goes on." } }, extra));
const entry = (ws: string, id = "W1") => loadMemory(world.slot, ws).memory.entries.find((e) => e.id === id)!;
const revOf = (ws: string) => loadMemory(world.slot, ws).memory.rev;
/** The server ends and another starts on the same files, with both towers standing again. */
const restart = async (s: Running) => {
	await s.handle.shutdown(0);
	return setup();
};
/** A run words a waiting card anew: the card gets a new id and keeps the time it was first raised. */
const reword = (ws: string, id: string, text: string) => {
	const checked = checkCard({ type: "action", happened: "The work stops here.", do: text, after: "The main goes on.", command: "echo go", restates: id, from: "self" }, { senders: new Set(), lang: "en", restates: () => ({}) });
	assert.ok(checked.ok);
	return updateMemory(world.slot, ws, Date.now(), (m) => addCardWait(m, Date.now(), "r2", checked, undefined)).value;
};
const waitOf = (ws: string, id = "W1") => memorySummary(loadMemory(world.slot, ws).memory, Date.now()).bossWaits.find((w) => w.id === id);
const reportFile = (): BackReport | null => {
	try { return JSON.parse(readFileSync(join(world.slot.stateDir, "auto-report.json"), "utf8")) as BackReport; } catch { return null; }
};
/** What the last list names: tower and wait id. */
const handed = () => reportFile()!.parked.map((p) => `${p.tower} ${p.id}`).sort();
const press = (ws: string, id: string, act = "done") => pressRequest({ slot: world.slot, now: Date.now, log: { line() {}, hide() {} }, locale: "en", live: async () => true, send: async () => ({ status: "sent" }), boss: () => {} }, ws, { op: "press", id, act });

// --- the list the server builds ---------------------------------------------------------------------------------------------------------------------------------------

test("auto off in Beta hands back Alpha's unanswered card at every handback, once each, though an earlier list named it; an answered card is not handed back, and a second press is refused", async () => {
	const s = await setup();
	raise("wA", "Pick the release branch");
	raise("wB", "Approve the deploy");
	for (const round of ["first", "second"]) {
		await autoOn(s);
		const text = await autoOff(s);
		assert.deepEqual(handed(), ["Alpha W1", "Beta W1"], `the ${round} handback names each open card once`);
		assert.equal(text.match(/^- W1 \(Alpha, /gm)?.length, 1);
		assert.deepEqual([entry("wA").state, entry("wA").parked, entry("wA").listed], ["open", undefined, true]);
	}
	assert.equal((await press("wA", "W1")).status, 200);
	assert.equal((await press("wA", "W1")).status, 409, "one press stands: the second acts on nothing");
	await autoOn(s);
	await autoOff(s);
	assert.deepEqual(handed(), ["Beta W1"], "the answered card is not brought back");
});

test("a card an earlier list named, whose tower did not stand when auto mode turned on, is handed back by the next off: it is open and silent, so nothing else would tell the boss", async () => {
	const s = await setup();
	raise("wA", "Pick the release branch", { listed: true });
	raise("wA", "Answered on the phone", { listed: true, state: "answered", answered: new Date().toISOString() });
	raise("wB", "Approve the deploy");
	await world.expose!.close("wA");
	await autoOn(s);
	await stand(s, "wA");
	assert.deepEqual([entry("wA").state, entry("wA").parked, entry("wA").listed], ["open", undefined, true], "the state the field card was found in");
	const text = await autoOff(s);
	assert.deepEqual(handed(), ["Alpha W1", "Beta W1"]);
	assert.match(text, /^- W1 \(Alpha, action\): Pick the release branch$/m);
	assert.equal(entry("wA", "W2").state, "answered");
});

test("a card no list ever named, whose tower did not stand when auto mode turned on, is handed back too: it was never parked, and its one alert went off while he was away", async () => {
	const s = await setup();
	raise("wA", "Pick the release branch");
	await world.expose!.close("wA");
	await autoOn(s);
	await stand(s, "wA");
	assert.deepEqual([entry("wA").state, entry("wA").parked, entry("wA").listed], ["open", undefined, undefined]);
	const text = await autoOff(s);
	assert.deepEqual(handed(), ["Alpha W1"]);
	assert.match(text, /^- W1 \(Alpha, action\): Pick the release branch$/m);
	assert.equal(entry("wA").listed, true, "the list is its notice from here");
	await autoOn(s);
	await autoOff(s);
	assert.deepEqual(handed(), ["Alpha W1"], "once at the next handback");
});

test("a card whose tower did not stand when auto mode ended is on no list, so it is an ordinary open card once the tower stands again: not parked for a return that has passed, and it alerts by itself", async () => {
	const s = await setup();
	raise("wA", "Pick the release branch", { listed: true });
	await autoOn(s);
	assert.equal(entry("wA").parked, true);
	await world.expose!.close("wA");
	await autoOff(s);
	assert.deepEqual(handed(), []);
	await stand(s, "wA");
	const wait = waitOf("wA")!;
	assert.deepEqual([wait.parked, wait.listed], [undefined, undefined]);
	assert.notEqual(waitAlertSince(wait, Date.now()), undefined, "the page alerts for it");
	await autoOn(s);
	await autoOff(s);
	assert.deepEqual(handed(), ["Alpha W1"], "the next handback carries it once");
});

test("a card an earlier list named, whose tower stood at neither end of the next period, alerts by itself once the tower stands again; a restart then changes nothing, and the next list names it once", async () => {
	let s = await setup();
	raise("wA", "Pick the release branch");
	raise("wB", "Approve the deploy");
	await autoOn(s);
	await autoOff(s);
	assert.deepEqual(handed(), ["Alpha W1", "Beta W1"]);
	await world.expose!.close("wA");
	await autoOn(s);
	await autoOff(s);
	assert.deepEqual([handed(), entry("wA").parked, entry("wA").listed], [["Beta W1"], undefined, true], "silent, and on no list");
	await stand(s, "wA");
	const wait = waitOf("wA")!;
	assert.deepEqual([wait.state, wait.parked, wait.listed], [undefined, undefined, undefined]);
	assert.notEqual(waitAlertSince(wait, Date.now()), undefined, "the page alerts for it");
	const revs = [revOf("wA"), revOf("wB")];
	s = await restart(s);
	assert.deepEqual([revOf("wA"), revOf("wB")], revs, "a second start writes nothing");
	await autoOn(s);
	await autoOff(s);
	assert.deepEqual(handed(), ["Alpha W1", "Beta W1"]);
});

test("a plain restart brings no listed card back: the last list names it, one worded anew since included", async () => {
	const s = await setup();
	raise("wA", "Pick the release branch");
	raise("wB", "Approve the deploy");
	await autoOn(s);
	await autoOff(s);
	const anew = reword("wA", "W1", "Pick the release branch, 1.4 or 1.5");
	assert.deepEqual([anew.id, anew.listed], ["W2", true]);
	const revs = [revOf("wA"), revOf("wB")];
	await restart(s);
	assert.deepEqual([entry("wA", "W2").listed, entry("wB").listed], [true, true]);
	assert.deepEqual([revOf("wA"), revOf("wB")], revs);
});

test("which cards a list missed is read card by card, also for cards raised in the same millisecond and for a list that names only a part of a tower; a list that cannot be trusted releases nothing", () => {
	const at = Date.now(), first = new Date(at).toISOString();
	const row = (workspace: string, id: string, extra: object = {}) => ({ workspace, tower: workspace, id, text: "t", type: "action", at: first, ...extra });
	const list = (...parked: unknown[]) => ({ v: 1, since: first, until: first, on: "", off: "", parked, lines: [], decided: [], stillWaiting: [], boxes: [], foreign: [] }) as never;
	const listed = (ws: string) => Object.fromEntries(loadMemory(world.slot, ws).memory.entries.map((e) => [e.id, e.listed === true]));
	updateMemory(world.slot, "wA", at, (m) => {
		for (const extra of [{}, {}, {}, { reminded: true }, { state: "answered", answered: first }]) Object.assign(addWait(m, at, "r1", { text: "a question", for: "boss" }), { listed: true }, extra);
	});
	assert.equal(reword("wA", "W3", "The third, worded anew").at, first, "W3 is W6 now, of the same millisecond as all the others");
	const partial = list(row("wA", "W2"), row("wA", "W3"));
	releaseParked(world.slot, at, "wA", partial);
	assert.deepEqual(listed("wA"), { W1: false, W2: true, W4: true, W5: true, W6: true }, "only W1 missed it: W2 is named, W6 was W3, W4 had its reminder, W5 is answered");
	const { rev } = loadMemory(world.slot, "wA").memory;
	releaseParked(world.slot, at, "wA", partial);
	assert.equal(revOf("wA"), rev, "once");

	updateMemory(world.slot, "wB", at, (m) => void Object.assign(addWait(m, at, "r1", { text: "a question", for: "boss" }), { listed: true }));
	for (const last of [undefined, list(null), list({ workspace: "wB", id: "W1" }), list(row("wA", "W1"), "W1")]) releaseParked(world.slot, at, "wB", last);
	assert.deepEqual(listed("wB"), { W1: true }, "no list, or one with a row that cannot be read");
	releaseParked(world.slot, at, "wB", list(row("wB", "W1", { head: true }), row("wA", "W1")));
	assert.deepEqual(listed("wB"), { W1: false }, "the head's W1 and another tower's W1 are other cards");
});

test("a secret card the boss began to enter before auto mode still waits for the value, so it is handed back", async () => {
	const s = await setup();
	raise("wA", "Enter the token", { card: { type: "secret", lang: "en", happened: "The upload needs a token.", do: "Enter the token", secret: { name: "TOKEN" } } as Entry["card"], press: { act: "secret", at: new Date().toISOString() } as Entry["press"] });
	assert.equal(entry("wA").press?.act, "secret", "the fixture's card is one the memory keeps");
	await autoOn(s);
	await autoOff(s);
	assert.deepEqual(handed(), ["Alpha W1"]);
});

// --- the page -------------------------------------------------------------------------------------------------------------------------------------------------------------

/** The page's snapshot of this world now; `without`: a tower the server has not registered again yet. */
const netNow = (without?: string): Net => {
	const auto = readAuto(world.slot.stateDir);
	return {
		bases: TOWERS.map(([id, label]) => ({ id, label, mark: "idle", tower: id === without ? null : { name: `tower · ${label}`, mark: "idle", key: `t-${id}`, control: true, subs: [], service: { state: "standing", memory: memorySummary(loadMemory(world.slot, id).memory, Date.now()) } }, tabs: [], outposts: [], outside: [] })),
		...(auto.kind === "ok" && auto.state.on ? { auto: { on: true, since: auto.state.since } } : {}),
	} as never;
};
/** A page of one device: `snapshot` is what its stream delivers. `store` outlives a reload of the page. */
function openPage(store = ((v: string | null) => ({ get: () => v, set: (x: string) => void (v = x) }))(null)) {
	const host = page.createElement("div") as unknown as El;
	const at = { net: undefined as Net | undefined, reads: 0, fails: 0, none: false };
	const back = mountBack(host as never, { net: () => at.net, store, now: Date.now, post: (async () => {
		at.reads++;
		if (at.none) return { ok: false, status: 503, body: { error: "unavailable", reason: "This server has no auto mode." } };
		if (at.fails-- > 0) throw new Error("the server is away");
		return { ok: true, status: 200, body: { report: reportFile() } };
	}) as never });
	return {
		back, host, at, store,
		snapshot: async (without?: string) => { at.net = netNow(without); await back.net(at.net); },
		cards: () => host.querySelectorAll(".auto-back-card"),
		towers: () => (host.hidden ? [] : host.querySelectorAll(".auto-back-from").map((e) => e.textContent)),
		close: () => (host.querySelector(".auto-back-close") as El).click(),
	};
}

test("a page left open through auto mode opens the return panel when a pi of Beta ends it, with no reload: Alpha's card is there to press, and later snapshots neither read nor draw the list again", async () => {
	const s = await setup(), tab = openPage();
	raise("wA", "Pick the release branch");
	raise("wB", "Approve the deploy");
	await tab.snapshot();
	for (const round of ["first", "second"]) {
		await autoOn(s);
		await tab.snapshot();
		assert.deepEqual(tab.towers(), [], "nothing while he is away");
		await autoOff(s);
		await tab.snapshot();
		assert.deepEqual(tab.towers(), ["Alpha", "Beta"], `the ${round} handback, a card listed before included`);
		const { reads } = tab.at, first = tab.cards()[0];
		await tab.snapshot();
		await tab.snapshot();
		assert.deepEqual([tab.at.reads, tab.cards().length, tab.cards()[0] === first], [reads, 2, true]);
		tab.close();
		await tab.snapshot();
		assert.deepEqual(tab.towers(), [], "closed: this handback was shown");
	}
	const reloaded = openPage(tab.store);
	await reloaded.snapshot();
	assert.deepEqual(reloaded.towers(), [], "nor does a reload show it twice");
});

test("a page whose own switch ends auto mode shows the list once: the snapshot that follows does not draw it over a card he is answering", async () => {
	const s = await setup(), tab = openPage();
	raise("wA", "Pick the release branch");
	await autoOn(s);
	await tab.snapshot();
	await autoOff(s);
	await tab.back.check(true);
	assert.deepEqual(tab.towers(), ["Alpha"]);
	const first = tab.cards()[0];
	await tab.snapshot();
	assert.equal(tab.cards()[0], first);
	assert.equal(tab.cards().length, 1);
});

test("a page that was cut off for the whole period, or whose read failed, still shows the list with a later snapshot", async () => {
	const s = await setup(), asleep = openPage(), failing = openPage();
	raise("wA", "Pick the release branch");
	await asleep.snapshot();
	await autoOn(s);
	await failing.snapshot();
	await autoOff(s);
	asleep.back.missed();
	await asleep.snapshot();
	assert.deepEqual(asleep.towers(), ["Alpha"], "its stream came back after the end: it never saw auto mode on");
	failing.at.fails = 1;
	await failing.snapshot();
	assert.deepEqual(failing.towers(), []);
	await failing.snapshot();
	assert.deepEqual(failing.towers(), ["Alpha"], "a read that failed is made again");
});

test("a page of a secondary slot, whose server has no auto mode, asks for the list once and not with every snapshot", async () => {
	await setup();
	const tab = openPage();
	tab.at.none = true;
	for (let n = 0; n < 4; n++) await tab.snapshot();
	assert.equal(tab.at.reads, 1);
	assert.equal(tab.host.hidden, true);
});

test("after a reload of the server, a tower that joins the net after the panel opened gets its card there, instead of a count of answers he never gave", async () => {
	const s = await setup(), tab = openPage();
	raise("wA", "Pick the release branch");
	raise("wB", "Approve the deploy");
	await autoOn(s);
	await autoOff(s);
	await tab.snapshot("wA");
	assert.deepEqual(tab.towers(), ["Beta"]);
	const beta = tab.cards()[0], typing = beta!.querySelector(".wc-fold") as El;
	typing.focus();
	await tab.snapshot();
	assert.equal(page.activeElement, typing, "what he is answering keeps the focus");
	assert.deepEqual(tab.towers().sort(), ["Alpha", "Beta"]);
	assert.ok(tab.cards().includes(beta!), "the card already there is kept, not drawn again");
	assert.equal(tab.host.querySelector(".auto-back-settled"), null, "neither was answered");
});

test("the page hands every snapshot to the panel, and tells it when the stream was down", () => {
	const main = readFileSync(new URL("../gui/main.ts", import.meta.url), "utf8");
	assert.ok(/onNet: \(net\) => \([^\n]*core\.snapshot\(net\), (?:showLoan\(\), )?withBack\(\(b\) => b\.net\(net\)\)\)/.test(main), "each snapshot, the first one included");
	assert.ok(/onStatus: \(next\) => \(\(next\.state !== "live" \|\| next\.problem\) && back && withBack\(\(b\) => b\.missed\(\)\), report\(next\)\)/.test(main), "a stream that was down, or that carried no readable net");
});
