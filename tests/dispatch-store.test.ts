import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openStore, storeDirFor } from "@weihung1017/work-store";
import { convert, newDispatch, withOffer } from "../src/pool/dispatch.ts";
import { sideFile } from "../src/pool/side.ts";
import { claimItem, poolDir, poolKey, postItem, postItemOnce, putItem, readItem } from "../src/pool/store.ts";
import { repos } from "./topic-fixture.ts";

// Tower dispatch on the work store (docs/specs/2026-12-11-tower-dispatch.md §8): a dispatched record carries `local.reach: "offered"`, keeps no `local.body`, holds its dispatch facts in `ext.sb.dispatch`
// and its offers in sb's sidecar; a reader that does not ask for the reach (ttt) never sees it, and only a session in `ctx.offered` claims it. The boss, A1: 「維持現在的範圍」.

const NOW = Date.now();
const setup = () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-dispatch-store-")), r = repos(), key = poolKey(r.sb).key;
	const it = newDispatch({ event: "e-1", requester: { id: "01req" }, tower: "sb-tower-wa", body: "Port the parser\ncheck: npm test -- parser", cwd: r.sb, project: r.sb, now: NOW, uid: "t_abcdefghij" });
	assert.equal(postItemOnce(dir, it).created, true);
	return { dir, r, key, it, store: openStore(storeDirFor(r.sb).dir) };
};

test("a ttt-writer read misses a dispatched item; sb's read rebuilds it from ext.sb.dispatch and the sidecar", () => {
	const { dir, key, it, store } = setup();
	assert.equal(store.get(it.id), undefined, "get without reach (ttt) misses it");
	assert.equal(store.list().records.some((x) => x.uid === it.id), false, "list without reach (ttt) misses it");
	const rec = store.get(it.id, { reach: true })!;
	assert.equal(rec.local.reach, "offered");
	assert.equal(rec.local.body, undefined, "local.body stays empty (§3)");
	const sb = rec.ext?.sb as { dispatch?: Record<string, unknown>; task?: Record<string, unknown> };
	assert.equal(sb.dispatch?.body, it.dispatch.body);
	assert.equal(sb.dispatch?.offers, undefined, "offers are sidecar facts");
	assert.equal(sb.task?.description, undefined, "the description is not stored");
	const view = readItem(dir, key, it.id)!;
	assert.equal(view.task.description, it.task.description, "the view rebuilds the description");
	assert.deepEqual(view.dispatch, it.dispatch);
	putItem(dir, it.project, it.id, (x) => x && withOffer(x as typeof it, { to: "01m1", at: NOW + 1, by: "sb", dlv: "d1", tower: "sb-tower-wa" }));
	const side = JSON.parse(readFileSync(sideFile(poolDir(dir, key), it.id), "utf8"));
	assert.equal(side.dispatch.offers[0].to, "01m1");
	assert.equal((store.get(it.id, { reach: true })!.ext?.sb as { dispatch: Record<string, unknown> }).dispatch.offers, undefined);
});

test("a session outside ctx.offered cannot claim a dispatched item; the offered one can", () => {
	const { dir, key, it } = setup();
	putItem(dir, it.project, it.id, (x) => x && withOffer(x as typeof it, { to: "01m1", at: NOW + 1, by: "sb", dlv: "d1", tower: "sb-tower-wa" }));
	const out = claimItem(dir, key, it.id, { by: "01m9", now: NOW + 2 });
	assert.ok("refusal" in out && /not claimable/.test(out.refusal), JSON.stringify(out));
	const ok = claimItem(dir, key, it.id, { by: "01m1", now: NOW + 3 });
	assert.ok(!("refusal" in ok), JSON.stringify(ok));
});

test("converting a pool_waits item writes local.reach and never takes it off", () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-dispatch-store-")), r = repos(), store = openStore(storeDirFor(r.sb).dir);
	const it = postItem(dir, { project: r.sb, task: { subject: "a waiting item", description: "the story" }, by: "session:01poster", now: NOW });
	assert.equal(store.get(it.id)?.local.body, "the story", "a plain item is on ttt's board");
	putItem(dir, r.sb, it.id, (x) => x && convert(x, { tower: "sb-tower-wa", requester: { id: "01poster" }, now: NOW + 1 }));
	assert.equal(store.get(it.id), undefined);
	const rec = store.get(it.id, { reach: true })!;
	assert.equal(rec.local.reach, "offered");
	assert.equal(rec.local.body, undefined);
});
