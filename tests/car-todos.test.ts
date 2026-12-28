import assert from "node:assert/strict";
import { test } from "node:test";
import { ABSENT_LOOKS, BLOCKED_LOOKS, CAR_TODOS, createCarTodos, waitingOn } from "../src/cartodo.ts";
import { type CarFile, type CarTodo, emptyCar, type NoticeRecord } from "../src/train/cars.ts";
import { type ForwardRecord } from "../src/server/carbook.ts";
import type { LinkEnd } from "../src/server/linkends.ts";
import { carMoves, CarTodos, type Departure, HOLD_MS, type Move, type TodoLife } from "../src/server/cartodos.ts";

// docs/specs/2026-12-23-car-settle.md, "The rule": the sender's todo by the state of its car. The server says what is due from its book (`carMoves`), the session writes it in its own ledger and says so.

const T = "t_k7wrx2jzfq", T2 = "t_abcdefgh23", ME = "01a29c65-0000-7000-8000-000000000001", NEXT = "01a29c65-0000-7000-8000-000000000002";
const A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(40);
const T0 = Date.parse("2026-12-24T00:00:00Z"), at = (min: number) => new Date(T0 + min * 60_000).toISOString();
const by = { session: "integ", name: "integ web", role: "main" as const, workspace: "wA" };
type State = [state: "received" | "returned" | "dropped" | "landed", min: number, more?: Record<string, unknown>];
const life = (head: string, states: State[], over: Partial<CarFile> & { record?: CarTodo; branch?: string; ticket?: string } = {}): TodoLife => {
	const { record, branch = "fix", ticket = "MP-1", ...file } = over;
	const car = emptyCar({ project: "acme", app: "web", tickets: [ticket], branch, head, coordinator: ME, todo: T, sent: at(0), ...file });
	car.states = states.map(([state, min, more]) => ({ state, at: at(min), by, ...(state === "received" ? { train: "2026-12-24-ha", departs: "next" } : state === "landed" ? { version: "1.68.0", commit: "9f9f9f9f9f9f" } : { reason: "gate red" }), ...more }));
	return { project: "acme", key: `web-${head.slice(0, 12)}.json`, file: car, ...(record ? { notice: { v: 1, states: {}, todo: record } as NoticeRecord } : {}) };
};
const forward = (head: string, min: number, todo = T, branch = "fix"): ForwardRecord => ({ fwd: "e".repeat(16), from: ME, to: ["integ"], at: T0 + min * 60_000, slips: [{ app: "web", tickets: ["MP-1"], branch, head, coordinator: ME, todo }] });
const done = (...steps: (keyof CarTodo["done"])[]): CarTodo => ({ done: Object.fromEntries(steps.map((s) => [s, { at: at(0), how: "moved" }])) });
const due = (lives: TodoLife[], forwards: ForwardRecord[] = []) => carMoves(lives, forwards).map((x) => [x.move.event, x.move.item ?? (x.move.find as { link?: string } | undefined)?.link, x.move.fields] as const);
const events = (lives: TodoLife[], forwards: ForwardRecord[] = []) => carMoves(lives, forwards).map((x) => x.move.event);

test("sent: nothing; received: the todo is handed over with the receipt, the train and the car, at the receipt's own time", () => {
	assert.deepEqual(due([], [forward(A, 0)]), []);
	assert.deepEqual(due([life(A, [["received", 14]])]), [["todo:hand-over", T, { to: `car:${A}`, receipt: "received by integ web (integ)", line: "train 1224ha, car MP-1 (aaaaaaaaa)", at: at(14) }]]);
	assert.deepEqual(events([life(A, [["received", 14]], { record: done("received") })]), [], "once");
	assert.deepEqual(events([life(A, [["received", 14]], { todo: "none" })]), [], "the slip says that no todo goes with it");
});

test("returned or dropped: the same todo is open again with the reason, once for each trip", () => {
	for (const state of ["returned", "dropped"] as const) {
		const back = life(A, [["received", 14], [state, 30]], { record: done("received") });
		assert.deepEqual(due([back]), [["todo:reopen", T, { link: `car:${A}`, reason: `${state}: gate red`, at: at(30) }]]);
		assert.deepEqual(events([{ ...back, notice: { v: 1, states: {}, todo: done("received", state) } }]), []);
	}
	assert.deepEqual(events([life(A, [["returned", 5]])]), ["todo:reopen"], "a car refused at the door too");
});

test("landed: the todo is settled whether or not steps follow; the steps become one new todo with the version and the commit", () => {
	const settle = ["todo:settle", T, { link: `car:${A}`, line: "landed 1.68.0 @ 9f9f9f9f9", at: at(60) }] as const;
	assert.deepEqual(due([life(A, [["received", 14], ["landed", 60]], { record: done("received"), then: [] })]), [settle]);
	assert.deepEqual(due([life(A, [["received", 14], ["landed", 60]], { record: done("received"), then: ["check ws01", "close MP-1"] })]), [settle,
		["todo:follow-up", undefined, { link: `car:${A} train:2026-12-24-ha`, subject: "After MP-1 landed: check ws01", lines: ["web landed 1.68.0 @ 9f9f9f9f9, train 1224ha", "check ws01", "close MP-1"] }]]);
	assert.deepEqual(events([life(A, [["received", 14], ["landed", 60]], { record: done("received", "landed", "then"), then: ["check ws01"] })]), []);
	assert.deepEqual(events([life(A, [["received", 14], ["landed", 60]])]), ["todo:hand-over", "todo:settle"], "a session that was away hears of both, the receipt first");
	assert.deepEqual(events([life(A, [["received", 14], ["landed", 60]], { todo: undefined, then: ["check ws01"] })]), ["todo:follow-up"], "the steps need no todo");
});

test("several cars of one todo: it goes when the last of them is in, with all of them, at the last receipt", () => {
	const a = life(A, [["received", 14]]), b = life(B, [["received", 20]], { branch: "fix-api" });
	assert.deepEqual(events([a], [forward(A, 0), forward(B, 0, T, "fix-api")]), [], "one slip of it is not answered yet");
	assert.deepEqual(due([a, b], [forward(A, 0), forward(B, 0, T, "fix-api")]).map(([, item, f]) => [item, f.to, f.at]), [[T, `car:${A} car:${B}`, at(20)]]);
	assert.deepEqual(events([a], [forward(A, 0), forward(B, 0, T, "fix-api"), forward(C, 5, T, "fix-api")]), [], "nor its replacement");
	assert.deepEqual(events([a, life(C, [["received", 21]], { branch: "fix-api", sent: at(5) })], [forward(A, 0), forward(B, 0, T, "fix-api"), forward(C, 5, T, "fix-api")]), ["todo:hand-over"], "a slip sent again for the same branch takes the place of the one before");
	const two = life(B, [["received", 40]], { branch: "fix-api", sent: at(35) });
	assert.deepEqual(due([life(A, [["received", 14]], { record: done("received") }), two]).map(([, , f]) => f.to), [`car:${A} car:${B}`], "a second car sent later joins it");
});

test("F001 a todo two sessions have goes from each list that owes a receipt, with every link; what one says marks its own cars alone", async () => {
	const a = life(A, [["received", 20]]), b = life(B, [["received", 14]], { branch: "fix-api", coordinator: NEXT }), s = server([a, b]), to = `car:${A} car:${B}`;
	const mine = (await s.todos.ask(ME, [])).moves, theirs = (await s.todos.ask(NEXT, [])).moves;
	assert.deepEqual([mine, theirs].map((moves) => moves.map((m) => [m.event, m.item, m.fields.to, m.fields.at])), Array(2).fill([["todo:hand-over", T, to, at(20)]]));
	assert.notEqual(mine[0]!.id, theirs[0]!.id);
	assert.equal(await s.todos.moved(ME, theirs[0]!.id, { ok: true }), false);
	assert.equal(await s.todos.moved(ME, mine[0]!.id, { final: "unknown" }), true);
	assert.deepEqual([a, b].map((l) => l.notice?.todo?.done.received?.how), ["unknown", undefined]);
	assert.equal(await s.todos.moved(NEXT, theirs[0]!.id, { ok: true, id: 7, uid: T }), true);
	assert.deepEqual([a, b].map((l) => l.notice?.todo?.done.received?.how), ["unknown", "moved"]);
	const again = [life(A, [["received", 20]]), life(B, [["received", 14]], { branch: "fix-api", coordinator: NEXT })], w = server(again);
	w.todos.close(again[0]!.file.states[0]!, "wrapped");
	assert.deepEqual([(await w.todos.ask(ME, [])).moves.length, (await w.todos.ask(NEXT, [])).moves.length], [0, 1]);
});

test("one of several cars comes back: the todo stays with the sender until a repaired car is in", () => {
	const back = life(A, [["received", 14], ["returned", 30]], { record: done("received", "returned") }), rides = life(B, [["received", 40]], { branch: "fix-api" });
	assert.deepEqual(events([back, rides]), [], "the car sent before the return does not take the todo away from the repair");
	const repaired = life(C, [["received", 50]], { sent: at(45) });
	assert.deepEqual(due([back, rides, repaired]).map(([e, , f]) => [e, f.to, f.at]), [["todo:hand-over", `car:${B} car:${C}`, at(50)]]);
	const late = life(A, [["received", 14], ["returned", 30]]);
	assert.deepEqual(events([late, repaired]), ["todo:hand-over"], "a return the sender has already answered with a new car opens nothing");
	const api = life(C, [["received", 50]], { branch: "fix-api", sent: at(45) });
	assert.deepEqual(events([late, api]), ["todo:reopen", "todo:hand-over"], "a car sent since for another branch: both due at once, in this order, each at its own time");
});

test("F004 a newer head sent before the first is answered: the return of the older one opens nothing, in either order of the answers, with a third head too", () => {
	const slips = [forward(A, 0), forward(B, 5)], a = life(A, [["returned", 10]], { sent: at(0) }), b = (min: number, record?: CarTodo) => life(B, [["received", min]], { sent: at(5), record });
	// The older one is answered first.
	assert.deepEqual(events([a], slips), [], "the newer slip is not answered yet");
	assert.deepEqual(due([a, b(11)], slips).map(([e, , f]) => [e, f.to, f.at]), [["todo:hand-over", `car:${B}`, at(11)]]);
	// The newer one first.
	assert.deepEqual(events([b(9)], slips), ["todo:hand-over"]);
	assert.deepEqual(events([b(9, done("received")), a], slips), [], "its return leaves the todo with the car that rides");
	// Both were in: the todo went with the older one, or with both, and stays with the newer one alone.
	const was = life(A, [["received", 3], ["returned", 20]], { sent: at(0), record: done("received") });
	assert.deepEqual(events([was], slips), []);
	assert.deepEqual(due([was, b(11, done("received"))], slips).map(([e, , f]) => [e, f.to, f.at]), [["todo:hand-over", `car:${B}`, at(20)]], "the car that came back holds nobody's dependents any more");
	// A third head.
	const all = [...slips, forward(C, 12)], second = life(B, [["received", 11], ["returned", 13]], { sent: at(5), record: done("received") });
	assert.deepEqual(events([a, second], all), []);
	assert.deepEqual(due([a, second, life(C, [["received", 14]], { sent: at(12) })], all).map(([e, , f]) => [e, f.to, f.at]), [["todo:hand-over", `car:${C}`, at(14)]]);
	const third = life(C, [["received", 14], ["dropped", 30]], { sent: at(12), record: done("received") });
	assert.deepEqual(due([a, second, third], all).map(([e, , f]) => [e, f.link]), [["todo:reopen", `car:${C}`]], "the last one that came back opens it");
	assert.deepEqual(events([a], [forward(A, 0), forward(B, 5, T2)]), ["todo:reopen"], "a later car of another todo takes no place of this one's");
	assert.deepEqual(events([a], []), ["todo:reopen"], "nor does a slip the server has lost, or that nobody answered in a day");
});

test("F011 the same head sent again, with its branch corrected or while it rides, holds nothing up", () => {
	const twice = [forward(A, 0, T, "typo"), forward(A, 5)], a = life(A, [["received", 10]], { sent: at(5) });
	assert.deepEqual(events([], twice), []);
	assert.deepEqual(events([a], twice), ["todo:hand-over"]);
	assert.deepEqual(events([life(A, [["returned", 3]], { branch: "typo", sent: at(0) })], twice), [], "returned for its branch, and already sent again with the right one");
	assert.deepEqual(events([a, life(B, [["received", 11]], { branch: "fix-api" })], [forward(A, 0), forward(A, 20)]), ["todo:hand-over"], "a slip sent again after the receipt is of the car that rides");
	const back = life(A, [["received", 10], ["returned", 15]], { sent: at(5), record: done("received", "returned") }), rides = life(B, [["received", 11]], { branch: "fix-api", sent: at(9) });
	assert.deepEqual(events([back, rides], [forward(A, 20)]), [], "sent again after its return, it is a new trip that waits for its answer");
});

test("a slip without a todo: the session is asked which one waited on the car", () => {
	const [move] = carMoves([life(A, [["received", 14]], { todo: undefined })], []);
	assert.deepEqual([move!.move.item, move!.move.find], [undefined, { link: `car:${A}`, tickets: ["MP-1"] }]);
	assert.deepEqual(events([life(A, [["received", 14]], { todo: undefined, record: { uid: "none", done: {} } })]), []);
	assert.deepEqual(due([life(A, [["received", 14], ["returned", 30]], { todo: undefined, record: { uid: T2, ...done("received") } })]).map(([, item]) => item), [T2]);
	const task = (id: number, over: Record<string, unknown>) => ({ id, uid: `t_${"abcdefgh"[id]}bcdefgh23`, subject: `work ${id}`, status: "in_progress", waitsOn: [`car:${A.slice(0, 9)}`], ...over });
	const found = (tasks: ReturnType<typeof task>[]) => waitingOn(tasks as never, `car:${A}`, ["MP-1"])?.id;
	assert.equal(found([task(1, {})]), 1);
	assert.equal(found([task(1, {}), task(2, { subject: "MP-1 the fix", status: "pending" })]), 2, "of several, the one that names the ticket");
	assert.equal(found([task(1, {}), task(2, {})]), undefined);
	assert.equal(found([task(1, { status: "pending", subject: "use it" })]), undefined, "work that waits for the landing to begin is another todo");
	assert.equal(found([task(1, { status: "completed" })]), undefined);
	for (const subject of ["MP-200 coordinate", "MP-200 coordinate MP-1"]) assert.equal(found([task(1, { subject })]), undefined, "F005 a todo about other work only waits");
	assert.equal(found([task(1, { subject: "wait for MP-1", ticket: "MP-200" })]), undefined);
});

// ---- the server: who is asked, and what a session's word changes

function server(lives: TodoLife[], o: { successor?: Record<string, string>; forwards?: ForwardRecord[]; departures?: Departure[]; over?: Record<string, LinkEnd> } = {}) {
	let clock = T0 + 60_000 * 1000;
	const todos = new CarTodos({
		now: () => clock, successor: (id) => o.successor?.[id] ?? id, departures: () => o.departures ?? [], over: async (link) => o.over?.[link],
		book: { todoRead: () => ({ lives, forwards: o.forwards ?? [] }), updateTodo: (_p, key, entry, change) => { const l = lives.find((x) => x.key === key && x.file.states.includes(entry))!; l.notice ??= { v: 1, states: {} }; change((l.notice.todo ??= { done: {} })); } },
	});
	return { todos, lives, tick: (ms: number) => void (clock += ms), now: () => clock };
}

test("only the session that holds the todo, or the one that took over from it, is offered its moves; a repeat of a lost answer offers them again", async () => {
	const s = server([life(A, [["received", 14]])], { successor: { [ME]: NEXT } });
	assert.deepEqual((await s.todos.ask("someone", [])).moves, []);
	const [mine] = (await s.todos.ask(ME, [])).moves, [heir] = (await s.todos.ask(NEXT, [])).moves;
	assert.deepEqual([mine!.own, heir!.own, mine!.id === heir!.id], [true, undefined, true]);
	assert.equal(await s.todos.moved("someone", mine!.id, { ok: true }), false, "nobody else ends it");
	assert.equal((await s.todos.ask(ME, [])).moves.length, 1);
	assert.equal(await s.todos.moved(NEXT, mine!.id, { ok: true, id: 3, uid: T }), true);
	assert.deepEqual([(await s.todos.ask(ME, [])).moves, s.lives[0]!.notice!.todo!.done.received!.id], [[], 3]);
	assert.equal(await s.todos.moved(NEXT, mine!.id, { ok: true }), false, "a second word changes nothing");
});

test("F005 a slip sent again with another todo: the first one is open again, or rides without the car, and the second goes with it", () => {
	const wrong = (over: Partial<CarTodo> = {}): CarTodo => ({ uid: T2, since: at(20), was: [{ uid: T, at: at(20), holder: ME }], done: {}, ...over });
	const one = life(A, [["received", 14]], { record: wrong() });
	assert.deepEqual(due([one]).map(([e, item, f]) => [e, item, f.at]), [["todo:hand-over", T2, at(20)], ["todo:reopen", T, at(20)]], "each after what its list knows");
	assert.match(String(due([one])[1]![2].reason), /^car MP-1 \(aaaaaaaaa\) carries another todo$/);
	const other = life(B, [["received", 10]], { branch: "fix-api", record: done("received") });
	assert.deepEqual(due([one, other]).map(([e, item, f]) => [e, item, f.to, f.at]), [["todo:hand-over", T2, `car:${A}`, at(20)], ["todo:hand-over", T, `car:${B}`, at(20)]], "another car of the first one rides on");
	assert.deepEqual(due([life(A, [["received", 14], ["landed", 60]], { record: wrong({ since: at(70), was: undefined }) })]).map(([e, item, f]) => [e, item, f.at]), [["todo:hand-over", T2, at(70)], ["todo:settle", T2, at(70)]], "a landed car too");
	assert.deepEqual(events([life(A, [["received", 14], ["landed", 60]], { todo: undefined, record: wrong({ was: undefined, done: { received: { at: at(20), how: "moved", id: 4 }, landed: { at: at(60), how: "moved" } } }) })]), [], "the sender was asked, so nothing is left unsaid");
});

test("a todo that moved to another session is asked for there; stale, closed and unknown are the end of it", async () => {
	const s = server([life(A, [["received", 14]])]), [move] = (await s.todos.ask(ME, [])).moves;
	await s.todos.moved(ME, move!.id, { moved: NEXT });
	assert.deepEqual((await s.todos.ask(ME, [])).moves, []);
	const [there] = (await s.todos.ask(NEXT, [])).moves;
	assert.equal(there!.id, move!.id);
	for (const final of ["stale", "closed", "unknown"]) {
		const one = server([life(A, [["received", 14]])]);
		await one.todos.moved(ME, move!.id, { final });
		assert.deepEqual([(await one.todos.ask(ME, [])).moves, one.todos.open(one.lives[0]!.file)], [[], []], final);
	}
});

test("a landing answers every session whose todos wait on that car, by the link as they wrote it", async () => {
	const s = server([life(A, [["received", 14], ["landed", 60]]), life(B, [["received", 14]])]);
	const { landed, moves } = await s.todos.ask("someone", [`car:${A.slice(0, 9)}`, `car:${B}`, "car:zz", 4]);
	assert.deepEqual([landed, moves], [[{ link: `car:${A.slice(0, 9)}`, line: "landed 1.68.0 @ 9f9f9f9f9", at: at(60) }], []]);
});

test("a notice somebody must act on waits for the todo, then says what became of it; a landing nothing follows is not told at all", async () => {
	const lives = [life(A, [["received", 14]], { then: ["check ws01"] })], s = server(lives), file = () => lives[0]!.file;
	const voice = () => s.todos.voice(file().states.at(-1)!, ME);
	file().states[0]!.at = new Date(s.now()).toISOString();
	const [move] = (await s.todos.ask(ME, [])).moves;
	const word = { note: true, next: "sb hands its todo over to the train once each of its cars is received; a return opens it again. If nothing else is left, call boss_wrap." };
	assert.deepEqual([s.todos.settles(ME), s.todos.settles("other"), voice()], [true, false, word], "a receipt is said at once: the departure waits for it");
	await s.todos.moved(ME, move!.id, { ok: true, id: 3, uid: T });
	assert.deepEqual(voice(), word);
	file().states.push({ state: "landed", at: new Date(s.now()).toISOString(), by, version: "1", commit: "9".repeat(12) });
	assert.deepEqual(voice(), { wait: true });
	const then = (await s.todos.ask(ME, [])).moves.find((m) => m.event === "todo:follow-up")!;
	await s.todos.moved(ME, then.id, { ok: true, id: 9 });
	assert.deepEqual(voice(), { note: false, next: "What you still do is todo #9." });
	file().then = [];
	delete lives[0]!.notice!.todo!.done.then;
	assert.deepEqual(voice(), { quiet: true });
	file().states[1] = { state: "returned", at: new Date(s.now()).toISOString(), by, reason: "red" };
	assert.deepEqual(voice(), { wait: true });
	s.tick(HOLD_MS);
	assert.deepEqual(voice(), { note: false, next: "Rework the car, then send a new car slip." }, "a return is told without the todo when the session does not answer in a minute");
	s.tick(60_000);
	assert.equal(s.todos.settles(ME), false, "a session that stops asking is told as before");
});

test("a car sent before the slip had these lines: what its todo still named comes back at the landing, since nobody was asked for it", () => {
	const was = { uid: T, done: { received: { at: at(0), how: "moved", id: 3 } } }, states: State[] = [["received", 14], ["landed", 60]];
	assert.deepEqual(due([life(A, states, { todo: undefined, record: was })]).map(([event, , f]) => [event, (f as { subject?: string }).subject, (f as { lines?: string[] }).lines]), [["todo:settle", undefined, undefined], ["todo:follow-up", "After MP-1 landed: what todo #3 still names",
		["web landed 1.68.0 @ 9f9f9f9f9, train 1224ha", "The slip of this car did not say what comes after the landing. Do what todo #3 still names, or complete this one if that is nothing."]]]);
	assert.deepEqual(events([life(A, states, { todo: undefined, then: [], record: was })]), ["todo:settle"], "then: none is an answer");
	assert.deepEqual(events([life(A, states, { record: was })]), ["todo:settle"], "and so is a slip that sb filled in");
	assert.deepEqual(events([life(A, states, { todo: undefined, record: { uid: "none", done: {} } })]), [], "no todo went with it");
});

/** One head that rides for two apps, each slip with its own steps. */
const both = (web: State[], api: State[], o: { web?: Parameters<typeof life>[2]; api?: Parameters<typeof life>[2] } = {}) => {
	const pair = [life(A, web, { then: ["check ws01"], ...o.web }), life(A, api, { app: "rest-api", then: ["run the job", "close MP-1"], ...o.api })];
	pair[1]!.key = pair[1]!.key.replace("web", "rest-api");
	return pair;
};
test("F007 one head in two apps: the todo is settled, waits end and the steps come back once, after its last landing, with the steps of both", async () => {
	const rec = (...steps: (keyof CarTodo["done"])[]) => ({ record: done("received", ...steps) });
	const one = both([["received", 14], ["landed", 60]], [["received", 14]], { web: rec(), api: rec() });
	assert.deepEqual(events(one), [], "the other one still rides");
	assert.deepEqual((await server(one).todos.ask("someone", [`car:${A}`])).landed, [], "nor does a wait on the car end");
	assert.deepEqual(events([one[0]!], [forward(A, 20)].map((f) => ({ ...f, slips: [{ ...f.slips[0]!, app: "rest-api" }] }))), [], "nor when the second slip has no answer yet");
	const all = both([["received", 14], ["landed", 60]], [["received", 14], ["landed", 90]], { web: rec(), api: rec() });
	assert.deepEqual(due(all).map(([e, i, f]) => [e, i, f.link, f.at ?? f.lines]), [["todo:settle", T, `car:${A}`, at(90)],
		["todo:follow-up", undefined, `car:${A} train:2026-12-24-ha`, ["web landed 1.68.0 @ 9f9f9f9f9, train 1224ha", "check ws01", "rest-api landed 1.68.0 @ 9f9f9f9f9, train 1224ha", "run the job", "close MP-1"]]]);
	assert.deepEqual((await server(all).todos.ask("someone", [`car:${A}`])).landed.map((l) => l.at), [at(90)]);
	// Another app's car is another sender's: each hears of its own steps, and the waits still end together.
	const theirs = both([["received", 14], ["landed", 60]], [["received", 14]], { web: rec(), api: { ...rec(), coordinator: NEXT, todo: T2 } });
	assert.deepEqual(events(theirs), ["todo:follow-up"]);
});

test("a landing lets nothing go on while another slip of the same todo has no answer", () => {
	const home = life(A, [["received", 14], ["landed", 60]], { record: done("received") }), slips = [forward(A, 0), forward(B, 50, T, "fix-api")];
	assert.deepEqual(events([home], slips), []);
	assert.deepEqual(due([home, life(B, [["received", 70]], { branch: "fix-api", sent: at(50) })], slips).map(([e, , f]) => [e, f.to ?? f.link]), [["todo:hand-over", `car:${A} car:${B}`], ["todo:settle", `car:${A}`]]);
});

test("F007 one of the two apps came back: the todo is settled with the car that takes its place, and the steps of a later landing of the same head are a todo of their own", () => {
	const web = { record: done("received") }, back: State[] = [["received", 14], ["returned", 70]];
	const [w, a] = both([["received", 14], ["landed", 60]], back, { web, api: { record: done("received", "returned") } });
	assert.deepEqual(events([w!, a!]), ["todo:follow-up"], "the todo is open again, and what follows the landing that was is due");
	const next = life(B, [["received", 80], ["landed", 95]], { app: "rest-api", sent: at(75) });
	assert.deepEqual(due([{ ...w!, notice: { v: 1, states: {}, todo: done("received", "then") } }, a!, next]).map(([e, , f]) => [e, f.to ?? f.link, f.at]), [["todo:hand-over", `car:${A} car:${B}`, at(80)], ["todo:settle", `car:${A}`, at(95)], ["todo:settle", `car:${B}`, at(95)]], "the work of the first head has landed when the car in its place has");
	const again = life(A, [["received", 80], ["landed", 95]], { app: "rest-api", sent: at(75), then: ["run the job"], record: done("received", "landed") });
	assert.deepEqual(due([{ ...w!, notice: { v: 1, states: {}, todo: done("received", "landed", "then") } }, a!, again]).map(([e, , f]) => [e, f.link]), [["todo:follow-up", `car:${A} train:2026-12-24-ha`]], "the list knows the first one by the car alone");
});

test("F007 the notices of one head in two apps: the first landing waits for the last, which wakes the sender once; a sender that is gone loses no steps", async () => {
	const lives = both([["received", 14], ["landed", 60]], [["received", 14]], { web: { record: done("received") }, api: { record: done("received"), then: [] } }), s = server(lives);
	const voice = (i: number) => s.todos.voice(lives[i]!.file.states.at(-1)!, ME);
	await s.todos.ask(ME, []);
	s.tick(HOLD_MS);
	assert.deepEqual(voice(0), { wait: true, waived: true });
	assert.deepEqual(s.todos.steps(lives[0]!.file.states.at(-1)!)!.lines.slice(1), ["check ws01"], "nobody is there to wait: they are posted at once");
	lives[1]!.file.states.push({ state: "landed", at: at(90), by, version: "1.68.0", commit: "9f9f9f9f9f9f" });
	const then = (await s.todos.ask(ME, [])).moves.find((m) => m.event === "todo:follow-up")!;
	await s.todos.moved(ME, then.id, { ok: true, id: 9 });
	assert.deepEqual([voice(0), voice(1)], [{ quiet: true }, { note: false, next: "What you still do is todo #9." }]);
	const gone = both([["received", 14], ["landed", 60]], [["received", 14]], { web: { record: done("received") }, api: { record: done("received") } }), g = server(gone);
	g.todos.close(gone[0]!.file.states.at(-1)!, "posted");
	assert.equal(g.todos.steps(gone[0]!.file.states.at(-1)!), undefined, "posted once");
	gone[1]!.file.states.push({ state: "landed", at: at(90), by, version: "1.68.0", commit: "9f9f9f9f9f9f" });
	assert.deepEqual(g.todos.steps(gone[1]!.file.states.at(-1)!)!.lines.slice(1), ["run the job", "close MP-1"]);
});

const LEFT: Departure = { project: "acme", code: "2026-12-24-ha", session: "01a29c65-train", integrator: ME, at: at(5) };
test("departure: the integrator's train todo is handed over to the train when it opened, once for each session of it; a wait on the train is over when it ended", async () => {
	const s = server([], { departures: [LEFT], over: { "train:2026-12-24-ha": { line: "train 1224ha ended", at: at(90) } } });
	assert.deepEqual((await s.todos.ask("someone", [])).moves, []);
	const { moves: [gone] } = await s.todos.ask(ME, []);
	assert.deepEqual([gone!.event, gone!.find, gone!.fields], ["todo:hand-over", { project: "acme", train: "2026-12-24-ha" }, { to: "train:2026-12-24-ha", receipt: "opened as session 01a29c65-train", line: "train 1224ha, session 01a29c65", at: at(5) }]);
	assert.deepEqual(s.todos.openTrain("acme", "2026-12-24-ha"), ["its departure todo has not moved"]);
	assert.equal(await s.todos.moved("someone", gone!.id, { ok: true }), false);
	assert.equal(await s.todos.moved(ME, gone!.id, { none: true }), true, "the integrator completed it itself");
	assert.deepEqual([(await s.todos.ask(ME, [])).moves, s.todos.openTrain("acme", "2026-12-24-ha")], [[], []]);
	const { landed } = await s.todos.ask(ME, ["train:2026-12-24-ha", "train:2026-12-24-hc"]);
	assert.deepEqual(landed, [{ link: "train:2026-12-24-ha", line: "train 1224ha ended", at: at(90) }]);
});

test("a train waits an hour only for a todo that a session can move now", async () => {
	const s = server([life(A, [["received", 14], ["returned", 30]])], { departures: [LEFT] }), file = s.lives[0]!.file;
	s.tick(60_000);
	assert.deepEqual([s.todos.open(file), s.todos.openTrain("acme", LEFT.code)], [[], []], "nobody asks: a session that is away, or runs an older sb");
	await s.todos.ask(ME, []);
	assert.deepEqual(s.todos.open(file), ["its todo has not moved (returned)"]);
	assert.equal(s.todos.openTrain("acme", LEFT.code).length, 1);
});

// ---- the session: its own ledger, asked first

type Answer = Record<string, unknown> | undefined;
function session(answer: (event: string, request: Record<string, unknown>) => Answer, tasks: Record<string, unknown>[] = [{ id: 3, uid: T, subject: "the fix", status: "in_progress" }, { id: 5, uid: T2, subject: "use the fix", status: "pending" }], woke?: (links: readonly string[]) => boolean) {
	const asked: [string, Record<string, unknown>][] = [], told: Record<string, unknown>[] = [], sent: { message: Record<string, unknown>; options: unknown }[] = [], said: string[] = [], order: string[] = [];
	const todos = createCarTodos({
		me: () => ME, importing: () => false, ...(woke && { woke }), snapshot: () => ({ v: 1, tasks }), say: (t) => void said.push(t),
		call: async (request) => (told.push(request), order.push("told"), { ok: true }),
		pi: {
			events: { on: () => () => {}, emit: (event: string, request: unknown) => { const r = request as Record<string, unknown>, a = answer(event, r); if (r.link === undefined && r.to === undefined) return void (a && (r.out = Promise.resolve({ ok: false, code: "invalid" }))); asked.push([event, { ...r }]); order.push("ledger"); if (a) r.out = Promise.resolve(a); } },
			sendMessage: (message: unknown, options: unknown) => { order.push("message"); sent.push({ message: message as Record<string, unknown>, options }); },
		} as never,
	});
	return { todos, asked, told, sent, said, order, tasks };
}
const move = (over: Partial<Move> = {}): Move => ({ id: "m1", event: "todo:hand-over", item: T, own: true, fields: { to: `car:${A}`, receipt: "r", line: "train 1224ha, car MP-1", at: at(14) }, ...over });
const settle = (over: Partial<Move> = {}): Move => move({ id: "m2", event: "todo:settle", fields: { link: `car:${A}`, line: "landed 1.68.0", at: at(60) }, ...over });

test("the session asks its ledger with its own id, tells the server, and says nothing of a move its notice will tell", async () => {
	const s = session(() => ({ ok: true, changed: true, id: 3, uid: T, status: "completed", unsettled: [`car:${A}`], released: [] }));
	assert.deepEqual(s.todos.question(), { todos: true, links: [] });
	await s.todos.answered({ ok: true, cars: [], moves: [move()], landed: [] });
	assert.deepEqual(s.asked, [["todo:hand-over", { v: 1, sessionId: ME, item: T, to: `car:${A}`, receipt: "r", line: "train 1224ha, car MP-1", at: at(14) }]]);
	assert.deepEqual([s.told, s.sent], [[{ cmd: "cars-moved", session: ME, move: "m1", said: { ok: true, id: 3, uid: T } }], []]);
	await s.todos.answered({ ok: true, cars: [] });
	assert.equal(s.asked.length, 1, "a server that knows no moves is no error");
});

test("what a landing lets go on wakes the session once, without the car's own todo; the ledger is asked before sb writes a line of its own", async () => {
	const s = session(() => ({ ok: true, changed: true, cleared: [], released: [{ id: 3, uid: T }, { id: 5, uid: T2 }] }));
	await s.todos.answered({ moves: [settle(), settle({ id: "m3" })], landed: [] });
	assert.deepEqual([s.sent.length, s.sent[0]!.options, s.sent[0]!.message.customType], [1, { triggerTurn: true, deliverAs: "followUp" }, CAR_TODOS]);
	assert.match(String(s.sent[0]!.message.content), /#5 «use the fix» can go on: landed 1\.68\.0/);
	assert.doesNotMatch(String(s.sent[0]!.message.content), /#3/);
	assert.deepEqual(s.order, ["ledger", "told", "ledger", "told", "message"]);
	const quiet = session(() => ({ ok: true, changed: true, cleared: [], released: [{ id: 3, uid: T }] }));
	await quiet.todos.answered({ moves: [settle()], landed: [] });
	assert.deepEqual(quiet.sent, [], "its own todo is no reason to wake");
});

test("a train that ended and landed nothing settles the todo that went with it, and clears no wait for what it carried", async () => {
	const link = "train:2026-12-24-ha", end = { link, line: "train 1224ha ended and landed nothing", at: at(60), none: true as const }, reply = () => ({ ok: true, changed: true, cleared: [], released: [] });
	const waiting = session(reply, [{ id: 5, uid: T2, subject: "use the fix", status: "pending", metadata: { waitsOn: link } }]);
	await waiting.todos.answered({ moves: [], landed: [end] });
	assert.deepEqual([waiting.asked, waiting.sent], [[], []]);
	const rode = session(reply, [{ id: 3, uid: T, subject: "the train", status: "completed", handedOver: { to: link, receipt: "r", line: "x", at: at(1) } }]);
	await rode.todos.answered({ moves: [], landed: [end] });
	assert.equal(rode.asked[0]![0], "todo:settle");
});

test("a landing before the wait's own date wakes the session, which clears the date; not while a prerequisite is open, another link is left, or the todo is a pool item's copy", async () => {
	const until = "2099-01-01T00:00:00Z", wait = { waitsOn: `car:${A}`, until }, tasks = [
		{ id: 5, uid: T2, subject: "use the fix", status: "pending", metadata: wait }, { id: 6, subject: "after", status: "pending", blockedBy: [5], metadata: wait },
		{ id: 7, subject: "two links", status: "pending", metadata: { ...wait, waitsOn: `car:${A} car:${B}` } }, { id: 8, subject: "claimed", status: "pending", metadata: { ...wait, pool: { key: "k", item: "p_abcdefghij", claim: 1 } } }];
	const s = session(() => ({ ok: true, changed: true, cleared: [{ id: 5, uid: T2, until }, { id: 6, until }, { id: 7, waitsOn: `car:${B}`, until }, { id: 8, until }], released: [] }), tasks);
	await s.todos.answered({ moves: [], landed: [{ link: `car:${A}`, line: "landed 1.68.0", at: at(60) }] });
	assert.equal(s.sent.length, 1);
	assert.match(String(s.sent[0]!.message.content), /#5 «use the fix» can go on: car:aaaaaaaaa landed 1\.68\.0, before its date \(2099-01-01T00:00:00Z\): clear its until first/);
	assert.doesNotMatch(String(s.sent[0]!.message.content), /#[678]/);
});

test("a wait on a landed car is cleared on this list, and the todo that waited is told; one a move cleared is not asked again", async () => {
	const tasks = [{ id: 5, uid: T2, subject: "use the fix", status: "pending", metadata: { waitsOn: `car:${A.slice(0, 9)}` } }];
	const s = session(() => ({ ok: true, changed: true, cleared: [{ id: 5 }], released: [{ id: 5, uid: T2 }] }), tasks);
	assert.deepEqual(s.todos.question(), { todos: true, links: [`car:${A.slice(0, 9)}`] });
	const landed = [{ link: `car:${A.slice(0, 9)}`, line: "landed 1.68.0", at: at(60) }];
	await s.todos.answered({ moves: [], landed });
	assert.deepEqual(s.asked, [["todo:settle", { v: 1, sessionId: ME, ...landed[0] }]]);
	assert.match(String(s.sent[0]!.message.content), /#5 «use the fix» can go on/);
	tasks[0]!.metadata.waitsOn = "the boss";
	await s.todos.answered({ moves: [], landed });
	assert.equal(s.asked.length, 1);
	assert.deepEqual(s.todos.question(), { todos: true, links: [] }, "a wait in words is no link");
});

test("a landing that the wake of a parked main has just named clears the wait as a note; one it did not name still wakes", async () => {
	const link = `car:${A.slice(0, 9)}`, other = `car:${B.slice(0, 9)}`, tasks = [{ id: 5, uid: T2, subject: "use the fix", status: "pending", metadata: { waitsOn: link } }, { id: 6, uid: T, subject: "use the other", status: "pending", metadata: { waitsOn: other } }];
	for (const [ended, id, wakes] of [[link, 5, false], [other, 6, true]] as const) {
		const s = session(() => ({ ok: true, changed: true, cleared: [], released: [{ id }] }), tasks, (links) => links.every((l) => l === link));
		await s.todos.answered({ moves: [], landed: [{ link: ended, line: "landed 1.68.0", at: at(60) }] });
		assert.deepEqual([s.asked.length, s.sent.length, s.sent[0]!.options], [1, 1, wakes ? { triggerTurn: true, deliverAs: "followUp" } : { triggerTurn: false, deliverAs: "nextTurn" }]);
	}
});

test("a landing whose todo is on another list, or on none, is asked here once more without it", async () => {
	for (const [code, said] of [["moved", { moved: NEXT }], ["unknown", { final: "unknown" }]] as const) {
		const s = session((_e, r) => (r.item ? { ok: false, code, refusal: "x", ...(code === "moved" ? { movedTo: NEXT } : {}) } : { ok: true, changed: true, cleared: [], released: [{ id: 5, uid: T2 }] }));
		await s.todos.answered({ moves: [settle()], landed: [] });
		assert.deepEqual([s.asked.map(([, r]) => r.item), s.told.map((r) => r.said), s.sent.length], [[T, undefined], [said], 1]);
	}
	const back = session(() => ({ ok: false, code: "moved", refusal: "x", movedTo: NEXT }));
	await back.todos.answered({ moves: [move()], landed: [] });
	assert.deepEqual([back.asked.length, back.told.map((r) => r.said)], [1, [{ moved: NEXT }]]);
});

test("stale and closed are answers, not errors: told to the server, never asked again, said to nobody", async () => {
	for (const code of ["stale", "closed", "invalid"]) {
		const s = session(() => ({ ok: false, code, refusal: "x" }));
		await s.todos.answered({ moves: [move()], landed: [] });
		assert.deepEqual([s.told.map((r) => r.said), s.said, s.sent], [[{ final: code }], [], []]);
	}
});

test("a ledger that cannot write is asked a bounded number of times, the reason is said once and never written to the session; a new start asks again", async () => {
	const s = session(() => ({ ok: false, code: "blocked", refusal: "another pi wrote to the file" }));
	for (let i = 0; i < BLOCKED_LOOKS + 5; i++) await s.todos.answered({ moves: [move()], landed: [] });
	assert.deepEqual([s.asked.length, s.told, s.sent, s.said.length], [BLOCKED_LOOKS, [], [], 1]);
	assert.match(s.said[0]!, /another pi wrote to the file/);
	s.todos.restarted();
	await s.todos.answered({ moves: [move()], landed: [] });
	assert.equal(s.asked.length, BLOCKED_LOOKS + 1);
});

test("no ledger answers: a few looks later the session is told as before, which is said once; a ledger that was only starting loses nothing", async () => {
	let up = false;
	const slow = session(() => (up ? { ok: true, changed: true, id: 3 } : undefined)), cars = [{}];
	for (let i = 1; i < ABSENT_LOOKS; i++) { assert.deepEqual(slow.todos.question(), {}, "it does not offer to move todos"); await slow.todos.answered({ cars }); }
	up = true;
	assert.deepEqual([slow.todos.question().todos, slow.said], [true, []]);
	await slow.todos.answered({ cars, moves: [move()], landed: [] });
	assert.deepEqual([slow.told.length, slow.said], [1, []]);
	const old = session(() => undefined);
	for (let i = 0; i < ABSENT_LOOKS + 3; i++) { assert.deepEqual(old.todos.question(), {}); await old.todos.answered({ cars: [] }); }
	assert.deepEqual(old.said, [], "nothing is said to a session without a car");
	for (let i = 0; i < 3; i++) { old.todos.question(); await old.todos.answered({ cars }); }
	assert.deepEqual([old.asked, old.said.length, old.sent], [[], 1, []]);
});

test("a successor whose list has not come yet waits for it; a move after its notice was told is listed once as a note", async () => {
	const s = session(() => ({ ok: true, changed: true, id: 3, released: [] }), []);
	await s.todos.answered({ moves: [move({ own: undefined })], landed: [] });
	assert.deepEqual([s.asked, s.told], [[], []]);
	s.tasks.push({ id: 3, uid: T, subject: "the fix", status: "in_progress" });
	await s.todos.answered({ moves: [move({ own: undefined, late: true }), move({ id: "m9", event: "todo:reopen", late: true, fields: { link: `car:${B}`, reason: "returned: red", at: at(30) } })], landed: [] });
	assert.deepEqual([s.sent.length, s.sent[0]!.options], [1, { triggerTurn: false, deliverAs: "nextTurn" }]);
	assert.equal(s.sent[0]!.message.content, "sb: #3 is handed over (train 1224ha, car MP-1).\nsb: #3 is open again (returned: red).");
});

test("departure: the session hands over its train todo of that train, and says so when it has none open", async () => {
	const sb = { kind: "train", project: "acme", train: "2026-12-24-ha" }, find = { project: "acme", train: "2026-12-24-ha" }, fields = { to: "train:2026-12-24-ha", receipt: "opened as session x", line: "train 1224ha", at: at(5) };
	const s = session(() => ({ ok: true, changed: true, id: 7, released: [] }), [{ id: 6, uid: T2, subject: "other", status: "pending", metadata: { sb: { ...sb, train: "2026-12-24-hb" } } }, { id: 7, uid: T, subject: "depart", status: "in_progress", metadata: { sb } }]);
	await s.todos.answered({ moves: [move({ item: undefined, find, fields })], landed: [] });
	assert.deepEqual([s.asked[0]![1].item, s.sent], [T, []]);
	s.tasks[1] = { id: 7, uid: T, subject: "depart", status: "completed", metadata: { sb }, handedOver: { to: "train:2026-12-24-ha", receipt: "r", line: "l", at: at(5) } };
	assert.deepEqual(s.todos.question(), { todos: true, links: ["train:2026-12-24-ha"] }, "it asks for the end of the train it went to");
	await s.todos.answered({ moves: [move({ id: "again", item: undefined, find, fields: { ...fields, receipt: "opened as session y", at: at(20) } })], landed: [] });
	assert.deepEqual([s.asked[1]![1].item, s.asked[1]![1].receipt], [T, "opened as session y"], "a train opened again before assembly has a session of its own, which the yard reads from here");
	s.tasks.pop();
	await s.todos.answered({ moves: [move({ id: "none", item: undefined, find, fields })], landed: [] });
	assert.deepEqual([s.asked.length, s.told.at(-1)!.said], [2, { none: true }]);
});

test("a slip without a todo: the session finds the one that waited on the car, or says that none did", async () => {
	const find = { link: `car:${A}`, tickets: ["MP-1"] };
	const s = session(() => ({ ok: true, changed: true, id: 3, released: [] }), [{ id: 3, uid: T, subject: "MP-1 the fix", description: "then close MP-1", status: "in_progress", metadata: { waitsOn: `car:${A.slice(0, 9)}` } }]);
	await s.todos.answered({ moves: [move({ item: undefined, find })], landed: [] });
	assert.deepEqual([s.asked[0]![1].item, s.told[0]!.said], [T, { ok: true, id: 3, uid: T, text: "MP-1 the fix\nthen close MP-1" }], "with its words: nobody else may be left to read them at the landing");
	const none = session(() => ({ ok: true }), []);
	await none.todos.answered({ moves: [move({ item: undefined, find })], landed: [] });
	assert.deepEqual([none.asked, none.told.map((r) => r.said)], [[], [{ none: true }]]);
});
