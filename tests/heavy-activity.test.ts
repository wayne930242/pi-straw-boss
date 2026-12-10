import assert from "node:assert/strict";
import { test } from "node:test";
import { withPending } from "../src/ask.ts";
import { lineOf } from "../src/server/watches.ts";
import { mainsOfNet, boardRows, boardText } from "../src/boardview.ts";
import type { Net } from "../src/net.ts";
import { El, sessionGlobals } from "./fake-dom.ts";

const fact = { kind: "heavy", place: 4, waiting: 10, label: "dotnet test", at: 100 } as const;
const reason = "queued for heavy slot 4 of 10 (matched: dotnet test)";
test("a watch explains a changed working mark with its queue fact", () => {
	assert.equal(lineOf("train", { ok: true, state: "changed", unit: { mark: "working", background: fact } }), `watch train: ${reason}`);
});
test("the working train's board activity names its place and match", async () => {
	const unit = { key: "s", name: "api", role: "train", subs: [], mark: "working" };
	const net = { bases: [{ id: "w", label: "work", tower: null, outposts: [], outside: [], tabs: [{ id: "t", label: "main", units: [unit] }] }] } as unknown as Net;
	await withPending(net, () => undefined, undefined, new Map([["s", fact]]));
	const rows = boardRows([], mainsOfNet(net), 100);
	assert.deepEqual(rows[0]?.background, fact);
	assert.ok(boardText(rows, 100).includes(reason));
	sessionGlobals();
	const { fillBoard } = await import("../gui/board.ts"), box = new El("details"), summary = new El("summary"), body = new El("div");
	summary.append(new El("b"), new El("span")); body.className = "board-rows"; box.append(summary, body);
	fillBoard(box as never, { ...net, board: rows });
	assert.equal(box.querySelector(".board-activity")?.textContent, reason);
});
