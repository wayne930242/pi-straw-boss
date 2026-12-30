import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { afterEach, mock, test } from "node:test";
import { localeOf, textsFor } from "../src/towerprompt/messages.ts";
import { type PromptClock, runPrompt } from "../src/towerprompt/prompt.ts";
import type { PollAnswer, Polled, PromptSource } from "../src/towerprompt/source.ts";
import { sleep, until } from "./server-world.ts";

// The tower prompt (docs/how-it-works.md, The standing pane): the small program the sb server runs in a tower's standing pane. It shows the tower's state and a hint, reads a line at `tower>`, and
// posts it as the boss's event; it polls the server, and leaves when told to (a run is starting), when the boss presses Ctrl+D, or when the tower is gone. The screen and the line input are separate
// from the state source (src/towerprompt/), so the screen can grow into a view of the tower's net later.

const STATE: PollAnswer = { label: "Alpha", state: "standing", queued: 0, leave: false };
const starting = (source: FakeSource) => void (source.answers = [{ kind: "state", answer: { ...STATE, state: "waking", leave: true } }]);

/** Every prompt a test opens ends with the test, however the test ends: a prompt that a failed assertion leaves running keeps its timers, and so the whole file, alive until the runner's kill (RV10-F004). */
const stops: AbortController[] = [];
const stop = () => {
	const c = new AbortController();
	stops.push(c);
	return c.signal;
};
afterEach(() => void stops.splice(0).forEach((c) => c.abort()));

class FakeSource implements PromptSource {
	answers: Polled[] = [{ kind: "state", answer: STATE }];
	polls = 0;
	posted: string[] = [];
	left = 0;
	gones = 0;
	failPost: Error | undefined;
	/** What each poll said of the line: whether the boss has words on it (the server keeps the pane open for them, towerstow.ts). */
	drafts: boolean[] = [];
	async poll(_answering?: boolean, draft?: boolean): Promise<Polled> {
		this.polls++;
		this.drafts.push(draft === true);
		return this.answers.length > 1 ? this.answers.shift()! : this.answers[0]!;
	}
	async post(text: string) {
		if (this.failPost) throw this.failPost;
		this.posted.push(text);
	}
	freshed = 0;
	failFresh: Error | undefined;
	async fresh() {
		if (this.failFresh) throw this.failFresh;
		this.freshed++;
	}
	async leave() {
		this.left++;
	}
	async gone() {
		this.gones++;
	}
}
function screen(source: PromptSource, over: { locale?: "en" | "zh-TW"; pollMs?: number } = {}) {
	const input = new PassThrough(), output = new PassThrough();
	let text = "";
	output.on("data", (chunk) => void (text += String(chunk)));
	const done = runPrompt({ workspace: "wA", source, input, output, signal: stop(), locale: over.locale ?? "en", pollMs: over.pollMs ?? 15 });
	return { input, done, text: () => text };
}

/** The prompt's end, or a failure after 3 s: an exception inside readline's event leaves the promise unsettled and would hang the suite. */
const ended = (done: Promise<number>) => Promise.race([done, new Promise<number>((_, reject) => setTimeout(() => reject(new Error("the prompt did not end")), 3000).unref())]);

/** A screen that is a terminal: readline then edits the line itself, and the prompt must never touch it after it closed. */
function terminal(source: PromptSource, over: { pasteCapMs?: number; clock?: PromptClock } = {}) {
	const input = new PassThrough(), output = Object.assign(new PassThrough(), { isTTY: true, columns: 80, rows: 24 });
	let text = "";
	output.on("data", (chunk) => void (text += String(chunk)));
	const done = runPrompt({ workspace: "wA", source, input, output, signal: stop(), locale: "en", pollMs: 15, ...over });
	return { input, done, text: () => text };
}

test("a poll says when the boss has words on the line, so the server does not close the pane under them; an emptied line says so again", async () => {
	const source = new FakeSource();
	const p = terminal(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	assert.equal(source.drafts.includes(true), false, "an empty line is no draft");
	p.input.write("half a thought");
	await until(() => source.drafts.at(-1) === true, "the polls to say the boss is writing");
	p.input.write("\x15"); // Ctrl+U empties the line
	await until(() => source.drafts.at(-1) === false, "the polls to say the line is empty again");
	assert.deepEqual(source.posted, [], "nothing was posted");
});

test("on a terminal, Ctrl+D leaves the pane to the shell without touching the closed line (a real pane threw ERR_USE_AFTER_CLOSE and exited 1)", async () => {
	const source = new FakeSource();
	const p = terminal(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("\x04");
	assert.equal(await ended(p.done), 0);
	assert.equal(source.left, 1);
	assert.match(p.text(), /leaving this pane to your shell/);
});

test("on a terminal, Ctrl+C leaves the pane to the shell the same way, and says it once", async () => {
	const source = new FakeSource();
	const p = terminal(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("\x03");
	assert.equal(await ended(p.done), 0);
	assert.equal(source.left, 1);
	assert.equal(p.text().match(/leaving this pane/g)?.length, 1);
});

test("on a terminal, a line wakes the tower and a state change redraws the prompt with what the boss had typed", async () => {
	const source = new FakeSource();
	source.answers = [{ kind: "state", answer: STATE }, { kind: "state", answer: STATE }, { kind: "state", answer: { ...STATE, queued: 3 } }];
	const p = terminal(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("half a mess");
	await until(() => /3 queued/.test(p.text()), "the changed state");
	assert.match(p.text().slice(p.text().lastIndexOf("3 queued")), /tower> half a mess/, "the prompt comes back with the typed text");
	p.input.write("age\r");
	await until(() => source.posted.length === 1, "the post");
	starting(source);
	assert.equal(await ended(p.done), 0);
	assert.deepEqual(source.posted, ["half a message"]);
});

test("a run that starts while the boss is typing at `tower>` gets the boss's half-written line as the boss's event, and nothing is lost (SR-F001)", async () => {
	const source = new FakeSource();
	const p = terminal(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("rm the old branch"); // no Enter
	await until(() => p.text().includes("rm the old branch"), "the typed text to be echoed");
	source.answers = [{ kind: "state", answer: { ...STATE, state: "waking", leave: true } }];
	assert.equal(await ended(p.done), 0);
	assert.deepEqual(source.posted, ["rm the old branch"]);
	assert.equal(source.gones, 1);
	assert.equal(source.left, 0);
});

test("a line the boss has entered but the prompt has not posted yet (the paste window) is posted once when the run starts", async () => {
	const source = new FakeSource();
	const p = terminal(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("one\n");
	source.answers = [{ kind: "state", answer: { ...STATE, state: "waking", leave: true } }];
	assert.equal(await ended(p.done), 0);
	assert.deepEqual(source.posted, ["one"], "once, not by both the paste timer and the leave");
});

test("RV11-F002: a lone `/` line entered just before the order to leave is never posted as the boss's words", async () => {
	for (const word of ["/quit", "/new", "/reload"]) {
		const source = new FakeSource();
		const p = terminal(source);
		await until(() => p.text().includes("tower> "), "the prompt");
		p.input.write(`${word}\n`);
		source.answers = [{ kind: "state", answer: { ...STATE, state: "waking", leave: true } }];
		assert.equal(await ended(p.done), 0);
		assert.deepEqual(source.posted, [], word);
	}
	const source = new FakeSource();
	const p = terminal(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("/quit\nand then\n");
	source.answers = [{ kind: "state", answer: { ...STATE, state: "waking", leave: true } }];
	assert.equal(await ended(p.done), 0);
	assert.deepEqual(source.posted, ["/quit\nand then"], "two lines are one message");
});

test("when the server does not take the half-written line at the start of a run, the prompt shows it so the boss can send it again", async () => {
	const source = new FakeSource();
	source.failPost = new Error("no server");
	const p = terminal(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("keep this safe");
	await until(() => p.text().includes("keep this safe"), "the echo");
	source.answers = [{ kind: "state", answer: { ...STATE, state: "waking", leave: true } }];
	assert.equal(await ended(p.done), 0);
	assert.match(p.text().slice(p.text().indexOf("did not take it")), /keep this safe/);
});

test("the prompt shows the tower's state and a hint, and waits at `tower>`", async () => {
	const source = new FakeSource();
	const p = screen(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	assert.match(p.text(), /# tower - Alpha\no standing by/);
	assert.match(p.text(), /Enter/);
	assert.match(p.text(), /Ctrl\+D/);
	assert.match(p.text(), /\/boss tower <message>/);
	assert.match(p.text(), /\/wait +press a wait card/, "the row for the wait cards");
	assert.equal(source.posted.length, 0);
	p.input.end();
	await p.done;
});

test("a line is posted as the boss's event and the prompt says it is waking the tower; it stays until the run starts, then tells the server it is gone and exits 0", async () => {
	const source = new FakeSource();
	const p = screen(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("  check the build on main  \n");
	await until(() => /waking the tower…/.test(p.text()), "the waking line");
	assert.deepEqual(source.posted, ["check the build on main"]);
	await sleep(100);
	assert.equal(source.gones, 0, "the prompt is still there: keys typed now would land in the shell's line");
	starting(source);
	assert.equal(await ended(p.done), 0);
	assert.deepEqual(source.posted, ["check the build on main"]);
	assert.equal(source.gones, 1);
	assert.equal(source.left, 0);
	assert.equal(p.text().match(/waking the tower…/g)?.length, 1, "said once");
});

test("keys typed after Enter, before the run starts, are held by the prompt and go to the tower when it is told to leave (B6 VM round 2: they landed in the shell line and the first start timed out)", async () => {
	const source = new FakeSource();
	const p = terminal(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("first\r");
	await until(() => source.posted.length === 1, "the first post");
	p.input.write("and then this");
	await until(() => p.text().includes("and then this"), "the typed text to be held by the prompt");
	assert.equal(source.gones, 0);
	starting(source);
	assert.equal(await ended(p.done), 0);
	assert.deepEqual(source.posted, ["first", "and then this"]);
	assert.equal(source.gones, 1);
});

test("a second line after the first is posted as a second event, and the prompt asks fast while a wake is pending, however long the start takes, and slow again when nothing is", async () => {
	const source = new FakeSource();
	const waking: Polled = { kind: "state", answer: { ...STATE, state: "waking", queued: 1 } };
	const p = (() => {
		const input = new PassThrough(), output = new PassThrough();
		let text = "";
		output.on("data", (chunk) => void (text += String(chunk)));
		return { input, text: () => text, done: runPrompt({ workspace: "wA", source, input, output, signal: stop(), locale: "en", pollMs: 5000, wakingPollMs: 10 }) };
	})();
	await until(() => p.text().includes("tower> "), "the prompt");
	const before = source.polls;
	source.answers = [waking];
	p.input.write("one\n");
	await until(() => source.posted.length === 1, "the post");
	await until(() => source.polls >= before + 5, "fast polls after the post, though the pace is 5 s");
	// A start that takes long (a Windows claim: 10 to 46 s) is no reason to stop asking: the clock is moved 20 s and the prompt still asks fast and has not exited.
	mock.timers.enable({ apis: ["Date"], now: Date.now() });
	try {
		mock.timers.tick(20_000);
		const mark = source.polls;
		await until(() => source.polls >= mark + 5, "still fast polls 20 s later");
		p.input.write("two\n");
		await until(() => source.posted.length === 2, "the second post");
		starting(source);
		assert.equal(await ended(p.done), 0);
	} finally {
		mock.timers.reset();
	}
	assert.deepEqual(source.posted, ["one", "two"]);
	assert.equal(source.gones, 1);
});

/** A clock the test owns: the prompt's poll timers wait here, with the delay they were set for, until `fire` runs the one set last; time moves only with `advance`. */
function manualClock(start = 1_000_000) {
	let at = start;
	const timers: { fn: () => void; ms: number; live: boolean }[] = [];
	const clock: PromptClock & { advance(ms: number): void; next(): { ms: number } | undefined; fire(): Promise<void>; run(): void } = {
		now: () => at,
		after(fn, ms) {
			if (ms === 40) return setTimeout(fn, ms); // the paste window is no poll
			const timer = { fn, ms, live: true };
			timers.push(timer);
			return timer;
		},
		cancel: (handle) => (handle instanceof Object && "live" in handle ? void (handle.live = false) : clearTimeout(handle as NodeJS.Timeout)),
		advance: (ms) => void (at += ms),
		next: () => timers.filter((t) => t.live).at(-1),
		/** Runs the poll that is waiting, without waiting for another to be set (the poll that ends the prompt sets none). */
		run() {
			const timer = timers.filter((t) => t.live).at(-1);
			assert.ok(timer, "the prompt has a poll waiting");
			timer.live = false;
			timer.fn();
		},
		async fire() {
			const timer = timers.filter((t) => t.live).at(-1);
			assert.ok(timer, "the prompt has a poll waiting");
			timer.live = false;
			timer.fn();
			await until(() => clock.next() !== undefined, "the poll to set the next one");
		},
	};
	return clock;
}

test("a post that leaves the tower standing with nothing queued ends the fast asking after the grace, so a run that never comes costs the server no more than the slow poll", async () => {
	const clock = manualClock();
	const { source, done } = await afterPost({ ...STATE, state: "standing", queued: 0 }, clock);
	assert.equal(clock.next()!.ms, 10, "asks fast after the post");
	await clock.fire();
	assert.equal(clock.next()!.ms, 10, "inside the grace the server may not show the post as queued yet");
	clock.advance(4000);
	await clock.fire();
	assert.equal(clock.next()!.ms, 5000, "past the grace: slow again");
	starting(source);
	clock.run();
	assert.equal(await ended(done), 0);
});

/** A prompt that has just posted a line while the server shows `answer`: the fast asking has started. Returns what a test needs to watch it. */
async function afterPost(answer: PollAnswer, clock?: PromptClock) {
	const source = new FakeSource();
	const input = new PassThrough(), output = new PassThrough();
	let text = "";
	output.on("data", (chunk) => void (text += String(chunk)));
	const done = runPrompt({ workspace: "wA", source, input, output, signal: stop(), locale: "en", pollMs: 5000, wakingPollMs: 10, ...(clock ? { clock } : {}) });
	await until(() => text.includes("tower> "), "the prompt");
	source.answers = [{ kind: "state", answer }];
	input.write("hello\n");
	await until(() => source.posted.length === 1, "the post");
	if (clock) await until(() => (clock as ReturnType<typeof manualClock>).next()?.ms === 10, "the fast asking to be set");
	return { source, input, done };
}

test("RV7-F006: a held service starts no run, so the prompt does not ask fast for it: back to the slow poll at the first held answer", async () => {
	const clock = manualClock();
	const { source, done } = await afterPost({ ...STATE, state: "waking", queued: 1 }, clock);
	for (let i = 0; i < 5; i++) {
		await clock.fire();
		assert.equal(clock.next()!.ms, 10, "fast while the wake is pending");
	}
	source.answers = [{ kind: "state", answer: { ...STATE, state: "held", queued: 1 } }];
	await clock.fire();
	assert.equal(clock.next()!.ms, 5000, "slow again at the first held answer");
	starting(source);
	clock.run();
	assert.equal(await ended(done), 0);
});

test("RV7-F006: a wake that is queued and never starts (a settings refusal keeps the queue and the standing state) is asked for fast for a bounded time only", async () => {
	const clock = manualClock();
	const { source, done } = await afterPost({ ...STATE, state: "standing", queued: 1 }, clock);
	for (let i = 0; i < 5; i++) {
		await clock.fire();
		assert.equal(clock.next()!.ms, 10, "fast while it may still start");
	}
	clock.advance(100_000);
	await clock.fire();
	assert.equal(clock.next()!.ms, 5000, "past the cap: slow again");
	starting(source);
	clock.run();
	assert.equal(await ended(done), 0);
});

test("Enter alone wakes the tower with a line that says the boss is at the keyboard and said nothing yet", async () => {
	const source = new FakeSource();
	const p = screen(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("\n");
	await until(() => source.posted.length === 1, "the post");
	starting(source);
	assert.equal(await ended(p.done), 0);
	assert.equal(source.posted.length, 1);
	assert.match(source.posted[0]!, /at the keyboard/);
	assert.match(source.posted[0]!, /without a message/);
});

test("Ctrl+D leaves the pane to the boss: the server is told, nothing is posted, the exit is 0", async () => {
	const source = new FakeSource();
	const p = screen(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.end(); // the end of the input is what Ctrl+D sends to a terminal
	assert.equal(await p.done, 0);
	assert.equal(source.left, 1);
	assert.equal(source.posted.length, 0);
	assert.match(p.text(), /shell/);
});

test("when the server says a run is starting, the prompt says it is waking the tower, reports itself gone, and exits 0 without posting", async () => {
	const source = new FakeSource();
	source.answers = [{ kind: "state", answer: STATE }, { kind: "state", answer: { ...STATE, state: "waking", leave: true } }];
	const p = screen(source);
	assert.equal(await p.done, 0);
	assert.match(p.text(), /waking the tower…/);
	assert.equal(source.gones, 1);
	assert.equal(source.left, 0, "it was told to go: the park is for Ctrl+D");
	assert.equal(source.posted.length, 0);
});

test("a workspace that has no tower any more ends the prompt with a line saying so", async () => {
	const source = new FakeSource();
	source.answers = [{ kind: "state", answer: STATE }, { kind: "gone" }];
	const p = screen(source);
	assert.equal(await p.done, 0);
	assert.match(p.text(), /has no tower/);
	assert.equal(source.left, 0);
	assert.equal(source.gones, 0, "the server has nothing of it");
});

test("a server that does not answer is waited for, said once, and said again when it answers; the prompt is usable meanwhile", async () => {
	const source = new FakeSource();
	source.answers = [{ kind: "wait", why: "no server" }, { kind: "wait", why: "no server" }, { kind: "wait", why: "no server" }, { kind: "state", answer: STATE }];
	const p = screen(source);
	await until(() => /answers again/.test(p.text()), "the server to come back");
	assert.equal(p.text().match(/does not answer/g)?.length, 1, "said once");
	assert.match(p.text(), /tower> /);
	p.input.write("hello\n");
	await until(() => source.posted.length === 1, "the post");
	starting(source);
	assert.equal(await ended(p.done), 0);
	assert.deepEqual(source.posted, ["hello"]);
});

test("a post the server refuses is told and the prompt stays for the next line", async () => {
	const source = new FakeSource();
	source.failPost = new Error("The sb server stands in for no tower of workspace wA");
	const p = screen(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("one\n");
	await until(() => /did not take it/.test(p.text()), "the refusal");
	assert.match(p.text(), /stands in for no tower/);
	source.failPost = undefined;
	p.input.write("two\n");
	await until(() => source.posted.length === 1, "the post");
	starting(source);
	assert.equal(await ended(p.done), 0);
	assert.deepEqual(source.posted, ["two"]);
});

test("a change of the tower's state while the prompt waits is shown as a line of its own", async () => {
	const source = new FakeSource();
	source.answers = [{ kind: "state", answer: STATE }, { kind: "state", answer: { ...STATE, queued: 2 } }];
	const p = screen(source);
	await until(() => /2 queued/.test(p.text()), "the new queue");
	assert.equal(p.text().match(/standing by/g)?.length, 1, "the unchanged state is not printed again");
	p.input.end();
	await p.done;
});

test("the words follow the boss's language: Traditional Chinese for zh-TW, English otherwise", async () => {
	const source = new FakeSource();
	const p = screen(source, { locale: "zh-TW" });
	await until(() => p.text().includes("tower> "), "the prompt");
	assert.match(p.text(), /# 塔台 - Alpha\no 待命中/);
	assert.match(p.text(), /Ctrl\+D/);
	p.input.write("好\n");
	await until(() => /正在喚醒塔台…/.test(p.text()), "the waking line");
	starting(source);
	assert.equal(await ended(p.done), 0);
	assert.equal(textsFor("en").waking, "waking the tower…");
});

test("localeOf: zh-TW or a Traditional script is Traditional Chinese; every other language, Simplified Chinese included, is English", () => {
	assert.equal(localeOf({ LANG: "zh_TW.UTF-8" }), "zh-TW");
	assert.equal(localeOf({ LC_ALL: "zh-Hant-TW" }), "zh-TW");
	assert.equal(localeOf({ LC_MESSAGES: "zh_HK.UTF-8" }), "zh-TW");
	assert.equal(localeOf({ LANG: "zh_CN.UTF-8" }), "en");
	assert.equal(localeOf({ LANG: "en_US.UTF-8" }), "en");
	assert.equal(localeOf({ LC_ALL: "C", LANG: "zh_TW.UTF-8" }), "en", "LC_ALL wins, as in a shell");
	assert.ok(["en", "zh-TW"].includes(localeOf({})), "without a variable the system's language is used");
});

test("an unexpected state word is shown as it is, and nothing the server sends is run as a command", async () => {
	const source = new FakeSource();
	source.answers = [{ kind: "state", answer: { ...STATE, state: "odd\u001b[2J" as never, label: "A\u001b]0;x\u0007b" } }];
	const p = screen(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	assert.ok(!p.text().includes("\u001b"), "terminal escapes of a label or a state never reach the screen");
	await sleep(30);
	p.input.end();
	await p.done;
});

test("`/new` alone at the prompt asks the server for a new boss session and goes on waiting; it is no message, and in the middle of a message it is a word like any other", async () => {
	const source = new FakeSource();
	const p = screen(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("/new\n");
	await until(() => source.freshed === 1, "the server to be asked");
	await until(() => /next conversation with the tower is a new session/.test(p.text()), "the confirmation");
	assert.deepEqual(source.posted, [], "nothing was posted to the tower");
	assert.equal(source.gones, 0, "the prompt stays");
	source.failFresh = new Error("the server is busy");
	p.input.write("/new\n");
	await until(() => /the tower did not take it: the server is busy/.test(p.text()), "the refusal is shown");
	assert.deepEqual(source.posted, []);
	p.input.write("please /new that\n");
	await until(() => source.posted.length === 1, "the post");
	starting(source);
	assert.equal(await ended(p.done), 0);
	assert.deepEqual(source.posted, ["please /new that"], "only a line that is exactly /new is the command");
});

test("a line that starts with / and is not a command of the prompt's (a `/reload` typed from habit) is refused on the spot with one line that lists what tower> takes; nothing is posted", async () => {
	const source = new FakeSource();
	const p = screen(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("/reload\n");
	await until(() => /\/reload is not a command here/.test(p.text()), "the refusal");
	assert.match(p.text(), /\/wait \(press a wait card\)/, "the refusal names /wait among what the prompt takes");
	await sleep(80); // longer than the paste window: a post would be in by now
	assert.deepEqual(source.posted, [], "it did not reach the tower");
	assert.equal(source.freshed, 0);
	assert.equal(source.left, 0);
	const refusals = p.text().split("\n").filter((l) => /is not a command here/.test(l));
	assert.equal(refusals.length, 1, "one line");
	assert.match(refusals[0]!, /\/new/);
	assert.match(refusals[0]!, /\/quit/);
	assert.match(refusals[0]!, /space/, "and how to send a message that starts with /");
	// `/new` with words after it is not the command either; the line is refused, not posted.
	p.input.write("/new please\n");
	await until(() => p.text().split("\n").filter((l) => /is not a command here/.test(l)).length === 2, "the second refusal");
	assert.deepEqual(source.posted, []);
	assert.equal(source.freshed, 0);
	starting(source);
	assert.equal(await ended(p.done), 0);
});

test("a terminal escape in the refused word never reaches the screen", async () => {
	const source = new FakeSource();
	const p = screen(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("/\u001b[31mred\n");
	await until(() => /is not a command here/.test(p.text()), "the refusal");
	assert.ok(!p.text().includes("\u001b"));
	p.input.end();
	await p.done;
});

test("`//` at the start and a space at the start keep a line a message: `//share/x` is posted as typed, ` /reload` is posted as `/reload`", async () => {
	const source = new FakeSource();
	const p = screen(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("//share/x is down\n");
	await until(() => source.posted.length === 1, "the first post");
	p.input.write(" /reload the config\n");
	await until(() => source.posted.length === 2, "the second post");
	assert.deepEqual(source.posted, ["//share/x is down", "/reload the config"]);
	assert.ok(!/is not a command here/.test(p.text()));
	starting(source);
	assert.equal(await ended(p.done), 0);
});

test("`/quit` alone at the prompt leaves the pane to the shell, as Ctrl+D does: the server is told, nothing is posted, the exit is 0", async () => {
	const source = new FakeSource();
	const p = screen(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("/quit\n");
	assert.equal(await ended(p.done), 0);
	assert.equal(source.left, 1);
	assert.deepEqual(source.posted, []);
	assert.match(p.text(), /leaving this pane to your shell/);
});

test("in the middle of a pasted message a line that starts with / is part of it", async () => {
	const source = new FakeSource();
	const p = screen(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("look at this\n/etc/hosts\n/quit\n");
	await until(() => source.posted.length === 1, "the post");
	assert.deepEqual(source.posted, ["look at this\n/etc/hosts\n/quit"]);
	assert.equal(source.left, 0);
	starting(source);
	assert.equal(await ended(p.done), 0);
});

test("a paste of several lines is one message whatever its first line is: a log that starts with a path is posted whole, and a /quit or /new line inside it is never obeyed (RV10-F001)", async () => {
	const source = new FakeSource();
	const p = screen(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("/usr/local/bin/foo exited 1:\nTraceback line 2\nline 3\n");
	await until(() => source.posted.length === 1, "the first post");
	p.input.write("/var/log/x.log is full\n/quit\nmore text\n");
	await until(() => source.posted.length === 2, "the second post");
	p.input.write("/new\nplease look at X\n");
	await until(() => source.posted.length === 3, "the third post");
	assert.deepEqual(source.posted, ["/usr/local/bin/foo exited 1:\nTraceback line 2\nline 3", "/var/log/x.log is full\n/quit\nmore text", "/new\nplease look at X"]);
	assert.equal(source.left, 0, "no /quit inside a paste leaves the pane");
	assert.equal(source.freshed, 0, "no /new inside a paste starts a session");
	assert.ok(!/is not a command here/.test(p.text()), "a paste is not refused either");
	starting(source);
	assert.equal(await ended(p.done), 0);
});

// B6 VM round 3c (Windows PowerShell): the paste is sent in one chunk and the Enter a moment later, so the last line of the paste has no line end yet when the paste window closes. It is part of the paste, not a second message.
const PASTE = "/first line\nsecond line\nthird line";
const settle = () => sleep(120); // longer than the paste window: a post would be in by now

test("VM 3c: a bracketed paste whose last line has no line end yet is held, and the Enter that follows makes it one message, its / line never obeyed", async () => {
	const source = new FakeSource();
	const p = terminal(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write(`\x1b[200~${PASTE}\x1b[201~`);
	await settle();
	assert.deepEqual(source.posted, [], "nothing is posted before the Enter: the last line is still being written");
	assert.ok(!/is not a command here/.test(p.text()));
	p.input.write("\r");
	await until(() => source.posted.length === 1, "the post");
	await settle();
	assert.deepEqual(source.posted, [PASTE]);
	assert.equal(source.left, 0);
	assert.equal(source.freshed, 0);
});

test("VM 3c: a raw CRLF paste with no markers, its last line without a line end, and the Enter sent separately are one message", async () => {
	const source = new FakeSource();
	const p = terminal(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write(PASTE.replaceAll("\n", "\r\n"));
	await settle();
	assert.deepEqual(source.posted, []);
	p.input.write("\r");
	await until(() => source.posted.length === 1, "the post");
	await settle();
	assert.deepEqual(source.posted, [PASTE]);
});

test("VM 3c: a bracketed paste that reaches the prompt in pieces further apart than the paste window is still one message (ConPTY chunking)", async () => {
	const source = new FakeSource();
	const p = terminal(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("\x1b[200~/first line\r\n");
	await settle();
	p.input.write("second line\r\n");
	await settle();
	p.input.write("third line\r\n\x1b[201~");
	await until(() => source.posted.length === 1, "the post at the end of the paste");
	await settle();
	assert.deepEqual(source.posted, [PASTE]);
});

test("VM 3c: a paste whose last line is `/quit` is held for its Enter and posted whole; the line is never obeyed", async () => {
	const source = new FakeSource();
	const p = terminal(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("look at this\n/quit");
	await settle();
	assert.deepEqual(source.posted, []);
	assert.equal(source.left, 0);
	p.input.write("\r");
	await until(() => source.posted.length === 1, "the post");
	assert.deepEqual(source.posted, ["look at this\n/quit"]);
	assert.equal(source.left, 0);
});

test("VM 3c: a paste that ends in a line end is posted when the paste ends, with no Enter", async () => {
	const source = new FakeSource();
	const p = terminal(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("\x1b[200~a\nb\n\x1b[201~");
	await until(() => source.posted.length === 1, "the post");
	assert.deepEqual(source.posted, ["a\nb"]);
});

// RV16 (vmfix16 review): a held paste, a paste that never ends, and a typed `/quit` followed by a key.
test("RV16-F001: Ctrl+C with a paste held (its last line has no line end) leaves the pane to the shell and drops the paste: nothing is posted, not by the next Enter either", async () => {
	const source = new FakeSource();
	const p = terminal(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("a\nb");
	await settle();
	assert.deepEqual(source.posted, []);
	p.input.write("\x03");
	assert.equal(await ended(p.done), 0);
	assert.equal(source.left, 1);
	assert.deepEqual(source.posted, [], "the cancelled paste is never posted");
	p.input.write("\r");
	await settle();
	assert.deepEqual(source.posted, []);
});

test("RV16-F001: Backspace over the held last line and Ctrl+D on the empty line end the prompt as a park: the pane is left, nothing is posted, no prompt goes on polling with dead input", async () => {
	const source = new FakeSource();
	const p = terminal(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("a\nb");
	await settle();
	p.input.write("\x7f");
	p.input.write("\x04");
	assert.equal(await ended(p.done), 0);
	assert.equal(source.left, 1);
	assert.deepEqual(source.posted, []);
	const polls = source.polls;
	await settle();
	assert.equal(source.polls, polls, "the prompt does not poll any more");
});

test("RV16-F001: Ctrl+D while a post is on its way still ends the prompt as a park", async () => {
	const source = new FakeSource();
	let release!: () => void;
	const post = source.post.bind(source);
	source.post = async (text: string) => {
		await new Promise<void>((resolve) => (release = resolve));
		await post(text);
	};
	const p = terminal(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("one\r");
	await until(() => release !== undefined, "the post to start");
	p.input.write("\x04");
	assert.equal(await ended(p.done), 0);
	assert.equal(source.left, 1);
	release();
	await settle();
	assert.equal(source.gones, 0);
});

test("RV16-F001: a leave order while a paste is held posts it once, with the pane handed over", async () => {
	const source = new FakeSource();
	const p = terminal(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("a\nb");
	await settle();
	starting(source);
	assert.equal(await ended(p.done), 0);
	assert.deepEqual(source.posted, ["a\nb"]);
	assert.equal(source.gones, 1);
});

test("RV16-F002: a paste-start that never ends is closed after the cap with no new paste data: the lines are posted, and Ctrl+C works meanwhile", async () => {
	const source = new FakeSource();
	const p = terminal(source, { pasteCapMs: 150 });
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("\x1b[200~hello\r");
	await sleep(60);
	p.input.write("more\r");
	await sleep(100);
	assert.deepEqual(source.posted, [], "still inside the cap of the last piece");
	await until(() => source.posted.length === 1, "the post after the cap");
	assert.deepEqual(source.posted, ["hello\nmore"]);
});

test("RV16-F002: Ctrl+C inside an unended paste leaves the pane at once and posts nothing", async () => {
	const source = new FakeSource();
	const p = terminal(source, { pasteCapMs: 60_000 });
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("\x1b[200~hello\r");
	await settle();
	p.input.write("\x03");
	assert.equal(await ended(p.done), 0);
	assert.equal(source.left, 1);
	assert.deepEqual(source.posted, []);
});

test("RV16-F002: a paste that does end is not cut by the cap while its pieces keep coming", async () => {
	const source = new FakeSource();
	const p = terminal(source, { pasteCapMs: 150 });
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("\x1b[200~one\r");
	await sleep(100);
	p.input.write("two\r");
	await sleep(100);
	p.input.write("three\r\x1b[201~");
	await until(() => source.posted.length === 1, "the post");
	assert.deepEqual(source.posted, ["one\ntwo\nthree"]);
});

test("RV16-F003: a typed `/quit` followed by another key within the paste window is obeyed; the key is not joined to it", async () => {
	const source = new FakeSource();
	const p = terminal(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("/quit\r");
	p.input.write("x");
	assert.equal(await ended(p.done), 0);
	assert.equal(source.left, 1);
	assert.deepEqual(source.posted, []);
});

test("RV16-F003: a lone typed `/foo` is refused, and `/quit` typed after a paste was posted still leaves", async () => {
	const source = new FakeSource();
	const p = terminal(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("/foo\r");
	await until(() => /is not a command here/.test(p.text()), "the refusal");
	p.input.write("\x1b[200~a\nb\n\x1b[201~");
	await until(() => source.posted.length === 1, "the post");
	p.input.write("/quit\r");
	assert.equal(await ended(p.done), 0);
	assert.deepEqual(source.posted, ["a\nb"]);
	assert.equal(source.left, 1);
});

test("a single line that starts with / is judged on its own even when more lines follow after the paste window: /new, /quit, and a refusal each act once", async () => {
	const source = new FakeSource();
	const p = screen(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("/new\n");
	await until(() => source.freshed === 1, "the new session");
	p.input.write("/reload\n");
	await until(() => /\/reload is not a command here/.test(p.text()), "the refusal");
	assert.deepEqual(source.posted, []);
	p.input.write("/quit\n");
	assert.equal(await ended(p.done), 0);
	assert.equal(source.left, 1);
	assert.deepEqual(source.posted, []);
});

test("the prompt's words for the refusal exist in Traditional Chinese too", () => {
	const text = textsFor("zh-TW").unknownCommand("/reload");
	assert.match(text, /\/reload/);
	assert.match(text, /\/new/);
	assert.match(text, /\/quit/);
	assert.match(text, /\/wait/);
	assert.match(text, /空格/);
	assert.ok(!text.includes("\n"));
});

// RV17 (vmfix17 review): a paste read in several chunks is one message; a refusal that comes after the prompt left is not printed.
test("RV17-F001: a bracketed paste whose unended last line finishes in a later chunk is one message", async () => {
	const source = new FakeSource();
	const p = terminal(source, { pasteCapMs: 2000 });
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("\x1b[200~/first line\r\nsecond line\r\n");
	await sleep(10);
	p.input.write("third line\x1b[201~");
	await settle();
	assert.deepEqual(source.posted, [], "held for the Enter that ends the last line");
	p.input.write("\r");
	await until(() => source.posted.length === 1, "the post");
	await settle();
	assert.deepEqual(source.posted, ["/first line\nsecond line\nthird line"]);
});

test("RV17-F001: a bracketed paste whose last line is split across chunks is one message", async () => {
	const source = new FakeSource();
	const p = terminal(source, { pasteCapMs: 2000 });
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("\x1b[200~a\nb\nth");
	await sleep(5);
	p.input.write("ird\x1b[201~");
	await settle();
	assert.deepEqual(source.posted, []);
	p.input.write("\r");
	await until(() => source.posted.length === 1, "the post");
	await settle();
	assert.deepEqual(source.posted, ["a\nb\nthird"]);
});

test("RV17-F002: an unmarked paste read in two chunks inside the paste window, the last without a line end, is one message", async () => {
	for (const [first, second, whole] of [["a\r\nb\r\nth", "ird", "a\nb\nthird"], ["a\r\nb\r\n", "third", "a\nb\nthird"]]) {
		const source = new FakeSource();
		const p = terminal(source);
		await until(() => p.text().includes("tower> "), "the prompt");
		p.input.write(first);
		await sleep(5);
		p.input.write(second);
		await settle();
		assert.deepEqual(source.posted, [], first);
		p.input.write("\r");
		await until(() => source.posted.length === 1, "the post");
		await settle();
		assert.deepEqual(source.posted, [whole]);
	}
});

test("RV17-F002: a typed `/quit⏎` and a key typed a few ms later are still two groups: `/quit` is obeyed", async () => {
	const source = new FakeSource();
	const p = terminal(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("/quit\r");
	await sleep(5);
	p.input.write("x");
	assert.equal(await ended(p.done), 0);
	assert.equal(source.left, 1);
	assert.deepEqual(source.posted, []);
});

test("RV17-F003: a refusal that comes after the boss left is not printed", async () => {
	const source = new FakeSource();
	let reject!: (e: Error) => void;
	source.post = () => new Promise<void>((_, r) => (reject = r));
	const p = terminal(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("hello\r");
	await until(() => reject !== undefined, "the post in flight");
	p.input.write("\x04");
	assert.equal(await ended(p.done), 0);
	const before = p.text();
	reject(new Error("server said no"));
	await settle();
	assert.equal(p.text(), before);
	assert.doesNotMatch(p.text(), /did not take it/);
});

// RV18 (vmfix18 review): a typed key is one code point or one escape sequence, however many bytes it takes; a read that continues an unfinished line or a split character joins its group.
test("RV18-F001: a typed `/quit⏎` and one key typed a few ms later are two groups however many bytes the key takes (é, an IME character, an arrow, Alt+b): `/quit` is obeyed", async () => {
	for (const key of ["é", "中", "😀", "\x1b[A", "\x1b[1;5C", "\x1bb", Buffer.from("é"), Buffer.from("\x1b[A")]) {
		const source = new FakeSource();
		const p = terminal(source);
		await until(() => p.text().includes("tower> "), "the prompt");
		p.input.write("/quit\r");
		await sleep(5);
		p.input.write(key);
		assert.equal(await ended(p.done), 0, JSON.stringify(String(key)));
		assert.equal(source.left, 1, JSON.stringify(String(key)));
		assert.deepEqual(source.posted, [], JSON.stringify(String(key)));
	}
});

test("RV18-F001: a message and a non-ASCII key typed a few ms later are two groups: the message is posted without waiting for the next Enter", async () => {
	const source = new FakeSource();
	const p = terminal(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("hello\r");
	await sleep(5);
	p.input.write(Buffer.from("中"));
	await until(() => source.posted.length === 1, "the post");
	assert.deepEqual(source.posted, ["hello"]);
});

test("RV18-F002: a bracketed paste whose tail chunk comes after the paste window (100 ms) is still one message: the open paste, not the clock, joins it", async () => {
	const source = new FakeSource();
	const p = terminal(source, { pasteCapMs: 2000 });
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("\x1b[200~a\r\nb\r\n");
	await sleep(100);
	p.input.write("third\x1b[201~");
	await settle();
	assert.deepEqual(source.posted, [], "held for the Enter that ends the last line");
	p.input.write("\r");
	await until(() => source.posted.length === 1, "the post");
	await settle();
	assert.deepEqual(source.posted, ["a\nb\nthird"]);
});

/** A clock whose paste window (40 ms) ends only when the test lets that much time pass; the polls run on the real one. */
function pasteClock() {
	let now = 1_000_000, held: { fn: () => void; at: number } | undefined;
	const clock: PromptClock = {
		now: () => now, after: (fn, ms) => (ms === 40 ? (held = { fn, at: now + ms }) : setTimeout(fn, ms)),
		cancel: (h) => (h === held ? (held = undefined) : clearTimeout(h as NodeJS.Timeout)),
	};
	return { clock, pass(ms: number) { now += ms; const due = held && held.at <= now ? held : undefined; if (due) (held = undefined), due.fn(); } };
}

test("RV18-F003: an unmarked paste whose read after the last newline is one character, or one byte of a split character, is one message", async () => {
	const zh = Buffer.from("中");
	const cases: [string, (string | Buffer)[], string][] = [
		["one char tail", ["a\r\nb\r\nthir", "d"], "a\nb\nthird"],
		["one char tail, CJK", ["你好\r\n世界\r\n再", "見"], "你好\n世界\n再見"],
		["split character, last byte alone", [Buffer.concat([Buffer.from("a\r\nb\r\n"), zh.subarray(0, 2)]), zh.subarray(2)], "a\nb\n中"],
		["split character in three reads", [Buffer.from("a\r\nb\r\nth"), zh.subarray(0, 1), zh.subarray(1, 2), zh.subarray(2)], "a\nb\nth中"],
		["tail in two short reads", ["a\r\nb\r\nth", "i", "rd"], "a\nb\nthird"],
	];
	for (const slow of [0, 200]) for (const [name, parts, whole] of cases) {
		const source = new FakeSource();
		const w = pasteClock(), p = terminal(source, { clock: w.clock });
		await until(() => p.text().includes("tower> "), "the prompt");
		for (const [i, part] of parts.entries()) {
			p.input.write(part);
			w.pass(5);
			await sleep(i === 1 ? slow : 0); // how long the machine takes between two reads decides nothing
		}
		w.pass(100);
		await sleep(0);
		assert.deepEqual(source.posted, [], name);
		p.input.write("\r");
		await sleep(0);
		w.pass(100);
		await until(() => source.posted.length === 1, `the post: ${name}`);
		assert.deepEqual(source.posted, [whole], name);
	}
});

test("RV18-F003: a character typed after a pasted line that ended with a line end is a group of its own: the paste is posted without it", async () => {
	const source = new FakeSource();
	const p = terminal(source);
	await until(() => p.text().includes("tower> "), "the prompt");
	p.input.write("a\r\nb\r\n");
	await sleep(5);
	p.input.write("x");
	await until(() => source.posted.length === 1, "the post");
	assert.deepEqual(source.posted, ["a\nb"]);
});
