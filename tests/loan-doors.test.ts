import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { type IncomingMessage, request } from "node:http";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { bossOf, createBossAsk, withBoss } from "../src/bossask.ts";
import type { Loan } from "../src/contracts/loan.ts";
import { type Gui, startGui } from "../src/gui.ts";
import { lineText } from "../src/linetext.ts";
import { lineOf } from "../src/lines.ts";
import { loanFileOf, readLoan } from "../src/loan.ts";
import { LEND } from "../src/loanask.ts";
import type { Net } from "../src/net.ts";
import { sliceNet } from "../src/operateslice.ts";
import { recordPath, rolesDir } from "../src/roles.ts";
import { startAsks } from "../src/server/askops.ts";
import { startLoans } from "../src/server/loans.ts";
import { createPush } from "../src/server/push.ts";
import type { Slot } from "../src/server/record.ts";
import type { Request } from "../src/server/socket.ts";
import { memoryTool, readMemory } from "../src/server/towermemory.ts";
import { runTurn } from "../src/server/turncli.ts";
import { waitReply } from "../src/server/waitanswer.ts";
import { checkCard } from "../src/server/waitcard.ts";
import { pressRequest, type PressDeps } from "../src/server/waitpress.ts";
import { type LiveAttempt, targetRecord } from "../src/transfer/fence.ts";
import { until, World } from "./fakes.ts";
import { bundle, startHosted, stopHosted } from "./gui-world.ts";

// The ways into and out of a loan of his computer (src/server/loans.ts): his card, the dialog of `call_tower`, the command line, and the routes of his page and his phone.

const scratch = (name: string) => mkdtempSync(join(process.env.SB_TEST_ROOT!, `${name}-`)), MIN = 60_000;
const guis: Gui[] = [];
const worlds: World[] = [];
afterEach(async () => void (await Promise.all(guis.splice(0).map((g) => g.stop())), await stopHosted(), await Promise.all(worlds.splice(0).map((w) => w.stopAll()))));

const MAIN = "4f1c9a20-1111-4222-8333-444455556666", NOW = Date.parse("2027-01-02T10:00:00Z");
const card = { op: "add", kind: "wait", for: "boss", type: "choice", from: MAIN, happened: "The pages need pictures on a real screen.", do: "May I use your Mac for about 80 minutes?", options: [{ label: "After lunch", then: "It waits until then." }], mac: "80m screenshots of three pages" };
const ctx = { senders: new Set([MAIN, "link:abc"]), restates: () => undefined };
const refusals = (over: Record<string, unknown>) => ((got) => (got.ok ? [] : got.lines))(checkCard({ ...card, ...over }, ctx));

test("a card that borrows his Mac is a choice, says for how long and what, and names a session of this computer", () => {
	const got = checkCard(card, ctx);
	assert.deepEqual(got.ok && got.card.mac, { what: "screenshots of three pages", span: 80 * MIN });
	assert.match(refusals({ type: "action", options: undefined, url: "https://example.org/x", after: "It goes on." }).join(), /^- mac: goes with type choice/);
	assert.match(refusals({ from: "self" }).join(), /^- mac: names no session/);
	assert.match(refusals({ from: "link:abc" }).join(), /^- mac: names no session/);
	const labels = (over: Record<string, unknown>, lang: "en" | "zh-TW" = "en") => ((c) => (c.ok ? c.card.options!.map((o) => o.label) : c.lines))(checkCard({ ...card, ...over }, { ...ctx, lang }));
	assert.deepEqual(labels({}), ["Yes, take it now", "After lunch"], "the one that lends is sb's own, before the tower's");
	assert.deepEqual(labels({ options: undefined }, "zh-TW"), ["可以，現在就用", "現在不行"]);
	assert.deepEqual(labels({ options: [{ label: "Not now", then: "x" }, { label: "Yes, take it now", then: "y" }] }), ["Yes, take it now", "Not now"]);
	for (const bad of ["screenshots", "80m", "13h a day of it", `80m ${"x".repeat(81)}`, "80m shots for APP-12", "80m shots for app-12", "80m shots #302"]) assert.match(refusals({ mac: bad }).join(), /^- mac: /, bad);
});

test("his yes on the card lends it to the raiser once, and says so to it; the other option and a second press lend nothing", async () => {
	const pressed = async (option: number, lend: PressDeps["lend"]) => {
		const slot = { dir: scratch("card") } as Slot, sent: string[] = [], log = { line() {}, hide() {} };
		await memoryTool({ slot, workspace: "wA", run: "r1", now: () => NOW, bossEvents: () => [], session: async (q: string) => ({ id: q, name: q }), log, intercomEvents: () => [{ id: "e1", from: { id: MAIN, name: "shop-main" } }], raiser: async () => ({ id: MAIN, name: "shop-main", role: "main" }), locale: () => "en", delegate: async () => { throw new Error("his Mac is his alone to lend"); } } as never, card);
		assert.equal(readMemory(slot, "wA", NOW).memory.entries[0]!.card!.mac!.span, 80 * MIN);
		const deps: PressDeps = { slot, now: () => NOW + MIN, log, locale: "en", live: async () => true, send: async (_to, text) => (sent.push(text), { status: "sent" }), boss: () => {}, ...(lend ? { lend } : {}) };
		const first = await pressRequest(deps, "wA", { op: "press", id: "W1", act: "choose", option }), again = await pressRequest(deps, "wA", { op: "press", id: "W1", act: "choose", option });
		return { sent, status: [first.status, again.status] };
	};
	const lent: unknown[] = [], lend: PressDeps["lend"] = async (...a) => (lent.push(a), "It is yours.");
	const yes = await pressed(0, lend);
	assert.deepEqual(yes.status, [200, 409]);
	assert.deepEqual(lent, [[MAIN, "shop-main", { what: "screenshots of three pages", span: 80 * MIN }, `card:wA:W1:${new Date(NOW + MIN).toISOString()}`]]);
	assert.match(yes.sent[0]!, /The boss chose "Yes, take it now".* It is yours\./);
	assert.match((await pressed(1, lend)).sent[0]!, /The boss chose "After lunch"/);
	assert.equal(lent.length, 1);
	assert.match((await pressed(0, async () => undefined)).sent[0]!, /sb recorded no loan of his Mac/);
});

test("the dialog of call_tower: the first option lends it, from whichever door, once; another answer does not", async () => {
	const lent: unknown[] = [], ops = startAsks({ slot: { dir: scratch("asks") }, now: () => NOW, watch: () => undefined, log: () => {}, lend: (who, ask, yes) => void lent.push([who.session, ask, yes]) });
	const ask = async (r: Record<string, unknown>) => (await ops.reply(r as unknown as Request))!;
	const open = async (mac?: string, options = ["Yes, take it now", "Not now"]) => (await ask({ cmd: "ask-open", session: "m1", name: "shop", ask: { subject: "May I?", questions: [{ question: "May I?", options }], ...(mac ? { mac } : {}) } })) as { ok: boolean; ask: { id: string; digest: string } };
	const answer = (q: { ask: { id: string; digest: string } }, reply: unknown, by: "terminal" | "phone", n = "a") => by === "phone" ? ops.answer(q.ask.id, { answerId: n.repeat(16), digest: q.ask.digest, replies: [reply] }, true) : ask({ cmd: "ask-answer", id: q.ask.id, answerId: n.repeat(16), digest: q.ask.digest, replies: [reply], by });
	const one = await open("80m shots");
	await answer(one, { choices: [0] }, "phone"); await answer(one, { choices: [0] }, "phone"); await answer(one, { choices: [0] }, "terminal", "b");
	assert.deepEqual(lent, [["m1", { what: "shots", span: 80 * MIN }, `ask:${one.ask.id}`]]);
	await answer(await open("80m shots"), { choices: [1] }, "terminal"); await answer(await open("80m shots"), { text: "yes, in an hour" }, "terminal"); await answer(await open(), { choices: [0] }, "terminal");
	assert.equal(lent.length, 1);
	assert.equal((await open("shots")).ok, false);
	assert.equal((await open("80m shots", ["Not now", "Yes"])).ok, false, "an option of the agent's never lends");
	ops.stop();
	assert.throws(() => bossOf({ question: "May I?", options: ["Yes", "No"], mac: "shots" }), /^Error: boss\.mac: mac is about how long/);
	assert.match(withBoss("m", bossOf({ question: "May I?", mac: "80m shots" })), /For the boss: May I\?\nThis borrows his Mac: a choice card with mac "80m shots"/);
});

test("the dialog in the pane: sb puts its own option that lends first, in his language, and the agent's after it", async () => {
	const drawn: string[][] = [], asked: unknown[] = [];
	const draw = async (locale: string, options?: string[], pick = 0) => {
		const kit = { pi: { events: { on: () => () => {}, emit() {} } }, cfg: { env: { LANG: locale }, now: () => NOW, face: { every: () => () => {} } }, s: { autoOn: () => false, branch: () => [] }, guiDir: scratch("dialog"), role: () => "main", me: () => "m1" };
		const asks = { open: async (a: { questions: unknown[] }) => (asked.push(a.questions), undefined), loan: async () => "It is yours." };
		const ask = createBossAsk(kit as never, { attended: () => true, remote: () => false, asks: asks as never });
		const got = await ask(bossOf({ question: "May I?", mac: "80m shots", ...(options ? { options } : {}) }), undefined, { hasUI: true, ui: { select: async (_t: string, rows: string[]) => (drawn.push(rows), rows[pick]) } } as never);
		return "text" in got ? got.text : "";
	};
	assert.match(await draw("zh_TW.UTF-8"), /It is yours\./);
	assert.match(await draw("en_US.UTF-8", ["Not now", "Yes"], 2), /The boss chose: "Yes".* His Mac is not lent to you\./);
	assert.deepEqual(drawn.map((rows) => rows.slice(0, -1)), [[LEND["zh-TW"].yes, LEND["zh-TW"].no], ["Yes, take it now", "Not now", "Yes"]]);
	assert.deepEqual(asked[0], [{ question: "The boss decides: May I?", options: ["可以，現在就用", "現在不行"] }]);
});

/** A server's loans over its own files, with the sessions the test names. */
function kept(sessions: { id: string; pid?: number; name?: string }[]) {
	const stateDir = scratch("kept"), slot = { stateDir, dir: stateDir, primary: true } as Slot, clock = { at: NOW };
	const loans = startLoans({ slot, env: { LANG: "en_US" }, now: () => clock.at, log: () => {}, sessions: async () => sessions as never, alive: () => true, startedLater: async () => "start", banner: () => {} });
	return { stateDir, slot, clock, loans, lend: async (words: string) => (await loans.reply({ cmd: "loan", op: "lend", session: MAIN, what: "shots", span: 30 * MIN, words } as never))! };
}
test("his own words on a question or a wait card that asked for his Mac lend it; on another card, or as a pressed option, they do not", async () => {
	const k = kept([{ id: MAIN, name: "shop-main" }]), ops = startAsks({ slot: k.slot, now: () => k.clock.at, watch: () => undefined, log: () => {} });
	const answer = async (question: string, options: string[], reply: unknown, mac?: string) => {
		const { ask: q } = (await ops.reply({ cmd: "ask-open", session: MAIN, name: "shop", ask: { subject: question, questions: [{ question, options }], ...(mac ? { mac } : {}) } } as never)) as unknown as { ask: { id: string; digest: string } };
		await ops.reply({ cmd: "ask-answer", id: q.id, answerId: "a".repeat(16), digest: q.digest, replies: [reply], by: "terminal" } as never);
	};
	await answer("Shall I push?", ["Yes", "No"], { text: "好，推吧" });
	await answer("May I?", [LEND.en.yes, "Not now"], { choices: [1] }, "80m shots");
	await answer("May I?", [LEND.en.yes, "Not now"], { text: "可以，你用到三點" }, "80m shots");
	assert.match(String((await k.lend("好，推吧")).error), /did not ask for his Mac/);
	assert.match(String((await k.lend("Not now")).error), /did not ask for his Mac/);
	assert.match(String((await k.lend("你用到三點")).error), /only a part/);
	assert.equal((await k.lend("可以，你用到三點")).ok, true);
	ops.stop();

	const c = kept([{ id: MAIN, name: "shop-main" }]), log = { line() {}, hide() {} }, sent: string[] = [];
	await memoryTool({ slot: c.slot, workspace: "wA", run: "r1", now: () => NOW, bossEvents: () => [], session: async (q: string) => ({ id: q, name: q }), log, intercomEvents: () => [{ id: "e1", from: { id: MAIN, name: "shop-main" } }], raiser: async () => ({ id: MAIN, name: "shop-main", role: "main" }), locale: () => "en" } as never, card);
	await waitReply({ slot: c.slot, now: () => NOW, log, locale: "en", live: async () => true, send: async (_to, text) => (sent.push(text), { status: "sent" }), boss: () => {} }, "wA", { id: "W1", text: "可以，三點前還我" }, "phone");
	assert.match(sent[0]!, /可以，三點前還我.*turn lend .*--words "his whole answer"/);
	assert.equal((await c.lend("可以，三點前還我")).ok, true);
	assert.equal(readLoan(c.stateDir).loan!.words, "可以，三點前還我");
});

test("a live rotation that is slow to be accepted: the new session has the loan, by the record the old one left", async () => {
	const sessions = [{ id: MAIN, pid: 4242, name: "shop-main" }], k = kept(sessions), file = join(k.stateDir, `2027_${MAIN}.jsonl`), next = "5f1c9a20-1111-4222-8333-444455556666";
	mkdirSync(rolesDir(k.stateDir), { recursive: true });
	writeFileSync(recordPath(k.stateDir, file), JSON.stringify({ role: "main", pane: "p", tab: "t", workspace: "wA", file, at: NOW }));
	assert.match((await k.loans.open({ session: MAIN }, { what: "shots", span: 30 * MIN }, "ask:1"))!, /is lent to you/);
	targetRecord(k.stateDir, { transferId: "x", from: { id: MAIN, file }, runs: [], handoff: "", monitor: false, pane: "p", tab: "t", workspace: "wA", count: 0 } as unknown as LiveAttempt, join(k.stateDir, `2027_${next}.jsonl`), next);
	sessions[0] = { id: next, pid: 4242, name: "shop-main" };
	for (let i = 0; i < 6; i++) { k.clock.at += MIN; await k.loans.tick([]); }
	assert.deepEqual([k.loans.view()!.who.session, k.loans.view()!.ended], [next, undefined]);
});

test("turn lend and turn back ask the server for the session, a subagent's for its main; without a server nothing is recorded", async () => {
	const asked: unknown[] = [], out: string[] = [], err: string[] = [], stateDir = scratch("cli");
	const run = (argv: string[], env: NodeJS.ProcessEnv = { PI_INTERCOM_SESSION_ID: "m1" }, reply: unknown = { ok: true, text: "noted" }) => runTurn(argv, { stateDir, env, now: () => NOW, out: (t) => void out.push(t), err: (t) => void err.push(t), call: async (r) => (asked.push(r), reply as never) });
	assert.deepEqual([await run(["lend", "--what", "shots", "--est", "80m", "--words", "可以"]), await run(["lend", "--by", "30m"], { PI_SUBAGENT_ID: "s1", PI_INTERCOM_SESSION_ID: "s1", SB_TOP_SESSION: "m1" }), await run(["back"])], [0, 0, 0]);
	assert.deepEqual(asked, [{ cmd: "loan", session: "m1", op: "lend", what: "shots", span: 80 * MIN, words: "可以" }, { cmd: "loan", session: "m1", op: "later", by: 30 * MIN }, { cmd: "loan", session: "m1", op: "back" }]);
	for (const bad of [["lend"], ["lend", "--what", "x", "--est", "80m"], ["lend", "--by", "soon"], ["lend", "--by", "3m", "--until", "16:00"], ["back", "--by", "3m"]]) assert.equal(await run(bad), 2, bad.join(" "));
	assert.deepEqual([asked.length, await run(["back"], undefined, null)], [3, 1]);
	assert.match(err.at(-1)!, /nothing was recorded/);
	assert.equal(await run(["back"], undefined, { ok: false, error: "his Mac is not lent to you now" }), 1);
});

test("the status of a screen line says to whom his Mac is lent, and that of another line says nothing", () => {
	const stateDir = scratch("status"), look = (name: string) => lineText(lineOf(stateDir, name, {}, () => NOW).look(), [], NOW, () => undefined);
	assert.ok(!look("mac-browser").includes("lent"));
	writeFileSync(loanFileOf(stateDir), JSON.stringify({ v: 1, then: [], loan: { id: "l1", who: { session: "m1", name: "shop" }, what: "shots", since: NOW, from: NOW, span: MIN, yes: "ask:1" } }));
	assert.match(look("mac-browser"), /the boss's Mac is lent to shop for «shots»/);
	assert.ok(!look("box2").includes("lent"));
});

test("joining a screen line says how to borrow his Mac, and nothing once it is lent to that session or its main", async () => {
	const stateDir = scratch("join"), joined = async (line: string, session: string, more: NodeJS.ProcessEnv = {}) => {
		const out: string[] = [];
		assert.equal(await runTurn(["join", "--line", line, "--what", session, "--est", "5m"], { stateDir, cwd: stateDir, env: { PI_INTERCOM_SESSION_ID: session, ...more }, now: () => NOW, out: (t) => void out.push(t), err: () => {} }), 0);
		return out.join("");
	};
	assert.match(await joined("mac-browser", "m1"), /ask him with call_tower boss\.mac/);
	assert.ok(!(await joined("box2", "m1")).includes("boss.mac"));
	writeFileSync(loanFileOf(stateDir), JSON.stringify({ v: 1, then: [], loan: { id: "l1", who: { session: "m2", name: "shop" }, what: "shots", since: NOW, from: NOW, span: MIN, yes: "ask:1" } }));
	assert.ok(!(await joined("mac-browser", "m2")).includes("boss.mac"));
	assert.ok(!(await joined("mac-browser", "s3", { SB_TOP_SESSION: "m2" })).includes("boss.mac"));
	assert.match(await joined("mac-browser", "m4"), /lent to shop for «shots»\. This line is the boss's screen/);
});

test("turn run on a screen line, and the end of each turn there, say in one line how the loan stands", async () => {
	const stateDir = scratch("run"), env = { PI_INTERCOM_SESSION_ID: "m1" }, loan = { id: "l1", who: { session: "m1", name: "shop" }, what: "shots", since: NOW, from: NOW, span: MIN, until: NOW + 30 * MIN, yes: "ask:1" };
	const put = (over: object) => writeFileSync(loanFileOf(stateDir), JSON.stringify({ v: 1, then: [], loan: { ...loan, ...over } }));
	const turn = async (argv: string[], who: NodeJS.ProcessEnv = env) => { const said: string[] = []; await runTurn(argv, { stateDir, cwd: stateDir, env: { ...process.env, ...who }, now: () => NOW, out: (t) => void said.push(t), err: (t) => void said.push(t), call: async () => null as never }); return said.join("").split("\n").filter((l) => /Mac/.test(l)); };
	const run = (who?: NodeJS.ProcessEnv, line = "mac-browser") => turn(["run", "--line", line, "--what", "shots", "--est", "1m", "--", process.execPath, "-e", "0"], who);
	assert.match((await run()).join(), /ask him with call_tower boss\.mac/);
	put({});
	const [start, end, ...more] = await run();
	assert.match(start!, /^sb: the boss's Mac is yours until about \d\d:\d\d; `.* turn back` when you are done$/);
	assert.match(end!, /is yours until about .* next turn within 5 minutes/);
	assert.equal(more.length, 0);
	assert.deepEqual(await run(undefined, "box2"), []);
	assert.equal((await run({ PI_INTERCOM_SESSION_ID: "s9", SB_TOP_SESSION: "m1" })).length, 2, "a subagent's turn is its main's");
	await turn(["join", "--line", "mac-browser", "--what", "uat", "--est", "5m"]);
	assert.match((await turn(["start"])).join(), /is yours until/);
	assert.match((await turn(["end"])).join(), /next turn within 5 minutes/);
	put({ ended: { at: NOW, how: "turns-done" } });
	assert.match((await run()).join(), /the loan of the boss's Mac is over: ask again/);
});

const HOST = "box.tail1.ts.net:8443", LOGIN = "me@example.com";
test("his page and his paired phone see the loan and end it; the notices are a paired phone's alone; an operated box's view has neither", async () => {
	const loan: Loan = { id: "l1", who: { session: "m1", name: "shop" }, what: "shots", since: 1, ended: { at: 5, how: "turns-done" } };
	let now: Loan | undefined = loan, gui!: Gui;
	const push = createPush({ stateDir: scratch("push"), now: () => NOW, log: () => {}, paired: () => gui.access.devices.list().map((x) => x.id), transport: async () => new Response(null, { status: 201 }) }), broken = { on: false }, fails = <A extends unknown[], R>(fn: (...a: A) => R) => (...a: A): R => { if (broken.on) throw new Error("no space left on the disk"); return fn(...a); };
	gui = await startGui({ read: async (): Promise<Net> => ({ bases: [], ...(now ? { loan: now } : {}) }), dir: bundle, pollMs: 20, loan: (json) => (json.id === now?.id && json.at === now?.ended?.at ? ((now = undefined), true) : false), push: { ...push, read: fails(push.read), on: fails(push.on), off: fails(push.off) } });
	guis.push(gui);
	gui.access.enable({ host: HOST, login: LOGIN });
	const tailnet = { host: HOST, "tailscale-user-login": LOGIN, "x-forwarded-for": "100.87.7.97" };
	const get = async (port: number, path: string, method: string, headers: Record<string, string>, data?: string) => ((await once(request({ host: "127.0.0.1", port, path: `/${gui.token}/${path}`, method, agent: false, headers }).end(data), "response")) as [IncomingMessage])[0];
	const paired = await get(gui.remotePort, `pair/${gui.access.pair()}`, "GET", tailnet);
	paired.resume();
	const cookie = String(paired.headers["set-cookie"]).split(";")[0]!;
	const api = async (door: "page" | "phone", method: "GET" | "POST", path: string, body?: unknown, over: Record<string, string> = {}) => {
		const local = door === "page", data = body === undefined ? undefined : JSON.stringify(body);
		const res = await get(local ? gui.port : gui.remotePort, `api/${path}`, method, { ...(local ? { host: `127.0.0.1:${gui.port}` } : { ...tailnet, cookie }), ...(data === undefined ? {} : { origin: local ? `http://127.0.0.1:${gui.port}` : `https://${HOST}`, "content-type": "application/json", "x-sb-csrf": gui.csrf }), ...over }, data);
		let text = "";
		for await (const chunk of res.setEncoding("utf8")) text += chunk;
		return { status: res.statusCode, body: JSON.parse(text) as Record<string, unknown> };
	};
	const snapshot = async (port: number, headers: Record<string, string>): Promise<Net> => {
		const res = await get(port, "events", "GET", headers);
		let text = "";
		for await (const chunk of res.setEncoding("utf8")) { text += chunk; const data = /(?:^|\n\n)data: (.*)\n\n/.exec(text)?.[1]; if (data) return (res.destroy(), JSON.parse(data) as Net); }
		throw new Error("no snapshot");
	};
	assert.deepEqual([(await snapshot(gui.port, { host: `127.0.0.1:${gui.port}` })).loan, (await snapshot(gui.remotePort, { ...tailnet, cookie })).loan], [loan, loan]);
	assert.equal(sliceNet({ bases: [], loan }, { box: true, has: () => true }).loan, undefined);

	for (const [method, path] of [["GET", "push"], ["POST", "push/on"], ["POST", "push/off"]] as const) {
		const got = await api("page", method, path, method === "POST" ? {} : undefined);
		assert.deepEqual([got.status, got.body.error], [403, "local_only"], path);
	}
	const first = await api("phone", "GET", "push");
	assert.deepEqual([first.status, first.body.on, typeof first.body.key], [200, false, "string"]);
	const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/x", keys: { p256dh: first.body.key, auth: "BTBZMqHH6r4Tts7J_aSIgg" } };
	assert.deepEqual(await api("phone", "POST", "push/on", sub), { status: 200, body: { on: true } });
	assert.equal((await api("phone", "POST", "push/on", { ...sub, endpoint: "https://example.org/x" })).body.error, "bad_request");
	assert.equal((await api("phone", "POST", "push/on", sub, { "x-sb-csrf": "no" })).body.error, "csrf");
	assert.deepEqual((await api("phone", "GET", "push")).body, { key: first.body.key, on: true });
	assert.deepEqual(await api("phone", "POST", "push/off", {}), { status: 200, body: { on: false } });

	broken.on = true;
	for (const [method, path] of [["GET", "push"], ["POST", "push/on"], ["POST", "push/off"]] as const) assert.deepEqual(((r) => [r.status, r.body.error])(await api("phone", method, path, method === "POST" ? sub : undefined)), [500, "internal"], path);

	assert.deepEqual(await api("phone", "POST", "loan/seen", { id: "l1", at: 4 }), { status: 200, body: { done: false } });
	assert.deepEqual(await api("phone", "POST", "loan/seen", { id: "l1", at: 5 }), { status: 200, body: { done: true } });
	assert.deepEqual(await api("page", "POST", "loan/seen", { id: "l1", at: 5 }), { status: 200, body: { done: false } });
	assert.equal((await api("page", "POST", "loan/open", {})).status, 404);
});

test("the running server: his yes in the dialog opens it, given back he is told once, a restarted server tells nothing again, and his look at the page ends it", async () => {
	const world = new World(), banners: string[][] = [], over = { options: { loans: { banner: (...a: [string, string]) => void banners.push(a) } } };
	worlds.push(world);
	await world.agent({ id: "main-1", pane: "wA:p1", tab: "wA:t1" }).start();
	const one = await startHosted(world, over), { ask: q } = (await one.ask("ask-open", { session: "main-1", name: "shop", ask: { subject: "May I?", questions: [{ question: "May I?", options: [LEND.en.yes, "No"] }], mac: "80m shots" } })) as unknown as { ask: { id: string; digest: string } };
	assert.equal((await one.ask("ask-answer", { id: q.id, answerId: "a".repeat(16), digest: q.digest, replies: [{ choices: [0] }], by: "terminal" })).ok, true);
	assert.match(String((await one.ask("loan", { op: "mine", session: "main-1" })).text), /^The boss's Mac is lent to you for «shots»/);
	assert.equal((await one.ask("loan", { op: "back", session: "main-1" })).ok, true);
	await until(() => banners.length === 1, "the notice that his Mac is free", 20_000);
	const { id, ended } = readLoan(world.stateDir).loan!;
	assert.equal(ended?.how, "given-back");
	await one.stop();
	const two = await startHosted(world, over);
	assert.deepEqual((await two.post("loan/seen", { id, at: ended!.at })).body, { done: true });
	assert.deepEqual([readLoan(world.stateDir).loan, banners.length], [undefined, 1]);
});
