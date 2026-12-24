import assert from "node:assert/strict";
import { test } from "node:test";
import * as mirror from "../src/mirror.ts";
import { CALM_MS, createMirrors, EVERY_MS, FAILS, FAST_MS, FRESH_MS, MAX_ROW, MAX_ROWS, type Pace, PANES, PER_STREAM, RETRY_MS, sanitize, SIZE_MS, SLOW_MS, type Timer, WHOLE_MS } from "../src/mirror.ts";
import type { Found } from "../src/net.ts";
import type { Heard, OpenScreen } from "../src/screen.ts";
import { settle } from "./fakes.ts";

const FILE = "/s/2026_sess.jsonl";
/** A clock whose timers run only when it is advanced, one due timer at a time, letting the reads they start settle. */
function clock() {
	let t = 1_000_000, n = 0;
	const due = new Map<number, { at: number; run: () => void }>();
	const timer: Timer = { now: () => t, set: (run, ms) => (due.set(++n, { at: t + ms, run }), n), clear: (id) => void due.delete(id as number) };
	return {
		timer,
		pending: () => due.size,
		async advance(ms: number) {
			await settle(); // a reader's first read starts at once, not on a timer
			const end = t + ms;
			for (;;) {
				const next = [...due].sort((a, b) => a[1].at - b[1].at)[0];
				if (!next || next[1].at > end) break;
				due.delete(next[0]);
				t = next[1].at;
				next[1].run();
				await settle();
			}
			t = end;
		},
	};
}

/** The two ways to a pane's rows (src/screen.ts): asking for them, and a live stream that tells of a change by itself. Every case below that is not about one of them runs on both. */
type Way = "polled" | "live";
const both = (name: string, run: (way: Way) => Promise<void>) => { for (const way of ["polled", "live"] as const) test(`${name} (${way})`, () => run(way)); };

/** Mirrors over a fake Herdr pane whose screen the test sets; every socket call is recorded, and every live stream opened. */
function setup({ secret = false, way = "polled" as Way } = {}) {
	const c = clock(), calls: string[] = [], state = { drop: "", looked: undefined as (() => void) | undefined, screen: ["one", "two"], width: 80, lines: 2, secret, fail: false, agent: "pi", file: FILE, live: true, pane: "", terminal: "t-1", tokens: undefined as Record<string, string> | undefined, gone: false, hold: {} as Partial<Record<"secret" | "pane.get" | "pane.read", Promise<void>>> };
	/** The live streams: which are open, how many were opened, and a way to speak for them. */
	const live = { open: new Set<Heard>(), sizes: [] as string[], quiet: false, tell: (what: Parameters<Heard>[0]) => [...live.open].forEach((heard) => heard(what)) };
	let screen = ["one", "two"];
	Object.defineProperty(state, "screen", { get: () => screen, set: (rows: string[]) => ((screen = rows), live.tell("changed")) });
	const observe: OpenScreen = (pane, size, heard) => (calls.push(`observe ${pane}`), live.sizes.push(`${size.cols}x${size.rows}`), live.open.add(heard), queueMicrotask(() => live.quiet || heard("changed")), { take: () => (live.quiet ? undefined : [...screen]), stop: () => void live.open.delete(heard) });
	const call = async (method: string, params: Record<string, unknown>) => {
		calls.push(`${method} ${params.pane_id}`);
		await state.hold[method as "pane.get"];
		if (state.fail) throw new Error("socket");
		if (state.gone) throw Object.assign(new Error("no such pane"), { code: "pane_not_found" });
		if (method === "pane.get") return { pane: { pane_id: params.pane_id, agent: state.agent, terminal_id: state.terminal, tokens: state.tokens, ...(way === "live" ? { scroll: { viewport_rows: state.lines } } : {}), agent_session: { value: state.file } } };
		if (method === "pane.layout") return { layout: { panes: [{ pane_id: "other", rect: { width: 3 } }, { pane_id: params.pane_id, rect: { width: state.width } }] } };
		return { read: { text: state.screen.join("\r\n") } };
	};
	const lookup = (key: string): Found | undefined => (key.startsWith("s") ? { key, base: "w", name: key, role: "main", file: FILE, pane: state.pane || `p-${key}`, live: state.live } : undefined);
	const m = createMirrors({ call, observe, lookup, secret: async () => { await state.hold.secret; const seen = { open: state.secret, ...(state.drop ? { last: state.drop } : {}) }; state.looked?.(); return seen; }, canonical: (f) => f, timer: c.timer });
	const frames = new Map<string, Record<string, unknown>[]>();
	const stream = (id: string, pace?: Pace) => (m.open(id, (event, data) => (assert.equal(event, "mirror"), frames.set(id, [...(frames.get(id) ?? []), data as Record<string, unknown>])), pace), id);
	const reads = () => calls.filter((x) => x.startsWith("pane.read")).length;
	/** How often the pane was read, for a polled one; a live one is never read, and has one stream open or none. */
	const read = (n: number, why = "", open = n > 0) => (way === "polled" ? assert.equal(reads(), n, why) : assert.deepEqual([reads(), live.open.size], [0, open ? 1 : 0], why));
	return { c, m, calls, state, live, frames: (id: string) => frames.get(id) ?? [], stream, reads, read, on: (id: string, key = "s1") => m.toggle(key, { stream: id, on: true }), off: (id: string, key = "s1") => m.toggle(key, { stream: id, on: false }) };
}

test("the sanitizer keeps SGR and drops cursor moves, OSC links, other escapes, C0 and C1, and never ends inside an escape", () => {
	assert.equal(sanitize("\x1b[0m\x1b[38;2;249;226;175m│\x1b[1;4mok\x1b[m"), "\x1b[0m\x1b[38;2;249;226;175m│\x1b[1;4mok\x1b[m", "Herdr's own SGR passes");
	assert.equal(sanitize("model\x1b[3Gwritten"), "modelwritten", "a cursor move written by the model");
	assert.equal(sanitize(" \x1b[0m\x1b[38;2;1;2;3mtick 7\x1b[0m      "), " \x1b[0m\x1b[38;2;1;2;3mtick 7\x1b[0m", "Herdr's padding after a reset goes");
	assert.equal(sanitize("plain   "), "plain", "and in a row with no SGR");
	assert.equal(sanitize("      "), "", "a blank row is empty");
	assert.equal(sanitize("\x1b[44mbar   "), "\x1b[44mbar   ", "blanks in a colour stay: they show it");
	assert.equal(sanitize("\x1b[0;7mpicked   "), "\x1b[0;7mpicked   ", "a reset with more after it is not the terminal's own colours");
	assert.equal(sanitize("\x1b]8;;https://evil.test\x07link\x1b]8;;\x1b\\ end"), "link end", "OSC 8 with BEL and ST");
	assert.equal(sanitize("a\x1b]0;title"), "a", "an OSC that never ends takes the rest of the row");
	assert.equal(sanitize("a\x1bP1$r\x1b\\b\x1b_apc\x07c"), "abc", "DCS and APC");
	assert.equal(sanitize("x\x1b[38;5"), "x", "an SGR split at the end of the row");
	assert.equal(sanitize("x\x1b[38\x1b[0my"), "x\x1b[0my", "an SGR cut short by the next escape");
	assert.equal(sanitize("\x1b[?25l\x1b[2J\x1b[1;1H\x1b[0 q\x1b7\x1b(Bz"), "z", "private, erase, position, intermediates, ESC 7, charset");
	assert.equal(sanitize("a\x00b\x07c\x08d\te\x7ff\u0085g\u009b31mh\u009d0;x\r"), "abcdefg31mh0;x", "C0, DEL, and C1 (8-bit CSI and OSC lose their introducer)");
	assert.equal(sanitize(`\x1b[${"1;".repeat(40)}m`), "", "an SGR with an absurd parameter list");
	assert.equal(sanitize("a\x1b"), "a");
	const long = sanitize(`${"é".repeat(3000)}\x1b[31m`);
	assert.ok(Buffer.byteLength(long) <= MAX_ROW && !long.endsWith("\ufffd"), "4 KB at most, never half a character");
	assert.equal(sanitize(`${"x".repeat(MAX_ROW - 3)}\x1b[31m`), "x".repeat(MAX_ROW - 3), "the cut never leaves half an SGR");
});

test("the module reads rows for display only: it exports no predicate over them", () => {
	assert.deepEqual(Object.keys(mirror).filter((k) => typeof (mirror as Record<string, unknown>)[k] === "function").sort(), ["createMirrors", "sanitize"]);
	const m = createMirrors({ lookup: () => undefined, secret: async () => ({ open: false }), canonical: (f) => f });
	assert.deepEqual(Object.keys(m).sort(), ["active", "close", "fresh", "open", "stop", "toggle"], "fresh() looks at streams and time, never at what the rows say");
});

both("one reader serves every stream on the session: every row on attach, then only the rows that change, at 4 a second while it changes and once a second when calm", async (way) => {
	const { c, stream, on, frames, reads, read, state } = setup({ way });
	const a = stream("A"), b = stream("B");
	assert.deepEqual(on(a), { status: 200, body: { attached: true } });
	assert.equal(on(a).status, 200, "the same page again while the first read is on its way starts no second loop");
	await c.advance(0);
	assert.deepEqual(frames(a)[0], { key: "s1", seq: 1, rows: 2, cols: 80, whole: true, set: [[0, "one"], [1, "two"]] });
	on(b);
	assert.deepEqual(frames(b), [{ key: "s1", seq: 1, rows: 2, cols: 80, whole: true, set: [[0, "one"], [1, "two"]] }], "a page joining gets every row at once, without another read");
	read(1);
	state.screen = ["one", "TWO"];
	await c.advance(FAST_MS);
	read(2, "shared: one read for both streams");
	assert.deepEqual([frames(a).at(-1), frames(b).at(-1)], [{ key: "s1", seq: 2, rows: 2, cols: 80, set: [[1, "TWO"]] }, { key: "s1", seq: 2, rows: 2, cols: 80, set: [[1, "TWO"]] }]);
	await c.advance(CALM_MS);
	read(2 + CALM_MS / FAST_MS, "4 reads a second within 2 s of a change");
	const before = reads();
	await c.advance(3 * SLOW_MS);
	read(way === "polled" ? before + 3 : 1, "1 read a second once calm");
	assert.ok(frames(a).slice(-3).every((f) => (f.set as unknown[]).length === 0), "an unchanged screen sends an empty frame once a second, so the page knows it is current");
});

both("every row again on a resize, a change of row count, and every 10 s", async (way) => {
	const { c, stream, on, frames, state } = setup({ way });
	const a = stream("A");
	on(a);
	await c.advance(0);
	state.width = 100;
	await c.advance(2 * SLOW_MS + FAST_MS);
	const resized = frames(a).find((f) => f.cols === 100);
	assert.equal(resized?.whole, true, "a new width sends every row");
	state.screen = ["one", "two", "three"];
	await c.advance(SLOW_MS);
	assert.deepEqual(frames(a).findLast((f) => f.whole), { key: "s1", seq: 2, rows: 3, cols: 100, whole: true, set: [[0, "one"], [1, "two"], [2, "three"]] });
	const n = frames(a).filter((f) => f.whole).length;
	await c.advance(WHOLE_MS);
	assert.equal(frames(a).filter((f) => f.whole).length, n + 1, "one whole frame in 10 s of a calm screen");
	state.screen = Array.from({ length: 200 }, (_, i) => `r${i}`);
	await c.advance(SLOW_MS);
	assert.equal(frames(a).at(-1)!.rows, MAX_ROWS, "at most 120 rows, the bottom ones");
	assert.deepEqual((frames(a).at(-1)!.set as [number, string][]).at(-1), [MAX_ROWS - 1, "r199"]);
});

both("the reads stop at once when the last stream detaches or closes, and the reader is shared until then", async (way) => {
	const { c, m, stream, on, off, reads, read, live } = setup({ way });
	const a = stream("A"), b = stream("B");
	on(a);
	on(b);
	await c.advance(0);
	off(a);
	await c.advance(SLOW_MS);
	const n = reads();
	assert.ok(way === "polled" ? n >= 2 : live.open.size === 1, "B still reads");
	m.close(b);
	await c.advance(5 * SLOW_MS);
	read(n, "no reads with no stream attached", false);
	assert.deepEqual([m.active(), c.pending()], [[], 0]);
});

both("a stream is current only while it holds the mirror, of the pane the key goes to, and was sent a frame in the last 3 s", async (way) => {
	const { c, m, stream, on, off, state } = setup({ way });
	const a = stream("A"), b = stream("B");
	assert.equal(m.fresh(a, "s1", "p-s1"), false, "not attached");
	on(a);
	await c.advance(0);
	assert.equal(m.fresh(a, "s1", "p-s1"), true);
	assert.equal(m.fresh(b, "s1", "p-s1"), false, "another stream of the same page set is not current");
	assert.equal(m.fresh(a, "s2", "p-s2"), false, "another session");
	assert.equal(m.fresh(a, "s1", "p-other"), false, "the session's pane now is another one than the mirror reads");
	state.fail = true;
	await c.advance((way === "live" ? SIZE_MS + FAST_MS : 0) + FRESH_MS + 1); // a live stream needs no answer of Herdr until the next look at the pane
	assert.equal(m.fresh(a, "s1", "p-s1"), false, "failing reads and looks send nothing, so the stream goes stale");
	state.fail = false;
	await c.advance(SLOW_MS);
	assert.equal(m.fresh(a, "s1", "p-s1"), true);
	off(a);
	assert.equal(m.fresh(a, "s1", "p-s1"), false);
});

both("at most two mirrors per stream and six panes per server, refused with 429; a bad body or an unknown stream is 400", async (way) => {
	const { m, stream, on } = setup({ way });
	const a = stream("A");
	for (let i = 1; i <= PER_STREAM; i++) assert.equal(on(a, `s${i}`).status, 200);
	assert.equal(on(a, "s1").status, 200, "the same one again is fine");
	assert.deepEqual([on(a, "s9").status, (on(a, "s9").body as { error: string }).error], [429, "too_many"]);
	for (let i = 3; i <= PANES; i++) assert.equal(on(stream(`S${i}`), `s${i}`).status, 200);
	assert.equal(on(stream("Z"), "s7").status, 429, "a seventh pane");
	assert.equal(on(stream("Y"), "s1").status, 200, "a pane already mirrored can take another stream");
	assert.equal(m.toggle("s1", { stream: "nope", on: true }).status, 400);
	assert.equal(m.toggle("s1", { stream: a, on: "yes" }).status, 400);
	assert.equal(on(a, "x-not-in-registry").status, 409);
});

both("while the file's open call is secret_drop nothing is read: the streams hear hidden, and every row comes back after", async (way) => {
	const { c, stream, on, frames, read, state, calls } = setup({ secret: true, way });
	const a = stream("A");
	on(a);
	await c.advance(3 * SLOW_MS);
	assert.equal(calls.length, 0, "not even the size");
	assert.deepEqual(frames(a).at(-1), { key: "s1", hidden: true });
	assert.ok(frames(a).every((f) => !("set" in f)));
	state.secret = false;
	await c.advance(SLOW_MS);
	read(1);
	assert.equal(frames(a).at(-1)!.whole, true);
});

both("a mirror ends after 10 failed reads, when the key leaves the net, or when the pane runs something else", async (way) => {
	for (const [change, reason] of [[(s: { fail: boolean }) => (s.fail = true), /could not be read/], [(s: { live: boolean }) => (s.live = false), /no longer live/], [(s: { agent: string }) => (s.agent = "shell"), /something else/]] as const) {
		const { c, m, stream, on, frames, state } = setup({ way });
		const a = stream("A");
		on(a);
		await c.advance(0);
		change(state as never);
		await c.advance(FAILS * 1000 + 2 * SLOW_MS);
		assert.match(String(frames(a).at(-1)!.ended), reason);
		assert.deepEqual([m.active(), c.pending()], [[], 0]);
		assert.equal(on(a).status, state.live ? 200 : 409, "a page can open it again while the session lives");
	}
});

both("stop ends every reader: no timer and no read after it", async (way) => {
	const { c, m, stream, on, reads, live } = setup({ way });
	on(stream("A"));
	on(stream("B"), "s2");
	await c.advance(SLOW_MS);
	const n = reads();
	m.stop();
	assert.equal(c.pending(), 0, "no timer left at once");
	await c.advance(5 * SLOW_MS);
	assert.deepEqual([reads(), c.pending(), m.active(), live.open.size], [n, 0, [], 0]);
});

both("turning a mirror on and off over and over keeps 4 reads a second for the session, and a detached reader calls Herdr no more", async (way) => {
	const { c, stream, on, off, read, live } = setup({ way });
	const a = stream("A");
	const churn = () => {
		for (let i = 0; i < 20; i++) {
			on(a);
			off(a);
		}
	};
	churn();
	await c.advance(0);
	read(0, "every reader left before its first read");
	on(a);
	await c.advance(0);
	off(a);
	churn();
	on(a);
	await c.advance(FAST_MS - 1);
	read(1, "the next reader waits out the 250 ms since the last read began", false);
	await c.advance(1);
	read(2);
	assert.equal(live.sizes.length, way === "live" ? 2 : 0, "and so does a live stream: one for each reader that read");
});

both("a page joining after the session moved to another pane does not get the old pane's rows: the old mirror ends and a new one reads the new pane", async (way) => {
	const { c, m, stream, on, frames, calls, state } = setup({ way });
	const a = stream("A"), b = stream("B");
	on(a);
	await c.advance(0);
	state.pane = "p-elsewhere"; // the registry now places s1 on another pane, before the reader's next look
	assert.equal(on(b).status, 200);
	assert.match(String(frames(a).at(-1)!.ended), /moved/, "the old mirror ends for its page");
	assert.equal(frames(b).length, 0, "no cached rows of the old pane");
	await c.advance(FAST_MS);
	assert.equal(frames(b)[0]!.whole, true);
	assert.deepEqual(calls.filter((x) => /^(pane\.read|observe)/.test(x)), way === "polled" ? ["pane.read p-s1", "pane.read p-elsewhere"] : ["observe p-s1", "observe p-elsewhere"]);
	assert.deepEqual(m.active(), ["s1"]);
});

both("a reader detached in the middle of its read makes no further Herdr call", async (way) => {
	for (const at of ["secret", "pane.get"] as const) {
		const { c, stream, on, off, calls, state } = setup({ way });
		let release!: () => void;
		state.hold[at] = new Promise<void>((resolve) => (release = resolve));
		const a = stream("A");
		on(a);
		await c.advance(0);
		const before = calls.length;
		off(a);
		release();
		await c.advance(5 * SLOW_MS);
		assert.deepEqual(calls.slice(before).filter((x) => x.startsWith("pane.read") || at === "secret"), [], `held at ${at}`);
	}
});

both("a read on its way when the mirror ends delivers nothing after the end", async (way) => {
	const { c, stream, on, frames, state } = setup({ way });
	const a = stream("A"), b = stream("B");
	on(a);
	await c.advance(0);
	let release!: () => void;
	state.hold["pane.read"] = new Promise<void>((resolve) => (release = resolve));
	state.screen = ["old", "pane"];
	await c.advance(FAST_MS);
	state.pane = "p-elsewhere";
	on(b);
	assert.ok("ended" in frames(a).at(-1)!);
	release();
	await c.advance(0);
	assert.ok("ended" in frames(a).at(-1)!, "the old pane's rows never follow the end");
});

both("a bare pane (a pane an answer opened): mirrored with no registry entry, no secret check, and no pi check, ending when the pane closes or its terminal is another", async (way) => {
	const t = setup({ way });
	t.state.agent = ""; // not pi (no agent reported): a session's reader would end here
	t.state.file = "/elsewhere";
	const a = t.stream("a");
	assert.equal(t.m.toggle("grant:g1", { stream: a, on: true }, { pane: "px", terminal: "t-1" }).status, 200);
	await t.c.advance(1);
	assert.equal(t.frames("a")[0]!.key, "grant:g1");
	assert.deepEqual(t.frames("a")[0]!.set, [[0, "one"], [1, "two"]]);
	assert.ok(t.calls.every((x) => !x.includes("undefined")), "reads the granted pane");
	assert.ok(t.calls.includes(way === "polled" ? "pane.read px" : "observe px"));
	assert.equal(t.m.fresh(a, "grant:g1", "px"), true, "the key pad's precondition holds for it");
	assert.equal(t.m.fresh(a, "grant:g1", "py"), false);
	t.state.screen = ["one", "changed"];
	await t.c.advance(FAST_MS + 5);
	assert.deepEqual(t.frames("a").at(-1)!.set, [[1, "changed"]]);
	// Its terminal is another one under the same pane id: the reader ends.
	t.state.terminal = "t-2";
	await t.c.advance(SIZE_MS + FAST_MS);
	assert.equal(t.frames("a").at(-1)!.ended, "The pane closed.");
	assert.deepEqual(t.m.active(), []);
	// A pane that is gone ends it too, without waiting for ten failed reads.
	const g = setup({ way });
	const b = g.stream("b");
	g.m.toggle("grant:g2", { stream: b, on: true }, { pane: "px" });
	await g.c.advance(1);
	g.state.gone = true;
	await g.c.advance(FAST_MS + 5);
	assert.equal(g.frames("b").at(-1)!.ended, "The pane closed.");
	assert.equal(g.calls.filter((x) => x.startsWith("pane.read")).length <= 2, true);
});

both("a bare pane ends the moment its pane runs an agent or carries an sb_role token (it became a pi session or a tower)", async (way) => {
	for (const [name, change, reason] of [["agent", (s: { agent: string }) => (s.agent = "pi"), "an agent appears"], ["token", (s: { tokens?: Record<string, string> }) => (s.tokens = { sb_role: "tower" }), "sb_role appears"]] as const) {
		const t = setup({ way });
		t.state.agent = "";
		const a = t.stream("a");
		assert.equal(t.m.toggle("grant:g1", { stream: a, on: true }, { pane: "px", terminal: "t-1" }).status, 200);
		await t.c.advance(1);
		assert.ok(!("ended" in t.frames("a").at(-1)!), name);
		change(t.state as never);
		await t.c.advance(SIZE_MS + FAST_MS);
		assert.equal(t.frames("a").at(-1)!.ended, "The pane closed.", reason);
	}
});

both("ATR2-F002: a bare pane sends no frame once its pane runs an agent or carries sb_role, however recently it was looked at, and ends its grant", async (way) => {
	for (const change of [(s: { agent: string }) => (s.agent = "pi"), (s: { tokens?: Record<string, string> }) => (s.tokens = { sb_role: "tower" })]) {
		const t = setup({ way });
		t.state.agent = "";
		const a = t.stream("a"), dropped: string[] = [];
		assert.equal(t.m.toggle("grant:g1", { stream: a, on: true }, { pane: "px", terminal: "t-1", drop: () => dropped.push("g1") }).status, 200);
		await t.c.advance(1);
		const frames = t.frames("a").length;
		assert.deepEqual(dropped, []);
		change(t.state as never);
		t.state.screen = ["pi's secret screen", "two"];
		await t.c.advance(FAST_MS + 5); // well inside SIZE_MS of the last size check
		assert.equal(t.frames("a").length, frames + 1);
		assert.equal(t.frames("a").at(-1)!.ended, "The pane closed.");
		assert.ok(t.frames("a").every((f) => !JSON.stringify(f).includes("secret screen")), "its screen was never delivered");
		assert.deepEqual(dropped, ["g1"], "the grant ends with the reader");
	}
	// A pane that closes drops its grant too.
	const g = setup({ way });
	g.state.agent = "";
	const dropped: string[] = [];
	g.m.toggle("grant:g2", { stream: g.stream("b"), on: true }, { pane: "px", drop: () => dropped.push("g2") });
	await g.c.advance(1);
	g.state.gone = true;
	await g.c.advance(FAST_MS + 5);
	assert.deepEqual(dropped, ["g2"]);
	// A reader the last viewer left is not an end: the grant stays.
	const h = setup({ way });
	h.state.agent = "";
	const kept: string[] = [];
	const s = h.stream("c");
	h.m.toggle("grant:g3", { stream: s, on: true }, { pane: "px", drop: () => kept.push("g3") });
	await h.c.advance(1);
	h.m.toggle("grant:g3", { stream: s, on: false });
	assert.deepEqual(kept, []);
});

both("a bare pane does not count toward a page's two terminals, and a stream that is not open is refused", async (way) => {
	const t = setup({ way });
	const a = t.stream("a");
	for (const key of ["s1", "s2"]) assert.equal(t.on(a, key).status, 200);
	assert.equal(t.on(a, "s3").status, 429, "a third session terminal is too many");
	assert.equal(t.m.toggle("grant:g1", { stream: a, on: true }, { pane: "px" }).status, 200, "the pane an answer opened still opens");
	assert.equal(t.m.toggle("grant:g1", { stream: "nobody", on: true }, { pane: "px" }).status, 400);
	assert.equal(t.m.toggle("grant:g1", { stream: a, on: false }, { pane: "px" }).status, 200);
});

// --- the live stream ------------------------------------------------------------------------------------------------------------------------------------

test("a secret that opens after the file was looked at and before the rows are sent sends none of them: the file is looked at again with the rows in hand", async () => {
	for (const way of ["live", "polled"] as const) {
		const { c, stream, on, frames, state, live } = setup({ way }), a = stream("A");
		on(a);
		await c.advance(0);
		// The first look of the next read says no secret is open; the prompt opens right behind it, and its frame is there when the rows are taken.
		state.looked = () => { state.looked = undefined; state.secret = true; state.screen = ["Paste the key", "SEKRET"]; };
		live.tell("changed");
		await c.advance(SLOW_MS);
		assert.deepEqual(frames(a).at(-1), { key: "s1", hidden: true }, way);
		assert.equal(live.open.size, 0, "no live stream while it is open");
		state.screen = ["Paste the key", "SEKRET typed"];
		await c.advance(3 * SLOW_MS);
		[state.secret, state.screen] = [false, ["after", "it"]];
		await c.advance(2 * SLOW_MS);
		assert.deepEqual(frames(a).findLast((f) => (f.set as unknown[])?.length)!.set, [[0, "after"], [1, "it"]]);
		assert.ok(!JSON.stringify(frames(a)).includes("SEKRET"), "nothing drawn meanwhile was ever sent");
	}
});

test("a secret opened and closed between two looks at the file is noticed by its name in the file: what the stream holds is dropped and it is opened anew", async () => {
	const { c, stream, on, frames, state, live } = setup({ way: "live" }), a = stream("A");
	state.drop = "e1"; // one of long ago
	on(a);
	await c.advance(0);
	assert.equal(live.sizes.length, 1);
	state.looked = () => { state.looked = undefined; state.drop = "e2"; state.screen = ["Paste the key", "SEKRET"]; };
	live.tell("changed");
	await c.advance(EVERY_MS);
	state.screen = ["after", "it"];
	await c.advance(SLOW_MS);
	assert.equal(live.sizes.length, 2);
	assert.deepEqual(frames(a).findLast((f) => (f.set as unknown[])?.length)!.set, [[0, "after"], [1, "it"]]);
	assert.ok(!JSON.stringify(frames(a)).includes("SEKRET"));
});

test("a page is sent at most as often as its stream may be, and one that is not drained nothing at all: then the newest rows once", async () => {
	const { c, stream, on, frames, state } = setup({ way: "live" });
	let drained = true;
	const [here, phone, stalled] = [stream("here"), stream("phone", { every: 100 }), stream("stalled", { drained: () => drained })];
	[here, phone, stalled].forEach((id) => on(id));
	await c.advance(FAST_MS);
	const before = [here, phone, stalled].map((id) => frames(id).length);
	drained = false;
	for (let i = 1; i <= 100; i++) { state.screen = ["one", `n${i}`]; await c.advance(10); }
	const sent = [here, phone, stalled].map((id, i) => frames(id).length - before[i]!);
	assert.ok(sent[0]! >= 25 && sent[0]! <= 31, `about 30 a second, not 100: ${sent[0]}`);
	assert.ok(sent[1]! >= 8 && sent[1]! <= 11, `about 10 a second for a paired device: ${sent[1]}`);
	assert.equal(sent[2], 0, "nothing while the connection is not drained");
	drained = true;
	await c.advance(FAST_MS);
	assert.deepEqual(frames(stalled).slice(before[2]).map((f) => f.set), [[[1, "n100"]]], "one frame, with the row that changed as it is now");
	for (const id of [here, phone]) assert.deepEqual((frames(id).findLast((f) => (f.set as unknown[]).length)!.set as unknown[]).at(-1), [1, "n100"]);
});

test("a live stream that breaks, or brings nothing for 3 s, gives way to polling within one update, and is tried again after a minute", async () => {
	for (const how of ["broken", "quiet"] as const) {
		const { c, stream, on, frames, state, live, reads } = setup({ way: "live" }), a = stream("A");
		live.quiet = how === "quiet";
		on(a);
		await c.advance(how === "quiet" ? FRESH_MS + 2 * FAST_MS : 0);
		if (how === "broken") {
			state.screen = ["one", "polled now"];
			live.tell("broken");
			await c.advance(EVERY_MS);
			assert.equal(reads(), 1);
		}
		assert.deepEqual([frames(a).at(-1)!.rows, live.open.size, reads() > 0], [2, 0, true], how);
		live.quiet = false;
		await c.advance(RETRY_MS + SLOW_MS);
		assert.deepEqual([live.open.size, live.sizes.length], [1, 2], "the live stream again");
	}
});

test("a pane that was resized is opened anew at its size, and what the old stream brings is not sent", async () => {
	const { c, stream, on, frames, state, live } = setup({ way: "live" }), a = stream("A");
	on(a);
	await c.advance(0);
	Object.assign(state, { width: 60, lines: 3 });
	state.screen = ["cut", "to the old size"];
	live.tell("resized");
	state.hold["pane.get"] = new Promise((resolve) => setImmediate(() => ((state.screen = ["one", "two", "three"]), resolve())));
	await c.advance(FAST_MS);
	assert.deepEqual(live.sizes, ["80x2", "60x3"]);
	assert.equal(live.open.size, 1);
	assert.deepEqual(frames(a).at(-1), { key: "s1", seq: 2, rows: 3, cols: 60, whole: true, set: [[0, "one"], [1, "two"], [2, "three"]] });
	assert.ok(!JSON.stringify(frames(a)).includes("cut"));
});
