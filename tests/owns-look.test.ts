import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ownsIn } from "../src/lines.ts";
import { recordPath, rolesDir } from "../src/roles.ts";

// Every main asked this once a minute about each session in the lines, and read all role records for each: 20,600 files a look on a full computer.
test("one look reads the role records once; the next look sees what changed", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "sb-owns-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	mkdirSync(rolesDir(dir), { recursive: true });
	const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`, file = (n: number) => join(dir, `2026-12-29T00-00-00-000Z_${id(n)}.jsonl`);
	const handOver = (from: number, to: number) => writeFileSync(recordPath(dir, file(from)), JSON.stringify({ role: "main", pane: "p", tab: "t", workspace: "w", file: file(from), at: 1, handedOver: { at: 1, to: id(to) } }));
	handOver(1, 2);
	const look = ownsIn(dir, {});
	assert.equal(look(id(1), id(2)), true);
	handOver(3, 2);
	assert.equal(look(id(3), id(2)), false, "this look keeps the records it read");
	assert.equal(ownsIn(dir, {})(id(3), id(2)), true);
	assert.equal(ownsIn(dir)(id(3), id(2)), true);
});
