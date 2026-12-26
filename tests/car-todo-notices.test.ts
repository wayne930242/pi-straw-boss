import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { claimItem, poolKey, postItem, readItems, updateItem } from "../src/pool/store.ts";
import { CarBook } from "../src/server/carbook.ts";
import { CarNotices, type Intercom } from "../src/server/carnotices.ts";
import { backWord } from "../src/server/carplace.ts";
import { postSteps, ridingItem } from "../src/server/carsteps.ts";
import { CarTodos, type Move } from "../src/server/cartodos.ts";
import { readBook } from "../src/server/logbook.ts";
import { trainSettled } from "../src/server/trainsettled.ts";
import { noticeSatisfied, noticeStatus } from "../src/train/cars.ts";
import { slipBlock } from "./train-guard-rig.ts";
import { type CarWorld, carWorld, COORD, INTEG, repo } from "./train-car-rig.ts";
import { SHA_A, SHA_B } from "./train-fixtures.ts";
import { changePark, loadRecord, parkRole, recordPath, rolesDir } from '../src/roles.ts';

// The table of docs/specs/2026-12-23-car-settle.md over the real car book, its commands and its notice sender: what the sender of a car hears of each state, and what becomes of its todo.

const OLD_TODO = "T-15 land the fix\nCheck ws01 with the boss's account.\nThen close T-15.";
const T = "t_k7wrx2jzfq", T2 = "t_abcdefgh23", SECOND = 1000, SUCC = "sess-succ-1";
const worlds: CarWorld[] = [];
afterEach(() => worlds.splice(0).forEach((w) => w.done()));
type Sent = { to: string; text: string; noWake?: boolean };

/** A car of COORD's todo, forwarded and received. `then`: the slip's lines after the landing. */
async function world(o: { then?: string[]; todo?: string; successor?: Record<string, string>; pool?: boolean } = {}) {
	const w = carWorld({ store: true }), sent: Sent[] = [], wrapped = new Set<string>();
	worlds.push(w);
	repo(w);
	await w.opened();
	const live = new Set([COORD, INTEG, "sb-tower-wa"]), deaf = new Set<string>();
	const intercom = { listSessions: async () => [...live].map((id) => ({ id })), send: async (to: string, m: { text: string; noWake?: boolean }) => deaf.has(to) ? { id: "m", delivered: false, reason: "no socket" } : (sent.push({ to, text: m.text.replace(/^\[[^\n]*?\] /, ""), ...(m.noWake ? { noWake: true } : {}) }), { id: "m", delivered: true, delivery: "socket_delivered" }) } as unknown as Intercom;
	const checkout = join(w.root, "project");
	mkdirSync(checkout, { recursive: true });
	const successor = (id: string) => o.successor?.[id] ?? id;
	const start = (book: CarBook) => {
		w.cars.book = book;
		const todos = (w.cars.todos = new CarTodos({ book, now: w.now, successor }));
		return new CarNotices({ book, todos, successor, stateDir: w.stateDir, now: w.now, intercom: () => intercom, tower: () => "sb-tower-wa", wrap: { ended: async (id) => wrapped.has(id), logDir: w.dir }, item: (file) => ridingItem(w.stateDir, file, book.slips()), post: async (file, entry, steps) => postSteps(w.stateDir, o.pool === false ? undefined : checkout, file, entry, steps, `session:${file.coordinator}`, w.now()) });
	};
	let notices = start(w.book);
	w.tick(60 * SECOND); // the sessions have had their time to ask since the start
	const text = [slipBlock({ head: SHA_A }), ...(o.todo === undefined ? [`todo: ${T}`] : o.todo ? [`todo: ${o.todo}`] : []), ...(o.then ?? []).map((s) => `then: ${s}`)].join("\n");
	w.cars.book.noteForward({ fwd: "e".repeat(16), from: COORD, to: [INTEG], text });
	const ask = async (session = COORD) => (await w.call({ cmd: "cars-rows", session, todos: true, links: [] })) as unknown as { ok: boolean; moves: Move[] };
	/** A session with the new sb: asks, makes each move, and says so. */
	const work = async (session = COORD, id = 3) => { const { moves } = await ask(session); for (const m of moves) await w.call({ cmd: "cars-moved", session, move: m.id, said: { ok: true, id: m.event === "todo:follow-up" ? 9 : id, uid: T, ...(m.find && { text: OLD_TODO }) } }); return moves.map((m) => m.event); };
	const evidence = `${w.root}/red`;
	w.freeze(evidence);
	const set = async (state: "received" | "returned" | "dropped" | "landed") => state === "received"
		? w.integ.set({ car: { project: "acme", head: SHA_A }, state, fields: { train: "2026-11-06-m", departs: "next train" } })
		: (state === "landed" && w.merged(repo(w).pushed), w.train.set({ car: { head: SHA_A }, state, fields: state === "landed" ? { version: "1.68.0", commit: repo(w).pushed } : state === "returned" ? { reason: "gate red" } : { reason: "gate red", round: 1, evidence } }));
	const tick = async (ms = 0) => { w.tick(ms); await notices.tick(); };
	const file = () => w.cars.book.read("acme")[0]!.file;
	return { w, sent, wrapped, live, deaf, checkout, ask, work, set, tick, file, start: async () => { w.cars.book.flush(); const book = new CarBook(w.deps as never); await book.restored; notices = start(book); w.tick(60 * SECOND); return book; } };
}

test("received: the sender is told at once in a note that wakes nobody, and its todo is handed over", async () => {
	const t = await world();
	await t.ask();
	await t.set("received");
	await t.tick();
	assert.deepEqual(await t.work(), ["todo:hand-over"]);
	await t.tick();
	assert.deepEqual(t.sent.map((s) => [s.to, s.noWake]), [[COORD, true]]);
	assert.match(t.sent[0]!.text, /^received: your car T-15 .* rides train 1106m.*\. sb hands its todo over to the train once each of its cars is received; a return opens it again\./);
});

test("landed without steps: the sender gets no message, and no gate waits for one", async () => {
	for (const then of [[], ["none"]]) {
		const t = await world({ then });
		await t.set("received"); await t.work(); await t.tick();
		t.sent.length = 0;
		await t.set("landed");
		await t.tick();
		assert.deepEqual(await t.work(), ["todo:settle"], "its dependents are let go on, whatever follows");
		for (let i = 0; i < 4; i++) { await t.ask(); await t.tick(30 * SECOND); }
		assert.deepEqual(t.sent, []);
		assert.ok(t.w.cars.book.read("acme")[0]!.notice!.states.landed!.recordedAt);
		assert.deepEqual(t.w.cars.todos!.open(t.file()), []);
	}
});

test("landed with steps: they are a new todo first, then the sender is woken once with its number", async () => {
	const t = await world({ then: ["check ws01", "close T-15"] });
	await t.set("received"); await t.work(); await t.tick();
	t.sent.length = 0;
	await t.set("landed");
	await t.tick();
	assert.equal(t.sent.length, 0);
	assert.deepEqual(await t.work(), ["todo:settle", "todo:follow-up"]);
	await t.tick(); await t.tick(60 * SECOND);
	assert.deepEqual(t.sent.map((s) => [s.to, s.noWake]), [[COORD, undefined]]);
	assert.match(t.sent[0]!.text, /^landed in 1\.68\.0, your commit is .*\. What you still do is todo #9\.$/);
});

for (const state of ["returned", "dropped"] as const) test(`${state}: the todo is open again, and the sender is woken with the reason; a session that does not answer is woken after a minute all the same`, async () => {
	const t = await world();
	await t.set("received"); await t.work(); await t.tick();
	t.sent.length = 0;
	await t.set(state);
	await t.tick();
	assert.equal(t.sent.length, 0);
	assert.deepEqual(await t.work(), ["todo:reopen"]);
	await t.tick();
	assert.deepEqual(t.sent.map((s) => [s.to, s.noWake]), [[COORD, undefined]]);
	assert.match(t.sent[0]!.text, /gate red.*\. Rework the car, then send a new car slip\. Todo #3 is open again\.$/);
	const slow = await world();
	await slow.set("received"); await slow.work(); await slow.tick();
	slow.sent.length = 0;
	await slow.set(state);
	for (let i = 0; i < 4; i++) { await slow.ask(); await slow.tick(20 * SECOND); }
	assert.deepEqual([slow.sent.length, slow.sent[0]!.noWake], [1, undefined], "never silenced");
	assert.deepEqual((await slow.ask()).moves.map((m) => [m.event, m.late]), [["todo:reopen", true]], "and the todo still moves when the session can");
});

test("the book says where the work of a todo is that went with its cars, by its uid and by its session and number; not of one the train never took", async () => {
	const t = await world(), of = (ref = T) => t.w.cars.book.todoFate(ref);
	await t.set("received");
	assert.equal(of()!.where?.is, "rides", "its list has not said so yet");
	await t.work();
	assert.deepEqual([of()!.where?.is, of()!.holder], ["rides", COORD]);
	assert.deepEqual(of(`${COORD.slice(0, 8)}#3`), of());
	assert.equal(of(`${COORD.slice(0, 8)}#4`), undefined);
	t.w.tick(SECOND);
	t.w.cars.book.noteForward({ fwd: "d".repeat(16), from: COORD, to: [INTEG], text: `${slipBlock({ head: SHA_B, branch: "fix-2" })}\ntodo: ${T}` });
	await t.set("landed");
	assert.equal(of()!.where?.is, "waits", "another slip of it has no answer yet");
	t.w.tick(SECOND);
	t.w.cars.book.noteForward({ fwd: "c".repeat(16), from: COORD, to: [INTEG], text: `${slipBlock({ head: SHA_B, branch: "fix-2" })}\ntodo: none` });
	assert.equal(of()!.where?.is, "landed");
	const back = await world();
	await back.set("received"); await back.work(); await back.set("returned");
	assert.match(backWord(back.w.cars.book.todoFate(T)!.where!), /returned: gate red/);
	const lost = await world();
	await lost.set("received");
	const [move] = (await lost.ask()).moves;
	await lost.w.call({ cmd: "cars-moved", session: COORD, move: move!.id, said: { final: "unknown" } });
	await lost.set("landed");
	assert.equal(lost.w.cars.book.todoFate(T), undefined, "its todo stayed where it was");
});

test("a session without the new sb is told as before, each state with a wake, its steps in the words", async () => {
	const t = await world({ then: ["check ws01"] });
	await t.set("received"); await t.tick();
	await t.set("landed"); await t.tick();
	assert.deepEqual(t.sent.map((s) => [s.to, s.noWake]), [[COORD, undefined], [COORD, undefined]]);
	assert.match(t.sent[0]!.text, /Complete the car todo with this receipt as evidence/);
	assert.match(t.sent[1]!.text, /You still do: check ws01$/);
});

for (const state of ['returned', 'landed'] as const) for (const how of ['absent', 'failed', 'red'] as const) test(`a ${state} car has one owner and passes the notice gate: ${how}`, async () => {
	const t = await world({ then: ['Check the release.'] });
	await t.set('received'); await t.work(); await t.tick(); t.sent.length = 0; t.live.delete(COORD);
	const dir = t.w.stateDir, file = join(t.w.root, 'main.jsonl'), path = recordPath(dir, file), at = t.w.now();
	mkdirSync(rolesDir(dir), { recursive: true });
	writeFileSync(path, JSON.stringify({ role: 'main', pane: 'p', tab: 't', workspace: 'wA', file, at }));
	if (how !== 'absent') parkRole(dir, file, 'p', at, { session: COORD, name: 'Demo', until: at + 86400000, why: 'CI', links: [], tickets: [], ...(how === 'failed' ? { failed: 'first', failures: 2 } : { red: true }) });
	await t.set(state); await t.tick();
	const gate = () => assert.deepEqual(noticeSatisfied(t.w.cars.book.read('acme'), ['T-15'], state), []);
	if (how !== 'absent') {
		assert.match(loadRecord(path)?.park?.wake ?? '', new RegExp(state)); assert.equal(loadRecord(path)?.park?.failed, undefined);
		gate();
		if (how === 'failed') changePark(dir, file, at, p => ({ ...p, failed: 'again', failures: 2 }));
	}
	for (let i = 0; i < 20; i++) await t.tick(60 * SECOND);
	gate();
	if (how !== 'red') {
		if (how === 'failed') assert.equal(loadRecord(path)?.park?.failed, 'again');
		assert.deepEqual(t.sent.map(s => s.to), state === 'returned' ? ['sb-tower-wa'] : []);
		assert.equal(readItems(dir, poolKey(t.checkout).key).length, state === 'landed' ? 1 : 0);
		return;
	}
	assert.equal(t.sent.length, 0); assert.deepEqual(readItems(dir, poolKey(t.checkout).key), []);
	changePark(dir, file, at, () => undefined); t.live.add(COORD);
	await t.work(); await t.tick(); await t.tick(); assert.deepEqual(t.sent.map(s => s.to), [COORD]);
});

for (const end of ["wrapped", "died"] as const) test(`a sender that ${end}: a landing wakes nobody; its steps are one pool item, and a return goes to the tower`, async () => {
	const gone = async (o: Parameters<typeof world>[0]) => {
		const t = await world(o);
		await t.set("received"); await t.work(); await t.tick();
		t.sent.length = 0;
		t.live.delete(COORD);
		if (end === "wrapped") t.wrapped.add(COORD);
		return t;
	};
	const settle = async (t: Awaited<ReturnType<typeof gone>>) => { for (let i = 0; i < 20; i++) await t.tick(60 * SECOND); };
	const items = (t: Awaited<ReturnType<typeof gone>>) => readItems(t.w.stateDir, poolKey(t.checkout).key);

	const none = await gone({ then: [] });
	await none.set("landed"); await settle(none);
	assert.deepEqual([none.sent, items(none), readBook(none.w.dir, none.w.now()).entries.length], [[], [], 1]);

	const steps = await gone({ then: ["check ws01", "close T-15"] });
	await steps.set("landed"); await settle(steps);
	assert.deepEqual(steps.sent, []);
	assert.deepEqual(items(steps).map((x) => [x.state, x.task.subject, x.posted.by]), [["open", "After T-15 landed: check ws01", `session:${COORD}`]]);
	assert.match(String(items(steps)[0]!.task.description), /^web landed 1\.68\.0 @ .*\ncheck ws01\nclose T-15$/);
	steps.live.add(COORD); steps.wrapped.clear();
	assert.ok(!(await steps.ask()).moves.some((m) => m.event === "todo:follow-up"), "a sender that comes back does not get them too");

	// A slip with neither line: only the todo that was handed over says what is left, and its list is closed (F003).
	const old = await gone({ todo: "" });
	await old.set("landed"); await settle(old);
	assert.deepEqual([old.sent, items(old).map((x) => [x.state, x.task.subject])], [[], [["open", "After T-15 landed: what is left of «T-15 land the fix»"]]]);
	assert.match(String(items(old)[0]!.task.description), /^web landed 1\.68\.0 @ .*\n.*did not say what comes after the landing.*\nT-15 land the fix\nCheck ws01 with the boss's account\.\nThen close T-15\.$/);

	const lost = await gone({ todo: "", pool: false });
	await lost.set("landed"); await settle(lost);
	assert.deepEqual(lost.sent.map((s) => s.to), ["sb-tower-wa"], "no pool: the tower hears what is left");
	assert.match(lost.sent[0]!.text, /Check ws01 with the boss's account/);

	const full = await gone({ then: ["check ws01"], pool: false });
	await full.set("landed"); await settle(full);
	assert.deepEqual(full.sent.map((s) => s.to), ["sb-tower-wa"], "no pool: the tower routes the steps");
	assert.match(full.sent[0]!.text, /check ws01/);

	const deaf = await gone({ then: ["check ws01"], pool: false });
	deaf.deaf.add("sb-tower-wa");
	await deaf.set("landed"); await settle(deaf);
	deaf.deaf.clear(); await settle(deaf);
	assert.deepEqual(deaf.sent.map((s) => s.to), ["sb-tower-wa"], "a tower that could not take them hears of them later");
	assert.match(deaf.sent[0]!.text, /check ws01/);

	for (const pooled of [false, true]) {
		const back = await gone({}), { stateDir } = back.w, it = postItem(stateDir, { project: back.checkout, task: { subject: "the fix" }, by: "boss", now: back.w.now() });
		claimItem(stateDir, poolKey(back.checkout).key, it.id, { by: COORD, now: back.w.now() });
		if (pooled) updateItem(stateDir, poolKey(back.checkout).key, it.id, 1, (x) => ({ ...x, claim: { ...x.claim!, cars: [`car:${SHA_A}`] } }));
		await back.set("returned"); await settle(back);
		assert.deepEqual(back.sent.map((s) => s.to), ["sb-tower-wa"]);
		assert.match(back.sent[0]!.text, /gate red/);
		assert.match(back.sent[0]!.text, pooled ? new RegExp(`${it.id} opens again with the reason: place that one, no second copy`) : /Route rework to the main/, "one place hands the work out again");
	}
});

/** One head received for two apps, whose first has landed. */
async function twoApps() {
	const t = await world({ then: ["check ws01"] }), { w } = t;
	writeFileSync(join(w.checkout, ".straw-boss", "apps.json"), JSON.stringify({ apps: ["web", "rest-api"].map((name) => ({ name, dir: ".", integration: { base: "develop" } })) }));
	const receive = (app: string) => w.integ.set({ car: { project: "acme", app, head: SHA_A }, state: "received", fields: { train: "2026-11-06-m", departs: "next train" } });
	await receive("web");
	w.tick(SECOND);
	w.cars.book.noteForward({ fwd: "d".repeat(16), from: COORD, to: [INTEG], text: `${slipBlock({ head: SHA_A, car: "rest-api" })}\ntodo: ${T}\nthen: run the job` });
	await receive("rest-api");
	assert.deepEqual(await t.work(), ["todo:hand-over"]);
	await t.tick();
	const lives = () => w.cars.book.todoRead().lives, web = lives().find((l) => l.file.app === "web")!;
	web.file.states.push({ state: "landed", at: new Date(w.now()).toISOString(), by: web.file.states[0]!.by, version: "1.68.0", commit: repo(w).pushed });
	assert.deepEqual(await t.work(), []);
	return { ...t, web, api: lives().find((l) => l.file.app === "rest-api")! };
}
for (const gone of ["wrapped", "died"] as const) test(`a car that came back while the computer slept over the weekend: the tower hears of it once when its sender has ${gone}`, async () => {
	const t = await world({ then: ["check ws01"] });
	await t.set("received"); await t.work(); await t.tick();
	t.sent.length = 0;
	if (gone === "wrapped") t.wrapped.add(COORD);
	t.live.delete(COORD);
	await t.set("returned");
	await t.tick(60 * 3600 * SECOND); await t.tick(60 * SECOND);
	assert.deepEqual(t.sent.map((s) => s.to), ["sb-tower-wa"]);
	assert.match(t.sent[0]!.text, /gate red/);
	// Told already, a day-old state wakes nobody any more, also not a sender that comes back.
	t.live.add(COORD); t.wrapped.clear();
	await t.tick(SECOND); await t.tick(60 * SECOND);
	assert.equal(t.sent.length, 1);
});

test("the book names a sender's cars with their ends over a restart, for who asks what became of them", async () => {
	for (const end of ["landed", "returned"] as const) {
		const t = await world();
		await t.set("received"); await t.work(); await t.set(end);
		const book = await t.start();
		assert.deepEqual([book.waitCars(), book.slips().map((s) => [s.tickets, s.from, s.life!.file.states.at(-1)!.state])], [[], [[["T-15"], COORD, end]]]);
	}
});

test("F007 the first landing of a head in two apps holds up no train, and tells its sender nothing yet", async () => {
	const { w, sent, tick, ask, web } = await twoApps(), missing = () => noticeSatisfied(w.cars.book.read("acme"), ["T-15"], "landed", { app: "web" });
	sent.length = 0;
	assert.match(missing().join(), /waits for sb to tell/, "the control: a pending notice is what the train's landing step waits for");
	await tick(SECOND); await ask(); await tick(SECOND);
	assert.deepEqual([missing(), sent, noticeStatus(web.notice, "landed").kind], [[], [], "recorded"]);
});

for (const [end, restart] of [["wrapped", false], ["died", false], ["died", true]] as const) test(`F007 a sender that ${end} between the two${restart ? ", with a restart" : ""}: the steps of the first landing are a pool item, also when the second car only comes back days later`, async () => {
	const { w, tick, ask, live, wrapped, checkout, api, start } = await twoApps(), items = () => readItems(w.stateDir, poolKey(checkout).key).map((i) => i.task.description);
	await tick(SECOND); await ask(); await tick(SECOND);
	w.tick(2 * 24 * 3600 * SECOND); await ask(); await tick();
	assert.deepEqual(items(), []);
	live.delete(COORD);
	if (end === "wrapped") wrapped.add(COORD);
	const book = restart ? await start() : w.cars.book, [u] = book.heldCars(), file = u?.file ?? api.file;
	assert.equal(u !== undefined && book.adopt(u, { file, notice: u.told!, slip: u.slip! }), restart);
	file.states.push({ state: "returned", at: new Date(w.now()).toISOString(), by: file.states[0]!.by, reason: "gate red" });
	for (let i = 0; i < 20; i++) await tick(60 * SECOND);
	assert.equal(items().length, 1);
	assert.match(items()[0]!, /check ws01$/);
});

test("F007 a first landing older than three days outlives a restart and the return of the second car; nothing goes on before the start has the second car back", async () => {
	const t = await twoApps(), { w } = t;
	await t.tick(SECOND); await t.ask(); await t.tick(SECOND);
	await t.tick(4 * 24 * 3600 * SECOND);
	const book = await t.start(), [u] = book.heldCars(), lives = () => book.todoRead().lives.map((l) => l.file.app);
	assert.deepEqual([lives(), u!.file.app], [["web"], "rest-api"]);
	assert.deepEqual(await t.work(), [], "the second car may still land");
	assert.ok(book.adopt(u!, { file: u!.file, notice: u!.told!, slip: u!.slip! }), "taken back as carrehydrate.ts does");
	assert.deepEqual(await t.work(), []);
	u!.file.states.push({ state: "returned", at: new Date(w.now()).toISOString(), by: u!.file.states[0]!.by, reason: "gate red" });
	w.cars.book.noteForward({ fwd: "c".repeat(16), from: COORD, to: [INTEG], text: slipBlock({ head: SHA_B, branch: "other" }) });
	book.flush();
	assert.deepEqual(lives().sort(), ["rest-api", "web"], "a look of the book after the return lets go of neither");
	assert.deepEqual((await t.ask()).moves.map((m) => m.event), ["todo:reopen", "todo:follow-up"]);
});

test("F007 one head in two apps that land days apart: the book keeps the first landing, and its steps come with the last", async () => {
	const t = await twoApps(), { w, api } = t;
	await t.tick(4 * 24 * 3600 * SECOND);
	w.cars.book.noteForward({ fwd: "c".repeat(16), from: COORD, to: [INTEG], text: slipBlock({ head: SHA_B }) });
	w.cars.book.flush();
	api.file.states.push({ state: "landed", at: new Date(w.now()).toISOString(), by: api.file.states[0]!.by, version: "2.0.0", commit: repo(w).pushed });
	assert.deepEqual((await t.ask()).moves.map((m) => [m.event, (m.fields.lines as string[] | undefined)?.filter((l) => !l.includes(" landed "))]), [["todo:settle", undefined], ["todo:follow-up", ["check ws01", "run the job"]]]);
});

test("F006 a car whose todo sb could not find, or whose todo is on no list: its sender is told so at the receipt, and woken by the landing", async () => {
	for (const o of [{ todo: "", said: { none: true } }, { todo: "", said: { none: true }, then: ["check ws01"] }, { said: { final: "unknown" } }]) {
		const t = await world(o), say = async () => { for (const m of (await t.ask()).moves) await t.w.call({ cmd: "cars-moved", session: COORD, move: m.id, said: m.event === "todo:follow-up" ? { ok: true, id: 9 } : o.said }); };
		await t.ask();
		await t.set("received"); await t.tick();
		assert.match(t.sent[0]!.text, o.todo === "" ? /If one open todo of yours waits on this car, sb hands it over to the train; otherwise keep the one it finishes open, or send the slip again with todo: #<n>\.$/ : /sb hands its todo over/);
		await say();
		t.sent.length = 0;
		await t.set("landed"); await say(); await t.tick();
		assert.deepEqual(t.sent.map((s) => [s.to, s.noWake]), [[COORD, undefined]], JSON.stringify(o));
		assert.match(t.sent[0]!.text, /No todo went with the car: complete the one it lands, if one is still open\.$/);
		if (o.then) assert.match(t.sent[0]!.text, /What you still do is todo #9\./);
	}
	const late = await world({ todo: "" });
	await late.set("received");
	await late.w.call({ cmd: "cars-moved", session: COORD, move: (await late.ask()).moves[0]!.id, said: { none: true } });
	late.sent.length = 0;
	await late.tick();
	assert.match(late.sent[0]!.text, /sb found no todo of yours that is this car's: send the slip again with todo: #<n> to hand one over, or keep it open until the landing, which you are told of\.$/);
	// The sender said that none goes with it, and it does not have to hear of the landing.
	const none = await world({ todo: "none" });
	await none.set("received"); await none.work(); await none.tick();
	assert.match(none.sent[0]!.text, /No todo went with it, as its slip says\./);
	none.sent.length = 0;
	await none.set("landed"); await none.tick();
	assert.deepEqual(none.sent, []);
});

test("F005 the slip sent again with todo: after the receipt gives the car its right todo and the wrong one back, also over a restart and from a successor", async () => {
	for (const from of [COORD, SUCC, "sess-other-1"]) {
		const t = await world({ successor: { [COORD]: from === SUCC ? SUCC : COORD } });
		await t.set("received"); await t.work(); await t.tick(SECOND);
		const again = (todo: string) => t.w.cars.book.noteForward({ fwd: "f".repeat(16), from, to: [INTEG], text: `${slipBlock({ head: SHA_A })}\ntodo: ${todo}` });
		again(T);
		assert.deepEqual((await t.ask(from)).moves, [], "the same one changes nothing");
		again(T2);
		const { moves } = await t.ask(from);
		if (from === "sess-other-1") { assert.deepEqual([moves, (await t.ask()).moves], [[], []], "nobody else's word counts"); continue; }
		assert.deepEqual(moves.map((m) => [m.event, m.item, m.fields.link ?? m.fields.to]), [["todo:hand-over", T2, `car:${SHA_A}`], ["todo:reopen", T, `car:${SHA_A}`]]);
		if (from === SUCC) {
			const book = await t.start(), [u] = book.ownerRead().unconfirmed;
			assert.ok(book.adopt(u!, { file: u!.file, notice: u!.told!, slip: u!.slip! }), "taken back as carrehydrate.ts does");
		}
		assert.deepEqual((await t.ask(from)).moves.map((m) => m.id), moves.map((m) => m.id), "the server keeps what is still to do");
		assert.deepEqual(await t.work(from, 4), ["todo:hand-over", "todo:reopen"]);
		assert.deepEqual((await t.ask(from)).moves, []);
		if (from === SUCC) continue;
		await t.set("landed");
		assert.deepEqual((await t.ask(from)).moves.map((m) => [m.event, m.item]), [["todo:settle", T2]]);
	}
	const none = await world();
	await none.set("received"); await none.work(); await none.tick(SECOND);
	none.w.cars.book.noteForward({ fwd: "f".repeat(16), from: COORD, to: [INTEG], text: `${slipBlock({ head: SHA_A })}\ntodo: none` });
	assert.deepEqual(await none.work(), ["todo:reopen"]);
	await none.set("landed");
	assert.deepEqual(await none.work(), []);
});

test("F004 a return whose place a later slip has taken tells nobody to rework it: a live sender hears it in a note; of a wrapped one the tower hears only that the later slip waits for its answer", async () => {
	for (const o of [{ wrapped: false, answered: false }, { wrapped: true, answered: false }, { wrapped: true, answered: true }]) {
		const t = await world(), { w } = t;
		await t.set("received"); await t.work(); await t.tick();
		t.sent.length = 0;
		if (o.wrapped) (t.live.delete(COORD), t.wrapped.add(COORD));
		w.tick(SECOND);
		w.cars.book.noteForward({ fwd: "f".repeat(16), from: COORD, to: [INTEG], text: `${slipBlock({ head: SHA_B })}\ntodo: ${T}` });
		w.tick(SECOND);
		if (o.answered) await w.integ.set({ car: { project: "acme", head: SHA_B }, state: "received", fields: { train: "2026-11-06-m", departs: "next train" } });
		await t.set("returned");
		if (!o.wrapped) assert.deepEqual(await t.work(), []);
		await t.tick();
		assert.equal(w.cars.book.fate(`car:${SHA_A}`)?.is, o.answered ? "rides" : "waits", "work a pool item left with the first car is with the second");
		assert.deepEqual(t.sent.map((s) => [s.to, s.noWake]), o.answered ? [] : [o.wrapped ? ["sb-tower-wa", undefined] : [COORD, true]]);
		const { file, notice } = w.cars.book.read("acme").find((c) => c.file.car.head === SHA_A)!;
		assert.deepEqual(trainSettled([{ ticket: "T-15", life: { file, notice } }], w.now()), [], "and no train waits for it");
		if (!o.answered) assert.match(t.sent[0]!.text, o.wrapped ? /gate red\. Its coordinator \S+ wrapped\. Its later slip for this branch \(web, head b{40}\) has no answer yet: see that the integrator answers it\. There is nothing to rework\.$/ : /gate red\. Your later slip for this branch \(web, head b{12}\) takes its place: there is nothing to rework\.$/);
	}
});

test("a successor that took the list over gets the moves and the words", async () => {
	const t = await world({ successor: { [COORD]: SUCC }, then: ["check ws01"] });
	await t.set("received"); await t.work(); await t.tick();
	t.sent.length = 0;
	t.live.delete(COORD); t.live.add(SUCC);
	await t.set("landed");
	assert.deepEqual(await t.work(SUCC), ["todo:settle", "todo:follow-up"]);
	for (let i = 0; i < 3; i++) { await t.ask(SUCC); await t.tick(30 * SECOND); }
	assert.deepEqual(t.sent.map((s) => [s.to, s.noWake]), [[SUCC, undefined]]);
	assert.match(t.sent[0]!.text, /whose work you took over: landed in 1\.68\.0.*What you still do is todo #9\.$/);
});

test("a server restart loses no move and repeats none", async () => {
	const t = await world({ then: ["check ws01"] });
	await t.set("received"); await t.work(); await t.tick();
	await t.set("landed");
	const settled = (await t.ask()).moves.find((m) => m.event === "todo:settle")!;
	await t.w.call({ cmd: "cars-moved", session: COORD, move: settled.id, said: { ok: true, id: 3, uid: T } });
	await t.start();
	assert.deepEqual((await t.ask()).moves.map((m) => m.event), ["todo:follow-up"], "what was done is kept with the car, what was not is offered again");
	await t.work();
	t.sent.length = 0;
	await t.tick();
	assert.match(t.sent[0]!.text, /todo #9/);
	await t.start();
	assert.deepEqual((await t.ask()).moves, []);
});
