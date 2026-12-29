import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { cutOf, turnEnded } from "../src/cut.ts";

test("a turn ended by an answer, a message that came later without waking it included; a cut, an abort, an error and an unanswered message are no such end", () => {
	const dir = mkdtempSync(join(tmpdir(), "psb-ended-")), file = join(dir, "s.jsonl"), at = "2026-12-29T06:00:00.000Z";
	const says = (stopReason: string) => ({ type: "message", timestamp: at, message: { role: "assistant", stopReason, content: [{ type: "text", text: "x" }] } });
	const heard = (noWake?: true) => ({ type: "custom_message", customType: "intercom_message", timestamp: at, details: { message: { ...(noWake ? { noWake } : {}) } } });
	const ended = (...rows: object[]) => (writeFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join("")), turnEnded(file));
	assert.equal(ended(says("stop")), true);
	assert.equal(ended(says("stop"), heard(true)), true);
	assert.equal(cutOf(file), undefined, "nor is that message a cut");
	assert.equal(ended(says("stop"), heard()), false);
	for (const reason of ["toolUse", "aborted", "error", "length"]) assert.equal(ended(says(reason)), false, reason);
	assert.equal(turnEnded(join(dir, "none.jsonl")), false);
	rmSync(dir, { recursive: true });
});
