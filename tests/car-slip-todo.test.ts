import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { callTowerTool } from "../src/link/waitcall.ts";
import { rideOf, slipsOf, slipTodos, type SlipTodo } from "../src/sliptodo.ts";
import { runTrain } from "../src/server/traincmds.ts";
import { checkSlip, parseSlip, slipBlocks } from "../src/train/accept.ts";
import { emptyCar, slipFacts, slipsInText, validateCarFile } from "../src/train/cars.ts";
import { SHA_A, SHA_B, slip } from "./train-fixtures.ts";

// docs/specs/2026-12-23-car-settle.md, "The rule": what the sender still does after the landing travels with the car (`then:`), with the todo the car carries (`todo:`).

const T1 = "t_k7wrx2jzfq", T2 = "t_abcdefgh23";
const row = (id: number, uid: string, over: Partial<SlipTodo> = {}): SlipTodo => ({ id, uid, subject: `todo ${id}`, status: "in_progress", ...over });
const ME = "01a29c65-0000-7000-8000-000000000000";

test("a slip's then: lines are read whole, one step each; none is an answer; an old slip stays valid", () => {
	const withThen = `${slip()}\nthen: check that ws01 runs it | log in (as the boss)\nthen: run e2e after deploy, then close "MP-1`;
	const parsed = parseSlip(withThen);
	assert.deepEqual(parsed.problems, [], "a step may hold a pipe, a quote or a parenthesis");
	assert.deepEqual(parsed.then, ["check that ws01 runs it | log in (as the boss)", 'run e2e after deploy, then close "MP-1']);
	assert.deepEqual(checkSlip(withThen, { appAccept: [] }), [], "the sender's own steps ask the train for nothing, whatever words they use");
	assert.deepEqual(parseSlip(`${slip()}\nthen: none`).then, []);
	assert.equal(parseSlip(slip()).then, undefined, "a slip without the line says nothing of it");
	assert.deepEqual(checkSlip(slip(), { appAccept: [] }), []);
	assert.equal(slipFacts(slip())!.todo, undefined);
	const long = parseSlip(`${slip()}\n${Array.from({ length: 30 }, (_, i) => `then: ${i} ${"x".repeat(900)}`).join("\n")}`);
	assert.deepEqual([long.problems.length, long.then!.length, long.then![0]!.length], [0, 20, 500], "too much is cut, never refused");
});

test("the car keeps its todo and its steps, and its file still reads without them", () => {
	const facts = slipsInText(`${slip({ todo: T1 })}\nthen: close MP-1`)[0]!;
	assert.deepEqual([facts.todo, facts.then], [T1, ["close MP-1"]]);
	const file = emptyCar({ project: "acme", app: facts.app, tickets: facts.tickets, branch: facts.branch, head: facts.head, coordinator: ME, todo: facts.todo, then: facts.then });
	assert.deepEqual([file.todo, file.then, validateCarFile(file)], [T1, ["close MP-1"], []]);
	assert.equal(slipFacts(slip({ todo: "#12" }))!.todo, undefined, "a list number says nothing outside its session, and refuses nothing");
	assert.deepEqual(checkSlip(slip({ todo: "#12" }), { appAccept: [] }), []);
	assert.deepEqual(validateCarFile({ ...file, todo: 4 }).length, 1);
	assert.deepEqual(validateCarFile({ ...file, then: "x" }).length, 1);
});

test("sb names the car's todo on the slip: the one the sender wrote, else the one in progress, never a guess", () => {
	const named = (over: Record<string, string | undefined>, todos: SlipTodo[]) => slipTodos(slip(over), todos, ME);
	const facts = (text: string) => slipBlocks(text).blocks.map((b) => slipFacts(b)!.todo);
	const one = named({}, [row(3, T1), row(4, T2, { status: "pending" })]);
	assert.deepEqual(facts(one.message), [T1]);
	assert.match(one.note!, /todo #3 "todo 3"/);
	for (const todo of ["#4", "4", `${ME.slice(0, 8)}#4`, T2]) assert.deepEqual(facts(named({ todo }, [row(3, T1), row(4, T2, { status: "pending" })]).message), [T2], todo);
	// Two in progress: the one that names the car's ticket, else none, and the sender is told how to name it.
	assert.deepEqual(facts(named({}, [row(3, T1), row(4, T2, { subject: "ship T-15 to ws01" })]).message), [T2]);
	const unsure = named({}, [row(3, T1), row(4, T2)]);
	assert.deepEqual([facts(unsure.message), unsure.message], [[undefined], slip()]);
	assert.match(unsure.note!, /todo: #<n>/);
	assert.deepEqual(facts(named({}, [row(3, T1, { ticket: "T-99" })]).message), [undefined], "work on another ticket is not this car's");
	const none = named({ todo: "none" }, [row(3, T1)]);
	assert.deepEqual(facts(none.message), ["none"], "the sender can say that no todo goes with the car");
	assert.match(named({ todo: "#9" }, [row(3, T1)]).note!, /#9 is no open todo/);
	assert.deepEqual(facts(named({}, []).message), [undefined], "without a list the slip goes out as it was written");
});

test("F005 a wrong match is worse than none: a todo about other work, or about more than this car, is never taken", () => {
	const todoOf = (over: Record<string, string | undefined>, todos: SlipTodo[], rides?: ReadonlySet<string>) => slipFacts(slipTodos(slip(over), todos, ME, rides).message)!.todo;
	for (const subject of ["MP-200 coordinate the release", "MP-200 coordinate T-15 and T-16", "#80 save a table"]) {
		assert.equal(todoOf({}, [row(3, T1, { subject })]), undefined, subject);
		assert.match(slipTodos(slip(), [row(3, T1, { subject })], ME).note!, /could not tell which one is its own/);
	}
	assert.equal(todoOf({}, [row(3, T1, { subject: "wait for T-15", ticket: "MP-200" })]), undefined, "the todo's own ticket says whose it is");
	assert.equal(todoOf({}, [row(3, T1, { subject: "coordinate" }), row(4, T2, { subject: "T-15 the fix", status: "pending" })]), undefined, "another open todo names the car");
	assert.equal(todoOf({}, [row(3, T1, { subject: "T-15 the fix (MP-200)", ticket: "T-15" })]), T1);
	assert.equal(todoOf({ tickets: "acme/site#80" }, [row(3, T1, { subject: "#80 save a table" })]), T1, "the same ticket in its short form");
});

test("F005 a todo that rides is still the car's: a newer head of it goes with it, and the same head sent again is no new guess", () => {
	const todos = [row(3, T1, { subject: "the login", status: "completed", riding: true, handed: "train 1224ha, car T-15 (aaaaaaaaa)" }), row(4, T2, { subject: "write the docs" })];
	const todoOf = (over: Record<string, string | undefined>, rides?: ReadonlySet<string>) => slipFacts(slipTodos(slip(over), todos, ME, rides).message)!.todo;
	assert.deepEqual([todoOf({ head: SHA_B }), todoOf({ head: SHA_B, todo: "#3" })], [T1, T1], "not the only one in progress");
	const rides = new Set([rideOf("web", SHA_A)]);
	assert.equal(todoOf({}, rides), undefined, "its todo is known: only a todo: of the sender changes it");
	assert.equal(todoOf({ todo: "#4" }, rides), T2);
	assert.equal(slipTodos(slip(), todos, ME, rides).note, undefined);
	assert.equal(todoOf({ car: "api" }, rides), T1, "co-F002 the same head for another app is another car");
	const bare = slip({ car: "" });
	assert.deepEqual([slipTodos(bare, todos, ME, rides).message, slipTodos(bare, todos, ME, new Set()).message === bare], [bare, false], "a slip that names no app goes by its head");
});

test("each slip of a message gets its own line, under its own block, and the words around it stay", () => {
	const text = `Two cars.\n\n${slip({ tickets: "T-1" })}\n\n${slip({ tickets: "T-2", head: SHA_B })}\nPlease keep them together.`;
	const out = slipTodos(text, [row(3, T1, { subject: "T-1 fix" }), row(4, T2, { subject: "T-2 fix" })], ME).message;
	assert.deepEqual(slipsInText(out).map((s) => [s.tickets[0], s.todo, s.problems]), [["T-1", T1, undefined], ["T-2", T2, undefined]]);
	assert.match(out, /^Two cars\./);
	assert.match(out, /\nPlease keep them together\.$/);
	assert.equal(out.replace(/\ntodo: t_[a-z2-7]{10}/g, ""), text);
	const inline = slipTodos(`Please forward. car: web | tickets: T-1 | branch: b | head: ${SHA_A}`, [row(3, T1)], ME).message;
	assert.deepEqual(slipsInText(inline).map((s) => s.todo), [T1], "a slip on one line after other words");
});

test("train check asks for the then: line and refuses nothing without it", async (t) => {
	const cwd = mkdtempSync(join(tmpdir(), "slip-then-")), file = join(cwd, "slip.txt");
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	mkdirSync(join(cwd, ".straw-boss"));
	writeFileSync(join(cwd, ".straw-boss/apps.json"), JSON.stringify({ apps: [{ name: "web", dir: ".", integration: { base: "main" } }] }));
	const check = async (text: string) => {
		writeFileSync(file, text);
		let out = "", err = "";
		const code = await runTrain({ sub: "check", accept: "none", slip: file }, { cwd, stateDir: cwd, env: {}, out: (x) => (out += x), err: (x) => (err += x), hasCommit: () => true, remoteTip: () => ({ sha: SHA_A }) });
		return { code, ok: JSON.parse(out).ok, err };
	};
	const old = await check(slip({ accept: "none" }));
	assert.deepEqual([old.code, old.ok], [0, true], old.err);
	assert.match(old.err, /then:/);
	assert.doesNotMatch((await check(`${slip({ accept: "none" })}\nthen: none`)).err, /then:/);
});

test("call_tower sends the slip with its todo and says which one; any other message goes out as it was written", async () => {
	const sent: string[] = [];
	let body!: (p: Record<string, unknown>) => Promise<{ text: string }>;
	callTowerTool(((_n: string, _d: string, _p: unknown, b: typeof body) => void (body = b)) as never, false, (async (message: string) => (sent.push(message), { text: "Sent." })) as never, { waitOp: async () => ({}) } as never, undefined,
		slipsOf({ rides: async () => new Set(), todos: () => [row(3, T1)], me: () => ME }));
	const done = await body({ message: slip(), why: "shared" });
	assert.equal(slipsInText(sent[0]!)[0]!.todo, T1);
	assert.match(done.text, /Car T-15 carries todo #3 "todo 3"/);
	await body({ message: "port 5432 until 14:30", why: "shared" });
	await body({ message: slip(), why: "blocked" });
	assert.deepEqual(sent.slice(1), ["port 5432 until 14:30", slip()]);
});
