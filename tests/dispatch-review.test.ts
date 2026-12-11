import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type Dispatched, mayOffer, newDispatch, returnedNotice, withGiveBack, withOffer, withOutcome } from "../src/pool/dispatch.ts";
import { poolKey, postItemOnce } from "../src/pool/store.ts";
import { runTool, type ToolHost } from "../src/server/runtools.ts";
import { repos } from "./topic-fixture.ts";

// Tower dispatch, the whole-branch review's findings (TD-F001…F013), each with the case only its fix turns green.

const T = "sb-tower-wa", NOW = Date.parse("2026-12-11T10:00:00Z");
const made = (cwd: string, project = cwd) => newDispatch({ event: `e-${Math.random()}`, requester: { id: "req" }, tower: T, body: "Port it", cwd, project, now: NOW, uid: "t_dddddddddd" });

test("TD-F001: a server tower run's board_read lists the dispatched items (A1: towers see them)", async () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-td-f001-")), r = repos();
	const it = postItemOnce(dir, made(r.sb, poolKey(r.sb).project)).item;
	const host = { boardDir: join(dir, "board"), now: () => NOW, identity: T, who: { workspace: "wA" }, reach: { read: async () => ({ sessions: [], ps: [] }) }, link: async () => ({ ok: false, code: "no-holder" }), server: {} } as unknown as ToolHost;
	const got = JSON.parse((await runTool(host, "local", "board_read", { scope: "local" })).text) as { pool?: { id: string }[] };
	assert.deepEqual(got.pool?.map((x) => x.id), [it.id]);
});

test("TD-F002: a round-2 decline is told as a decline, never as a holder's give-back", () => {
	let it: Dispatched = withOffer(made("/r"), { to: "m1", at: NOW, by: "run", dlv: "d1", tower: T });
	it = withOutcome(it, "accepted", NOW + 1);
	it = withGiveBack(it, NOW + 2, "not my scope: x");
	assert.match(returnedNotice(it), /its holder gave it back \(not my scope: x\), so round 2 starts/);
	it = withOffer(it, { to: "m2", at: NOW + 3, by: "run", dlv: "d2", tower: T });
	it = withOutcome(it, "declined", NOW + 4, "too big");
	const text = returnedNotice(it);
	assert.doesNotMatch(text, /gave it back/);
	assert.match(text, /declined it \(too big\)\. It is never offered again this round/);
	assert.ok(mayOffer(it, "m3", T, () => [], NOW + 5), "the code refuses a second offer this round, as the notice says");
});
