import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Item } from "../src/items.ts";
import { createFollow } from "../gui/follow.ts";
import { declarations, rulesOf } from "./css-rules.ts";
import { El, page } from "./fake-dom.ts";

// The comms log's follow against a scroller with real clamping and a clock the test moves (todo #123): at the bottom nothing keeps moving once input and inertia end, new output lands in one instant jump,
// and a user's own scroll up (a short one, a wheel flick, a finger drag, the first pixels of a fling) is never pulled back. Wheel events, scroll events, the sentinels and the resize observer are sent by hand,
// in the order a browser sends them: a wheel (or touch) event first, the scroll it causes a frame later; an entry's arrival, then the frame's resize observers.

const { mountChat } = await import("../gui/chat.ts");
const { m } = await import("../gui/paraglide/messages.js");

const VIEW = 300, ROW = 100;
const user = (n: number): Item => ({ id: `u${n}`, kind: "user", text: `message ${n}`, at: "2026-11-07T08:00:00.000Z" });

/** Mounts a chat over a log of 1000 px, following its end; `tick` moves the clock the chat's timers run on. Restores the globals with `done`. */
function rig(touch = true) {
	let clock = 0, nextTimer = 1;
	const timers = new Map<number, { at: number; fn: () => void }>(), sentries: ((seen: { isIntersecting: boolean }[]) => void)[] = [], resizes: (() => void)[] = [], firsts: (() => void)[] = [];
	const globals = globalThis as unknown as Record<string, unknown>, saved = { setTimeout: globals.setTimeout, clearTimeout: globals.clearTimeout, IntersectionObserver: globals.IntersectionObserver, ResizeObserver: globals.ResizeObserver }, now = performance.now;
	performance.now = () => clock;
	const screen = globals.matchMedia;
	globals.matchMedia = (q: string) => ({ matches: touch && q === "(pointer: coarse)" });
	Object.assign(globals, {
		setTimeout: (fn: () => void, ms = 0) => (timers.set(nextTimer, { at: clock + ms, fn }), nextTimer++),
		clearTimeout: (id: number) => void timers.delete(id),
		// As a browser's: a target that is observed gets a first notice with where it stands (on the next frame), and observing it again while connected is nothing.
		IntersectionObserver: class {
			on = false; index = sentries.length;
			constructor(f: (seen: { isIntersecting: boolean }[]) => void) { sentries.push(f); }
			observe() { if (!this.on && this.index === 1) firsts.push(() => this.on && sentries[1]!([{ isIntersecting: end() - top <= 80 }])); this.on = true; }
			disconnect() { this.on = false; }
		},
		ResizeObserver: class { constructor(f: () => void) { resizes.push(f); } observe() {} },
	});
	const root = new El("div"), data = { older: async () => ({ items: [] }), latest: async () => ({ items: [] }), entry: async () => undefined };
	const chat = mountChat(root as unknown as HTMLElement, data, { who: () => ({ key: "a1", name: "main", role: "main", mark: "idle" as const }), link: () => undefined });
	const log = chat.log as unknown as El, pill = root.find((el) => el.className === "chat-pill")[0]!;
	let top = 0, content = 1000, rows = 0, view = VIEW;
	let asked = 0;
	const writes: number[] = [], end = () => Math.max(0, content - view);
	Object.defineProperty(log, "scrollHeight", { get: () => (asked++, content) });
	Object.defineProperty(log, "clientHeight", { get: () => view });
	Object.defineProperty(log, "scrollTop", { get: () => (asked++, top), set: (v: number) => void writes.push((top = Math.min(Math.max(v, 0), end()))) });
	const frame = () => resizes.forEach((f) => f());
	const rigged = {
		pill, writes, log,
		/** How often the page asked where the log stands: with a change waiting to be drawn, each time is a whole layout. */
		get asked() { return asked; },
		get top() { return top; },
		get end() { return end(); },
		/** A user's move to `to`, as a browser makes it: the offset changes, then the scroll event. Not a write of the page. */
		scroll(to: number) { top = Math.min(Math.max(to, 0), end()); log.bubble("scroll"); },
		wheel: (deltaY: number) => log.bubble("wheel", { deltaY }),
		/** The user's fling: wheel events of decaying deltas, each with the scroll it causes, 16 ms apart. */
		fling(v0: number, k: number, sign: 1 | -1) { for (let v = v0; v >= 1; v *= k) { rigged.wheel(sign * v); rigged.scroll(top + sign * v); rigged.tick(16); } },
		/** The sentinel at the log's end, as the observer reports it. */
		sentinel: (isIntersecting: boolean) => sentries.at(-1)!([{ isIntersecting }]),
		/** An entry arrives: the log grows, the page is told, the frame's resize observers run. */
		arrive(by = ROW) { content += by; chat.apply({ key: "a1", items: [user(++rows + 100)] }); frame(); },
		/** The stream starts over with its newest page, `u<n>` for each number. */
		reset(...ns: number[]) { chat.apply({ key: "a1", reset: true, items: ns.map(user) }); frame(); },
		tick(ms: number) {
			for (const first of firsts.splice(0)) first();
			const to = clock + ms;
			for (let next = [...timers].filter(([, t]) => t.at <= to).sort((a, b) => a[1].at - b[1].at)[0]; next; next = [...timers].filter(([, t]) => t.at <= to).sort((a, b) => a[1].at - b[1].at)[0]) (timers.delete(next[0]), (clock = next[1].at), next[1].fn());
			clock = to;
		},
		/** The log shrinks (an entry takes its real height): the browser clamps the offset, the observers run, and the clamp's scroll event follows a frame later (`late`) or at once. */
		shrink(by: number, late = false) { content -= by; const clamped = top > end(); if (clamped) top = end(); if (clamped && !late) log.bubble("scroll"); frame(); },
		/** The log's box takes another height, as a phone's keyboard makes it: the browser clamps the offset; `told` runs the frame's resize observers. */
		resize(to: number, told = true) { view = to; top = Math.min(top, end()); if (told) frame(); },
		done: () => void (Object.assign(globals, saved), (globals.matchMedia = screen), (performance.now = now)),
	};
	chat.apply({ key: "a1", reset: true, items: [user(1), user(2), user(3)] });
	frame();
	assert.deepEqual([top, rigged.end, writes.length > 0], [700, 700, true], "it opens at the end");
	writes.length = 0;
	return rigged;
}

test("a reader far from the end scrolls without the page asking where he is; back at the end it knows, and his way down there does not leave it", () => {
	const r = rig();
	try {
		for (let i = 0; i < 5; i++) r.arrive(400);
		r.scroll(r.end - 300);
		r.sentinel(false);
		assert.ok(r.log.hasAttribute("data-reading"));
		const before = r.asked;
		r.scroll(900), r.scroll(500), r.scroll(800);
		assert.equal(r.asked, before);
		r.scroll(r.end - 60);
		r.sentinel(true);
		assert.ok(!r.log.hasAttribute("data-reading"), "within 80 px of the end it follows");
		r.scroll(r.end - 30);
		assert.ok(!r.log.hasAttribute("data-reading"), "a move down");
		r.scroll(r.end - 50);
		assert.ok(r.log.hasAttribute("data-reading"), "his first move up leaves it");
	} finally {
		r.done();
	}
});

test("back within 80 px of the end, his very next move up leaves it: the crossing itself noted where he stands", () => {
	const r = rig();
	try {
		for (let i = 0; i < 5; i++) r.arrive(400);
		r.scroll(r.end - 300);
		r.sentinel(false);
		r.scroll(500);
		r.scroll(r.end - 60);
		r.sentinel(true);
		r.scroll(r.end - 70);
		assert.ok(r.log.hasAttribute("data-reading"));
		const at = r.top;
		r.arrive();
		assert.equal(r.top, at);
	} finally {
		r.done();
	}
});

const quiet = (r: ReturnType<typeof rig>) => { const n = r.writes.length; r.tick(5000); assert.equal(r.writes.length, n, "nothing writes the offset once the input has ended"); };

test("a short scroll up with the wheel is not pulled back by the next entry (the first 80 px are inside the sentinel's margin)", () => {
	const r = rig();
	try {
		r.wheel(-30);
		r.scroll(r.top - 30);
		r.wheel(-20);
		r.scroll(r.top - 20);
		r.tick(300);
		r.arrive();
		assert.equal(r.top, 650, "the reader stays where the wheel left them");
		assert.deepEqual([r.pill.hidden, r.pill.textContent], [false, m.new_entries({ count: 1 })], "and is offered the way back");
		r.tick(300);
		r.arrive();
		assert.equal(r.top, 650);
		quiet(r);
	} finally {
		r.done();
	}
});

test("a stream that starts over (Dashboard and back, a reconnection) leaves a reader where he is when its page goes on from the log; another log, and a log at its end, open at the end", () => {
	const r = rig(), shown = () => r.log.all((el) => /message \d+$/.test(el.textContent) && el.children.length === 0).map((el) => Number(/\d+$/.exec(el.textContent)![0]));
	try {
		r.reset(1, 2, 3);
		assert.equal(r.top, r.end, "at the end it stays at the end");
		r.wheel(-400);
		r.scroll(300);
		r.tick(300);
		r.writes.length = 0;
		r.reset(2, 3, 4);
		assert.deepEqual([r.top, r.writes.length], [300, 0], "nothing moved the reader");
		assert.deepEqual([shown(), r.pill.hidden, r.pill.textContent], [[1, 2, 3, 4], false, m.new_entries({ count: 1 })], "the new entry is in the log, and offered");
		r.reset(7, 8);
		assert.deepEqual([shown(), r.top], [[7, 8], r.end], "another branch or session replaces it");
	} finally {
		r.done();
	}
});

test("a stream that starts over keeps the entries of a log at its end too, and with them what was typed in a form there (zen-review-2-F004)", () => {
	const r = rig(), entry = (n: number) => r.log.all((el) => el.classes.has("tx") && el.textContent.includes(`message ${n}`))[0];
	try {
		const form = entry(3);
		assert.ok(form);
		r.reset(2, 3, 4);
		assert.equal(entry(3), form, "the entry is the one that was there");
		assert.ok(entry(4));
		assert.deepEqual([r.top, r.pill.hidden], [r.end, true], "and the log follows its end");
	} finally {
		r.done();
	}
});

test("an entry that arrives between a wheel event and the scroll it causes does not pull the log back", () => {
	const r = rig();
	try {
		r.wheel(-40);
		r.arrive();
		assert.equal(r.writes.length, 0, "the log is the user's while the wheel (and its fling) lasts");
		r.scroll(r.top - 40);
		r.tick(400);
		assert.equal(r.top, 660);
		quiet(r);
	} finally {
		r.done();
	}
});

test("a fling up from the end is never fought, and entries arriving during it do not move the log", () => {
	const r = rig();
	try {
		const tops: number[] = [];
		for (let v = 40; v >= 1; v *= 0.9) {
			r.wheel(-v);
			r.scroll(r.top - v);
			tops.push(r.top);
			r.tick(16);
			if (tops.length % 4 === 0) r.arrive();
		}
		assert.ok(tops.every((t, i) => i === 0 || t < tops[i - 1]!), "the offset only goes up");
		const rest = r.top;
		r.tick(400);
		assert.equal(r.top, rest, "and stays where the fling stopped");
		quiet(r);
	} finally {
		r.done();
	}
});

test("at the end, the tail of a wheel fling down has nowhere to go: the entry lands at once, and nothing moves after it", () => {
	const r = rig();
	try {
		for (let i = 0; i < 20; i++) {
			r.wheel(30 * 0.9 ** i);
			r.tick(16);
			if (i === 5) r.arrive();
			if (i === 5) assert.equal(r.top, r.end, "landed in the frame it arrived");
		}
		assert.equal(r.end, 800);
		const n = r.writes.length;
		r.tick(300);
		assert.deepEqual([r.writes.length, r.top], [n, 800], "no second jump when the tail is over");
		quiet(r);
	} finally {
		r.done();
	}
});

test("a wheel up that its scroll has not followed yet holds the log: an entry that arrives then waits, and lands in one jump if the user did not leave the end", () => {
	const r = rig();
	try {
		r.wheel(-40);
		r.arrive();
		assert.deepEqual([r.writes.length, r.top], [0, 700], "held");
		r.tick(300);
		assert.deepEqual([r.writes.length, r.top], [1, 800], "the wheel moved nothing (no room above, say): one jump");
		quiet(r);
	} finally {
		r.done();
	}
});

test("a finger that drags the log up a little and lets go is not pulled back when the touch ends", () => {
	const r = rig();
	try {
		r.log.bubble("touchstart");
		r.scroll(660);
		r.log.bubble("touchend");
		r.arrive();
		assert.equal(r.writes.length, 0, "a coasting fling holds the log");
		r.tick(300);
		assert.equal(r.top, 660, "and it stays where the finger left it");
		assert.equal(r.pill.hidden, false);
		quiet(r);
	} finally {
		r.done();
	}
});

test("scrolling back to the very end follows again, and an entry that shrinks the log (its offset clamped) is not a scroll up", () => {
	const r = rig();
	try {
		r.wheel(-30);
		r.scroll(670);
		r.arrive();
		assert.equal(r.top, 670);
		r.wheel(130);
		r.scroll(800);
		r.tick(300);
		r.arrive();
		r.tick(300);
		assert.deepEqual([r.top, r.end], [900, 900], "back at the end it follows (the entry is shown)");
		r.shrink(60);
		r.wheel(10);
		r.tick(300);
		r.arrive();
		assert.deepEqual([r.top, r.end], [r.end, 940], "a log that shrank under its end still follows");
		quiet(r);
	} finally {
		r.done();
	}
});

test("a log under a finger that shrinks and then grows before the clamp's scroll event arrives is not read as a scroll up", () => {
	const r = rig();
	try {
		r.log.bubble("touchstart");
		r.shrink(50, true);
		r.arrive(50); // back to where it was: still inside the sentinel's margin (a first notice from a reconnected observer says so)
		r.scroll(r.top);
		r.log.bubble("touchend");
		r.tick(300);
		assert.deepEqual([r.top, r.end], [r.end, 700], "still following: it lands at the end when the finger is gone");
		quiet(r);
	} finally {
		r.done();
	}
});

test("a log read from higher up follows only once the end is reached again", () => {
	const r = rig();
	try {
		r.wheel(-300);
		r.scroll(300);
		r.sentinel(false);
		r.arrive();
		assert.equal(r.top, 300);
		r.fling(60, 0.9, 1);
		r.scroll(r.end);
		r.sentinel(true);
		r.tick(300);
		r.arrive();
		r.tick(300);
		assert.equal(r.top, r.end);
		quiet(r);
	} finally {
		r.done();
	}
});

test("a short scroll up in a quiet log (the sentinels disconnected, no entries) stays where the reader left it: the sentinel's first notice on reconnecting is not a crossing", () => {
	for (const up of [10, 50]) {
		const r = rig();
		try {
			r.tick(1000);
			r.wheel(-up);
			r.scroll(r.end - up);
			r.tick(16);
			assert.equal(r.pill.hidden, false, `${up} px up: the way back is offered`);
			r.tick(400);
			assert.deepEqual([r.top, r.writes.length], [700 - up, 0], `${up} px up: nothing pulls the log back`);
			quiet(r);
		} finally {
			r.done();
		}
	}
});

test("a reader a little above the end whose log shrinks under them, clamped to the very end, follows again", () => {
	const r = rig();
	try {
		r.tick(1000);
		r.wheel(-30);
		r.scroll(r.end - 30);
		r.tick(1000);
		assert.equal(r.pill.hidden, false, "30 px up: the way back is offered");
		r.shrink(60);
		r.tick(16);
		assert.equal(r.top, r.end, "the browser put the log at its end");
		r.arrive();
		r.tick(300);
		assert.deepEqual([r.top, r.pill.hidden], [r.end, true], "at the end it follows: the entry is shown, no way back offered");
		quiet(r);
	} finally {
		r.done();
	}
});

test("a return to the end in steps of half a pixel follows again", () => {
	const r = rig();
	try {
		r.wheel(-10);
		r.scroll(690);
		r.tick(400);
		for (let at = 690.5; at <= 700; at += 0.5) r.scroll(at);
		assert.equal(r.pill.hidden, true, "it follows again");
		r.arrive();
		assert.equal(r.top, r.end, "and the entry is shown");
	} finally {
		r.done();
	}
});

test("every key that moves the log up holds it, and Space down does not", () => {
	for (const key of [{ key: "ArrowUp" }, { key: "PageUp" }, { key: "Home" }, { key: " ", shiftKey: true }]) {
		const r = rig();
		try {
			r.log.bubble("keydown", key);
			r.arrive();
			assert.equal(r.writes.length, 0, `${JSON.stringify(key)} holds the log`);
			r.tick(300);
			assert.equal(r.writes.length, 1, "and it lands in one jump when the hold ends");
		} finally {
			r.done();
		}
	}
	const r = rig();
	try {
		r.log.bubble("keydown", { key: " ", shiftKey: false });
		r.log.bubble("keydown", { key: "ArrowDown" });
		r.arrive();
		assert.equal(r.top, r.end, "Space and Down hold nothing: the entry lands at once");
	} finally {
		r.done();
	}
});

test("the hold lasts 250 ms after the last input: still held at 249, over at 250", () => {
	const r = rig();
	try {
		r.wheel(-40);
		r.tick(200);
		r.arrive();
		assert.equal(r.writes.length, 0, "held at 200 ms");
		r.tick(49);
		assert.equal(r.writes.length, 0, "held at 249 ms");
		r.tick(1);
		assert.equal(r.writes.length, 1, "over at 250 ms");
	} finally {
		r.done();
	}
});

test("an anchor opened on the last entry (`hold`) is not re-pinned by a move down to the end until the sentinel has seen the end", () => {
	const f = createFollow(), end = () => 700;
	f.parked(700);
	f.hold();
	assert.equal(f.pinned, false);
	assert.equal(f.moved(699, end), false);
	assert.equal(f.moved(700, end), false, "a scroll down onto the end, with the sentinel unheard: still reading");
	assert.equal(f.pinned, false);
	f.scrolled(true);
	assert.equal(f.pinned, true, "the sentinel's crossing pins it");
});

test("the sentinel acts on a crossing only: the same report again changes nothing", () => {
	const f = createFollow(), end = () => 700;
	f.parked(700);
	assert.equal(f.moved(690, end), true, "a move up unpins");
	f.scrolled(true);
	assert.equal(f.pinned, false, "a report of 'inside' that is nothing new does not re-pin");
	f.scrolled(false);
	f.scrolled(true);
	assert.equal(f.pinned, true, "a crossing out and back in does");
});

test("a return to the very end drops the count of entries seen from above, and the tolerance is one pixel", () => {
	const f = createFollow(), end = () => 700;
	f.parked(700);
	f.moved(690, end);
	f.arrived(2);
	assert.equal(f.button(false), m.new_entries({ count: 2 }));
	assert.equal(f.moved(698.5, end), false, "1.5 px above the end is not the end");
	assert.equal(f.moved(699.5, end), true, "0.5 px above it is");
	assert.equal(f.button(false), undefined);
	f.moved(600, end);
	assert.equal(f.button(false), m.jump_latest(), "no count carried over");
});

/** A log with real heights (each entry its own, from 40 to 220 px) and no clamping, in one mode; `older` answers when the test says, or at once. */
function tall(mode: string, history: Item[], page1: number, hold = false) {
	const PAGE = 150, high = (id: string) => 40 + (Number(id.slice(1)) % 7) * 30, shape = El.prototype.getBoundingClientRect, root = new El("html");
	const saved = (globalThis as { document?: { documentElement?: unknown } }).document?.documentElement, slice = (end: number, size = PAGE) => ({ items: history.slice(Math.max(0, end - size), end), ...(end > size && { before: history[end - size]!.id }) });
	Object.assign(document, { documentElement: root });
	root.dataset.mode = mode;
	const host = new El("div"), held: (() => void)[] = [];
	page.body.append(host);
	let pages = 0, top: (() => void) | undefined;
	class Watch { constructor(on: (seen: { isIntersecting: boolean }[]) => void) { top ??= () => on([{ isIntersecting: true }]); } observe() {} disconnect() {} }
	const g = globalThis as unknown as Record<string, unknown>, was = g.IntersectionObserver;
	g.IntersectionObserver = Watch;
	const chat = mountChat(host as never, { older: async (before) => (pages++, hold && (await new Promise<void>((done) => held.push(done))), slice(history.findIndex((it) => it.id === before))), latest: async () => slice(history.length), entry: async () => undefined }, { page: true, who: () => ({ key: "a1", name: "main", role: "main", mark: "idle" as const }), link: () => undefined });
	g.IntersectionObserver = was;
	const log = chat.log as unknown as El, list = () => log.all((el) => /^u\d+$/.test(el.dataset.key ?? "")).map((el) => el.dataset.key!);
	Object.defineProperty(log, "scrollHeight", { get: () => list().reduce((sum, id) => sum + high(id), 0) });
	Object.defineProperty(log, "clientHeight", { get: () => VIEW });
	const y = (id: string) => { const all = list(); return all.slice(0, all.indexOf(id)).reduce((sum, x) => sum + high(x), 0) - log.scrollTop; };
	El.prototype.getBoundingClientRect = function (this: El) { const key = this.dataset.key ?? "", id = /^u\d+$/.test(key) ? key : "", at = id ? y(id) : this === log ? 0 : -1000; return { top: at, bottom: at + (id ? high(id) : 0), left: 0, right: 0, width: 0, height: 0 } as never; };
	chat.apply({ key: "a1", reset: true, ...slice(history.length, page1) });
	const settled = () => new Promise((done) => setImmediate(done));
	return {
		chat, log, list, y, settled, pages: () => pages,
		/** The top of the log comes into view: the page before is asked for. */
		atTop: () => top!(), /** That page arrives. */ arrives: () => (held.shift()!(), settled()),
		/** His own scroll. */
		scroll(to: number) { log.scrollTop = to; log.bubble("scroll"); },
		done: () => void ((El.prototype.getBoundingClientRect = shape), Object.assign(document, { documentElement: saved })),
	};
}
const users = (n: number) => Array.from({ length: n }, (_, i) => user(i));

test("an older page that pushes the newest entries out (past the cap) leaves the entry he reads where it is, in both modes, as one that pushes none out does", async () => {
	for (const mode of ["dashboard", "ade"]) {
		const history = users(1050), w = tall(mode, history, 150);
		try {
			for (let n = 1; n <= 6; n++) {
				w.log.scrollTop = 25;
				const reads = w.list()[0]!, stood = w.y(reads);
				w.atTop();
				await w.settled();
				assert.deepEqual([w.pages(), w.y(reads)], [n, stood], `${mode}, page ${n}: ${w.list().length} entries`);
			}
			assert.equal(w.list().length, 600);
			assert.ok(!w.list().includes(history.at(-1)!.id), "the newest went");
		} finally {
			w.done();
		}
	}
});

test("F002: with the log at its cap, an entry that arrives drops the oldest, and what he reads further up stays where it is, in both modes; at the end the log follows", () => {
	for (const mode of ["dashboard", "ade"]) {
		const w = tall(mode, users(700), 600);
		try {
			w.scroll(20_000);
			const reads = w.list().find((id) => w.y(id) >= 0)!, stood = w.y(reads);
			for (let n = 700; n < 703; n++) {
				w.chat.apply({ key: "a1", items: [user(n)] });
				assert.deepEqual([w.list().length, w.list().at(-1), w.y(reads)], [600, `u${n}`, stood], mode);
			}
			w.scroll(w.log.scrollHeight - VIEW);
			w.chat.apply({ key: "a1", items: [user(703)] });
			assert.equal(w.log.scrollTop, w.log.scrollHeight, `${mode}: following, it goes to the end`);
		} finally {
			w.done();
		}
	}
});

test("F005: he goes to the end while an older page is on its way: the page is let go, and the end stays mounted", async () => {
	const w = tall("ade", users(900), 600, true);
	try {
		w.scroll(0);
		w.atTop();
		w.scroll(w.log.scrollHeight - VIEW);
		await w.arrives();
		assert.deepEqual([w.pages(), w.list().length, w.list().at(-1)], [1, 600, "u899"]);
		w.scroll(0);
		w.atTop();
		await w.arrives();
		assert.deepEqual([w.pages(), w.list()[0]], [2, "u150"], "back at the top it is asked for again");
	} finally {
		w.done();
	}
});

test("with the log at its cap and at its end, an entry that arrives under his finger moves nothing he looks at", () => {
	const w = tall("ade", users(700), 600);
	try {
		w.scroll(w.log.scrollHeight - VIEW);
		w.log.bubble("touchstart");
		const reads = w.list().find((id) => w.y(id) >= 0)!, stood = w.y(reads);
		w.chat.apply({ key: "a1", items: [user(700)] });
		assert.deepEqual([w.list().length, w.list().at(-1), w.y(reads)], [600, "u700", stood]);
	} finally {
		w.done();
	}
});

test("an entry that arrives while an older page is on its way, and drops the log's first: the page is asked for again from the new first, and none is missing", async () => {
	const w = tall("ade", users(700), 600, true);
	try {
		w.scroll(0);
		w.atTop();
		w.chat.apply({ key: "a1", items: [user(700)] });
		await w.arrives();
		assert.equal(w.pages(), 2);
		await w.arrives();
		const ids = w.list().map((id) => Number(id.slice(1)));
		assert.deepEqual([ids[0], ids.findIndex((n, i) => i > 0 && n !== ids[i - 1]! + 1)], [0, -1]);
	} finally {
		w.done();
	}
});

/** As a browser that keeps the reader's place itself (`overflow-anchor`); the tests above are the ones without. */
async function anchoring(run: () => unknown) {
	const g = globalThis as unknown as Record<string, unknown>, was = g.CSS;
	g.CSS = { supports: (name: string, value: string) => name === "overflow-anchor" && value === "auto" };
	try { await run(); } finally { g.CSS = was; }
}

test("entries off the screen stand in with a guessed height: while he reads the browser holds his place as they get their own, and at the end it does not", async () => {
	const rules = rulesOf(readFileSync(new URL("../gui/style.css", import.meta.url), "utf8")), anchor = (selector: string) => rules.filter((r) => r.selector === selector).flatMap((r) => declarations(r.body)).filter(([name]) => name === "overflow-anchor").map(([, value]) => value);
	assert.deepEqual([anchor(".chat-scroll"), anchor(".chat-scroll[data-reading]")], [["none"], ["auto"]]);
	const w = tall("ade", users(700), 600);
	try {
		assert.equal(w.log.hasAttribute("data-reading"), false, "opened at its end");
		w.scroll(w.log.scrollHeight - VIEW);
		w.scroll(20_000);
		assert.equal(w.log.hasAttribute("data-reading"), true, "his first move up");
		w.scroll(w.log.scrollHeight - VIEW);
		assert.equal(w.log.hasAttribute("data-reading"), false, "back at the end");
	} finally {
		w.done();
	}
});

test("where the browser holds his place, an older page and an entry past the cap write no offset, which would stop his fling; at the very top, where it does not, the page still does", () => anchoring(async () => {
	const w = tall("ade", users(1200), 600);
	try {
		w.scroll(w.log.scrollHeight - VIEW);
		w.scroll(500);
		w.chat.apply({ key: "a1", items: [user(1200)] });
		assert.equal(w.log.scrollTop, 500, "an entry past the cap");
		w.atTop();
		await w.settled();
		assert.deepEqual([w.pages(), w.log.scrollTop], [1, 500], "an older page");
		w.scroll(0);
		const reads = w.list()[0]!;
		w.atTop();
		await w.settled();
		assert.deepEqual([w.pages(), w.y(reads)], [2, 0], "at the top");
	} finally {
		w.done();
	}
}));

/** What a log's sentries are made with, and how often each is asked to look. */
async function sentriesOf(older: () => Promise<{ items: Item[]; before?: string }>, run: (look: (() => void)[], asked: number[], chat: ReturnType<typeof mountChat>) => unknown) {
	const margins: (string | undefined)[] = [], look: (() => void)[] = [], asked: number[] = [], g = globalThis as unknown as Record<string, unknown>, was = g.IntersectionObserver;
	g.IntersectionObserver = class { n = asked.push(0) - 1; constructor(on: (seen: { isIntersecting: boolean }[]) => void, o: { rootMargin?: string }) { margins.push(o.rootMargin); look.push(() => on([{ isIntersecting: true }])); } observe() { asked[this.n]!++; } disconnect() {} };
	try {
		const chat = mountChat(new El("div") as never, { older, latest: async () => ({ items: [] }), entry: async () => undefined }, { who: () => ({ key: "a1", name: "main", role: "main", mark: "idle" as const }), link: () => undefined });
		await run(look, asked, chat);
	} finally { g.IntersectionObserver = was; }
	return margins[0];
}

test("where the browser holds his place, older entries are asked for two screens before the top, so he does not run into it and wait; where it does not, only at the top, since the offset written then would stop his fling", async () => {
	const none = async () => ({ items: [] });
	await anchoring(async () => assert.equal(await sentriesOf(none, () => {}), "200% 0px 0px"));
	assert.equal(await sentriesOf(none, () => {}), "0px");
});

test("F002: once an older page is in, the sentries look again after the browser has moved the log, and one page is asked for each time; at the start of the history they need not", () => anchoring(async () => {
	const pages = [{ items: [user(2)], before: "u2" }, { items: [user(1)] }];
	let n = 0;
	await sentriesOf(async () => pages[n++]!, async (look, asked, chat) => {
		const settled = () => new Promise((done) => setImmediate(done));
		Object.defineProperty(chat.log, "clientHeight", { get: () => VIEW }); // on the screen, its top in reach by its geometry
		chat.apply({ key: "a1", reset: true, items: [user(3)], before: "u3" });
		look[0]!();
		await settled();
		assert.deepEqual([n, asked[0]], [1, 1]);
		look[0]!();
		await settled();
		assert.deepEqual([n, asked[0]], [2, 1]);
	});
}));

test("F001: an entry that gets one before it keeps its own style: a margin that changed on it would make the browser let go of his place for that page", () => {
	const rules = rulesOf(readFileSync(new URL("../gui/style.css", import.meta.url), "utf8"));
	const of = (part: RegExp) => rules.filter((r) => r.parts.some((x) => part.test(x))).map((r) => [r.selector, declarations(r.body)]);
	assert.deepEqual(of(/\+ \.tx[^ >)]*$/), [], "no rule styles an entry by the one before it");
	assert.deepEqual(of(/:has\(\+ \.tx/), [[".tx.in:has(+ .tx.in), .tx.you:has(+ .tx.you)", [["margin-bottom", "-4px"]]]]);
});

test("the message box takes the focus and the keyboard comes: whatever order the browser tells it in, a log at its end stays there and offers no way back", () => {
	for (const order of ["clamp, shrink, scroll", "shrink, sentinel", "shrink, told, a late move", "in steps"]) {
		const r = rig();
		try {
			r.tick(1000);
			if (order === "clamp, shrink, scroll") {
				r.resize(340, false); // the rows over the box fold: the offset is clamped, and its scroll event waits for the frame
				r.resize(120, false); // the keyboard takes its part before that
				r.log.bubble("scroll");
				r.resize(120);
			} else if (order === "shrink, sentinel") {
				r.resize(120, false);
				r.sentinel(false);
				r.resize(120);
			} else if (order === "shrink, told, a late move") {
				r.resize(120);
				r.tick(100);
				r.scroll(r.end - 90); // the browser brings the box into view
				r.sentinel(false);
			} else for (const h of [280, 220, 160, 120]) (r.resize(h, false), r.sentinel(false), r.resize(h), r.tick(16));
			assert.deepEqual([r.top, r.pill.hidden], [r.end, true], order);
			r.arrive();
			assert.deepEqual([r.top, r.pill.hidden], [r.end, true], `${order}: and it follows the next entry`);
		} finally {
			r.done();
		}
	}
});

test("the keyboard does not hold him at the end: a finger on the log leaves it at once, a move of another kind once the box is still, and a reader further up stays where he is", () => {
	const r = rig();
	try {
		r.tick(1000);
		r.resize(120);
		r.log.bubble("touchstart");
		r.scroll(r.end - 200);
		r.sentinel(false);
		r.log.bubble("touchend");
		r.tick(300);
		assert.deepEqual([r.top, r.pill.hidden], [r.end - 200, false], "his finger");
		r.resize(300);
		r.resize(120);
		assert.equal(r.pill.hidden, false);
		assert.ok(r.top < r.end, "a reader is not taken to the end");
		r.scroll(r.end);
		r.sentinel(true);
		r.tick(1000);
		r.scroll(r.end - 200);
		assert.deepEqual([r.top, r.pill.hidden], [r.end - 200, false], "400 ms after the last change of height a move is his again");
	} finally {
		r.done();
	}
	const mouse = rig(false);
	try {
		mouse.tick(1000);
		mouse.resize(280);
		mouse.scroll(200); // find in page, a scrollbar, Tab
		assert.equal(mouse.top, 200, "with a mouse and keys nothing is undone");
	} finally {
		mouse.done();
	}
	const field = rig(), box = new El("textarea"), was = page.activeElement;
	try {
		field.log.append(box);
		(page as unknown as { activeElement: unknown }).activeElement = box;
		field.tick(1000);
		field.resize(120);
		field.scroll(field.end - 150); // the browser brings the answer's field into view over the keyboard
		field.sentinel(false);
		assert.equal(field.top, field.end - 150, "a field in the log stays where he sees it");
	} finally {
		(page as unknown as { activeElement: unknown }).activeElement = was;
		field.done();
	}
});
