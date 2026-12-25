import assert from "node:assert/strict";
import { test } from "node:test";
import { askedInstead, CLAIMS, type ClaimState, claimHistory, DAY, type History, HOUR, inLine, judge, keptOf, leadOf, type LinkFact, question, ranFor, readClaims, recordOf, sumClaims, ticketOf, type Track, type World } from "../src/claims.ts";
import { ledgerOfBranch } from "../src/todo/replay.ts";

// src/claims.ts (docs/specs/2026-12-24-claims.md): the table R1 to R4, R6, R8 and R9 over a session's own history, the clock that stands still, the causes the audit of 2026-12-24 found, and the one message of a day. No clock and no file: every history is made here.

const NOW = Date.parse("2026-12-24T00:00:00Z"), MINUTE = 60_000, uid = (n: number) => `t_${[...n.toString(25)].map((c) => String.fromCharCode(98 + parseInt(c, 25))).join("").padStart(10, "a")}`;
type Row = Record<string, unknown> & { id: number };
const row = (id: number, more: object = {}): Row => ({ id, uid: uid(id), subject: `MP-${id} work`, status: "in_progress", ...more });
/** A branch built entry by entry, each at its own time. */
class Branch {
	entries: Record<string, unknown>[] = [];
	private n = 0;
	private lastList = "";
	private nextId = 1;
	private expected = new Map<number, Row>();
	add(at: number, entry: Record<string, unknown>) { this.entries.push({ id: `e${++this.n}`, timestamp: new Date(at).toISOString(), ...entry }); return this; }
	list(at: number, tasks: Row[]) {
		this.expected = new Map(tasks.map((t) => [t.id, t]));
		this.nextId = Math.max(this.nextId, ...tasks.map((t) => t.id + 1));
		this.add(at, { type: "custom", customType: "todo/v1", data: { v: 1, sessionId: "s", tasks, nextId: this.nextId } });
		this.lastList = `e${this.n}`;
		return this;
	}
	delta(at: number, ...changes: Row[]) {
		for (const t of changes) this.expected.set(t.id, t);
		this.nextId = Math.max(this.nextId, ...changes.map((t) => t.id + 1));
		this.add(at, { type: "custom", customType: "todo/delta-v1", data: { v: 1, sessionId: "s", base: this.lastList, changes, nextId: this.nextId } });
		this.lastList = `e${this.n}`;
		return this;
	}
	loop(at: number, waits: string[] = []) { return this.add(at, { type: "custom_message", customType: "pi-loop-monitor", content: "Loop #1 fired", details: { loopId: "1", todoWaits: waits.map((u) => ({ uid: u })) } }); }
	say(at: number, text: string) { return this.add(at, { type: "message", message: { role: "assistant", content: [{ type: "text", text }] } }); }
	call(at: number, id: string, name: string, args: object = {}) { return this.add(at, { type: "message", message: { role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] } }); }
	result(at: number, id: string, isError = false) { return this.add(at, { type: "message", message: { role: "toolResult", toolCallId: id, isError, content: [] } }); }
	/** The ledger's own reader must take every list built here: a row its rules refuse would test nothing. */
	history(now = NOW): History {
		if (this.expected.size) assert.deepEqual(ledgerOfBranch(this.entries)?.tasks, [...this.expected.values()]);
		return claimHistory()(this.entries, now);
	}
}
const world = (more: Partial<World> = {}): World => ({ now: NOW, session: "aaaaaaaa-1", spans: [], kids: [], asks: [], cars: [], armed: new Set(), link: () => ({ state: "unknown" }), commit: () => null, claims: [], taken: [], ended: [], ...more });
const stateOf = (b: Branch, w: Partial<World> = {}, id = 1): ClaimState | undefined => judge(b.history(w.now ?? NOW), world(w)).rows.find((r) => r.id === id)?.state;
const asks = (b: Branch, w: Partial<World> = {}) => judge(b.history(w.now ?? NOW), world(w)).items;
const old = (md: object = {}, more: object = {}, age = 6 * DAY) => new Branch().list(NOW - age, [row(1, { metadata: md, ...more })]);
const kid = (name: string) => ({ name, since: NOW - 2 * DAY });
const links = (state: LinkFact["state"], at?: number) => ({ link: () => ({ state, ...(at !== undefined && { at }) }) });

test("claimed work is a todo in progress, or a pending one under a local claim, that names a ticket or came from the pool", () => {
	const b = new Branch().list(NOW - 3 * DAY, [row(1), row(2, { subject: "tidy up" }), row(3, { subject: "x", metadata: { ticket: "ABC-7" } }), row(4, { subject: "p", metadata: { pool: { key: "k", item: "p_aaaaaaaaaa", claim: 1 } } }), row(5, { status: "pending" }), row(6, { status: "pending" })]);
	const { rows, items } = judge(b.history(), world({ claims: [{ ticket: "mp-6", at: NOW - 3 * DAY }] }));
	assert.deepEqual(rows.map((r) => [r.id, r.state, r.claimed ?? false, r.name]), [[1, "unworked", true, "MP-1"], [2, "unworked", false, undefined], [3, "unworked", true, "ABC-7"], [4, "unworked", true, "p_aaaaaaaaaa"], [6, "unworked", true, "MP-6"]]);
	assert.deepEqual(judge(new Branch().list(NOW - 3 * DAY, [row(5, { status: "pending", metadata: { waitsOn: "x", until: "2026-12-25" } })]).history(), world()).rows.map((r) => [r.id, r.state, r.claimed]), [[5, "waiting", undefined]], "one not started has a row only where something stands behind it");
	assert.deepEqual(items.map((i) => [i.kind, i.key]), [["todo", uid(1)], ["todo", uid(3)], ["pool", uid(4)], ["todo", uid(6)]], "a todo that names nothing is shown and never asked about");
	assert.deepEqual([ticketOf({ subject: "UTF-8 for SHA-256 in MP-12" }), ticketOf({ subject: "UTF-8 only" })], ["MP-12", undefined]);
});

test("a change is status, owner, evidence, a verdict, a child, a check or a sent car; a turn, a loop, a message, a subject, a note and a wait are none", () => {
	const at = NOW - 2 * HOUR, since = (more: object) => old().delta(at, row(1, { metadata: {}, ...more })).history().tracks.get(uid(1))!.since;
	const changed = { status: { status: "pending" }, owner: { owner: "w" }, evidence: { evidence: [{ command: "t", result: "pass", at: "x" }] }, verdict: { check: { recorded: [{ kind: "review", text: "r", who: "x", result: "pass", at: "x" }] } }, child: { metadata: { herdr: { id: "r1", name: "w", runs: [] } } } };
	for (const [what, more] of Object.entries(changed)) assert.equal(since(more), at, what);
	for (const [what, more] of Object.entries({ subject: { subject: "MP-1 other words" }, note: { description: "still on it" }, wait: { metadata: { waitsOn: "boss" } }, until: { metadata: { until: "2026-12-25" } } })) assert.equal(since(more), NOW - 6 * DAY, what);
	const run = { herdr: { id: "r1", name: "w", runs: [{ id: "r0", name: "w" }, { id: "r1", name: "w" }] } }, ended = (details: object) => old(run).add(at, { type: "custom_message", customType: "subagent_result", details }).history().tracks.get(uid(1))!.since;
	assert.deepEqual([ended({ id: "r0" }), ended({ id: "zz", item: uid(1) }), ended({ id: "zz" })], [at, at, NOW - 6 * DAY], "a child of it that ended, by its run or its item");
	assert.equal(old().add(at, { type: "custom", customType: "todo/launch", data: { v: 1, item: uid(1), run: "r9" } }).history().tracks.get(uid(1))!.since, at, "a launch or a resume for it");
	const bound = { boundBranch: { repo: "/r", ref: "feat/x" } }, slip = `car: web | tickets: MP-1 | branch: feat/x | head: ${"a".repeat(40)}`;
	const from = (b: Branch) => b.history().tracks.get(uid(1))!.since;
	assert.equal(from(old(bound).add(at, { type: "custom", customType: "todo/witness-fail", data: { command: "npm test", heads: [{ repo: "/r", ref: "feat/x" }] } })), at, "a check on its branch");
	assert.equal(from(old(bound).add(at, { type: "custom", customType: "todo/witness", data: { command: "npm test", heads: [{ repo: "/r", ref: "feat/y" }] } })), NOW - 6 * DAY, "a check on another branch");
	assert.equal(from(old().loop(at).say(at, "Nothing changed.").say(at, "Still on it.")), NOW - 6 * DAY, "a loop and turns");
	assert.equal(from(old().call(at - 1, "c1", "call_tower", { why: "shared", message: slip }).result(at, "c1")), at, "a car sent");
	assert.equal(from(old().call(at - 1, "c1", "call_tower", { why: "shared", message: slip.replace("MP-1", "MP-2") }).result(at, "c1")), NOW - 6 * DAY, "a car with another ticket");
	assert.equal(from(old().call(at - 1, "c1", "call_tower", { why: "shared", message: slip }).result(at, "c1", true)), NOW - 6 * DAY, "a slip that was refused");
});

test("R1: a running child, a heavy command, a commit or a change in the last day is work; nobody is asked", () => {
	assert.equal(stateOf(old()), "unworked");
	assert.equal(stateOf(old({}, {}, 23 * HOUR)), "worked");
	assert.equal(stateOf(old({}, { owner: "w-api" }), { kids: [kid("w-api")] }), "worked", "by its owner's name");
	assert.equal(stateOf(old({ herdr: { id: "r1", name: "a", runs: [{ id: "r0", name: "b" }] } }), { kids: [{ ...kid("zz"), id: "r0" }] }), "worked", "by an earlier run of it");
	assert.equal(stateOf(old(), { kids: [kid("mp1-api")] }), "worked", "by the ticket in the child's name");
	assert.equal(stateOf(old(), { kids: [{ ...kid("queued"), todo: 1 }] }), "worked", "by the todo its launch names");
	assert.equal(stateOf(old(), { work: [{ since: NOW - HOUR }] }), "worked");
	assert.equal(stateOf(old(), { commit: () => NOW - HOUR }), "worked");
	assert.equal(stateOf(old(), { commit: () => NOW - 2 * DAY }), "unworked");
	assert.equal(Math.round((NOW - judge(old().history(), world({ commit: () => NOW - 2 * DAY })).rows[0]!.since) / DAY), 2, "its age runs from the commit");
	assert.equal(stateOf(old(), { work: [{ todo: uid(1), since: NOW - HOUR }] }), "worked", "a place in a line taken for it");
	assert.equal(stateOf(old(), { work: [{ todo: uid(2), since: NOW - HOUR }] }), "unworked");
	const place = (session: string, todo?: string) => ({ session, since: 1, ...(todo && { todo }) }), line = (...places: ReturnType<typeof place>[]) => inLine(places, (s) => s === "me" || s === "me-before", (s) => s.startsWith("main")).map((x) => x.todo ?? "all");
	assert.deepEqual([line(), line(place("me")), line(place("me-before", "t")), line(place("child", "t"), place("child")), line(place("main-2", "t"))], [[], ["all"], ["t"], ["t"], []]);
	assert.deepEqual(asks(old(), { work: [{ since: NOW - HOUR }] }), []);
});

test("R2: an open link waits, and for over a week it is asked about once and stays; an ended one gives a day; a todo link counts as what stands at its end", () => {
	const car = { waitsOn: `car:${"a".repeat(40)}` };
	assert.equal(stateOf(old(car), links("open")), "waiting");
	assert.deepEqual(asks(old(car), links("open")), []);
	assert.deepEqual(asks(old(car, {}, 8 * DAY), links("open")).map((i) => [i.kind, i.key]), [["link", `wait:${uid(1)}`]]);
	assert.equal(stateOf(old(car, {}, 8 * DAY), links("open")), "waiting", "asked, still a wait");
	assert.equal(stateOf(old(car), links("ended", NOW - HOUR)), "worked", "it ended an hour ago");
	assert.equal(stateOf(old(car), links("ended", NOW - 2 * DAY)), "unworked");
	assert.equal(stateOf(old(car), links("idle")), "unworked");
	const chain = (more: object) => new Branch().list(NOW - 6 * DAY, [row(1, { metadata: { waitsOn: `todo:${uid(2)}` } }), row(2, { metadata: { waitsOn: "todo:aaaaaaaa#3" } }), row(3, more)]);
	assert.equal(stateOf(chain({ owner: "w" }), { kids: [kid("w")] }), "waiting", "its end is worked on");
	assert.equal(stateOf(chain({})), "unworked", "nobody works at its end");
	assert.equal(stateOf(chain({ metadata: { waitsOn: `todo:${uid(1)}` } })), "unworked", "a circle waits on nothing");
	assert.equal(stateOf(new Branch().list(NOW - 6 * DAY, [row(1, { metadata: {}, blockedBy: [2] }), row(2, { owner: "w" })]), { kids: [kid("w")] }), "waiting", "a blocker that is worked on");
});

test("R3: a time at most a week ahead is a wait; words without one run out after a day; an open question, a running monitor and a loop's first firing count", () => {
	const until = (d: number) => new Date(NOW + d * DAY).toISOString(), loop = "loop:0f8fad5b-d9cb-469f-a165-70867728950e", monitor = "monitor:0f8fad5b-d9cb-469f-a165-70867728950f";
	assert.equal(stateOf(old({ waitsOn: "Molly", until: until(1) })), "waiting");
	assert.equal(stateOf(old({ waitsOn: "Molly", until: until(-0.1) })), "unworked");
	assert.equal(stateOf(old({ waitsOn: "Molly", until: until(20) }, {}, 8 * DAY)), "unworked", "a week is the most");
	assert.equal(stateOf(old({ waitsOn: "Molly" })), "unworked");
	assert.equal(stateOf(old({ waitsOn: "the boss" }), { asks: [{ id: 1 }] }), "waiting", "his question is open");
	assert.equal(stateOf(old({ waitsOn: "the boss" }), { asks: [{ id: 9 }] }), "unworked", "a question on another todo");
	assert.equal(stateOf(old({ waitsOn: monitor }), { armed: new Set([monitor]) }), "waiting");
	assert.equal(stateOf(old({ waitsOn: monitor })), "unworked", "it ended");
	assert.equal(stateOf(old({ waitsOn: `the look by ${loop}` }), { armed: new Set([loop]) }), "waiting");
	assert.equal(stateOf(old({ waitsOn: loop }).loop(NOW - 5 * DAY, [uid(1)]), { armed: new Set([loop]) }), "unworked", "after its first firing it hides nothing");
	assert.equal(stateOf(old({ waitsOn: loop }).loop(NOW - 5 * DAY, [uid(1)]).delta(NOW - 4 * DAY, row(1, { metadata: { waitsOn: `${loop} next` } })), { armed: new Set([loop]) }), "waiting", "a wait set after the firing");
});

test("R4: a day without a change or a wait, whatever the kind of main; the list is one", () => {
	const b = new Branch().list(NOW - 3 * DAY, [row(1), row(2, { metadata: { waitsOn: "approval" } }), row(3, { owner: "w" })]);
	assert.deepEqual(asks(b, { kids: [kid("w")] }).map((i) => i.text), ["#1 MP-1 (3 d)", "#2 MP-2 (3 d)"]);
	assert.deepEqual(asks(b, { now: NOW - 3 * DAY + 23 * HOUR }), []);
});

test("R6: the second new time without a change between goes before the lead; a time put right within the hour is the same wait; a change starts afresh", () => {
	const md = (h: number) => ({ metadata: { waitsOn: "Molly", until: new Date(NOW - h * HOUR).toISOString() } }), b = () => new Branch().list(NOW - 9 * DAY, [row(1)]).delta(NOW - 8 * DAY, row(1, md(100)));
	assert.equal(stateOf(b()), "unworked");
	assert.equal(stateOf(b().delta(NOW - 4 * DAY, row(1, md(2)))), "lead");
	assert.deepEqual(asks(b().delta(NOW - 4 * DAY, row(1, md(2)))), [], "its main is not asked: the lead decides");
	assert.equal(stateOf(b().delta(NOW - 4 * DAY, row(1, md(-2)))), "waiting", "until that time it waits");
	assert.equal(stateOf(b().delta(NOW - 4 * DAY, row(1, md(-2))).delta(NOW - 3 * DAY, row(1, md(-20)))), "lead", "a third counts for nothing");
	assert.equal(stateOf(b().delta(NOW - 8 * DAY + 10 * 60_000, row(1, md(2)))), "unworked", "corrected at once");
	assert.equal(stateOf(b().delta(NOW - 5 * DAY, row(1, { ...md(100), owner: "w" })).delta(NOW - 4 * DAY, row(1, { ...md(2), owner: "w" }))), "lead", "the change keeps the time it stands with as the first");
	assert.equal(stateOf(b().delta(NOW - 4 * DAY, row(1, { ...md(2), owner: "w" }))), "unworked", "set with a change");
});

test("R8: a claim whose todos are all closed is asked about after a day; one with a car on its way is not", () => {
	const b = new Branch().list(NOW - 5 * DAY, [row(1)]).delta(NOW - 2 * DAY, row(1, { status: "completed" })), claims = [{ ticket: "MP-1", at: NOW - 5 * DAY }];
	assert.deepEqual(asks(b, { claims }).map((i) => [i.kind, i.text]), [["ticket", "MP-1 (2 d)"]]);
	assert.deepEqual(asks(b, { claims, cars: [{ tickets: ["MP-1"] }] }), []);
	assert.deepEqual(asks(b, { claims, cars: undefined }), [], "the cars did not answer");
	assert.deepEqual(asks(b, { claims, now: NOW - 1.5 * DAY }), []);
	assert.deepEqual(asks(new Branch().list(NOW - 5 * DAY, [row(1, { status: "pending" })]), { claims }).map((i) => i.kind), ["todo"], "an open todo is asked about itself");
});

test("R9: a link wait taken over a day ago is in its holder's list and in its raiser's", () => {
	const taken = [{ id: "L3", key: "w3", side: "holder" as const, label: "box", at: NOW - 2 * DAY }, { id: "L4", key: "w4", side: "raiser" as const, label: "box", at: NOW - 3 * DAY }, { id: "L5", key: "w5", side: "raiser" as const, label: "box", at: NOW - HOUR }];
	assert.deepEqual(asks(new Branch(), { taken }).map((i) => [i.kind, i.key, i.text]), [["holder", "link:w3", "L3 (box, 2 d)"], ["raiser", "link:w4", "L4 (box, 3 d)"]]);
});

test("sb cannot tell: a list that did not answer, a child that names no todo, git without an answer, or an unknown link is not known, and nobody is asked", () => {
	const cases: [string, Branch, Partial<World>][] = [
		["the children did not answer", old(), { kids: undefined }],
		["the cars did not answer", old(), { cars: undefined }], ["nor which cars ended", old(), { ended: undefined }],
		["the questions did not answer", old({ waitsOn: "the boss" }), { asks: undefined }],
		["a new child that names no todo", old(), { kids: [{ ...kid("helper"), since: NOW - HOUR }] }],
		["the loops and monitors did not answer", old({ waitsOn: "loop:0f8fad5b-d9cb-469f-a165-70867728950e" }), { armed: undefined }],
		["git did not answer", old(), { commit: () => undefined }],
		["a link it cannot read", old({ waitsOn: "train:2026-12-24-gb" }), links("unknown")],
	];
	for (const [what, b, w] of cases) assert.deepEqual([stateOf(b, w), asks(b, w)], ["unknown", []], what);
	assert.equal(stateOf(old(), { kids: [kid("helper")] }), "unworked", "a helper that runs for days hides nothing");
	assert.equal(stateOf(old(), { cars: [{ item: "aaaaaaaa#1", tickets: [] }] }), "waiting", "a car that carries it");
	assert.equal(stateOf(old(), { cars: [{ tickets: ["MP-1"] }] }), "waiting", "a car that names its ticket");
	let looked = 0;
	stateOf(old({}, { owner: "w" }), { kids: [kid("w")], commit: () => (looked++, null) });
	assert.equal(looked, 0, "git is asked only about a todo about to be shown");
});

test("a row names the todos it still stands on, by a link or a blocker, while it waits on nothing else; a second reason not to know hides them", () => {
	const two = (a: object, more: object = {}) => new Branch().list(NOW - 6 * DAY, [row(1, { metadata: a, ...more }), row(2, { metadata: { waitsOn: "todo:bbbbbbbb#7" } })]), of = (b: Branch, w: Partial<World> = {}) => ((r) => [r?.state, r?.on])(judge(b.history(NOW), world(w)).rows.find((r) => r.id === 1)), link = (f: Record<string, LinkFact["state"]>) => ({ link: (_t: unknown, l: string): LinkFact => ({ state: f[l] ?? "unknown" }) }), far = "todo:bbbbbbbb#7";
	for (const [state, fact] of [["waiting", "open"], ["unknown", "unknown"]] as const) {
		assert.deepEqual(of(two({ waitsOn: far }), link({ [far]: fact })), [state, [far]]);
		assert.deepEqual(of(two({ waitsOn: `${far} train:2026-12-24-gb` }), link({ [far]: fact, "train:2026-12-24-gb": "ended" })), [state, [far]], "a train that has gone is waited for no more");
		assert.deepEqual(of(two({ waitsOn: `${far} train:2026-12-24-gb` }), link({ [far]: fact, "train:2026-12-24-gb": "open" })), ["waiting", undefined]);
		assert.deepEqual(of(two({}, { blockedBy: [2] }), link({ [far]: fact })), [state, [`todo:${uid(2)}`]], "a blocker");
	}
	assert.deepEqual(of(two({ waitsOn: far }), { ...link({}), kids: [{ ...kid("helper"), since: NOW - HOUR }] }), ["unknown", undefined], "a new child may work on it");
	assert.deepEqual(of(two({ waitsOn: far }), { ...link({}), commit: () => NOW - HOUR }), ["worked", undefined], "a commit is work, whatever it waits on");
});

test("the clock stands still while the computer sleeps, in a pause, a hold, a wait for a heavy slot, and an open dialog; each moment once", () => {
	assert.equal(ranFor([[10, 20], [15, 30], [90, 200]], 0, 100), 70);
	const b = () => old({}, {}, 30 * HOUR);
	assert.equal(stateOf(b()), "unworked");
	assert.equal(stateOf(b(), { spans: [[NOW - 20 * HOUR, NOW - 10 * HOUR]] }), "worked", "asleep, paused or held");
	const asked = b().call(NOW - 20 * HOUR, "q", "ask_user_question");
	assert.equal(asked.history().dialog, NOW - 20 * HOUR, "still open");
	assert.equal(stateOf(asked.result(NOW - 10 * HOUR, "q")), "worked", "it was open ten hours");
	assert.equal(stateOf(b().add(NOW - 9 * HOUR, { type: "custom", customType: CLAIMS, data: { still: [NOW - 20 * HOUR, NOW - 9 * HOUR] } })), "worked", "a span the session wrote down");
});

test("cause 1a: free text 23 days old is shown and asked about", () => {
	const b = old({ waitsOn: "confirm the split first" }, {}, 23 * DAY);
	assert.deepEqual([stateOf(b), asks(b)[0]?.text], ["unworked", "#1 MP-1 (23 d)"]);
});

test("causes 2 and 3: a main with 60 ticket todos, an hourly loop and \"Nothing changed.\" turns is asked once after a day, with all 60, and not again", () => {
	const began = NOW - 3 * DAY, loop = "loop:0f8fad5b-d9cb-469f-a165-70867728950e", tasks = Array.from({ length: 60 }, (_, i) => row(i + 1, { metadata: { waitsOn: loop } })), b = new Branch().list(began, tasks);
	const sent: { at: number; keys: string[] }[] = [];
	for (let at = began + HOUR; at <= NOW; at += HOUR) {
		b.loop(at, tasks.map((t) => t.uid as string)).say(at + 1, "Nothing changed.");
		const h = b.history(at + 2), q = question(judge(h, world({ now: at + 2, armed: new Set([loop]) })).items, h, at + 2);
		if (q) { sent.push({ at, keys: Object.keys(q.details.asked) }); b.add(at + 3, { type: "custom_message", customType: CLAIMS, content: q.text, details: q.details }); }
	}
	assert.deepEqual(sent.map((s) => [Math.round((s.at - began) / HOUR), s.keys.length]), [[25, 60]], "a day after the loop first fired");
});

test("the question: one a day with the whole list, only when something on it is new; its words ask for an answer by one call, and announce a return only where sb can make it", () => {
	const b = new Branch().list(NOW - 6 * DAY, [row(12), row(15, { metadata: { pool: { key: "k", item: "p_aaaaaaaaaa", claim: 1 } } })]), h = b.history(), items = judge(h, world({ claims: [{ ticket: "MP-3", at: NOW - 2 * DAY }], taken: [{ id: "L3", key: "w3", side: "holder", label: "box", at: NOW - 2 * DAY }, { id: "L4", key: "w4", side: "raiser", label: "box", device: "d1", at: NOW - 3 * DAY }] })).items, q = question(items, h, NOW)!;
	assert.equal(q.text, [
		"sb: Claimed, and no sign of work for a day: #12 MP-12 (6 d), #15 MP-15 (6 d). Which of them will you do, and which not? Answer with one call:",
		"pool {action: \"answer\", keep: [{id: 12, after: \"…\"}, {id: 15, after: \"…\"}], back: []}",
		"after: what it is queued behind, in a few words. until: \"2d\" or a date, if you know it, 3 days at most; else sb asks again after one. An id you will not do goes into back instead: sb puts it into the pool at once, for another main (why: the reason). You can answer for some of them.",
		"Starting one is an answer too, and so is a waitsOn that is a link, or a name with an `until` at most 7 days ahead. Words in the chat are none.",
		"Tickets you hold with no open todo here: MP-3 (2 d). Acceptance met: close it, team_work {action: \"close\", ticket: \"MP-3\", message: \"…\"}, with mergedSha when a work order holds it. Not met: add a todo for the rest, todo {action: \"create\", subject: \"…\", metadata: {ticket: \"MP-3\"}}.",
		"Link waits you took, with no answer or note for a day: L3 (box, 2 d). Say how it stands, or answer it with state done or declined: call_tower {why: \"milestone\", message: \"…\", linkWait: {id: \"L3\", state: \"note\"}}.",
		"Your link waits, taken there with no answer for a day: L4 (box, 3 d). Ask there, or withdraw it: call_tower {why: \"milestone\", message: \"…\", waitsOn: {device: \"d1\", cancel: true, wait: \"L4\"}}.",
		"For these last ones a change is the answer; sb asks again only after one.",
	].join("\n"));
	const able = question(items, h, NOW, { back: true })!;
	assert.match(able.text, /Words in the chat are none\. What has no answer and no change a day after this turn, sb gives back to the pool\.\n/);
	assert.deepEqual(able.details.back, [uid(12), uid(15)]);
	const some = question(items.map((i) => (i.id === 15 ? { ...i, stays: "it waits on nothing known" } : i)), h, NOW, { back: true })!;
	assert.match(some.text, /gives back to the pool: #12\.\nNot given back as it stands: #15 \(it waits on nothing known\)\.\n/); assert.deepEqual(some.details.back, [uid(12)]);
	assert.match(question(items, h, NOW, { pool: false, back: true })!.text, /^sb: Claimed, and nothing changed for a day: #12 MP-12 \(6 d\)\. Start it, or set its waitsOn to a link or to a name with an `until` \(at most 7 days ahead\)\. If you can do neither, say so once: call_tower/, "without the pool nothing is asked of it");
	const was = (hours: number, of: typeof items) => new Branch().list(NOW - 6 * DAY, [row(12), row(15)]).add(NOW - hours * HOUR, { type: "custom_message", customType: CLAIMS, details: { asked: Object.fromEntries(of.map((i) => [i.key, i.since])) } }).history();
	assert.equal(question(items, was(3, []), NOW), undefined, "one a day");
	assert.equal(question(items, was(30, items), NOW), undefined, "all of it was asked and nothing changed since");
	assert.equal(question(items, was(30, items.slice(0, 1)), NOW)?.text.includes("#12"), false, "one asked before: the others alone");
	assert.equal(question([], h, NOW), undefined);
});

test("asked again after a change; a restart and a fork keep what was asked, for they keep the branch", () => {
	const ask = (b: Branch, at: number) => b.add(at, { type: "custom_message", customType: CLAIMS, details: { asked: { [uid(1)]: NOW - 9 * DAY } } }), b = ask(old({}, {}, 9 * DAY), NOW - 6 * DAY);
	const again = (x: Branch) => ((h) => question(judge(h, world()).items, h, NOW))(x.history());
	assert.equal(again(b), undefined);
	assert.equal(judge(b.history(), world()).rows[0]!.asked, NOW - 6 * DAY, "what R5 needs: asked about, and when");
	assert.ok(again(b.delta(NOW - 3 * DAY, row(1, { owner: "w" }))), "it moved, and stopped again");
	assert.equal(judge(b.history(), world()).rows[0]!.asked, undefined);
});

test("a rotation: the successor's imported list keeps its ages, its waits, and what was asked", () => {
	const before = new Branch().list(NOW - 9 * DAY, [row(1), row(2)]).delta(NOW - 8 * DAY, row(1, { metadata: { waitsOn: "Molly", until: new Date(NOW - 6 * DAY).toISOString() } })).add(NOW - 5 * DAY, { type: "custom_message", customType: CLAIMS, details: { asked: { [uid(1)]: NOW - 8 * DAY, [uid(2)]: NOW - 9 * DAY } } }).history(NOW - 2 * DAY);
	const mark = { type: "custom", customType: CLAIMS, data: { carried: { from: "old", last: before.last, rows: keptOf(before) } } }, list = [row(1, { metadata: { waitsOn: "Molly", until: new Date(NOW - 6 * DAY).toISOString() } }), row(2)];
	for (const b of [new Branch().add(NOW - HOUR, mark).list(NOW - HOUR + 1, list), new Branch().list(NOW - HOUR, list).add(NOW - HOUR + 1, mark)]) {
		const h = b.history(), { rows, items } = judge(h, world());
		assert.deepEqual(rows.map((r) => [r.state, Math.round((NOW - r.since) / DAY), r.asked]), [["unworked", 9, NOW - 5 * DAY], ["unworked", 9, NOW - 5 * DAY]]);
		assert.equal(question(items, h, NOW), undefined);
		assert.equal(h.tracks.get(uid(1))!.waitAt, NOW - 8 * DAY);
		assert.deepEqual([...h.from], ["old"]);
	}
	const fresh = new Branch().add(NOW - 3, mark).list(NOW - 2, [row(1, { metadata: { pool: { key: "k", item: "p_aaaaaaaaaa", claim: 1 } } })]).history();
	assert.equal(fresh.tracks.get(uid(1))!.since, NOW - 2, "a claim from the pool is a new owner's: its clock is its own");
});

test("a todo that moves to another main starts there with its own clock and is not asked about here again", () => {
	const gone = { ...row(1), status: "deleted", moved: { moveId: "0f8fad5b-d9cb-469f-a165-70867728950e", from: "s", to: "x", at: new Date(NOW - DAY).toISOString(), status: "in_progress" } };
	const b = new Branch().list(NOW - 9 * DAY, [row(1), row(2)]).delta(NOW - DAY, gone);
	assert.deepEqual(judge(b.history(), world()).items.map((i) => i.key), [uid(2)]);
	assert.deepEqual(keptOf(b.history())[`moved:${uid(1)}#1`], { closed: NOW - DAY });
	assert.deepEqual(judge(new Branch().list(NOW - HOUR, [row(7, { uid: uid(1), origin: { session: "s", id: 1 } })]).history(), world()).items, []);
});

test("a question to the boss that ended with its process stands open no longer", () => {
	const b = old().call(NOW - 5 * DAY, "c1", "ask_user_question");
	assert.equal(b.history().dialog, NOW - 5 * DAY);
	b.add(NOW - 4 * DAY, { type: "message", message: { role: "user", content: "go on" } });
	const h = b.history();
	assert.deepEqual([h.dialog, h.still], [undefined, [[NOW - 5 * DAY, NOW - 4 * DAY]]]);
});

test("a long chain of blockers is judged once per todo", () => {
	const n = 26, tasks = Array.from({ length: n }, (_, i) => row(i + 1, { blockedBy: [i + 2, i + 3].filter((x) => x <= n) }));
	let looked = 0;
	assert.equal(judge(new Branch().list(NOW - 6 * DAY, tasks).history(), world({ commit: () => (looked++, null) })).items.length, n);
	assert.equal(looked, n);
});

test("the history reads only what was appended, and another branch anew; it takes the list the ledger's own reader gives", () => {
	const b = old(), read = claimHistory(), entries = b.entries;
	read(entries, NOW);
	b.delta(NOW - HOUR, row(1, { owner: "w" }));
	const grown = read(entries, NOW).tracks.get(uid(1))!;
	assert.deepEqual([grown.since, grown.names], [NOW - HOUR, ["w"]]);
	assert.equal(read(entries.slice(0, 1), NOW).tracks.get(uid(1))!.since, NOW - 6 * DAY, "the user went back in the tree");
	assert.deepEqual(ledgerOfBranch(entries)!.tasks.map((t) => t.owner), ["w"]);
	const cleared = new Branch().list(NOW - 6 * DAY, [row(1), row(2)]).list(NOW - DAY, [row(3)]).history();
	assert.deepEqual([...cleared.tracks.keys()], [uid(3)], "a clear leaves none behind");
});

test("the capacity field: read back as written, absent from an older session, junk left out; the board's sum and the stale reminder's share", () => {
	const rows = judge(old().history(), world()).rows;
	assert.deepEqual(readClaims(JSON.parse(JSON.stringify(rows))), rows);
	assert.equal(readClaims(undefined), undefined, "not known, never \"worked\"");
	assert.deepEqual(readClaims([{ id: 0 }, 5, { id: 1, since: "x", state: "worked" }, { id: 2, since: 1, state: "other" }, { id: 3, since: 1, state: "worked", name: "a\u0007b", claimed: "yes", asked: -1, on: ["todo:x"] }]), [{ id: 3, since: 1, state: "worked", name: "ab" }]);
	const on = { id: 1, since: 1, state: "waiting" as const, on: [`todo:${uid(2)}`, "todo:bbbbbbbb#7"] };
	assert.deepEqual(readClaims([on, { ...on, on: ["train:x"] }, { ...on, on: "todo:bbbbbbbb#7" }]), [on, { id: 1, since: 1, state: "waiting" }, { id: 1, since: 1, state: "waiting" }]);
	assert.deepEqual(sumClaims([{ id: 1, since: 5, state: "unworked", claimed: true }, { id: 2, since: 3, state: "lead", claimed: true }, { id: 3, since: 1, state: "unworked" }, { id: 4, since: 1, state: "unknown", claimed: true }, { id: 5, since: 1, state: "waiting", claimed: true, after: "car" }, { id: 6, since: 2, state: "queued" }]), { queued: 1, queuedSince: 1, after: "car", todos: 2, since: 3, unknown: 1 });
	const kept = { id: 4, since: 1, state: "queued" as const, claimed: true as const, after: "the release", twice: true as const };
	assert.deepEqual(readClaims([kept, { ...kept, after: 5, twice: 1 }]), [kept, { id: 4, since: 1, state: "queued", claimed: true }]);
	assert.equal(sumClaims([{ id: 5, since: 1, state: "worked", claimed: true }]), undefined);
	assert.deepEqual([...askedInstead([{ id: 1, since: 1, state: "unworked", claimed: true }, { id: 2, since: 1, state: "unworked", claimed: true, asked: NOW - 2 * DAY }, { id: 3, since: 1, state: "waiting", claimed: true, asked: NOW - HOUR }, { id: 4, since: 1, state: "unworked" }], NOW)], [3]);
});

test("a child, a car and a claim are matched by every ticket a todo names, and by whole ticket numbers", () => {
	for (const [name, state] of [["mp12-api", "unworked"], ["w-mp-1-api", "worked"], ["MP1", "worked"], ["wmp1", "unworked"]] as const) assert.equal(stateOf(old(), { kids: [kid(name)] }), state, name);
	const both = (more: object = {}) => new Branch().list(NOW - 5 * DAY, [row(1, { subject: "MP-1 and MP-2 rollout", ...more })]), claims = [{ ticket: "MP-2", at: NOW - 5 * DAY }];
	assert.deepEqual(asks(both(), { claims, kids: [kid("w-mp1")] }), [], "MP-2 has an open todo: the one that names both");
	assert.equal(stateOf(both(), { cars: [{ tickets: ["MP-2"] }] }), "waiting", "a car of the second");
	assert.deepEqual(asks(both({ status: "pending" }), { claims }).map((i) => i.kind), ["todo"], "a pending one whose second ticket is held is claimed work");
});

/** A look each hour for `days` days, each question put into the branch as pi does; `then` changes the branch or the facts at an hour. It answers the hours of the questions. */
function hourly(b: Branch, days: number, facts: (at: number) => Partial<World>, then: Record<number, (at: number) => void> = {}): number[] {
	const began = NOW - 60 * DAY, out: number[] = [];
	for (let h = 1; h <= days * 24; h++) {
		const at = began + h * HOUR;
		then[h]?.(at);
		const known = b.history(at), q = question(judge(known, world({ now: at, ...facts(at) })).items, known, at);
		if (q) { out.push(h); b.add(at, { type: "custom_message", customType: CLAIMS, content: q.text, details: q.details }); }
	}
	return out;
}
const long = (md: object = {}) => new Branch().list(NOW - 60 * DAY, [row(1, { metadata: md })]), T0 = NOW - 60 * DAY;

test("one question per stretch: a commit, a word in a link wait, another todo of the ticket or another link gives one more, not one a day", () => {
	assert.deepEqual(hourly(long(), 14, () => ({})), [24], "nothing changes");
	assert.deepEqual(hourly(long(), 14, (at) => ({ commit: () => (at > T0 + 3 * DAY ? T0 + 3 * DAY : null) })), [24, 96], "one commit on day 3");
	assert.deepEqual(hourly(long(), 14, (at) => ({ commit: () => (at > T0 + 5 * DAY ? T0 + 20 * HOUR : null) })), [24], "a commit from before the question, seen on day 5");
	const taken = (at: number) => ({ taken: [{ id: "L3", key: "w3", side: "holder" as const, label: "box", at: at >= T0 + 3 * DAY ? T0 + 3 * DAY : T0 }] });
	assert.deepEqual(hourly(new Branch(), 14, taken), [24, 96], "a link wait noted on day 3");
	const b = new Branch().list(T0, [row(1, { status: "completed" })]), claims = [{ ticket: "MP-1", at: T0 }];
	assert.deepEqual(hourly(b, 14, () => ({ claims }), { 72: (at) => b.delta(at, row(2, { subject: "MP-1 again" })), 80: (at) => b.delta(at, row(2, { subject: "MP-1 again", status: "completed" })) }), [24, 104], "a second todo opened and closed");
	const c = long({ waitsOn: `car:${"a".repeat(40)}` });
	assert.deepEqual(hourly(c, 30, () => links("open"), { [9 * 24]: (at) => c.delta(at, row(1, { metadata: { waitsOn: `car:${"b".repeat(40)}` } })) }), [7 * 24, 16 * 24], "an open link for another on day 9");
});

test("a wait answers the question, so its end is a new stretch: the same todo is asked about once more", () => {
	const car = { metadata: { waitsOn: `car:${"a".repeat(40)}` } }, b = long();
	assert.deepEqual(hourly(b, 14, (at) => (at < T0 + 4 * DAY ? links("open") : links("ended", T0 + 4 * DAY)), { 48: (at) => b.delta(at, row(1, car)) }), [24, 120], "the link ended on day 4, with a day to take it up");
	const c = long(); // its wait is taken off on day 3
	assert.deepEqual(hourly(c, 14, () => links("open"), { 48: (at) => c.delta(at, row(1, car)), 72: (at) => c.delta(at, row(1, { metadata: {} })) }), [24, 96], "a day after it was taken off");
	const d = long();
	assert.deepEqual(hourly(d, 14, () => ({}), { 48: (at) => d.delta(at, row(1, { metadata: { waitsOn: "Molly" } })), 96: (at) => d.delta(at, row(1, { metadata: { waitsOn: "Molly again" } })) }), [24], "words alone are no answer");
	const e = long(), until = (h: number) => ({ metadata: { waitsOn: "Molly", until: new Date(T0 + h * HOUR).toISOString() } });
	assert.deepEqual(hourly(e, 14, () => ({}), { 48: (at) => e.delta(at, row(1, until(80))), 110: (at) => e.delta(at, row(1, until(130))) }), [24, 80], "a first time that ran out; after the second the lead decides");
});

test("a time beside a link holds while the link does not, and ends the wait at that time", () => {
	const md = (h: number, more: object = {}) => ({ waitsOn: `todo:bbbbbbbb#7`, until: new Date(NOW + h * HOUR).toISOString(), ...more });
	for (const state of ["idle", "unknown"] as const) assert.equal(stateOf(old(md(72)), links(state)), "waiting", state);
	assert.equal(stateOf(old(md(72)), { ...links("open"), asks: undefined }), "waiting");
	assert.equal(stateOf(old(md(-1)), links("idle")), "unworked", "the time is over");
	assert.equal(stateOf(old(md(-1)), links("open")), "waiting", "the link is still open");
	assert.equal(stateOf(old({ waitsOn: "Molly", until: new Date(NOW + DAY).toISOString() }), { asks: undefined }), "waiting", "nobody has to be asked what the time says");
	const twice = old(md(-60)).delta(NOW - 2 * DAY, row(1, { metadata: md(-1) }));
	assert.equal(stateOf(twice, links("idle")), "lead", "a second time that ran out beside an idle link");
});

/** As `hourly`, with what the look keeps between two judgings: since when each thing has been not known. */
function dark(b: Branch, days: number, facts: (at: number) => Partial<World>) {
	const since = new Map<string, number>(), states: string[] = [];
	const asked = hourly(b, days, (at) => {
		const w: Partial<World> = { ...facts(at), dark: since }, out = judge(b.history(at), world({ now: at, ...w }));
		for (const k of [...since.keys()]) if (!out.dark.includes(k)) since.delete(k);
		for (const k of out.dark) if (!since.has(k)) since.set(k, at);
		states.push(out.rows[0]!.state);
		return w;
	});
	return { asked, states };
}

test("claims-return-review-2-F002: a claimed todo behind a link nobody can read reaches the lead a day after its main was asked, is never due, and leaves when the link answers", () => {
	const run = (facts: (at: number) => Partial<World>) => {
		const b = long({ waitsOn: "todo:bbbbbbbb#7" }), since = new Map<string, number>(), seen: boolean[] = [];
		hourly(b, 12, (at) => {
			const w: Partial<World> = { ...facts(at), dark: since }, out = judge(b.history(at), world({ now: at, ...w }));
			for (const k of [...since.keys()]) if (!out.dark.includes(k)) since.delete(k);
			for (const k of out.dark) if (!since.has(k)) since.set(k, at);
			const listed = leadOf(out.rows);
			if (listed.length) assert.deepEqual([listed.map((r) => [r.id, r.state]), out.items.map((i) => [i.kind, i.due]), leadOf(readClaims(JSON.parse(JSON.stringify(out.rows)))).length], [[[1, "unknown"]], [["link", undefined]], 1]);
			seen.push(listed.length > 0);
			return w;
		});
		return seen;
	};
	const lost = run(() => links("unknown"));
	assert.equal(lost.indexOf(true), lost.lastIndexOf(false) + 1); assert.ok(lost.indexOf(true) >= 8 * 24 - 1 && lost.indexOf(true) <= 8 * 24 + 2, String(lost.indexOf(true)));
	assert.ok(!run((at) => (Math.floor((at - T0) / HOUR) % 30 < 3 ? links("unknown") : links("open"))).includes(true), "a server that starts anew is no news");
	const back = run((at) => (at - T0 > 10 * DAY ? links("open") : links("unknown"))); assert.deepEqual([back[9 * 24], back.at(-1)], [true, false]);
});

test("not known ends after a day, and of a link nobody can resolve its main is asked after a week; once", () => {
	const lost = dark(long({ waitsOn: "todo:bbbbbbbb#7" }), 30, () => links("unknown"));
	assert.deepEqual([lost.asked, new Set(lost.states.slice(24))], [[7 * 24], new Set(["unknown"])], "a week after the wait was set; it stays not known");
	const cases: [string, Branch, Partial<World>][] = [
		["the children", long({}), { kids: undefined }], ["the cars", long(), { cars: undefined }], ["the questions", long({ waitsOn: "the boss" }), { asks: undefined }], ["git", long(), { commit: () => undefined }],
		["the loops", long({ waitsOn: "loop:0f8fad5b-d9cb-469f-a165-70867728950e" }), { armed: undefined }], ["a question that names no todo", long(), { asks: [{}] }], ["and one beside a todo that waits on words (F105)", long({ waitsOn: "the boss" }), { asks: [{}] }],
	];
	cases[0]![1] = new Branch().list(T0, [row(1, { owner: "w" })]);
	for (const [what, b, w] of cases) assert.deepEqual([dark(b, 10, () => w).asked, stateOf(b, { ...w, now: T0 + 25 * HOUR })], [[48], "unknown"], what);
	assert.deepEqual(dark(long({ waitsOn: "todo:bbbbbbbb#7" }), 30, (at) => (Math.floor((at - T0) / DAY) % 5 ? links("unknown") : links("open"))).asked, [7 * 24], "one that answers in between begins no week anew");
	const blocked = new Branch().list(T0, [row(1, { blockedBy: [2] }), row(2, { subject: "tidy", owner: "w" })]);
	assert.deepEqual(dark(blocked, 10, (at) => ({ asks: undefined, kids: [{ name: "w", since: at }] })).asked, [], "what blocks it is worked on, whatever did not answer");
	assert.deepEqual(dark(long(), 10, (at) => ({ cars: undefined, commit: () => at - HOUR })).asked, [], "a commit is work, whatever did not answer");
	const shut = new Branch().list(T0, [row(1, { status: "completed" })]);
	assert.deepEqual([25, 48].map((h) => judge(shut.history(), world({ now: T0 + h * HOUR, cars: undefined, claims: [{ ticket: "MP-1", at: T0 }], dark: new Map([["look ticket:mp-1", T0 + 24 * HOUR]]) })).items.length), [0, 1], "a ticket with no open todo");
	const text = question(judge(long({ waitsOn: "todo:bbbbbbbb#7" }).history(), world()).items, long().history(), NOW)!.text;
	assert.match(text, /^sb: Waiting on a link for over a week: #1 MP-1 \(todo:bbbbbbbb#7, 60 d\)\. Check that it still comes/);
});

test("what is not known, and since when, comes along in a rotation and ends with the first answer", () => {
	const key = `look ${uid(1)}`, h = new Branch().add(NOW - 5 * DAY, { type: "custom", customType: CLAIMS, data: { dark: { [key]: NOW - 6 * DAY, "look x": NOW } } }).add(NOW - 4 * DAY, { type: "custom", customType: CLAIMS, data: { dark: { "look x": 0 } } }).history();
	assert.deepEqual([...h.dark], [[key, NOW - 6 * DAY]]);
	assert.deepEqual([...new Branch().add(NOW, { type: "custom", customType: CLAIMS, data: { carried: { from: "old", ...recordOf(h) } } }).history().dark], [[key, NOW - 6 * DAY]]);
});

test("the end of a car gives its todos and its ticket a day, as the end of a link does", () => {
	const at = NOW - HOUR, landed = { ended: [{ tickets: ["MP-1"], at }] }, claims = [{ ticket: "MP-1", at: NOW - 5 * DAY }];
	assert.equal(stateOf(old(), landed), "worked");
	assert.equal(stateOf(old(), { ended: [{ tickets: ["MP-1"], at: NOW - 25 * HOUR }] }), "unworked");
	assert.equal(stateOf(old(), { ended: [{ tickets: ["MP-2"], at }] }), "unworked", "another ticket's");
	assert.deepEqual(asks(old({}, { status: "completed" }), { claims, ...landed }), [], "the ticket is hardly landed");
	const loop = "loop:0f8fad5b-d9cb-469f-a165-70867728950e";
	assert.equal(stateOf(old({ waitsOn: loop }).loop(at, [uid(1)]), { armed: new Set([loop]) }), "worked", "nor is the loop's first firing an hour ago an idle day");
});

test("a pending follow-up is no idle claim while another todo of its ticket is in work or waits", () => {
	const two = (first: object = {}) => new Branch().list(NOW - 5 * DAY, [row(1, first), row(2, { subject: "MP-1 follow-up", status: "pending" })]), claims = [{ ticket: "MP-1", at: NOW - 5 * DAY }];
	const of = (b: Branch, w: Partial<World> = {}) => ((r) => [r.rows.find((x) => x.id === 2)?.state, r.items.map((i) => i.key)])(judge(b.history(), world({ claims, ...w })));
	assert.deepEqual(of(two({ owner: "w" }), { kids: [kid("w")] }), ["waiting", []], "worked on");
	assert.deepEqual(of(two({ metadata: { waitsOn: `car:${"a".repeat(40)}` } }), links("open")), ["waiting", []], "waits");
	assert.deepEqual(of(two({ metadata: { waitsOn: `car:${"a".repeat(40)}` } }), links("unknown")), ["unknown", []], "not known");
	assert.deepEqual(of(two()), ["unworked", [uid(1), uid(2)]], "both stand still");
	assert.deepEqual(of(two({ metadata: { waitsOn: `todo:${uid(2)}` } })), ["unworked", [uid(1), uid(2)]], "the first waits on the follow-up: a circle");
	assert.deepEqual(of(two({ owner: "w" }), { kids: [kid("w")], claims: [...claims, { ticket: "MP-2", at: NOW - 5 * DAY }] }).at(0), "waiting", "MP-2 is not named by it");
	const third = new Branch().list(NOW - 5 * DAY, [row(1, { owner: "w" }), row(2, { subject: "MP-1 follow-up", status: "pending" }), row(3, { subject: "MP-3", metadata: { waitsOn: `todo:${uid(2)}` } })]);
	assert.deepEqual(asks(third, { kids: [kid("w")] }), [], "MP-3 waits on the follow-up of a ticket that is in work, held or not");
});

test("a rotation keeps the age and the question of a pool todo; another claim of the same item starts anew", () => {
	const of = (claim: number) => row(1, { metadata: { pool: { key: "k", item: "p_aaaaaaaaaa", claim } } });
	const before = new Branch().list(NOW - 9 * DAY, [of(1)]).add(NOW - 8 * DAY, { type: "custom_message", customType: CLAIMS, details: { asked: { [uid(1)]: NOW - 9 * DAY } } }).history();
	const next = (claim: number) => { const h = new Branch().list(NOW - 2 * DAY, [of(claim)]).add(NOW - 2 * DAY + 1, { type: "custom", customType: CLAIMS, data: JSON.parse(JSON.stringify({ carried: { from: "old", ...recordOf(before) } })) }).history(), { rows, items } = judge(h, world()); return [Math.round((NOW - rows[0]!.since) / DAY), rows[0]!.asked, Boolean(question(items, h, NOW))]; };
	assert.deepEqual(next(1), [9, NOW - 8 * DAY, false]);
	assert.deepEqual(next(2), [2, undefined, true]);
});

test("a rotation gives a ticket with no open todo no new stretch, and one closed today keeps its day", () => {
	const old1 = (closed: number, asked: boolean) => { const b = new Branch().list(NOW - 30 * DAY, [row(1)]).delta(closed, row(1, { status: "completed" })); return asked ? b.add(closed + DAY, { type: "custom_message", customType: CLAIMS, details: { asked: { "ticket:mp-1": closed } } }) : b; };
	const next = (before: Branch, at: number) => { const h = new Branch().add(at, { type: "custom", customType: CLAIMS, data: JSON.parse(JSON.stringify({ carried: { from: "old", ...recordOf(before.history(at)) } })) }).list(at + 1, [row(1, { status: "completed" })]).history(); return Boolean(question(judge(h, world({ claims: [{ ticket: "MP-1", at: NOW - 30 * DAY }] })).items, h, NOW)); };
	assert.equal(next(old1(NOW - 5 * DAY, true), NOW - 2 * DAY), false, "asked before the rotation");
	assert.equal(next(old1(NOW - 20 * DAY, true), NOW - 2 * DAY), false, "and long before");
	assert.equal(next(old1(NOW - 5 * DAY, false), NOW - HOUR), true, "not asked yet");
	assert.equal(next(old1(NOW - 20 * HOUR, false), NOW - HOUR), false, "closed 20 hours ago");
});

test("a follow-up others wait on is worked on by its commit too", () => {
	const b = new Branch().list(NOW - 5 * DAY, [row(1, { metadata: { waitsOn: `todo:${uid(2)}` } }), row(2, { subject: "tidy", status: "pending", metadata: { boundBranch: { repo: "/r", ref: "b" } } })]);
	assert.equal(stateOf(b, { commit: (t) => (t.id === 2 ? NOW - HOUR : null) }), "waiting");
});

test("a wait taken off today gives its day, though another that stands on nothing was set since", () => {
	const b = old({ waitsOn: `car:${"a".repeat(40)}` }).delta(NOW - 5 * HOUR, row(1, { metadata: {} })).delta(NOW - 2 * HOUR, row(1, { metadata: { waitsOn: `todo:${uid(9)}` } }));
	assert.equal(stateOf(b, links("idle")), "worked");
});

test("a monitor that fired before a rotation has fired after it", () => {
	const monitor = "monitor:0f8fad5b-d9cb-469f-a165-70867728950e", before = old({ waitsOn: monitor }).loop(NOW - 2 * HOUR, [uid(1)]);
	const next = new Branch().add(NOW - HOUR, { type: "custom", customType: CLAIMS, data: JSON.parse(JSON.stringify({ carried: { from: "old", ...recordOf(before.history(NOW - HOUR)) } })) }).list(NOW - HOUR + 1, [row(1, { metadata: { waitsOn: monitor } })]);
	assert.deepEqual([stateOf(before), stateOf(next)], ["worked", "worked"]);
});

test("words beside a blocker do not hide it: what blocks the todo is worked on, so the todo waits", () => {
	const of = (kids: ReturnType<typeof kid>[]) => asks(new Branch().list(NOW - 5 * DAY, [row(1, { blockedBy: [2], metadata: { waitsOn: "after the API" } }), row(2, { subject: "tidy", owner: "w" })]), { kids }).length;
	assert.deepEqual([of([kid("w")]), of([])], [0, 2], "and nobody at work: the one that blocks it is asked about with it");
	const done = (at: number) => stateOf(new Branch().list(NOW - 5 * DAY, [row(1, { blockedBy: [2] }), row(2, { subject: "tidy" })]).delta(at, row(2, { subject: "tidy", status: "completed" })));
	assert.deepEqual([done(NOW - 2 * HOUR), done(NOW - 30 * HOUR)], ["worked", "unworked"], "its end gives a day, as a link's does");
});

test("F103: a blocker that is worked on, or not known, wins over a wait that ended, that nobody can resolve, or that ran out", () => {
	const car = `car:${"a".repeat(40)}`, over = (h: number) => ({ waitsOn: "Molly", until: new Date(NOW - h * HOUR).toISOString() });
	const of = (md: object, blocker: object = { owner: "w" }) => new Branch().list(NOW - 20 * DAY, [row(1, { blockedBy: [2], metadata: md }), row(2, { subject: "tidy", ...blocker })]);
	const twice = (blocker?: object) => of({}, blocker).delta(NOW - 9 * DAY, row(1, { blockedBy: [2], metadata: over(100) })).delta(NOW - 4 * DAY, row(1, { blockedBy: [2], metadata: over(2) }));
	const lost = links("unknown"), busy = { kids: [kid("w")] };
	for (const [what, b, w] of [["nothing", of({}), {}], ["words", of({ waitsOn: "after the API" }), {}], ["a car that landed", of({ waitsOn: car }), links("ended", NOW - 3 * DAY)], ["a link nobody can resolve", of({ waitsOn: car }), lost], ["two times that ran out", twice(), {}]] as [string, Branch, Partial<World>][]) {
		assert.deepEqual([stateOf(b, { ...w, ...busy }), asks(b, { ...w, ...busy })], ["waiting", []], what);
		assert.notEqual(stateOf(b, w), "waiting", `${what}, and nobody works on the blocker`);
	}
	const far = { metadata: { waitsOn: "todo:bbbbbbbb#7" } }, link = (l: string): LinkFact => (l === car ? { state: "ended", at: NOW - 3 * DAY } : { state: "unknown" });
	assert.equal(stateOf(of({ waitsOn: car }, far), { link: (_t, l) => link(l) }), "unknown", "what the blocker waits on is not known");
	assert.equal(stateOf(twice(far), links("unknown")), "unknown");
	assert.deepEqual(asks(of({ waitsOn: car }), { ...links("open"), ...busy }), [], "an old open link beside a blocker that is worked on");
	assert.deepEqual(asks(of({ waitsOn: car }), links("open")).map((i) => i.kind), ["link"]);
});

test("F104: a todo that names its tickets in the short form is work on each of them", () => {
	const named = (subject: string, metadata: object = {}) => new Branch().list(NOW - 5 * DAY, [row(1, { subject, metadata })]).history().tracks.get(uid(1))!.tickets;
	for (const [subject, tickets] of [["MP-1/MP-2 rollout", ["mp-1", "mp-2"]], ["MP-1／2", ["mp-1", "mp-2"]], ["MP-1、2、13 上線", ["mp-1", "mp-2", "mp-13"]], ["MP-1,2 and AB-3", ["mp-1", "mp-2", "ab-3"]], ["MP-1, 3 files", ["mp-1"]], ["UTF-8/16 in MP-1", ["mp-1"]], ["MP-1/2026-12-24", ["mp-1"]], ["w-MP-1 and MP-2a", []]] as const) assert.deepEqual(named(subject), tickets, subject);
	assert.deepEqual(named("x", { ticket: "owner/repo#4" }), ["owner/repo#4"]);
	const claims = [{ ticket: "MP-2", at: NOW - 5 * DAY }];
	for (const subject of ["MP-1/MP-2 rollout", "MP-1／2", "MP-1、2"]) assert.deepEqual(asks(new Branch().list(NOW - 5 * DAY, [row(1, { subject, owner: "w" })]), { claims, kids: [kid("w")] }), [], subject);
});

test("F109: a car matched by its ticket stands for a week in one stage, as a link does; then it is asked about once", () => {
	const at = (d: number, more: object = {}) => ({ cars: [{ tickets: ["MP-1"], since: NOW - d * DAY, ...more }] }), b = () => old({}, {}, 20 * DAY), claims = [{ ticket: "MP-1", at: NOW - 20 * DAY }];
	assert.deepEqual([stateOf(b(), at(6)), asks(b(), at(6))], ["waiting", []]);
	assert.deepEqual([stateOf(b(), at(8)), asks(b(), at(8)).map((i) => [i.kind, i.text])], ["waiting", [["link", "#1 MP-1 (its car, 8 d)"]]]);
	assert.deepEqual(asks(b(), { cars: [...at(8).cars, ...at(1).cars] }), [], "a second car of it moved yesterday");
	assert.deepEqual(hourly(long(), 30, () => ({ cars: [{ tickets: ["MP-1"], since: T0 }] })), [7 * 24]);
	const shut = () => old({}, { status: "completed" }, 20 * DAY);
	assert.deepEqual([asks(shut(), { claims, ...at(6) }), asks(shut(), { claims, ...at(8) }).map((i) => i.kind)], [[], ["ticket"]], "its ticket, with no open todo");
});

test("F107: a clock turned back silences nobody: what was written by the old one is no later than the turn", () => {
	const ahead = NOW + 10 * DAY, read = claimHistory(), b = new Branch().list(NOW - 5 * DAY, [row(1), row(2), row(3)]);
	const at = (now: number, w: Partial<World> = {}) => { const h = read(b.entries, now), r = judge(h, world({ now, ...w })); return { h, rows: r.rows, asked: Object.keys(question(r.items, h, now)?.details.asked ?? {}) }; };
	b.delta(ahead - HOUR, row(3, { owner: "w" })).add(ahead, { type: "custom_message", customType: CLAIMS, details: { asked: { [uid(1)]: ahead - HOUR } } });
	assert.deepEqual(at(ahead + MINUTE).asked, [], "asked a minute ago");
	assert.deepEqual([at(NOW).h.last, at(NOW).asked], [NOW, []]);
	assert.deepEqual(at(NOW + 25 * HOUR).asked, [uid(2), uid(3)], "a day after the turn; #1 was asked about");
	assert.deepEqual([...askedInstead(at(NOW + 25 * HOUR).rows, NOW + 25 * HOUR)], []);
	b.delta(NOW + 2 * DAY, row(1, { owner: "w" }));
	assert.equal(at(NOW + 2 * DAY).h.tracks.get(uid(1))!.since, NOW + 2 * DAY, "a change by the clock as it is now");
	assert.equal(claimHistory()(b.entries, NOW + 2 * DAY).tracks.get(uid(3))!.since, NOW + 2 * DAY, "read anew, nothing is later than what follows it");
	assert.deepEqual([...askedInstead([{ id: 1, since: 1, state: "unworked", claimed: true, asked: ahead }], NOW)], [], "a row written before the turn");
	assert.deepEqual([...claimHistory()(new Branch().add(NOW, { type: "custom", customType: CLAIMS, data: { still: [NOW - HOUR, ahead], dark: { x: ahead } } }).entries, NOW).dark], [["x", NOW]]);
	// A fact dated ahead is not known, for a day.
	const dark = (h: number, ...keys: string[]) => ({ now: NOW + h * HOUR, dark: new Map(keys.map((k) => [k, NOW])) }), car = { waitsOn: `car:${"a".repeat(40)}` };
	for (const [what, md, w] of [["a commit", {}, { commit: () => ahead }], ["a car", {}, { ended: [{ tickets: ["MP-1"], at: ahead }] }], ["a link", car, links("ended", ahead)]] as [string, object, Partial<World>][])
		assert.deepEqual([1, 25].map((h) => stateOf(old(md), { ...w, ...dark(h, `look ${uid(1)}`) })), ["unknown", "unworked"], what);
	const claims = [{ ticket: "MP-7", at: ahead }], taken = [{ id: "L3", key: "w3", side: "holder" as const, label: "box", at: ahead }];
	assert.deepEqual([1, 25].map((h) => asks(new Branch(), { claims, taken, ...dark(h, "look ticket:mp-7", "look link:w3") }).map((i) => i.text)), [[], ["MP-7", "L3 (box)"]]);
});

test("a rotation: the predecessor's answer holds for the heir and its next one is the second; what was announced to the predecessor alone is asked about once more before it goes back", () => {
	const at = NOW - 4 * DAY, asked = (b: Branch, t: number, about: number) => b.add(t, { type: "custom_message", customType: CLAIMS, details: { asked: { [uid(1)]: about }, back: [uid(1)] } }).add(t + 1, { type: "message", message: { role: "assistant", content: [], stopReason: "stop" } });
	const keep = (b: Branch, t: number, until: number) => b.add(t, { type: "custom", customType: CLAIMS, data: { keep: { [uid(1)]: { until, after: "the release" } } } });
	const heir = (before: Branch, t: number) => new Branch().add(t, { type: "custom", customType: CLAIMS, data: JSON.parse(JSON.stringify({ carried: { from: "old", ...recordOf(before.history(t)) } })) }).list(t + 1, [row(1)]);
	const look = (b: Branch) => judge(b.history(), world({ flying: [] }));
	const old = () => asked(new Branch().list(at - 2 * DAY, [row(1)]), at, at - 2 * DAY);
	assert.deepEqual(look(old()).items[0]!.due, [uid(1)], "without a rotation it goes back");
	const next = heir(old(), NOW - 3 * DAY), left = look(next);
	assert.equal(left.items[0]!.due, undefined);
	assert.deepEqual(question(left.items, next.history(), NOW, { back: true })!.details.back, [uid(1)]);
	const kept = heir(keep(old(), NOW - 2 * DAY, NOW + HOUR), NOW - DAY);
	assert.deepEqual([look(kept).rows[0]!.state, look(kept).rows[0]!.after, look(kept).items.length], ["queued", "the release", 0]);
	const again = keep(asked(heir(keep(old(), NOW - 3 * DAY, NOW - 2 * DAY), NOW - 2 * DAY + HOUR), NOW - DAY, NOW - 2 * DAY), NOW - HOUR, NOW + DAY);
	assert.deepEqual([look(again).rows[0]!.state, look(again).rows[0]!.twice], ["queued", true]);
});

test("kept twice means nothing changed between the two answers: a commit between them, which the list does not show, is a change", () => {
	const keep = (b: Branch, t: number, until: number) => b.add(t, { type: "custom", customType: CLAIMS, data: { keep: { [uid(1)]: { until, after: "the release" } } } });
	const b = keep(keep(new Branch().list(NOW - 9 * DAY, [row(1, { metadata: { boundBranch: { repo: "/r", ref: "b" } } })]), NOW - 5 * DAY, NOW - 4 * DAY), NOW - HOUR, NOW + DAY);
	const twice = (at: number | null) => ((r) => [r.state, r.twice ?? false])(judge(b.history(), world({ commit: () => at })).rows[0]!);
	assert.deepEqual([twice(null), twice(NOW - 6 * DAY), twice(NOW - 3 * DAY)], [["queued", true], ["queued", true], ["queued", false]]);
});

test("a link nobody can read is not known for as long as that lasts; a week after the wait was set, by the clock that stands still, its main is asked about it once, and nothing goes back", () => {
	const at = NOW - 20 * DAY, link = (l: string) => row(1, { metadata: { waitsOn: `car:${l}` } }), b = new Branch().list(at, [link("abcdef6")]), told = { type: "custom_message", customType: CLAIMS, details: { asked: { [uid(1)]: at }, back: [uid(1)] } };
	const of = (days: number, more: Partial<World> = {}) => ((r) => [r.rows[0]!.state, r.items.map((i) => [i.kind, i.key, i.due])])(judge(b.history(at + days * DAY), world({ now: at + days * DAY, flying: [], ...more }))), late = [["link", `wait:${uid(1)}`, undefined]];
	assert.deepEqual([of(6), of(7), of(9), of(9, { spans: [[at, at + 3 * DAY]] })], [["unknown", []], ["unknown", late], ["unknown", late], ["unknown", []]]);
	assert.equal(of(9, links("open", 0))[0], "waiting", "an answer in between begins no week anew"); assert.deepEqual(of(10), ["unknown", late]);
	b.add(at + 10 * DAY, told).say(at + 10 * DAY, "ok"); assert.deepEqual(of(19), ["unknown", late], "also where the question had said that it goes back");
	b.delta(at + 19 * DAY, link("abcdef7")); assert.deepEqual([of(19.5), of(26)], [["unknown", []], ["unknown", late]], "another link has a week of its own");
});

test("one not started that would go back with an idle todo is looked at like it: a commit an hour old, or a git that does not say, keeps both", () => {
	const b = new Branch().list(NOW - 5 * DAY, [row(1), row(2, { status: "pending", blockedBy: [1], metadata: { boundBranch: { repo: "/r", ref: "b" } } })]);
	const of = (at: number | null | undefined) => judge(b.history(), world({ flying: [], commit: (t) => (t.id === 2 ? at : null) })).items.map((i) => [i.id, i.stays]);
	assert.deepEqual(of(null), [[1, undefined], [2, undefined]]);
	for (const at of [NOW - HOUR, undefined]) assert.deepEqual(of(at), [[1, "it goes back only together with #2: blockedBy ties #2 to #1"]]);
});

test("a todo that waits on one of its own list is not known for as long as that one is: only the one with the link is asked about", () => {
	const b = new Branch().list(NOW - 20 * DAY, [row(1, { blockedBy: [2] }), row(2, { metadata: { waitsOn: "car:abcdef6" } })]), { rows, items } = judge(b.history(), world());
	assert.deepEqual([rows.map((r) => r.state), items.map((i) => i.key)], [["unknown", "unknown"], [`wait:${uid(2)}`]]);
});

test("R7: a todo whose own ticket ended is closed, not asked about; where the ledger cannot close it, it is asked about, so that it is never hidden", () => {
	const b = new Branch().list(NOW - 5 * DAY, [row(1, { subject: "the api", metadata: { ticket: "MP-1" } })]), of = (more: Partial<World>) => ((r) => [r.items.map((i) => i.text), r.ended.map((e) => e.how)])(judge(b.history(), world({ flying: [], ticketEnd: () => "done", ...more })));
	assert.deepEqual(of({}), [[], ["done"]]);
	assert.deepEqual(of({ stuck: () => "the pool does not know its wait" }), [[], ["done"]], "what keeps it out of the pool does not keep it open");
	assert.deepEqual(of({ settles: () => false }), [["#1 MP-1 (5 d; MP-1 is done at its source)"], []]);
});

test("a todo behind a link nobody could read for a week is asked about again after a commit and another idle day", () => {
	const b = new Branch().list(NOW - 20 * DAY, [row(1, { metadata: { waitsOn: "car:abcdef6", boundBranch: { repo: "/r", ref: "b" } } })]).add(NOW - 9 * DAY, { type: "custom_message", customType: CLAIMS, details: { asked: { [`wait:${uid(1)}`]: NOW - 20 * DAY } } });
	const of = (at: number | null) => { const { items } = judge(b.history(), world({ commit: () => at })); return [items.map((i) => i.key), Boolean(question(items, b.history(), NOW))]; };
	assert.deepEqual([of(null), of(NOW - 2 * DAY)], [[[`wait:${uid(1)}`], false], [[`wait:${uid(1)}`], true]]);
});

test("a question and a change of one moment, as a clock that was turned back leaves them: nothing goes back, and the main is asked once more", () => {
	const at = NOW - 3 * DAY, b = new Branch().list(NOW - 6 * DAY, [row(1)]).add(at, { type: "custom_message", customType: CLAIMS, details: { asked: { [uid(1)]: NOW - 6 * DAY }, back: [uid(1)] } }).say(at, "ok").delta(at, row(1, { evidence: [{ command: "t", result: "pass", at: "x" }] }));
	const { items } = judge(b.history(), world({ flying: [] }));
	assert.deepEqual([items.length, items[0]!.due], [1, undefined]);
	assert.deepEqual(question(items, b.history(), NOW, { back: true })!.details.back, [uid(1)]);
});

test("R6: the named waits of a stretch are counted across a rotation, also one that comes while the todo waits on a link", () => {
	const named = (at: number) => row(1, { metadata: { waitsOn: "Molly", until: new Date(at).toISOString() } }), link = row(1, { metadata: { waitsOn: "car:abcdef6" } });
	const before = new Branch().list(NOW - 20 * DAY, [named(NOW - 18 * DAY)]).delta(NOW - 17 * DAY, named(NOW - 15 * DAY)).delta(NOW - 14 * DAY, link), at = NOW - 13 * DAY;
	const b = new Branch().add(at, { type: "custom", customType: CLAIMS, data: JSON.parse(JSON.stringify({ carried: { from: "old", ...recordOf(before.history(at)) } })) }).list(at + 1, [link]).delta(NOW - 5 * DAY, named(NOW + DAY));
	assert.equal(b.history().tracks.get(uid(1))!.rounds, 3);
	assert.equal(stateOf(b), "lead", "a third one holds nothing: the lead decides");
});

test("claims-return-review-F004: a main may give back what sb alone may not judge, work beside a child or a command that names no todo; what names the todo holds it", () => {
	const b = old(), of = (w: Partial<World>) => judge(b.history(), world({ flying: [], ...w })).go(uid(1), () => true)!.no;
	assert.deepEqual([of({}), of({ kids: [kid("scout")] }), of({ work: [{ since: NOW - HOUR }] }), of({ asks: [{}] })], [undefined, undefined, undefined, undefined]);
	assert.match(of({ work: [{ since: NOW - HOUR, todo: uid(1) }] })!, /its heavy command runs, or has a place in a line/);
	assert.match(of({ kids: undefined, asks: undefined })!, /^sb cannot read its children now/);
	const along = new Branch().list(NOW - 9 * DAY, [row(1), row(2, { status: "pending", blockedBy: [1] })]); for (const d of [5, 2]) along.add(NOW - d * DAY, { type: "custom", customType: CLAIMS, data: { keep: { [uid(2)]: { until: NOW + DAY, after: "#1" } } } }).add(NOW - d * DAY + HOUR, { type: "custom_message", customType: CLAIMS, details: { asked: { [uid(2)]: 1 } } });
	assert.deepEqual(judge(along.history(), world()).rows.map((r) => [r.id, r.twice]), [[1, undefined], [2, undefined]], "one not started is no claim: its commits are not looked at, and nobody is told that it was kept twice");
	const day = world({ flying: [], kids: [kid("scout")] }); assert.equal(judge(b.history(), day).items[0]?.due, undefined);
});
