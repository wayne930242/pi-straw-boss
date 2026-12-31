import assert from "node:assert/strict";
import { once } from "node:events";
import { type IncomingMessage, request } from "node:http";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import type { NeedView } from "../src/contracts/need.ts";
import { MAX_BODY } from "../src/control.ts";
import { type Gui, startGui } from "../src/gui.ts";
import type { Net } from "../src/net.ts";
import type { AskRecord } from "../src/server/askstore.ts";
import { createAskStore } from "../src/server/askstore.ts";
import { ANSWERS_MAX } from "../src/server/autoanswer.ts";
import { UNATTENDED } from "../src/server/autoops.ts";
import { checkNeed } from "../src/server/needcard.ts";
import { slotOf } from "../src/server/record.ts";
import { until, World } from "./fakes.ts";
import { scratch } from "./gui-fakes.ts";
import { bundle, startHosted, stopHosted } from "./gui-world.ts";
import { answerId, busy, card, MIN, plan, roundWorlds, START } from "./round-world.ts";

// 「留到早上」 over the page's own door (docs/specs/2026-12-25-auto-alert.md): how many need cards wait, their texts, and his answers, on this computer's page and on a paired phone, and what every other door gets. The real store,
// round and HTTP server; the page's side is tests/need-page.test.ts.

const { world } = roundWorlds(), guis: Gui[] = [];
afterEach(async () => void (await Promise.all(guis.splice(0).map((g) => g.stop())), await stopHosted()));
type Server = ReturnType<ReturnType<typeof world>["server"]>;
const EMPTY: Net = { bases: [] }, HOST = "box.tail1.ts.net:8443", LOGIN = "me@example.com";
interface Got { status: number; body: Record<string, unknown> & { error?: string; reason?: string; results?: { id: string; q?: string; status: number; outcome: string; by?: string; code?: string }[] } }
type Door = "page" | "phone" | "unpaired";

/** An open round with these cards of one main each, and the page's server over it. */
async function rig(cards: Record<string, Record<string, unknown>[]>, o: Parameters<typeof world>[1] = {}) {
	const w = world(Object.keys(cards).map((key) => busy(key)), o), s = w.server();
	if (!o.unattended) {
		await s.alert();
		for (const [session, needs] of Object.entries(cards)) assert.equal((await s.ask("auto-report", { session, report: plan({ needs: needs.map(card) }) })).ok, true);
	}
	const readNet = async (): Promise<Net> => ((need) => ({ ...EMPTY, ...(need && { need }) }))(s.round.need.count());
	const gui = await startGui({ read: readNet, dir: bundle, pollMs: 20, need: s.round.need, asks: { answer: (id, json, far) => s.asks.answer(id, json, far) } });
	guis.push(gui);
	gui.access.enable({ host: HOST, login: LOGIN });
	const tailnet: Record<string, string> = { host: HOST, "tailscale-user-login": LOGIN, "x-forwarded-for": "100.87.7.97" };
	const pair = request({ host: "127.0.0.1", port: gui.remotePort, path: `/${gui.token}/pair/${gui.access.pair()}`, headers: tailnet, agent: false }).end(), [res] = (await once(pair, "response")) as [IncomingMessage];
	res.resume();
	const cookie = String(res.headers["set-cookie"]).split(";")[0]!;
	const http = async (door: Door, method: "GET" | "POST", path: string, body?: unknown, over: Record<string, string> = {}): Promise<Got> => {
		const local = door === "page", data = body === undefined ? undefined : JSON.stringify(body);
		const headers = { ...(local ? { host: `127.0.0.1:${gui.port}` } : { ...tailnet, ...(door === "phone" ? { cookie } : {}) }), ...(data === undefined ? {} : { origin: local ? `http://127.0.0.1:${gui.port}` : `https://${HOST}`, "content-type": "application/json", "x-sb-csrf": gui.csrf }), ...over };
		const req = request({ host: "127.0.0.1", port: local ? gui.port : gui.remotePort, path: `/${gui.token}/api/${path}`, method, agent: false, headers }).end(data), [reply] = (await once(req, "response")) as [IncomingMessage];
		let text = "";
		for await (const chunk of reply.setEncoding("utf8")) text += chunk;
		return { status: reply.statusCode!, body: text.startsWith("{") ? JSON.parse(text) : {} };
	};
	const read = async (door: Door) => http(door, "GET", "need"), send = (door: Door, answers: unknown, over?: Record<string, string>) => http(door, "POST", "need/answer", { answers }, over);
	const open = () => s.asks.store.list().filter((r) => r.need);
	return { w, s, gui, http, read, send, open, stored: (r: AskRecord) => s.asks.store.get(r.id)! };
}
const of = (r: AskRecord, n: number, over: Record<string, unknown> = { replies: [{ choices: [0] }] }) => ({ id: r.id, digest: r.digest, answerId: answerId(n), ...over });
const heard = (w: ReturnType<typeof world>, to: string) => w.to(to).filter((x) => x.text.startsWith("The boss answered"));
const viewOf = (g: Got) => g.body as unknown as NeedView;
/** The first snapshot of a stream. */
async function snapshot(gui: Gui, headers: Record<string, string>, port: number): Promise<{ status: number; net?: Net }> {
	const req = request({ host: "127.0.0.1", port, path: `/${gui.token}/events`, agent: false, headers }).end(), [res] = (await once(req, "response")) as [IncomingMessage];
	if (res.statusCode !== 200) return (res.resume(), { status: res.statusCode! });
	let text = "";
	for await (const chunk of res.setEncoding("utf8")) {
		text += chunk;
		const data = /(?:^|\n\n)data: (.*)\n\n/.exec(text)?.[1];
		if (data) return (req.destroy(), { status: 200, net: JSON.parse(data) as Net });
	}
	return { status: 0 };
}

test("the snapshot counts the open cards and says since when and how the round stands: numbers alone, nothing at 0, and nothing that moves by itself", async () => {
	const { s, w, open } = await rig({ m1: [{ q: "一？" }, { q: "二？" }], m2: [{ q: "三？" }] });
	const count = () => s.round.need.count();
	assert.deepEqual(count(), { open: 3, oldest: START, round: "collecting" });
	const first = JSON.stringify(count());
	await s.pass(5 * MIN);
	assert.equal(JSON.stringify(count()), first, "time alone changes nothing: no page is woken");
	s.auto.switchOn({ via: "pi", name: "boss" });
	s.round.tick();
	assert.equal(count()!.round, "night");
	await s.round.need.answer({ answers: open().slice(0, 2).map((r, i) => of(r, i)) }, false);
	assert.equal(count()!.open, 1);
	s.auto.switchOff({ via: "pi", name: "boss" });
	s.round.tick();
	assert.deepEqual(count(), { open: 1, oldest: START }, "the round is over and the card still waits");
	await s.round.need.answer({ answers: [of(open()[2]!, 9)] }, false);
	assert.equal(count(), undefined);
	assert.ok(w.at.log.length > 0);
});

test("this computer's page and a paired phone get the number and the texts; the snapshot itself carries no text of a card", async () => {
	const r = await rig({ m1: [{ q: "放上正式區？", options: ["測試通過就放", "等早上"], recommend: 1 }] }), [one] = r.open();
	for (const door of ["page", "phone"] as const) {
		const got = await r.read(door);
		assert.equal(got.status, 200, door);
		assert.deepEqual(viewOf(got), {
			round: "collecting",
			cards: [{ id: one!.id, n: 1, digest: one!.digest, question: "放上正式區？", options: ["測試通過就放", "等早上"], recommend: 1, why: "客戶回報", because: "測過", touches: ["production"], where: ["elsewhere"], undo: "退回上一版", without: "明早仍錯", asker: "m1-name", ws: "wA", project: "Alpha", since: START }],
		}, door);
	}
	const local = await snapshot(r.gui, { host: `127.0.0.1:${r.gui.port}` }, r.gui.port);
	assert.deepEqual(local.net!.need, { open: 1, oldest: START, round: "collecting" });
	assert.equal(JSON.stringify(local.net).includes("正式區"), false);
});

for (const [door, by, via] of [["page", "gui", "gui"], ["phone", "phone", "phone"]] as const) test(`an answer from the ${door} is his, says its door, and the asker hears it once the response is written`, async () => {
	const r = await rig({ m1: [{ q: "一？" }, { q: "二？" }], m2: [{ q: "三？" }] }), [one, two, three] = r.open();
	const note = "只放測試公司那一台", got = await r.send(door, [of(one!, 1, { replies: [{ choices: [0], note }] }), of(two!, 2, { replies: [{ text: "我自己來" }] })]);
	assert.deepEqual([got.status, got.body.results!.map((x) => [x.q, x.status, x.outcome]), got.body.telling], [200, [["Q1", 200, "accepted"], ["Q2", 200, "accepted"]], ["m1-name"]]);
	await until(() => heard(r.w, "m1").length === 1, "the asker hears it with no look of the server's in between");
	assert.ok(heard(r.w, "m1")[0]!.text.includes(note) && heard(r.w, "m1")[0]!.text.includes("我自己來"));
	assert.deepEqual([r.stored(one!).answer!.by, r.stored(two!).answer!.by, r.stored(three!).state, heard(r.w, "m2").length], [by, by, "open", 0]);
	assert.deepEqual(r.w.at.log.filter(([e]) => e === "auto-answer").map(([, f]) => [f.n, f.status, f.via]), [[1, 200, via], [2, 200, via]]);
	const again = await r.send(door, [of(one!, 1, { replies: [{ choices: [0], note }] })]);
	assert.deepEqual([again.body.results![0]!.status, again.body.telling], [200, []], "the same answer sent again is the same answer");
	await r.s.pass(MIN);
	assert.equal(heard(r.w, "m1").length, 1);
});

test("each card is judged alone: one answered elsewhere says where, one that changed or is unknown says so, and the others count", async () => {
	const r = await rig({ m1: [{ q: "一？" }, { q: "二？" }, { q: "三？" }, { q: "四？" }] }), [one, two, three, four] = r.open();
	await r.s.ask("auto-answer", { session: "boss", answers: [of(one!, 1)] });
	const got = await r.send("page", [of(one!, 11), { ...of(two!, 12), digest: "0".repeat(64) }, of(three!, 13), of(four!, 14, { replies: [{ text: "token ghp_0123456789abcdefghijABCDEFGHIJ012345" }] }), { id: "f".repeat(32), answerId: answerId(15) }]);
	assert.deepEqual(got.body.results!.map((x) => [x.status, x.outcome, x.by, x.code]), [[409, "closed", "terminal", undefined], [409, "changed", undefined, undefined], [200, "accepted", undefined, undefined], [400, "refused", undefined, "secret"], [404, "refused", undefined, undefined]]);
	assert.equal(JSON.stringify(got.body).includes("一？"), false, "the stored card is not sent back");
	assert.deepEqual([one, two, three, four].map((c) => r.stored(c!).state), ["answered", "open", "answered", "open"]);
});

test("the page takes no card back: a cancel is refused, and the card stays open", async () => {
	const r = await rig({ m1: [{}] }), [one] = r.open();
	for (const over of [{ cancel: true }, { cancel: true, replies: undefined }]) for (const door of ["page", "phone"] as const) {
		const got = await r.send(door, [of(one!, 1, over)]);
		assert.deepEqual([got.body.results![0]!.status, r.stored(one!).state], [400, "open"]);
	}
});

test("an unpaired request gets nothing: no number, no texts, no answer", async () => {
	const r = await rig({ m1: [{}] }), [one] = r.open(), tailnet = { host: HOST, "tailscale-user-login": LOGIN, "x-forwarded-for": "100.87.7.97" };
	assert.deepEqual([(await r.read("unpaired")).status, (await r.send("unpaired", [of(one!, 1)])).status, (await snapshot(r.gui, tailnet, r.gui.remotePort)).status], [401, 401, 401]);
	assert.equal(r.stored(one!).state, "open");
});

test("a post without the page's own origin or its secret answers nothing", async () => {
	const r = await rig({ m1: [{}] }), [one] = r.open();
	assert.deepEqual([(await r.send("page", [of(one!, 1)], { origin: "https://evil.example" })).status, (await r.send("page", [of(one!, 1)], { "x-sb-csrf": "0".repeat(32) })).status, (await r.send("phone", [of(one!, 1)], { "x-sb-csrf": "0".repeat(32) })).status], [403, 403, 403]);
	assert.equal(r.stored(one!).state, "open");
});

test("an operate session gets nothing, whatever its scope: no number, no texts, no answer", async () => {
	const r = await rig({ m1: [{}] }), [one] = r.open(), scope = { box: true, has: () => true }, session = r.gui.operate.open(() => {});
	assert.equal("need" in (await r.gui.operate.snapshot(scope, true)), false);
	const query = new URLSearchParams();
	for (const [method, path, body] of [["GET", ["need"], {}], ["POST", ["need", "answer"], { answers: [of(one!, 1)] }], ["POST", ["asks", one!.id, "answer"], of(one!, 1)]] as const) {
		const got = await session.request(method, [...path], query, body, scope);
		assert.deepEqual([got.status, (got.body as { error: string }).error], [403, "operate_refused"], path.join("/"));
	}
	assert.equal(r.stored(one!).state, "open");
	session.stop();
});

test("an unattended computer counts, shows and answers no card, in the words auto mode's button gives", async () => {
	const r = await rig({ m1: [{}] }, { unattended: true });
	const checked = checkNeed(card()).card!, one = r.s.asks.store.openNeed({ asker: { session: "m1", name: "m1" }, card: checked });
	assert.equal(r.s.round.need.count(), undefined);
	for (const door of ["page", "phone"] as const) for (const got of [await r.read(door), await r.send(door, [of(one, 1)])]) assert.deepEqual([got.status, got.body.error, got.body.reason], [409, "unattended", UNATTENDED], door);
	assert.equal(r.stored(one).state, "open");
});

test("the doors of a question that blocks go on refusing a need card, and a teammate's turn still answers none in a terminal", async () => {
	const r = await rig({ m1: [{}] }), [one] = r.open();
	for (const door of ["page", "phone"] as const) assert.equal((await r.http(door, "POST", `asks/${one!.id}/answer`, of(one!, 1))).status, 403, door);
	const socket = await r.s.asks.reply({ cmd: "ask-answer", ...of(one!, 1), by: "gui" } as never);
	assert.equal(socket!.status, 403);
	assert.equal((await r.s.ask("auto-answer", { session: "boss", remote: true, answers: [of(one!, 1)] })).ok, false);
	assert.equal(r.stored(one!).state, "open");
	await r.s.ask("auto-answer", { session: "boss", answers: [of(one!, 1)] });
	assert.deepEqual([r.stored(one!).answer!.by, r.w.at.log.filter(([e]) => e === "auto-answer").map(([, f]) => [f.via, f.by])], ["terminal", [["terminal", "boss"]]], "his own pane answers as before");
});

test("a request that is no list of answers is refused whole; the longest answer he may type fits one request", async () => {
	const r = await rig({ m1: [{}] }), [one] = r.open();
	for (const answers of [[], undefined, "x", Array(ANSWERS_MAX + 1).fill(null)]) assert.equal((await r.send("page", answers)).status, 400);
	assert.equal((await r.http("page", "POST", "need/withdraw", {})).status, 404);
	const text = `${"\"\n".repeat(2900)}好`, body = { answers: [of(one!, 1, { replies: [{ text }] })] };
	assert.ok(Buffer.byteLength(JSON.stringify(body)) < MAX_BODY / 4);
	assert.equal((await r.http("page", "POST", "need/answer", body)).body.results![0]!.status, 200);
});

test("without a round there is no list: a secondary server says so and sends no number", async () => {
	const gui = await startGui({ read: async () => EMPTY, dir: bundle });
	guis.push(gui);
	const req = request({ host: "127.0.0.1", port: gui.port, path: `/${gui.token}/api/need`, agent: false }).end(), [res] = (await once(req, "response")) as [IncomingMessage];
	res.resume();
	assert.equal(res.statusCode, 404);
});

test("the whole server: a card kept on the disk is counted in the snapshot, read and answered over HTTP", async () => {
	const w = new World(), env = { HOME: join(scratch, "home"), PI_CODING_AGENT_DIR: join(scratch, "agent") }, dir = join(slotOf(w.stateDir, env).dir, "asks");
	const one = createAskStore(dir).openNeed({ asker: { session: "m1", name: "docs-main", workspaceLabel: "Harbor" }, card: checkNeed(card()).card! });
	const h = await startHosted(w), url = new URL(h.url), get = async (path: string) => { const req = request({ host: "127.0.0.1", port: url.port, path: `${url.pathname}${path}`, agent: false }).end(); return ((await once(req, "response")) as [IncomingMessage])[0]; };
	const stream = await get("events");
	let text = "";
	for await (const chunk of stream.setEncoding("utf8")) if (/data: \{"bases".*\n\n/.test((text += chunk))) break;
	assert.equal((JSON.parse(/data: (\{"bases".*)\n\n/.exec(text)![1]!) as Net).need?.open, 1);
	let list = "";
	for await (const chunk of (await get("api/need")).setEncoding("utf8")) list += chunk;
	assert.deepEqual((JSON.parse(list) as NeedView).cards.map((c) => [c.id, c.asker, c.project]), [[one.id, "docs-main", "Harbor"]]);
	const done = await h.post("need/answer", { answers: [of(one, 1)] });
	assert.deepEqual([done.status, (done.body.results as { status: number }[])[0]!.status, createAskStore(dir).get(one.id)!.answer!.by], [200, 200, "gui"]);
	await w.stopAll();
});
