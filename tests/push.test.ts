import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, verify } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createPush, encrypt, type PushDeps } from "../src/server/push.ts";
import { consumeRefusals } from "../src/server/testguard.ts";

// Notices to a paired phone (src/server/push.ts): what the service is sent, what the phone reads, and which subscriptions stay. The keys are the example of RFC 8291, and nothing here leaves the process.

const raw = (text: string) => Buffer.from(text, "base64url");
const keys = { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" };
const phoneA = "a".repeat(64), phoneB = "b".repeat(64), idOf = (h: string) => h.slice(0, 16);
const sub = (name: string) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, keys });
/** What the phone reads of a request's body. */
function opened(body: Buffer): unknown {
	const server = body.subarray(21, 86), dh = createECDH("prime256v1");
	dh.setPrivateKey(raw("q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94"));
	const secret = Buffer.from(hkdfSync("sha256", dh.computeSecret(server), raw(keys.auth), Buffer.concat([Buffer.from("WebPush: info\0"), dh.getPublicKey(), server]), 32));
	const derive = (name: string, n: number) => Buffer.from(hkdfSync("sha256", secret, body.subarray(0, 16), `Content-Encoding: ${name}\0`, n)), d = createDecipheriv("aes-128-gcm", derive("aes128gcm", 16), derive("nonce", 12));
	d.setAuthTag(body.subarray(-16));
	const text = Buffer.concat([d.update(body.subarray(86, -16)), d.final()]);
	assert.equal(text.at(-1), 2);
	return JSON.parse(text.subarray(0, -1).toString());
}
function world(over: Partial<PushDeps> = {}) {
	const stateDir = mkdtempSync(join(process.env.SB_TEST_ROOT!, "push-")), paired = new Set([idOf(phoneA), idOf(phoneB)]), sent: { url: string; init: RequestInit }[] = [], logs: string[] = [], status = new Map<string, number>();
	const push = createPush({ stateDir, now: () => 1_800_000_000_000, log: (event, facts) => void logs.push(JSON.stringify([event, facts])), paired: () => [...paired], transport: async (url, init) => (sent.push({ url: url.href, init }), new Response(null, { status: status.get(url.pathname.split("/").at(-1)!) ?? 201 })), ...over });
	return { push, paired, sent, logs, status, file: join(stateDir, "push.json"), subs: () => Object.keys((JSON.parse(readFileSync(join(stateDir, "push.json"), "utf8")) as { subs: object }).subs) };
}

test("the example of RFC 8291 comes out to the byte", () => {
	const body = encrypt(keys, "When I grow up, I want to be a watermelon", raw("DGv6ra1nlYgDCS1FRnbzlw"), raw("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"));
	assert.equal(body.toString("base64url"), "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
});

test("a phone subscribes with the key it was given and gets what only it can read; the service can check who sends", async () => {
	const w = world(), { key, on } = w.push.read(phoneA).body as { key: string; on: boolean };
	assert.deepEqual([on, raw(key).length, statSync(w.file).mode & 0o777], [false, 65, 0o600]);
	assert.deepEqual(w.push.on(phoneA, sub("one")), { status: 200, body: { on: true } });
	assert.deepEqual(w.push.read(phoneA).body, { key, on: true });
	assert.deepEqual(w.push.read(phoneB).body, { key, on: false });
	const body = { loan: "l1", at: 2, kind: "free", ended: 1, how: "turns-done" };
	assert.deepEqual(await w.push.send(body, 90_500), []);
	const { init } = w.sent[0]!, headers = init.headers as Record<string, string>, [, token, given] = /^vapid t=([^,]+), k=(.+)$/.exec(headers.Authorization!)!, [head, claims, sig] = token!.split(".");
	assert.deepEqual([w.sent.length, w.sent[0]!.url, headers.TTL, headers.Urgency, given, init.redirect], [1, sub("one").endpoint, "90", "high", key, "error"]);
	assert.equal(headers.Topic, "loan", "a phone that sleeps gets the newest alone");
	assert.deepEqual(opened(Buffer.from(init.body as Uint8Array)), body);
	const point = raw(key), jwk = { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") };
	assert.ok(verify("sha256", Buffer.from(`${head}.${claims}`), { key: createPublicKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" }, raw(sig!)));
	assert.deepEqual(JSON.parse(raw(claims!).toString()), { aud: "https://fcm.googleapis.com", exp: 1_800_003_600, sub: "https://github.com/wayne930242/pi-straw-boss" });
	assert.ok(!w.logs.join().includes("fcm") && !w.logs.join().includes(keys.auth), "the log names no address and no key");
	assert.deepEqual(w.push.off(phoneA).body, { on: false });
	await w.push.send(body, 1000);
	assert.equal(w.sent.length, 1);
});

test("only Google's service with keys that work is taken", () => {
	const w = world();
	for (const bad of [{}, { endpoint: "https://example.org/x", keys }, { endpoint: "http://fcm.googleapis.com/x", keys }, { endpoint: "https://u:p@fcm.googleapis.com/x", keys }, { ...sub("x"), keys: { ...keys, auth: "AA" } }, { ...sub("x"), keys: { ...keys, p256dh: Buffer.alloc(65, 4).toString("base64url") } }])
		assert.deepEqual([w.push.on(phoneA, bad).status, (w.push.on(phoneA, bad).body as { error: string }).error], [400, "bad_request"], JSON.stringify(bad));
	assert.equal(existsSync(w.file), false);
});

test("a phone unpaired gets nothing more, and its subscription goes; one paired again is one phone", async () => {
	const w = world();
	w.push.on(phoneA, sub("one")); w.push.on(phoneB, sub("two")); w.paired.delete(idOf(phoneA));
	await w.push.send({}, 1000);
	assert.deepEqual([w.sent.map((s) => s.url), w.subs()], [[sub("two").endpoint], [idOf(phoneB)]]);
	const again = "c".repeat(64); w.paired.add(idOf(again)); w.push.on(again, sub("two"));
	assert.deepEqual(w.subs(), [idOf(again)]);
});

test("410 and 404 end a subscription, a busy service or a broken line is tried again, and a refusal is not", async () => {
	const w = world();
	for (const [code, left, subs] of [[410, [], []], [404, [], []], [503, [idOf(phoneA)], [idOf(phoneA)]], [429, [idOf(phoneA)], [idOf(phoneA)]], [403, [], [idOf(phoneA)]]] as const) {
		w.status.set("one", code); w.push.on(phoneA, sub("one"));
		assert.deepEqual([await w.push.send({}, 1000), w.subs()], [left, subs], String(code));
	}
	const x = world({ transport: async () => { throw new Error("no line to fcm.googleapis.com/secret"); } });
	x.push.on(phoneA, sub("one"));
	assert.deepEqual(await x.push.send({}, 1000), [idOf(phoneA)]);
	assert.ok(!x.logs.join().includes("secret"));
});

test("only the phones named are sent to again; a test reaches no real service", async () => {
	const w = world();
	w.push.on(phoneA, sub("one")); w.push.on(phoneB, sub("two"));
	await w.push.send({}, 1000, [idOf(phoneB)]);
	assert.deepEqual(w.sent.map((s) => s.url), [sub("two").endpoint]);
	const x = world({ transport: undefined });
	x.push.on(phoneA, sub("one")); await x.push.send({}, 1000);
	assert.match(consumeRefusals().join(), /may not send to a real push service/);
});
