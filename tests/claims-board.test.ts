import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";
import { boardCommand } from "../src/boardcmd.ts";
import { readBoard } from "../src/boardread.ts";
import { boardSeam, type BoardViewRow } from "../src/boardview.ts";
import { capDir, type MainCap, readCaps, staleFacts, writeCap } from "../src/capacity.ts";
import { type ClaimRow, claimsText } from "../src/claims.ts";
import type { Pane, Session } from "../src/herdr.ts";
import { El, sessionGlobals } from "./fake-dom.ts";
import { writeLine } from "./lines.ts";

// Where a claimed todo that nobody works on shows (docs/specs/2026-12-24-claims.md): the main's row in `board_read`, in `/boss board` and on the head page in both languages; and what the stale reminder leaves to the question.

sessionGlobals();
const { boardCounts, claimText, fillBoard, io } = await import("../gui/board.ts");
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const dir = () => (dirs.push(mkdtempSync(join(tmpdir(), "sb-claimboard-"))), join(dirs.at(-1)!, "board"));
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, NOW = Date.parse("2026-12-24T10:00:00Z"), zh = { locale: "zh-TW" } as const;
const row = (id: number, state: ClaimRow["state"], since: number, more: Partial<ClaimRow> = {}): ClaimRow => ({ id, name: `MP-${id}`, since, state, claimed: true, ...more });
const ROWS = [row(1, "worked", NOW - HOUR), row(2, "waiting", NOW - 30 * DAY), row(3, "unworked", NOW - 6 * DAY - HOUR), row(4, "unworked", NOW - 25 * HOUR), row(5, "lead", NOW - 2 * DAY), row(6, "unknown", NOW - 9 * DAY)];
const LOOSE = { id: 7, since: NOW - 3 * DAY, state: "unworked" as const };
const session = (id: string, name: string, p: string): Session => ({ id, name, status: "idle", herdrLocation: { status: "current", paneId: p, workspace: { id: "wA", label: "Alpha" }, tab: { id: `t-${id}`, label: name } } } as Session);
const cap = (d: string, id: string, more: Partial<MainCap>) => { writeCap(capDir(d), { v: 1, session: id, updated: NOW, doing: [], ready: [], open: 1, ...more }); writeLine(d, id, { now: `${id} works`, items: [] }, NOW - 5 * MIN, { plan: { nodes: [{ id: 1, t: "x", status: "in_progress" }] } }); };

/** Three mains: one with the rows above, one on an older sb with a todo in progress, one whose claimed work is all worked. */
function board() {
	const d = dir(), ids = ["m1", "m2", "m3"];
	cap(d, "m1", { claims: [...ROWS, LOOSE] }); cap(d, "m2", {}); cap(d, "m3", { claims: ROWS.slice(0, 2) });
	const net = { sessions: ids.map((id, i) => session(id, id, `wA:p${i}`)), ps: ids.map((_, i): Pane => ({ pane_id: `wA:p${i}`, tab_id: "t", workspace_id: "wA", cwd: dirname(d), tokens: { sb_role: "main" } })) };
	const bases = { bases: [{ id: "wA", label: "Alpha", mark: "idle", tower: null, tabs: [{ id: "t", label: "t", units: ids.map((id) => ({ id, key: id, control: true, name: id, role: "main", mark: "idle", subs: [] })) }], outposts: [], outside: [] }] } as never;
	return { d, net, bases, rows: () => boardSeam({ dir: d, now: () => NOW }).rows(bases)! };
}
const LINE = "3 with no sign of work, up to 6 d · queued, 30 d · 1 more claimed, not known";

test("board_read and /boss board say how many claimed todos stand still and for how long; an older session's are not known, and worked ones say nothing; none in a remote turn", async () => {
	const { d, net } = board(), read = async (scope?: { teams: string[]; project: string }) => ((await readBoard({ dir: d, now: NOW, net, link: { boards: async () => [], remoteScope: () => scope }, scope: "local" })) as { local: { claims?: string }[] }).local.map((r) => r.claims);
	assert.deepEqual(await read(), [LINE, "claimed work: not known", "queued, 30 d"]);
	assert.deepEqual(await read({ teams: ["t"], project: dirname(d) }), [undefined, undefined, undefined], "what a teammate's devices get does not grow");
	const text = boardCommand({ dir: d, now: NOW, net });
	assert.match(text, new RegExp(`· m1 works · 5 min ago · ${LINE}$`, "m"));
	assert.match(text, /m2 works · 5 min ago · claimed work: not known$/m);
	assert.match(text, /m3 works · 5 min ago · queued, 30 d$/m);
});

test("the head page's row says 沒動靜，N 天 apart from 排隊中，N 天, the fold counts them, and the days move without a new snapshot", () => {
	const rows = board().rows(), of = (id: string) => rows.find((r) => r.session === id)!.claims;
	assert.deepEqual([of("m1"), of("m2"), of("m3")], [{ queued: 1, queuedSince: NOW - 30 * DAY, todos: 3, since: NOW - 6 * DAY - HOUR, unknown: 1 }, { older: true }, { queued: 1, queuedSince: NOW - 30 * DAY }]);
	const one = { todos: 1, since: NOW - 6 * DAY };
	assert.deepEqual([claimText(one, NOW), claimText(one, NOW, zh)], ["no sign of work, 6 d", "沒動靜，6 天"]);
	const queue = { queued: 1, queuedSince: NOW - 2 * DAY };
	for (const [c, en, tw] of [[queue, "queued, 2 d", "排隊中，2 天"], [{ ...queue, after: "the release" }, "queued, 2 d (after the release)", "排隊中，2 天（等the release）"], [{ ...queue, after: "car" }, "queued, 2 d (after its car)", "排隊中，2 天（等車到站）"], [{ ...queue, queued: 3 }, "3 queued, up to 2 d", "3 件排隊中，最久 2 天"]] as const) assert.deepEqual([claimText(c, NOW), claimsText(c, NOW), claimText(c, NOW, zh)], [en, en, tw]);
	assert.deepEqual([claimText(of("m1")!, NOW), claimText(of("m1")!, NOW, zh)], [LINE, "3 件沒動靜，最久 6 天 · 排隊中，30 天 · 另有 1 件領了，還不知道有沒有在做"]);
	assert.deepEqual([claimText({ unknown: 2 }, NOW), claimText({ unknown: 2 }, NOW, zh)], ["claimed work: not known", "領的工作有沒有在做，還不知道"], "nothing stands beside it, so no \"more\"");
	assert.deepEqual([boardCounts(rows).text, boardCounts(rows, zh).text], ["3 lines (3 no sign of work)", "3 條（沒動靜 3）"]);
	const ended: BoardViewRow = { session: "gone", workspace: "", tab: "", main: "gone", state: "ended", now: "left", items: [], claims: one };
	assert.equal(boardCounts([ended]).text, "1 line (1 ended)", "an ended row counts none");

	const box = new El("details"), summary = new El("summary"), body = new El("div");
	body.className = "board-rows"; summary.append(new El("b"), new El("span")); box.append(summary, body);
	io.now = () => NOW;
	const chips = () => box.querySelectorAll(".board-claim").map((c) => [c.textContent, c.getAttribute("data-late") !== null]);
	fillBoard(box as never, { bases: [], board: [...rows, ended] } as never);
	assert.deepEqual(chips(), [[LINE, true], ["claimed work: not known", false], ["queued, 30 d", false]]);
	fillBoard(box as never, { bases: [], board: [...rows, ended] } as never, false, NOW + DAY);
	assert.match(chips()[0]![0] as string, /up to 7 d · queued, 31 d · 1 more/);
});

test("the stale reminder leaves out a claimed todo its main was asked about within the day; one that is only due it still names, for that main may be one that cannot be asked", () => {
	const todos = [1, 2, 3].map((id) => ({ id, subject: `MP-${id}` })), m = { state: "idle", fileMtime: NOW - 5 * HOUR, entryUpdated: NOW - 5 * HOUR };
	const of = (claims?: ClaimRow[]) => { const f = staleFacts(m, { open: 3, todos, ...(claims && { claims }) }, true, NOW); return f.stale ? f.todos!.map((t) => t.id) : f.hold; };
	assert.deepEqual(of(), [1, 2, 3], "an older session's file");
	assert.deepEqual(of([row(1, "unworked", NOW - 2 * DAY), row(2, "worked", NOW - 5 * HOUR), row(3, "unworked", NOW - 9 * DAY, { asked: NOW - 2 * DAY })]), [1, 2, 3], "due; not due; asked two days ago");
	assert.equal(of([1, 2, 3].map((id) => row(id, "unworked", NOW - 2 * DAY, { asked: NOW - HOUR }))), "deferred", "asked an hour ago, all of them");
	assert.deepEqual(of([1, 2, 3].map((id) => ({ id, since: NOW - 2 * DAY, state: "unworked" as const }))), [1, 2, 3], "a todo that names no ticket is never asked about, so it stays the reminder's");
});

test("the capacity file's rows are checked as they are read", () => {
	const d = dir(), bad = [{ id: 0, since: 1, state: "worked" }, { id: 1, since: "x", state: "worked" }, { id: 2, since: 1, state: "idle" }, null, { ...row(3, "unworked", NOW), name: `MP-3‮${"x".repeat(60)}`, extra: 1 }];
	writeCap(capDir(d), { v: 1, session: "m1", updated: NOW, doing: [], ready: [], open: 1, claims: bad as never });
	assert.deepEqual(readCaps(capDir(d), NOW)[0]!.claims, [{ ...row(3, "unworked", NOW), name: `MP-3${"x".repeat(36)}` }]);
	writeCap(capDir(d), { v: 1, session: "m1", updated: NOW, doing: [], ready: [], open: 1, claims: "all" as never });
	assert.deepEqual(readCaps(capDir(d), NOW)[0]!.claims, undefined, "not known");
});
