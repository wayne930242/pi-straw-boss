import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { get, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { ENDING as SERVER_ENDING, MAX_TEXT } from "../src/control.ts";
import { withPending } from "../src/ask.ts";
import { createHub, type Hub, type Target } from "../src/dialogs.ts";
import { startGui, type Gui } from "../src/gui.ts";
import { HerdrError } from "../src/herdr.ts";
import { createApproval } from "../src/link/approval.ts";
import { ACTIONS, HERE_ONLY } from "../src/link/request.ts";
import { canonical } from "../src/history.ts";
import type { Editor } from "../src/probe.ts";
import { lineMac } from "../src/runs.ts";
import { timedParts } from "../src/watch.ts";
import type { Found, Net, Ref } from "../src/net.ts";
import { type Dialog, linkRequest } from "../src/owners.ts";
import { REGISTER } from "../src/bridge.ts";
import { blocked, ENDING as PAGE_ENDING, MAX_TEXT as PAGE_MAX, settle } from "../gui/composer.ts";
import { assistant, call as toolCall, header, lines, user } from "./sessions.ts";

const scratch = mkdtempSync(join(tmpdir(), "psb-control-test-"));
mkdirSync(join(scratch, "bundle"));
writeFileSync(join(scratch, "bundle", "index.html"), "<!doctype html><html><head><title>Straw Net</title></head><body></body></html>");
const running: Gui[] = [];
after(async () => {
	await Promise.all(running.map((g) => g.stop()));
	rmSync(scratch, { recursive: true, force: true });
});

const FILE = "/s/2026_sess-1.jsonl";
interface Pane { pane_id: string; agent?: string; agent_status?: string; agent_session?: { value: string }; tokens?: Record<string, string> }
/** A server with one live session (sess-1 in pane wA:p1) and a fake Herdr socket that records every call. */
async function setup({ pane = {}, found = {}, fail, link, plain }: { plain?: (id: string) => { pane: string; terminal: string } | undefined; pane?: Partial<Pane>; found?: Partial<Found>; fail?: (method: string) => Error | undefined; link?: import("../src/control.ts").LinkPort } = {}) {
	const calls: [string, Record<string, unknown>][] = [];
	let hold: Promise<void> | undefined;
	const state: Pane = { pane_id: "wA:p1", agent: "pi", agent_status: "idle", agent_session: { value: FILE }, ...pane };
	const call = async (method: string, params: Record<string, unknown>) => {
		calls.push([method, params]);
		const error = fail?.(method);
		if (error) throw error;
		if (method === "pane.get") return { pane: state };
		await hold;
		return {};
	};
	const lookup = (key: string): Found | undefined => (key === "sess-1" ? { key, base: "wA", name: "billing", role: "main", file: FILE, pane: "wA:p1", live: true, ...found } : undefined);
	const gui = await startGui({ read: async () => ({ bases: [] }), net: { lookup, workspace: () => [], ...(plain && { plain }) }, call, link, dir: join(scratch, "bundle"), pollMs: 50 });
	running.push(gui);
	return { gui, calls, state, typed: () => calls.filter(([m]) => m !== "pane.get"), holdWith: (p: Promise<void>) => (hold = p) };
}
/** One request with the page's own headers unless told otherwise. */
function send(gui: Gui, path: string, body: unknown, headers: Record<string, string | undefined> = {}, method = "POST") {
	const data = typeof body === "string" ? body : JSON.stringify(body);
	const all: Record<string, string> = Object.fromEntries(Object.entries({ host: `127.0.0.1:${gui.port}`, origin: `http://127.0.0.1:${gui.port}`, "sec-fetch-site": "same-origin", "content-type": "application/json", "x-sb-csrf": gui.csrf, "content-length": String(Buffer.byteLength(data)), ...headers }).filter((e): e is [string, string] => e[1] !== undefined));
	return new Promise<{ status: number; body: { accepted?: boolean; error?: string; reason?: string; url?: string; rows?: string[]; text?: string } }>((resolve, reject) => {
		const req = request({ host: "127.0.0.1", port: gui.port, path: `/${gui.token}/api/${path}`, method, headers: all, agent: false }, (res) => {
			let text = "";
			// A refusal before the API (token, Host) is plain text.
			res.on("data", (c) => (text += c)).on("end", () => resolve({ status: res.statusCode!, body: /^application\/json/.test(String(res.headers["content-type"])) ? JSON.parse(text) : {} }));
		});
		req.on("error", reject).end(method === "GET" ? undefined : data);
	});
}
const input = (gui: Gui, text: string, as = "send", extra: Record<string, unknown> = {}) => send(gui, "sessions/sess-1/input", { text, as, ...extra });

const HOST = "box.tail1.ts.net:8443", LOGIN = "me@example.com";
/** A device paired to `gui` through its remote listener, as tailscale serve forwards it: `post` is a write from its page. */
async function paired(gui: Gui) {
	const tailnet = { host: HOST, "tailscale-user-login": LOGIN, "x-forwarded-for": "100.87.7.97" };
	gui.access.enable({ host: HOST, login: LOGIN });
	const ask = (path: string, headers: Record<string, string>, method: string, payload?: unknown) => new Promise<{ status: number; headers: Record<string, unknown>; body: { error?: string; reason?: string; outcome?: string; text?: string; accepted?: boolean } }>((resolve, reject) => {
		const data = payload === undefined ? "{}" : JSON.stringify(payload);
		const req = request({ host: "127.0.0.1", port: gui.remotePort, path, method, headers: { ...headers, ...(method === "POST" ? { "content-length": String(Buffer.byteLength(data)) } : {}) }, agent: false }, (res) => {
			let text = "";
			res.on("data", (c) => (text += c)).on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: /^application\/json/.test(String(res.headers["content-type"])) ? JSON.parse(text) : {} }));
		});
		req.on("error", reject).end(method === "POST" ? data : undefined);
	});
	const cookie = String((await ask(`/${gui.token}/pair/${gui.access.pair()}`, tailnet, "GET")).headers["set-cookie"]).split(";")[0]!;
	return { cookie, post: (path: string, payload?: unknown) => ask(`/${gui.token}/api/${path}`, { ...tailnet, cookie, origin: `https://${HOST}`, "content-type": "application/json", "x-sb-csrf": gui.csrf }, "POST", payload) };
}

test("send types the text with agent.prompt on the session's pane; a follow-up while it works uses Alt+Enter, while idle a prompt", async () => {
	const { gui, typed, state } = await setup();
	assert.deepEqual((await input(gui, "hello\r\nthere")).body, { accepted: true });
	assert.deepEqual((await input(gui, "later", "followUp")).body, { accepted: true }, "idle: a follow-up is just a prompt");
	state.agent_status = "working";
	assert.equal((await input(gui, "steer me")).status, 200);
	assert.equal((await input(gui, "after the task", "followUp")).status, 200);
	assert.deepEqual(typed().map(([m, p]) => [m, p.target ?? p.pane_id, p.text, p.keys]), [
		["agent.prompt", "wA:p1", "hello\nthere", undefined],
		["agent.prompt", "wA:p1", "later", undefined],
		["agent.prompt", "wA:p1", "steer me", undefined],
		["pane.send_input", "wA:p1", "after the task", ["alt+enter"]],
	], "CRLF becomes LF, and the text goes out exactly once each");
});

test("a session waiting on a dialog, a pane that left pi, and a pane reused by another session get nothing typed", async () => {
	for (const [pane, error] of [[{ agent_status: "blocked" }, "blocked"], [{ agent: "shell" }, "not_pi"], [{ agent_session: { value: "/s/2026_other.jsonl" } }, "moved"], [{ tokens: { sb_closing: "1" } }, "closing"]] as const) {
		const { gui, typed } = await setup({ pane });
		const r = await input(gui, "hi");
		if (error === "closing") assert.equal(r.body.reason, "This tab is closing, so nothing was sent.");
		assert.deepEqual([r.status, r.body.error], [409, error]);
		assert.deepEqual(typed(), [], `${error}: nothing typed`);
	}
	const gone = await setup({ found: { live: false } });
	assert.deepEqual([(await input(gone.gui, "hi")).status, gone.calls.length], [409, 0], "a key that left the net does not reach Herdr");
	assert.equal((await send(gone.gui, "sessions/nobody/input", { text: "hi", as: "send" })).status, 404);
});

test("Stop sends Escape alone with no mirror, never Ctrl+C or Ctrl+D; any other key needs the pad's form", async () => {
	const { gui, typed, state } = await setup();
	for (const keys of [["ctrl+c"], ["ctrl+d"], ["esc", "ctrl+c"], [], ["x"], ["up", "enter"], ["enter"], ["down", "enter"], ["esc", "esc"], Array(17).fill("esc"), "esc"]) assert.equal((await send(gui, "sessions/sess-1/keys", { keys })).status, 400, JSON.stringify(keys));
	state.agent_status = "working";
	assert.equal((await send(gui, "sessions/sess-1/keys", { keys: ["esc"] })).status, 200);
	state.agent_status = "blocked";
	assert.equal((await send(gui, "sessions/sess-1/keys", { keys: ["esc"] })).status, 200, "also while it waits on a dialog");
	assert.equal((await send(gui, "sessions/sess-1/focus", {})).status, 200);
	assert.deepEqual(typed().map(([m, p]) => [m, p.keys ?? p.target]), [["pane.send_input", ["esc"]], ["pane.send_input", ["esc"]], ["agent.focus", "wA:p1"]]);
});

/** What a bridge tells of an editor: a `line` (HASHED) becomes the MAC of that line under the nonce the server gave, and only with one. */
const told = (e: Editor | undefined, nonce?: string): Editor | undefined => (e && "line" in e ? { editor: e.editor, ...(nonce && { mac: lineMac(nonce, (e as { line: string }).line) }) } : e);

/** A server with a mirror on sess-1, whose session file is `entries`, the hub's dialog `target` and editor check `editor`, and a stream that said hello. */
async function padded({ entries = [header(), user("u1", null, "go")] as unknown[], editor = { editor: "empty" } as Editor | undefined, answerable = false, copy = undefined as string | undefined, choices = [{ label: "A" }, { label: "Put it in my prompt", next: "terminal" as const }] as { label: string; next?: "terminal" | "pane" }[], outcome = "accepted" } = {}) {
	const path = join(scratch, `pad-${Math.random().toString(36).slice(2)}_sess-1.jsonl`);
	writeFileSync(path, lines(entries));
	const file = canonical(path)!, calls: [string, Record<string, unknown>][] = [], w = { editor, answerable, answered: false, status: "idle", probes: 0, nonces: [] as (string | undefined)[], moveDuringProbe: false, moved: false, armed: false, afterProbe: false, opens: undefined as (() => void) | undefined, relayedRequest: false, at: false, asked: [] as (string | undefined)[], lookups: 0, allow: 1, pulls: [] as string[], onBegin: undefined as (() => void) | undefined };
	const call = async (method: string, params: Record<string, unknown>) => {
		calls.push([method, { ...params, ...(method === "pane.send_input" && { at: Date.now() }) }]);
		if (method === "pane.get" && w.armed) {
			w.armed = false;
			w.opens?.();
		}
		if (method === "pane.get") return { pane: { pane_id: "wA:p1", agent: "pi", agent_status: w.status, agent_session: { value: w.moved ? "/s/other_sess-9.jsonl" : file } } };
		if (method === "pane.layout") return { layout: { panes: [{ pane_id: "wA:p1", rect: { width: 40 } }] } };
		return method === "pane.read" ? { read: { text: "pi\r\n> " } } : {};
	};
	const target = { from: "S", bridgeId: "B", answer: { dialog: "d1", digest: "a".repeat(64), select: { title: "T", choices, ...(copy ? { copy } : {}) } } } as Target;
	const hub = { running: true, me: "G", start() {}, stop() {}, receive() {}, relayed: () => ({ dialogsOf: () => undefined, merge: () => ({ callId: "", tool: "" }) }), has: (_key: string, owner: string, at?: { pane?: string; file?: string }) => (w.asked.push(at?.pane), true) && w.relayedRequest && owner === "straw-link-request" && (!w.at || (at?.pane === "wA:p1" && at?.file === file)), replay: () => undefined, ended: () => undefined, send: async () => (w.answered ? ((w.answerable = false), { status: 200, body: { outcome } }) : { status: 200, body: {} }), target: () => (w.answerable ? target : undefined), probe: async (_key: string, nonce?: string) => (w.probes++, w.nonces.push(nonce), (w.moved = w.moveDuringProbe), (w.armed = w.afterProbe), told(w.editor, nonce)), pull: async (_key: string, step: string) => (w.pulls.push(step), step === "begin" ? (w.onBegin?.(), { pending: true, ticket: "T" }) : { text: "queued text" }) };
	// With `w.at`, only the first `w.allow` lookups after `w.lookups` was reset find the session: whatever reads it later (the guard, in the old code) gets nothing.
	const lookup = (key: string): Found | undefined => (key === "sess-1" && !(w.at && w.lookups++ >= w.allow) ? { key, base: "wA", name: "billing", role: "main", file, pane: "wA:p1", live: true } : undefined);
	const gui = await startGui({ read: async () => ({ bases: [] }), net: { lookup, workspace: () => [] }, call, hub: hub as unknown as Hub, dir: join(scratch, "bundle"), pollMs: 50 });
	running.push(gui);
	const events: string[] = [];
	const req = get(`${gui.url}events`, { headers: { host: `127.0.0.1:${gui.port}` } }, (res) => res.setEncoding("utf8").on("data", (c: string) => events.push(c)));
	const wait = async (what: () => boolean) => { for (let i = 0; i < 100 && !what(); i++) await new Promise((r) => setTimeout(r, 20)); assert.ok(what()); };
	await wait(() => events.join("").includes("event: hello"));
	const stream = /"stream":"([0-9a-f]+)"/.exec(events.join(""))![1]!;
	const sentKeys = () => calls.filter(([m]) => m === "pane.send_input").map(([, p]) => p.keys);
	// (each send_input is recorded with the time Herdr got it)
	return { gui, w, path, calls, stream, events, wait, sentKeys, close: () => req.destroy(), key: (key: string, extra: Record<string, unknown> = {}) => send(gui, "sessions/sess-1/keys", { key, stream, ...extra }), attach: async () => (assert.equal((await send(gui, "sessions/sess-1/mirror", { stream, on: true })).status, 200), await wait(() => events.join("").includes("event: mirror"))) };
}

test("the pad: one key per request, only with this page's mirror attached and current, and exactly that key reaches Herdr", async () => {
	const p = await padded();
	assert.equal((await p.key("up")).body.error, "no_mirror", "before the mirror is attached");
	await p.attach();
	assert.equal((await p.key("up", { stream: "f".repeat(32) })).body.error, "no_mirror", "another stream");
	// A desktop's chords go (keys.test.ts); a letter alone, Ctrl+Z, and anything Herdr would read otherwise never do.
	for (const k of ["a", "/", "!", "ctrl+z", "ctrl+shift+a", "meta+v", "alt+up"]) assert.equal((await p.key(k)).status, 400, k);
	assert.equal((await send(p.gui, "sessions/sess-1/keys", { keys: ["up"], stream: p.stream })).status, 400, "the old form carries only Stop's Escape");
	assert.equal((await p.key("up", { keys: ["enter"] })).status, 400, "one key per request");
	for (const k of ["up", "down", "tab", "3"]) assert.deepEqual((await p.key(k)).body, { accepted: true });
	assert.deepEqual(p.sentKeys(), [["up"], ["down"], ["tab"], ["3"]], "exactly pane.send_input {keys: [key]}");
	assert.deepEqual((await p.key("pagedown")).body, { accepted: true });
	assert.deepEqual(p.calls.filter(([m]) => m === "pane.send_text"), [["pane.send_text", { pane_id: "wA:p1", text: "\x1b[6~" }]], "a key Herdr cannot name goes as its fixed sequence");
	assert.deepEqual((await p.key("enter")).body, { accepted: true }, "an empty editor: Enter goes");
	await new Promise((r) => setTimeout(r, 1000)); // a fresh second
	let ok = 0, last = await p.key("down");
	for (; last.status === 200 && ok < 9; last = await p.key("down")) ok++;
	assert.deepEqual([ok, last.status, last.body.error], [8, 429, "rate"], "8 keys a second");
	assert.equal((await send(p.gui, "sessions/sess-1/mirror", { stream: p.stream, on: false })).status, 200);
	await new Promise((r) => setTimeout(r, 1100));
	assert.equal((await p.key("down")).body.error, "no_mirror", "detached");
	p.close();
});

test("the pad: up recalls /reload, then Enter needs the confirm that names it; an unread editor and a slash command need theirs", async () => {
	const p = await padded();
	await p.attach();
	assert.equal((await p.key("up")).status, 200);
	p.w.editor = { editor: "text", ending: "reload" };
	const asked = await p.key("enter");
	assert.deepEqual([asked.status, asked.body.error, (asked.body as { confirm?: string }).confirm], [409, "confirm", "reload"]);
	assert.match(String(asked.body.reason), /\/reload/);
	assert.equal((await p.key("enter", { confirmed: true })).status, 409);
	assert.equal((await p.key("enter", { confirmed: "reload" })).status, 200);
	p.w.editor = undefined;
	assert.equal(((await p.key("enter")).body as { confirm?: string }).confirm, "unread", "no bridge, or no answer in 1 s");
	p.w.editor = { editor: "command" };
	assert.equal(((await p.key("enter")).body as { confirm?: string }).confirm, "command");
	assert.deepEqual(p.sentKeys(), [["up"], ["enter"]], "nothing unconfirmed reached Herdr");
	p.w.editor = { editor: "empty" };
	p.w.moveDuringProbe = true; // the pane switched to another session file while the bridge answered
	assert.equal((await p.key("enter")).body.error, "moved");
	assert.deepEqual(p.sentKeys(), [["up"], ["enter"]]);
	p.close();
});

/** The answer that puts a command in the prompt, then the page's 執行: `answerId` and the answer's body. */
async function putInPrompt(p: Awaited<ReturnType<typeof padded>>, answerId: string, choice = 1) {
	p.w.answerable = true;
	p.w.answered = true;
	return send(p.gui, "sessions/sess-1/answer", { dialog: "d1", digest: "a".repeat(64), answerId, choice });
}
const PUT = "a1b2c3d4e5f6a7b8", HASHED = (line: string) => ({ editor: "command", line }) as Editor;

test("one tap: the answer that put a command in the prompt says `run`, and Enter naming it goes with no confirm once the prompt line is that command; the grant is spent", async () => {
	const p = await padded({ copy: "npm run deploy", editor: HASHED("! npm run deploy") });
	await p.attach();
	assert.deepEqual((await putInPrompt(p, PUT)).body, { outcome: "accepted", then: { terminal: true, run: true } });
	assert.equal(((await p.key("enter")).body as { confirm?: string }).confirm, "command", "without the answer's id the confirm stands");
	const r = await p.key("enter", { run: PUT });
	assert.equal(r.status, 200);
	assert.deepEqual(p.sentKeys(), [["enter"]]);
	assert.equal((await p.key("enter", { run: PUT })).body.error, "run_unknown", "a replay is refused");
	assert.deepEqual(p.sentKeys(), [["enter"]]);
	p.close();
});

test("one tap refused: an edited prompt line sends nothing (run_changed); the answer's replay (Check again) is the same `then` but the grant is spent only once", async () => {
	const p = await padded({ copy: "npm run deploy", editor: HASHED("! npm run deploy --force") });
	await p.attach();
	const first = await putInPrompt(p, PUT);
	assert.deepEqual((await p.key("enter", { run: PUT })).body.error, "run_changed");
	assert.deepEqual(p.sentKeys(), []);
	assert.equal((await p.key("enter", { run: PUT })).body.error, "run_unknown");
	assert.equal(first.status, 200);
	p.close();
});

test("one tap: a command with no copy gets no `run`; /reload in the prompt still asks", async () => {
	const none = await padded();
	assert.deepEqual((await putInPrompt(none, PUT)).body, { outcome: "accepted", then: { terminal: true } }, "no copy: nothing to match");
	none.close();
	const p = await padded({ editor: { editor: "text", ending: "reload" } });
	await p.attach();
	await putInPrompt(p, PUT);
	const r = await p.key("enter", { run: PUT });
	assert.equal(r.body.error, "run_unknown");
	assert.deepEqual(p.sentKeys(), []);
	p.close();
});

test("one tap (OT-F002, OT-F003): a `/` copy, a pi command or a path, gets no grant and no `run`: Enter on it keeps the `command` confirm", async () => {
	for (const copy of ["/model x", "/usr/bin/x", "/reload", "rm -rf /tmp/x", "ls ./a", "cat ~/x", "ls @a"]) {
		const p = await padded({ copy, editor: { editor: "command" } });
		await p.attach();
		assert.deepEqual((await putInPrompt(p, PUT)).body, { outcome: "accepted", then: { terminal: true } }, copy);
		assert.equal((await p.key("enter", { run: PUT })).body.error, "run_unknown", copy);
		assert.equal(((await p.key("enter")).body as { confirm?: string }).confirm, "command", copy);
		assert.deepEqual(p.sentKeys(), []);
		p.close();
	}
});

test("one tap (OT-F001): a prompt line edited into text, or cleared, sends nothing on `run`; the page sees run_changed", async () => {
	for (const editor of [{ editor: "text" }, { editor: "empty" }] as Editor[]) {
		const p = await padded({ copy: "npm run deploy", editor });
		await p.attach();
		assert.equal((((await putInPrompt(p, PUT)).body as { then?: { run?: boolean } }).then)?.run, true);
		const r = await p.key("enter", { run: PUT });
		assert.equal(r.body.error, "run_changed", editor.editor);
		assert.deepEqual(p.sentKeys(), [], editor.editor);
		p.close();
	}
});

test("one tap (OT-F004): the probe of an Enter that names the grant carries the grant's nonce, one without `run` carries none", async () => {
	const p = await padded({ copy: "npm run deploy", editor: HASHED("! npm run deploy") });
	await p.attach();
	await putInPrompt(p, PUT);
	await p.key("enter");
	assert.equal((await p.key("enter", { run: PUT })).status, 200);
	assert.equal(p.w.nonces[0], undefined);
	assert.match(p.w.nonces[1]!, /^[0-9a-f]{32}$/);
	p.close();
});

test("one tap (OT-F005): only an accepted answer to a choice that says `next: terminal` leaves a grant; a pane choice, a choice with no `next`, and an answer that was not accepted leave none", async () => {
	const choices = [{ label: "A" }, { label: "Put it in my prompt", next: "terminal" as const }, { label: "Run it in a pane", next: "pane" as const }];
	const cases: [string, number, string][] = [["a pane choice", 2, "accepted"], ["a choice with no next", 0, "accepted"], ["a rejected answer", 1, "rejected"], ["a stale answer", 1, "stale"], ["an unknown outcome", 1, "unknown"]];
	for (const [what, choice, outcome] of cases) {
		const p = await padded({ copy: "npm run deploy", editor: HASHED("! npm run deploy"), choices, outcome });
		await p.attach();
		const r = await putInPrompt(p, PUT, choice);
		assert.equal((r.body as { then?: { run?: boolean } }).then?.run, undefined, `${what}: no run`);
		assert.equal((await p.key("enter", { run: PUT })).body.error, "run_unknown", `${what}: and no grant`);
		assert.deepEqual(p.sentKeys(), [], what);
		p.close();
	}
	const p = await padded({ copy: "npm run deploy", editor: HASHED("! npm run deploy"), choices });
	await p.attach();
	assert.equal(((await putInPrompt(p, PUT, 1)).body as { then?: { run?: boolean } }).then?.run, true, "the terminal choice, accepted, does");
	assert.equal((await p.key("enter", { run: PUT })).status, 200);
	p.close();
});

test("one tap: another session's answer id is unknown there (the grant is bound to its session)", async () => {
	const p = await padded({ copy: "npm run deploy", editor: HASHED("! npm run deploy") });
	await p.attach();
	await putInPrompt(p, PUT);
	assert.equal((await p.key("enter", { run: "b1b2c3d4e5f6a7b8" })).body.error, "run_unknown");
	assert.equal((await p.key("enter", { run: PUT })).status, 200, "its own is still good");
	p.close();
});

test("the pad: while the open call is secret_drop the mirror is hidden and only Escape goes; an answerable dialog takes only Escape too", async () => {
	const p = await padded({ entries: [header(), user("u1", null, "go"), assistant("a1", "u1", [toolCall("c1", "secret_drop", { label: "token" })])] });
	await p.attach();
	await p.wait(() => p.events.join("").includes('"hidden":true'));
	assert.ok(!/"set"/.test(p.events.join("")), "no rows were sent");
	for (const k of ["1", "enter", "up"]) assert.equal((await p.key(k)).body.error, "blocked", k);
	assert.equal(p.w.probes, 0);
	assert.equal((await p.key("esc")).status, 200);
	p.close();
	const q = await padded({ answerable: true });
	await q.attach();
	q.w.status = "blocked";
	assert.equal((await q.key("1")).body.error, "blocked");
	assert.equal((await q.key("esc")).status, 200);
	q.w.answerable = false;
	assert.equal((await q.key("1")).status, 200, "a dialog the page cannot answer takes digits (U7)");
	assert.deepEqual(q.sentKeys(), [["esc"], ["1"]]);
	q.close();
});

test("the pad: a second Escape within 1 s to an idle session asks first; confirmed, pi gets its pair", async () => {
	const p = await padded();
	await p.attach();
	assert.equal((await p.key("esc")).status, 200);
	const second = await p.key("esc");
	assert.deepEqual([second.status, (second.body as { confirm?: string }).confirm], [409, "double-esc"]);
	await new Promise((r) => setTimeout(r, 600));
	assert.equal((await p.key("esc", { confirmed: "double-esc" })).status, 200);
	assert.deepEqual(p.sentKeys(), [["esc"], ["esc"], ["esc"]], "the pair as two writes of one Escape");
	const [a, b] = p.calls.filter(([m]) => m === "pane.send_input").slice(-2).map(([, q]) => q.at as number);
	assert.ok(b! - a! >= 50 && b! - a! < 400, `apart, and within pi's 500 ms (${b! - a!} ms)`);
	p.close();
});

/** A server whose hub answers for sess-1 with `target`; `send` records what reached the bridge and answers with `reply`. */
async function answering({ reply = { status: 200, body: { outcome: "accepted" } } as { status: number; body: { outcome: string } } | Promise<{ status: number; body: { outcome: string } }>, pane = {} as Partial<Pane>, host = undefined as unknown, over = {} as Partial<Parameters<typeof startGui>[0]> } = {}) {
	const calls: [string, Record<string, unknown>][] = [], sent: unknown[] = [], stored = new Map<string, { status: number; body: unknown }>();
	const state: Pane = { pane_id: "wA:p1", agent: "pi", agent_status: "blocked", agent_session: { value: FILE }, ...pane };
	const call = async (method: string, params: Record<string, unknown>) => (calls.push([method, params]), method === "pane.get" ? { pane: state } : {});
	const answer = { dialog: "d1", digest: "a".repeat(64), select: { title: "T", choices: [{ label: "Run it" }, { label: "Copy", localOnly: true as const }] } };
	const hub = {
		target: { from: "S", bridgeId: "B", answer } as Target | undefined,
		running: true, me: "G", start() {}, stop() {}, receive() {}, relayed: () => ({ dialogsOf: () => undefined, merge: () => ({ callId: "", tool: "" }) }),
		has: () => false,
		replay: (id: string, key: string) => (key === "sess-1" ? stored.get(id) : undefined),
		ended: (key: string, dialog: string) => (key === "sess-1" && dialog === "d-closed" ? { status: 200, body: { outcome: "stale", by: "local" } } : undefined),
		send: async (_key: string, t: Target, a: { answerId: string }) => (sent.push({ to: t.bridgeId, ...a }), stored.set(a.answerId, await reply), reply),
		/** What a test's session says to the editor probe, and every such question. */
		editor: undefined as Editor | undefined, asked: [] as unknown[],
		probe: async (...a: unknown[]) => (hub.asked.push(a), hub.editor),
		commands: async (...a: [string, string, unknown?]) => (hub.asked.push(a), a[1] === "silent" ? undefined : [{ name: `${a[1]}x`, source: "skill" }]),
		pull: async (_key: string, step: string) => (step === "begin" ? { pending: true, ticket: "T", key: "alt+up" } : { text: "queued text" }),
	};
	const lookup = (key: string): Found | undefined => (key === "sess-1" ? { key, base: "wA", name: "billing", role: "main", file: FILE, pane: "wA:p1", live: true } : undefined);
	const gui = await startGui({ read: async () => ({ bases: [] }), net: { lookup, workspace: () => [] }, call, hub: { ...hub, target: () => hub.target } as unknown as Hub, dir: join(scratch, "bundle"), pollMs: 50, ...(host ? { operateHost: host as never } : {}), ...over });
	running.push(gui);
	return { gui, calls, sent, hub, answer, state, typed: () => calls.filter(([m]) => m !== "pane.get") };
}
const body = (extra: Record<string, unknown> = {}) => ({ dialog: "d1", digest: "a".repeat(64), answerId: "a".repeat(16), choice: 0, ...extra });

test("commands: the session's matching commands come from its bridge with no Herdr call; a prefix that is no name start is refused, and a silent session gives null", async () => {
	const { gui, calls } = await answering();
	assert.deepEqual(await send(gui, "sessions/sess-1/commands", { prefix: "re" }), { status: 200, body: { commands: [{ name: "rex", source: "skill" }] } });
	assert.deepEqual(await send(gui, "sessions/sess-1/commands", { prefix: "silent" }), { status: 200, body: { commands: null } });
	for (const prefix of ["a b", "x".repeat(65), 3, undefined]) assert.equal((await send(gui, "sessions/sess-1/commands", { prefix })).status, 400, String(prefix));
	assert.equal((await send(gui, "sessions/nope/commands", { prefix: "" })).status, 404);
	assert.deepEqual(calls, [], "no Herdr call");
});

test("answer: the bridge gets the checked answer, nothing is typed into Herdr, and the same answer again replays its outcome", async () => {
	const { gui, sent, typed, calls } = await answering();
	assert.deepEqual(await send(gui, "sessions/sess-1/answer", body()), { status: 200, body: { outcome: "accepted" } });
	assert.deepEqual(sent, [{ to: "B", id: "d1", answerId: "a".repeat(16), digest: "a".repeat(64), choice: 0 }]);
	assert.deepEqual(await send(gui, "sessions/sess-1/answer", body()), { status: 200, body: { outcome: "accepted" } });
	assert.equal(sent.length, 1, "a replay never reaches the bridge again");
	assert.deepEqual(typed(), [], "no key and no text reach Herdr");
	assert.deepEqual(calls.map(([m]) => m), ["pane.get"], "only the pane check");
});

test("answer: a page whose conversation never finishes loading holds up no answer, and is not asked again while it loads", { timeout: 60_000 }, async () => {
	const loading = Promise.withResolvers<void>();
	let asked = 0, reads = 0, next = Promise.withResolvers<void>();
	const bridge = { watch: () => ({ refresh: () => (asked++, loading.resolve(), new Promise<void>(() => {})), stop() {} }), claim: () => undefined, mirrorOpen() {}, mirrorClose() {} };
	const merge = (n: unknown) => (reads++, next.resolve(), (next = Promise.withResolvers()), n); // once a reading
	const { gui, sent } = await answering({ host: { bridge, merge, page: () => () => {}, onChange: () => () => {}, stop() {} } });
	const page = get(`${gui.url}events?watch=long`, { headers: { host: `127.0.0.1:${gui.port}` } }, (res) => res.resume()).on("error", () => {});
	try {
		await loading.promise;
		assert.deepEqual(await send(gui, "sessions/sess-1/answer", body()), { status: 200, body: { outcome: "accepted" } });
		assert.equal(sent.length, 1);
		for (const from = reads; reads < from + 3; ) await next.promise;
		assert.equal(asked, 1, "one load at a time");
	} finally { page.destroy(); }
});

test("a part of a net reading that takes over 10 s is named with its time, also when it fails; a quick one is not", async () => {
	const told: [string, number][] = [];
	let at = 0;
	const timed = timedParts((part, ms) => told.push([part, ms]), () => at);
	assert.equal(await timed("read", async () => ((at += 10_000), "net")), "net");
	await assert.rejects(timed("page", async () => { at += 10_001; throw new Error("lost"); }), /lost/);
	assert.deepEqual(told, [["page", 10_001]]);
});

test("a reading that never ends holds up no answer from the page: each act replies, a dialog's answer with another digest is refused, and a key still waits for the reading", { timeout: 60_000 }, async () => {
	const done: string[] = [], act = (name: string) => () => (done.push(name), { status: 200, body: { did: name } });
	let stuck = false, reads = 0;
	const { gui, sent, calls } = await answering({ over: {
		read: async () => (reads++, stuck ? new Promise<never>(() => {}) : { bases: [] }), pollMs: 3_600_000, idleMs: 3_600_000, soonMs: 20,
		asks: { answer: async () => act("ask")() }, need: { read: act("read"), answer: act("need") }, rules: { read: async () => act("read")(), write: async () => act("rule")() } as never, board: { drop: async () => act("drop")() } as never,
	} });
	await send(gui, "need/answer", { answers: [] }); // the first reading is over
	stuck = true;
	assert.deepEqual(await send(gui, "asks/Q1/answer", { answerId: "a".repeat(16), replies: [] }), { status: 200, body: { did: "ask" } });
	assert.deepEqual(await send(gui, "need/answer", { answers: [] }), { status: 200, body: { did: "need" } });
	assert.deepEqual(await send(gui, "sessions/sess-1/answer", body({ digest: "b".repeat(64), answerId: "c".repeat(16) })).then((r) => [r.status, r.body.error]), [409, "changed"]);
	assert.equal(sent.length, 0);
	assert.deepEqual(await send(gui, "sessions/sess-1/answer", body()), { status: 200, body: { outcome: "accepted" } });
	assert.equal(sent.length, 1);
	const before = calls.length;
	void send(gui, "sessions/sess-1/key", { key: "enter", pane: "wA:p1" }).catch(() => {});
	await new Promise((r) => setTimeout(r, 100));
	assert.ok(calls.slice(before).every(([method]) => method !== "pane.send_keys"), "a question the last reading did not know of may stand there");
	assert.ok(reads <= 3, "one reading at a time, however many wait for it");
});

test("answer: the write guards, then the body, then the dialog it names must still be the one open here", async () => {
	const { gui, sent, hub, state } = await answering();
	assert.equal((await send(gui, "sessions/sess-1/answer", body(), { origin: "http://evil.test" })).status, 403);
	assert.equal((await send(gui, "sessions/sess-1/answer", body(), { "x-sb-csrf": "nope" })).status, 403);
	assert.equal((await send(gui, "sessions/sess-1/answer", body(), { "sec-fetch-site": "cross-site" })).status, 403);
	assert.equal((await send(gui, "sessions/sess-1/answer", body(), { "content-type": "text/plain" })).status, 415);
	assert.equal((await send(gui, "sessions/sess-1/answer", body(), {}, "GET")).status, 405);
	for (const bad of [{ dialog: undefined }, { dialog: "x".repeat(65) }, { digest: "A".repeat(64) }, { digest: "a" }, { answerId: "short" }, { answerId: "a".repeat(15) + "!" }]) assert.equal((await send(gui, "sessions/sess-1/answer", body(bad))).status, 400, JSON.stringify(bad));
	assert.equal((await send(gui, "sessions/sess-1/answer", body({ choice: 2, answerId: "b".repeat(16) }))).body.error, "bad_answer");
	assert.equal((await send(gui, "sessions/sess-1/answer", body({ choice: 0, answers: [], answerId: "b".repeat(16) }))).body.error, "bad_answer");
	assert.equal((await send(gui, "sessions/sess-1/answer", body({ digest: "b".repeat(64), answerId: "c".repeat(16) }))).body.error, "changed");
	assert.equal((await send(gui, "sessions/sess-1/answer", body({ dialog: "d0", answerId: "c".repeat(16) }))).body.error, "changed");
	assert.deepEqual(await send(gui, "sessions/sess-1/answer", body({ dialog: "d-closed", answerId: "c".repeat(16) })), { status: 200, body: { outcome: "stale", by: "local" } }, "answered in the terminal a moment ago");
	hub.target = undefined;
	assert.equal((await send(gui, "sessions/sess-1/answer", body({ answerId: "d".repeat(16) }))).status, 409, "no answerable dialog (a secret_drop has none)");
	state.agent_session = { value: "/s/other.jsonl" };
	assert.equal((await send(gui, "sessions/sess-1/answer", body({ answerId: "e".repeat(16) }))).body.error, "moved");
	assert.equal((await send(gui, "sessions/nobody/answer", body({ answerId: "e".repeat(16) }))).status, 404);
	assert.deepEqual(sent, []);
});

test("answer: one at a time per session; a bridge that never confirms is 504 unknown, and Check again asks once more", async () => {
	let release!: (r: { status: number; body: { outcome: string } }) => void;
	const { gui, sent } = await answering({ reply: new Promise((resolve) => (release = resolve)) });
	const first = send(gui, "sessions/sess-1/answer", body());
	await new Promise((resolve) => setTimeout(resolve, 30));
	assert.equal((await send(gui, "sessions/sess-1/answer", body({ answerId: "b".repeat(16) }))).status, 429);
	release({ status: 504, body: { outcome: "unknown" } });
	assert.deepEqual(await first, { status: 504, body: { outcome: "unknown" } });
	assert.equal(sent.length, 1);
});

test("commands that end or replace the session need confirmed, and the page and the server agree on which they are", async () => {
	const { gui, typed } = await setup();
	for (const text of ["/quit", " /exit", "/new", "/resume abc", "/fork", "/clone", "/import ~/old.jsonl", "/reload"]) {
		assert.equal((await input(gui, text)).body.error, "confirm", text);
		assert.ok(PAGE_ENDING.test(text));
	}
	assert.deepEqual(typed(), []);
	assert.equal((await input(gui, "/quit", "send", { confirmed: true })).status, 200);
	for (const text of ["/quitter", "/model", "please /quit", "! ls"]) assert.equal((await input(gui, text)).status, 200, text);
	assert.equal(PAGE_ENDING.source, SERVER_ENDING.source);
	assert.equal(PAGE_MAX, MAX_TEXT);
});

test("text with control characters, empty text, text over 16 KB, and a bad body are refused before Herdr", async () => {
	const { gui, calls } = await setup();
	for (const text of ["a\x1b[201~\x03", "\x04", "a\u009bb", "   "]) assert.equal((await input(gui, text)).status, 400, JSON.stringify(text));
	assert.equal((await input(gui, "é".repeat(MAX_TEXT / 2 + 1))).status, 413, "16 KB counts bytes");
	assert.equal((await input(gui, "tab\tand\nline")).status, 200);
	assert.equal((await input(gui, "x", "push")).status, 400);
	assert.equal((await send(gui, "sessions/sess-1/input", "not json")).status, 400);
	assert.equal((await send(gui, "sessions/sess-1/input", { text: "x".repeat(70_000), as: "send" })).status, 413, "the body is capped at 64 KB");
	assert.equal(calls.length, 2, "only the good input reached Herdr (pane.get, agent.prompt)");
});

test("writes need the page's origin, same-origin fetch metadata, JSON, the CSRF secret, and POST", async () => {
	const { gui, calls } = await setup();
	const body = { text: "hi", as: "send" };
	assert.equal((await send(gui, "sessions/sess-1/input", body, { origin: undefined })).status, 403, "no Origin");
	assert.equal((await send(gui, "sessions/sess-1/input", body, { origin: "http://evil.example" })).status, 403);
	assert.equal((await send(gui, "sessions/sess-1/input", body, { origin: `http://localhost:${gui.port}` })).status, 403);
	assert.equal((await send(gui, "sessions/sess-1/input", body, { "sec-fetch-site": "cross-site" })).status, 403);
	assert.equal((await send(gui, "sessions/sess-1/input", body, { "x-sb-csrf": undefined })).status, 403);
	assert.equal((await send(gui, "sessions/sess-1/input", body, { "x-sb-csrf": "0".repeat(32) })).status, 403);
	assert.equal((await send(gui, "sessions/sess-1/input", body, { "content-type": "text/plain" })).status, 415);
	assert.equal((await send(gui, "sessions/sess-1/input", body, { host: "evil.example" })).status, 403, "a rebound Host");
	assert.equal((await send(gui, "sessions/sess-1/input", body, {}, "GET")).status, 405);
	assert.equal(calls.length, 0);
	assert.equal((await send(gui, "sessions/sess-1/input", body, { "sec-fetch-site": undefined, "content-type": "application/json; charset=utf-8" })).status, 200, "a client without fetch metadata, and a charset, are fine");
});

test("one input per session at a time; a Herdr timeout is reported, not retried, and Herdr's own refusals keep their code", async () => {
	let release!: () => void;
	const busy = await setup();
	busy.holdWith(new Promise<void>((resolve) => (release = resolve)));
	const first = input(busy.gui, "one");
	await new Promise((resolve) => setTimeout(resolve, 30));
	assert.equal((await input(busy.gui, "two")).status, 429);
	release();
	assert.equal((await first).status, 200);
	const slow = await setup({ fail: (m) => (m === "agent.prompt" ? new HerdrError("timeout", "no answer") : undefined) });
	const r = await input(slow.gui, "hi");
	assert.deepEqual([r.status, r.body.error], [504, "timeout"]);
	assert.match(r.body.reason!, /Check the terminal/);
	assert.equal(slow.typed().length, 1, "sent once");
	const refused = await setup({ fail: (m) => (m === "agent.prompt" ? new HerdrError("agent_blocked", "blocked") : undefined) });
	assert.deepEqual([(await input(refused.gui, "hi")).status, (await input(refused.gui, "hi")).body.error], [409, "agent_blocked"]);
});

test("a partial input tells the page the editor already has the text and does not retry", async () => {
	const w = await setup({ fail: m => m === "agent.prompt" ? new HerdrError("partial_input", "not for the page") : undefined });
	const r = await input(w.gui, "hi");
	assert.deepEqual([r.status, r.body.error, w.typed().length], [409, "partial_input", 1]);
	assert.match(r.body.reason!, /already in the editor/);
});

test("a pairing code is refused while remote access is off", async () => {
	const { gui } = await setup();
	const r = await send(gui, "remote/pair", {});
	assert.deepEqual([r.status, r.body.error], [409, "remote_off"]);
});

test("the composer clears only what was confirmed, and says why it cannot send", () => {
	assert.equal(settle("hello", "hello"), "");
	assert.equal(settle("hello\nmore", "hello"), "more", "text typed after the send stays");
	assert.equal(settle("hellO", "hello"), "hellO", "an edit inside the sent text keeps everything");
	const unit = { name: "u", control: true, live: true, mark: "idle" as const, online: true };
	assert.equal(blocked(unit), undefined);
	assert.match(blocked({ ...unit, online: false })!, /stream is down/);
	assert.match(blocked({ ...unit, live: false })!, /no longer live/);
	assert.match(blocked({ ...unit, control: false })!, /No live pi pane/);
	assert.match(blocked({ ...unit, mark: "waiting" })!, /dialog/);
});

test("answer: a paired device answers a confirmation and a local-only choice as this computer's page does; a secret's value is still refused", async () => {
	const { gui, sent, hub } = await answering();
	const confirm = { title: "mp-infra command review\n\nssh box ls", choices: [{ label: "Yes" }, { label: "No" }], confirm: true as const };
	const phone = await paired(gui);
	hub.target = { from: "S", bridgeId: "B", answer: { dialog: "d1", digest: "a".repeat(64), select: confirm } } as Target;
	const taken = await phone.post("sessions/sess-1/answer", body());
	assert.deepEqual([taken.status, taken.body.outcome], [200, "accepted"], "a confirm is answered from a paired device");
	assert.equal(sent.length, 1);
	assert.deepEqual(await send(gui, "sessions/sess-1/answer", body({ answerId: "b".repeat(16) })), { status: 200, body: { outcome: "accepted" } }, "and from this computer's page");
	hub.target = { from: "S", bridgeId: "B", answer: { dialog: "d1", digest: "a".repeat(64), select: { title: "Which?", choices: [{ label: "Run it" }, { label: "Copy", localOnly: true as const }] } } } as Target;
	const copy = await phone.post("sessions/sess-1/answer", body({ answerId: "c".repeat(16), choice: 1 }));
	assert.deepEqual([copy.status, copy.body.outcome], [200, "accepted"], "a choice that acts on the computer is taken from a paired device too");
	assert.equal(sent.length, 3);
	const secret = await phone.post("sessions/sess-1/answer", body({ answerId: "d".repeat(16), value: "s3cr3t" }));
	assert.deepEqual([secret.status, secret.body.error], [403, "local_only"], "a secret is entered in the terminal only");
	assert.equal(sent.length, 3);
});

test("answer: a cancel is a refusal: a paired device may cancel a dialog where it may pick some choice, never one whose choices are all hereOnly; a dialog with no cancel path takes none, and a cancel carries nothing else", async () => {
	const { gui, sent, hub } = await answering();
	const phone = await paired(gui);
	const cancel = (extra: Record<string, unknown> = {}) => { const { choice: _, ...rest } = body({ cancel: true, ...extra }); return rest; };
	const target = (answer: Record<string, unknown>) => (hub.target = { from: "S", bridgeId: "B", answer: { dialog: "d1", digest: "a".repeat(64), ...answer } } as Target);
	let n = 0;
	const id = () => String(++n).padStart(16, "0");
	// A dialog that can be cancelled and has choices to pick from: both pages cancel it, and the bridge gets the cancel and nothing else.
	target({ cancel: true, select: { title: "T", choices: [{ label: "Run it" }, { label: "No" }] } });
	assert.deepEqual(await send(gui, "sessions/sess-1/answer", cancel({ answerId: id() })), { status: 200, body: { outcome: "accepted" } });
	assert.deepEqual(sent, [{ to: "B", id: "d1", answerId: "0000000000000001", digest: "a".repeat(64), cancel: true }]);
	assert.deepEqual(await send(gui, "sessions/sess-1/answer", cancel({ answerId: "0000000000000001" })), { status: 200, body: { outcome: "accepted" } }, "the same cancel again replays");
	assert.equal(sent.length, 1);
	const remote = await phone.post("sessions/sess-1/answer", cancel({ answerId: id() }));
	assert.deepEqual([remote.status, remote.body.outcome, sent.length], [200, "accepted", 2], "a paired device cancels where it may pick");
	// A link_request whose Approve is hereOnly keeps Deny: cancelling it is a refusal, so a paired device may.
	target({ cancel: true, select: { title: "T", choices: [{ label: "Approve", hereOnly: true }, { label: "Deny" }] } });
	assert.equal((await phone.post("sessions/sess-1/answer", cancel({ answerId: id() }))).body.outcome, "accepted");
	assert.equal(sent.length, 3);
	// Every choice hereOnly (rotate, unpair all, server stop): this computer's page cancels, a paired device is refused and nothing is sent.
	target({ cancel: true, select: { title: "Rotate?", choices: [{ label: "Yes", hereOnly: true }, { label: "No", hereOnly: true }], confirm: true } });
	const refused = await phone.post("sessions/sess-1/answer", cancel({ answerId: id() }));
	assert.deepEqual([refused.status, refused.body.error, sent.length], [403, "local_only", 3]);
	assert.deepEqual((await send(gui, "sessions/sess-1/answer", cancel({ answerId: id() }))).body, { outcome: "accepted" }, "this computer's page cancels it");
	assert.equal(sent.length, 4);
	// A questionnaire has no hereOnly choice.
	target({ cancel: true, questions: [{ question: "Q", multiple: false, options: [{ title: "a" }, { title: "b" }] }] });
	assert.equal((await phone.post("sessions/sess-1/answer", cancel({ answerId: id() }))).body.outcome, "accepted");
	assert.equal(sent.length, 5);
	// No cancel path (robot_hand): refused as a bad answer, from both pages; and a cancel with a choice, answers, or a value that is not `true` is never read as a cancel.
	target({ select: { title: "T", choices: [{ label: "Run it" }, { label: "No" }] } });
	for (const who of [phone.post, (path: string, b: Record<string, unknown>) => send(gui, path, b)]) assert.equal((await who("sessions/sess-1/answer", cancel({ answerId: id() }))).body.error, "bad_answer");
	target({ cancel: true, select: { title: "T", choices: [{ label: "Run it" }, { label: "No" }] } });
	for (const extra of [{ choice: 0 }, { answers: [] }, { cancel: "yes" }, { cancel: 1 }, { cancel: false }]) assert.equal((await send(gui, "sessions/sess-1/answer", { ...cancel({ answerId: id() }), ...extra })).body.error, "bad_answer", JSON.stringify(extra));
	assert.equal(sent.length, 5, "none of these reached the bridge");
});

test("answer: a link_request approval of trust, remove, role, rotate, or leave is refused from a paired device and given from this computer's page; Deny and every other action's Approve are taken from both", async () => {
	const { gui, sent, hub } = await answering();
	const phone = await paired(gui);
	let n = 0;
	const answerId = () => String(++n).padStart(16, "0");
	for (const action of ACTIONS) {
		// the real dialog the approval publishes for this action, as the bridge would hand it to the page
		const handlers = new Map<string, (d: unknown) => void>(), published: { digest: string; select: Target["answer"]["select"] }[] = [];
		const bus = { emit: (channel: string, data: unknown) => (channel.endsWith(":pending") && published.push(data as (typeof published)[number]), undefined), on: (channel: string, h: (d: unknown) => void) => (handlers.set(channel, h), () => handlers.delete(channel)) };
		const approval = createApproval({ bus });
		const verdict = approval.approve({ toolCallId: "tc", lines: [`Action: ${action}`], asker: "s", hereOnly: (HERE_ONLY as readonly string[]).includes(action), signal: AbortSignal.timeout(2000) });
		verdict.catch(() => undefined);
		const { digest, select } = published[0]!;
		hub.target = { from: "S", bridgeId: "B", answer: { dialog: "d1", digest, select } } as Target;
		type Out = { status: number; body: { error?: string; outcome?: string } };
		const post = async (who: typeof phone | undefined, choice: number) => (await (who ? who.post("sessions/sess-1/answer", body({ digest, answerId: answerId(), choice })) : send(gui, "sessions/sess-1/answer", body({ digest, answerId: answerId(), choice })))) as Out;
		const before = sent.length, here = (HERE_ONLY as readonly string[]).includes(action);
		const remoteApprove = await post(phone, 0);
		if (here) assert.deepEqual([remoteApprove.status, remoteApprove.body.error, sent.length], [403, "local_only", before], `${action}: a paired device cannot approve`);
		else assert.deepEqual([remoteApprove.status, remoteApprove.body.outcome, sent.length], [200, "accepted", before + 1], `${action}: a paired device approves`);
		const remoteDeny = await post(phone, 1);
		assert.deepEqual([remoteDeny.status, remoteDeny.body.outcome], [200, "accepted"], `${action}: a paired device can deny`);
		const localApprove = await post(undefined, 0);
		assert.deepEqual([localApprove.status, localApprove.body.outcome], [200, "accepted"], `${action}: this computer's page approves`);
		assert.equal(sent.length, before + (here ? 2 : 3), `${action}: what reached the bridge`);
	}
});

test("while a link_request call is open (two dialogs, so none is answerable), a paired device's keys, typed text, paste, and prompts are refused except Escape; this computer's page and a session with no link_request open are not limited", async () => {
	const open = [header(), user("u1", null, "go"), assistant("a1", "u1", [toolCall("c1", "link_request", { action: "trust" }), toolCall("c2", "ask_user", { question: "Also?" })])];
	const p = await padded({ entries: open });
	await p.attach();
	const phone = await paired(p.gui), keys = (payload: Record<string, unknown>) => phone.post("sessions/sess-1/keys", { stream: p.stream, ...payload });
	p.w.status = "blocked"; // pi shows its terminal confirm: Enter there is Yes
	for (const k of ["enter", "1", "up", "tab", "space"]) {
		const r = await keys({ key: k });
		assert.deepEqual([r.status, r.body.error], [403, "local_only"], `remote ${k}`);
	}
	assert.deepEqual([(await keys({ key: "enter", confirmed: "unread" })).status, (await keys({ text: "y" })).status, (await keys({ paste: "yes" })).status], [403, 403, 403], "confirming the probe, typing, and pasting do not get past it");
	assert.equal(p.w.probes, 0, "the editor was never probed for a remote Enter");
	assert.deepEqual(p.sentKeys(), [], "nothing reached Herdr");
	p.w.status = "idle";
	const prompt = await phone.post("sessions/sess-1/input", { text: "go", as: "send" });
	assert.deepEqual([prompt.status, prompt.body.error], [403, "local_only"], "a prompt ends in Enter too");
	assert.equal(p.calls.filter(([m]) => m === "agent.prompt").length, 0);
	p.w.status = "blocked";
	await new Promise((r) => setTimeout(r, 1100)); // a fresh second for the rate
	assert.deepEqual((await keys({ key: "esc" })).body, { accepted: true }, "Escape (No) is allowed");
	assert.deepEqual((await phone.post("sessions/sess-1/keys", { keys: ["esc"] })).body, { accepted: true }, "and Stop's");
	assert.deepEqual((await p.key("enter")).body, { accepted: true }, "this computer's page may press Enter");
	assert.deepEqual((await p.key("1")).body, { accepted: true });
	assert.deepEqual(p.sentKeys(), [["esc"], ["esc"], ["enter"], ["1"]]);
	p.close();
	const q = await padded({ entries: [header(), user("u1", null, "go"), assistant("a1", "u1", [toolCall("c1", "ask_user", { question: "A?" }), toolCall("c2", "ask_user", { question: "B?" })])] });
	await q.attach();
	const other = await paired(q.gui);
	q.w.status = "blocked";
	for (const k of ["enter", "1"]) assert.deepEqual((await other.post("sessions/sess-1/keys", { key: k, stream: q.stream })).body, { accepted: true }, `no link_request open: remote ${k}`);
	q.close();
});

test("RR-F001: a link_request call that opens after the guard looked (Enter: during the last pane look after the editor probe) still stops a paired device's Enter, typed text, and prompt before they are written; this computer's page is not limited", async () => {
	const opened = [header(), user("u1", null, "go"), assistant("a1", "u1", [toolCall("c1", "link_request", { action: "trust" })])];
	const p = await padded();
	await p.attach();
	const phone = await paired(p.gui);
	p.w.opens = () => writeFileSync(p.path, lines(opened));
	const close = () => { p.w.armed = p.w.afterProbe = false; writeFileSync(p.path, lines([header(), user("u1", null, "go")])); };
	p.w.afterProbe = true; // the next pane look after the probe is where the call opens
	const enter = await phone.post("sessions/sess-1/keys", { key: "enter", stream: p.stream });
	assert.deepEqual([enter.status, enter.body.error, p.sentKeys()], [403, "local_only", []], "Enter");
	close();
	await new Promise((r) => setTimeout(r, 1100));
	p.w.armed = true; // the pane look that comes first
	const typed = await phone.post("sessions/sess-1/keys", { text: "y", stream: p.stream });
	assert.deepEqual([typed.status, typed.body.error, p.calls.filter(([m]) => m === "pane.send_text").length], [403, "local_only", 0], "typed text");
	close();
	p.w.armed = true;
	const prompt = await phone.post("sessions/sess-1/input", { text: "go", as: "send" });
	assert.deepEqual([prompt.status, prompt.body.error, p.calls.filter(([m]) => m === "agent.prompt").length], [403, "local_only", 0], "a prompt");
	close();
	await new Promise((r) => setTimeout(r, 1100));
	p.w.afterProbe = true;
	assert.deepEqual((await p.key("enter")).body, { accepted: true }, "this computer's page: Enter goes");
	assert.deepEqual(p.sentKeys(), [["enter"]]);
	p.close();
});

test("RR2-F001: while the owner relays an open link_request dialog, a paired device's Enter, typed text, and prompt are refused even when the session file shows no link_request call (a call nested in codemode is not in the file); Escape and this computer's page are not limited", async () => {
	const p = await padded();
	await p.attach();
	const phone = await paired(p.gui);
	p.w.status = "blocked";
	p.w.relayedRequest = true;
	const enter = await phone.post("sessions/sess-1/keys", { key: "enter", stream: p.stream });
	assert.deepEqual([enter.status, enter.body.error, p.sentKeys()], [403, "local_only", []], "Enter");
	const prompt = await phone.post("sessions/sess-1/input", { text: "go", as: "send" });
	assert.deepEqual([prompt.status, prompt.body.error], [403, "local_only"], "a prompt");
	await new Promise((r) => setTimeout(r, 1100));
	assert.deepEqual((await phone.post("sessions/sess-1/keys", { key: "esc", stream: p.stream })).body, { accepted: true }, "Escape");
	assert.deepEqual((await p.key("enter")).body, { accepted: true }, "this computer's page");
	p.w.relayedRequest = false;
	await new Promise((r) => setTimeout(r, 1100));
	assert.deepEqual((await phone.post("sessions/sess-1/keys", { key: "enter", stream: p.stream })).body, { accepted: true }, "closed: Enter goes");
	p.close();
});

test("RC-F004: a link_request approval a bridge relays (the owner's listener, the hub's checks, the net's binding) keeps hereOnly end to end: a paired device's Approve gets 403 and never reaches the bridge, Deny and this computer's Approve do", async () => {
	const path = join(scratch, `relay-${Math.random().toString(36).slice(2)}_sess-1.jsonl`);
	writeFileSync(path, lines([header(), user("u1", null, "go"), assistant("a1", "u1", [toolCall("c1", "link_request", { action: "trust" })])]));
	const file = canonical(path)!;
	// the real approval dialog of a trust request, as the owner's adapter reads it off the bus into the dialog the bridge relays
	const handlers = new Map<string, (d: unknown) => void>(), published: unknown[] = [];
	const bus = { emit: (channel: string, data: unknown) => (channel.endsWith(":pending") && published.push(data), undefined), on: (channel: string, h: (d: unknown) => void) => (handlers.set(channel, h), () => handlers.delete(channel)) };
	const verdict = createApproval({ bus }).approve({ toolCallId: "c1", lines: ["Action: trust"], asker: "s", hereOnly: true, signal: AbortSignal.timeout(3000) });
	verdict.catch(() => undefined);
	const dialogs: Dialog[] = [];
	linkRequest.listen({ emit() {}, on: (channel: string, h: (d: unknown) => void) => (channel.endsWith(":pending") && h(published[0]), () => {}) } as never, { open: (_o, d) => void dialogs.push(d), closed() {} });
	assert.equal(dialogs.length, 1, "the owner's adapter read the dialog");
	assert.deepEqual(dialogs[0]!.select!.choices.map((c) => [c.label, c.hereOnly]), [["Approve", true], ["Deny", undefined]], "the adapter kept the flag");
	// the hub, with this session as the bridge's own (answers are delivered in-process)
	const delivered: unknown[] = [];
	const events = { emit: (ch: string, r: never) => ch === REGISTER && (r as { onReady(c: unknown): void }).onReady({ snapshot: () => ({ connected: true, owner: { sessionId: "S", epoch: "e1" } }), publish() {} }), on: () => () => {} };
	let hub: Hub;
	const local = { deliver: (m: { id: string; answerId: string; to: string }, r: (a: unknown) => void) => { delivered.push(m); r({ version: 1, type: "ack", bridgeId: m.to, id: m.id, answerId: m.answerId, outcome: "accepted" }); }, sync() {}, probe: () => ({ editor: "empty" }), commands: () => [], close: () => ({ accepted: true }), closeCheck: () => undefined, form() {} };
	hub = createHub({ events } as never, "S", local as never);
	const refs = new Map<string, Ref>([["sess-1", { key: "sess-1", base: "wA", name: "billing", role: "main", file, pane: "wA:p1" }]]);
	const read = async (): Promise<Net> => {
		const net: Net = { bases: [{ id: "wA", label: "Alpha", mark: "working", tower: null, outposts: [], outside: [], tabs: [{ id: "wA:t1", label: "work", units: [{ id: "sess-1", key: "sess-1", control: true, name: "billing", role: "main", mark: "working", subs: [] }] }] }] };
		await withPending(net, (key) => refs.get(key)?.file, hub.relayed([{ id: "S", herdrLocation: { status: "current", paneId: "wA:p1" } }] as never, refs));
		return net;
	};
	const call = async (method: string) => (method === "pane.get" ? { pane: { pane_id: "wA:p1", agent: "pi", agent_status: "blocked", agent_session: { value: file } } } : {});
	const lookup = (key: string): Found | undefined => (key === "sess-1" ? { key, base: "wA", name: "billing", role: "main", file, pane: "wA:p1", live: true } : undefined);
	const gui = await startGui({ read, net: { lookup, workspace: () => [] }, call, hub, dir: join(scratch, "bundle"), pollMs: 50 });
	running.push(gui);
	hub.receive("S", { version: 1, type: "dialogs", bridgeId: "B", pane: "wA:p1", file, dialogs, closed: [] } as never);
	const unit = (await read()).bases[0]!.tabs[0]!.units[0]!;
	assert.deepEqual([unit.pending?.answer?.select?.choices.map((c) => c.hereOnly)], [[true, undefined]], "the flag reached the page's unit");
	const answer = unit.pending!.answer!, phone = await paired(gui);
	const post = (who: typeof phone | undefined, choice: number, id: string) => (who ? who.post("sessions/sess-1/answer", { dialog: answer.dialog, digest: answer.digest, answerId: id.repeat(16), choice }) : send(gui, "sessions/sess-1/answer", { dialog: answer.dialog, digest: answer.digest, answerId: id.repeat(16), choice }));
	const remote = await post(phone, 0, "a");
	assert.deepEqual([remote.status, remote.body.error, delivered.length], [403, "local_only", 0], "a paired device cannot approve, and nothing reached the bridge");
	assert.deepEqual([(await post(phone, 1, "b")).status, delivered.length], [200, 1], "it can deny");
	assert.deepEqual([(await post(undefined, 0, "c")).status, delivered.length], [200, 2], "this computer's page approves");
});

test("dequeue: while a link_request call is open or the owner relays its dialog, a paired device's take-back is refused and Alt+Up does not go; this computer's page and a session with none open are not limited", async () => {
	const open = [header(), user("u1", null, "go"), assistant("a1", "u1", [toolCall("c1", "link_request", { action: "trust" })])], plain = [header(), user("u1", null, "go")];
	const p = await padded({ entries: open });
	const phone = await paired(p.gui), take = (n: number) => ({ take: `take-0123456789abcde${n}` }), dequeue = (n: number) => phone.post("sessions/sess-1/dequeue", take(n));
	p.w.status = "working"; // something is queued
	const refused = await dequeue(0);
	assert.deepEqual([refused.status, refused.body.error, p.sentKeys()], [403, "local_only", []], "the session file's open link_request call");
	const here = await send(p.gui, "sessions/sess-1/dequeue", take(1));
	assert.deepEqual([here.status, here.body.text, p.sentKeys()], [200, "queued text", [["alt+up"]]], "this computer's page takes it back");
	writeFileSync(p.path, lines(plain));
	await new Promise((r) => setTimeout(r, 1100));
	p.w.relayedRequest = true;
	const relayed = await dequeue(2);
	assert.deepEqual([relayed.status, relayed.body.error, p.sentKeys().length], [403, "local_only", 1], "the owner relays an open link_request dialog (a call nested in codemode is not in the file)");
	assert.equal((await send(p.gui, "sessions/sess-1/dequeue", take(3))).status, 200, "this computer's page again");
	p.w.relayedRequest = false;
	await new Promise((r) => setTimeout(r, 1100));
	const free = await dequeue(4);
	assert.deepEqual([free.status, free.body.text, p.sentKeys().length], [200, "queued text", 3], "none open: a paired device takes it back as before");
	p.close();
});

test("dequeue: a link_request call that opens after the guard looked still stops a paired device's Alt+Up before it is written; this computer's page is not limited", async () => {
	const opened = [header(), user("u1", null, "go"), assistant("a1", "u1", [toolCall("c1", "link_request", { action: "trust" })])];
	const p = await padded();
	const phone = await paired(p.gui);
	p.w.status = "working";
	p.w.opens = () => writeFileSync(p.path, lines(opened));
	p.w.onBegin = () => void (p.w.armed = true); // the pane look that follows the guard is where the call opens
	const refused = await phone.post("sessions/sess-1/dequeue", { take: "take-0123456789abcde0" });
	assert.deepEqual([refused.status, refused.body.error, p.sentKeys()], [403, "local_only", []]);
	writeFileSync(p.path, lines([header(), user("u1", null, "go")]));
	await new Promise((r) => setTimeout(r, 1100));
	const here = await send(p.gui, "sessions/sess-1/dequeue", { take: "take-0123456789abcde1" });
	assert.deepEqual([here.status, here.body.text, p.sentKeys()], [200, "queued text", [["alt+up"]]], "this computer's page");
	p.close();
});

test("the pad from a paired device follows the local page's rule: any pad key goes while a dialog the page cannot answer is open, and only Escape while one it can answer is", async () => {
	const p = await padded();
	await p.attach();
	const phone = await paired(p.gui);
	p.w.status = "blocked";
	for (const k of ["1", "up", "enter"]) assert.deepEqual((await phone.post("sessions/sess-1/keys", { key: k, stream: p.stream })).body, { accepted: true }, `remote ${k}`);
	assert.deepEqual(p.sentKeys(), [["1"], ["up"], ["enter"]]);
	p.w.answerable = true;
	assert.equal((await phone.post("sessions/sess-1/keys", { key: "1", stream: p.stream })).body.error, "blocked", "a dialog the page answers takes only Escape, here too");
	assert.deepEqual((await phone.post("sessions/sess-1/keys", { key: "esc", stream: p.stream })).body, { accepted: true });
	p.close();
});

test("dequeue: this computer's page and a paired device take the queue back alike, as they type alike; Alt+Up reaches the pane without a mirror", async () => {
	const { gui, hub, typed } = await answering({ pane: { agent_status: "working" } });
	hub.target = undefined; // no dialog waits
	assert.deepEqual(await send(gui, "sessions/sess-1/dequeue", { take: "take-0123456789abcdef" }), { status: 200, body: { text: "queued text" } } as never);
	const phone = await paired(gui);
	assert.deepEqual((await phone.post("sessions/sess-1/dequeue", { take: "take-0123456789abcdef" })).body, { text: "queued text" });
	assert.deepEqual(typed().map(([m, p]) => [m, p.keys]), [["pane.send_input", ["alt+up"]], ["pane.send_input", ["alt+up"]]]);
});

test("dismiss: one key hides that subagent, all:true hides every finished one through the net, from this computer's page and a paired device alike; anything else is refused", async () => {
	const dismissed: string[] = [];
	let finished = 2;
	const lookup = (key: string): Found | undefined => (key === "sess-1" ? { key, base: "wA", name: "billing", role: "main", file: FILE, pane: "wA:p1", live: true } : undefined);
	const gui = await startGui({ read: async () => ({ bases: [] }), net: { lookup, workspace: () => [], dismiss: (key) => (dismissed.push(key), key === "kid-done"), dismissAll: () => finished }, dir: join(scratch, "bundle"), pollMs: 50 });
	running.push(gui);
	assert.equal((await send(gui, "dismiss", { key: "kid-done" })).status, 200);
	assert.equal((await send(gui, "dismiss", { key: "kid-live" })).status, 404, "a running subagent cannot be dismissed");
	assert.deepEqual(await send(gui, "dismiss", { all: true }), { status: 200, body: { dismissed: 2 } });
	finished = 0;
	assert.deepEqual(await send(gui, "dismiss", { all: true }), { status: 200, body: { dismissed: 0 } }, "another page got there first: nothing is an error");
	for (const bad of [{}, { all: "yes" }, { all: false }, { key: 3 }]) assert.equal((await send(gui, "dismiss", bad)).status, 404, JSON.stringify(bad));
	const phone = await paired(gui);
	finished = 3;
	assert.deepEqual([(await phone.post("dismiss", { all: true })).status, (await phone.post("dismiss", { key: "kid-done" })).status], [200, 200], "a paired device dismisses as the page does");
	assert.deepEqual(dismissed, ["kid-done", "kid-live", "kid-done"]);
});

test("a finished subagent whose pi exited (no pane backs it) is refused input and keys with 409 not_live and Herdr is not asked; one whose pi still runs is typed to", async () => {
	const gone = await setup({ found: { role: "subagent", pane: undefined } });
	for (const [path, payload] of [["sessions/sess-1/input", { text: "hi", as: "send" }], ["sessions/sess-1/keys", { keys: ["esc"] }]] as const) {
		const r = await send(gone.gui, path, payload);
		assert.deepEqual([r.status, r.body.error], [409, "not_live"], path);
	}
	assert.deepEqual(gone.calls, [], "Herdr was not asked");
	const alive = await setup({ found: { role: "subagent" } });
	assert.equal((await send(alive.gui, "sessions/sess-1/input", { text: "hi", as: "send" })).status, 200, "pi still runs in its pane");
	assert.equal(alive.typed().length, 1);
});

test("Straw Link's team settings: this computer's page asks the holder by name (an invite comes back as QR rows); a paired device reads the state and answers a confirm, and does nothing else", async () => {
	const seen: [string, Record<string, unknown>][] = [];
	let enabled = 0;
	const link = {
		enable: async () => void enabled++,
		call: async (name: string, args: Record<string, unknown>) => {
			seen.push([name, args]);
			if (name === "invite") return { ok: true, text: "strawlink1:abc", expires: 1, hash: "h" };
			if (name === "state") return { ok: true, view: { teams: [], prefill: { kind: "join", text: "strawlink1:secret", reason: "r", session: "s" } } };
			if (name === "dialog-answer") return args.digest === "good" ? { ok: true } : { ok: false, error: "The question changed; look at it again" };
			return name === "trust" ? { ok: false, error: "That device is in none of this computer's teams" } : { ok: true };
		},
	};
	const { gui } = await setup({ link });
	const invite = await send(gui, "link/invite", { team: "t1" });
	assert.equal(invite.status, 200);
	assert.equal((invite.body as { text?: string }).text, "strawlink1:abc");
	assert.ok(Array.isArray(invite.body.rows) && invite.body.rows.length > 20 && invite.body.rows.every((r) => /^[01]+$/.test(r)), "drawn as QR rows from the text");
	const refused = await send(gui, "link/trust", { device: "x", level: "dispatch" });
	assert.deepEqual([refused.status, refused.body.error, refused.body.reason], [409, "link_failed", "That device is in none of this computer's teams"]);
	assert.equal((await send(gui, "link/enable", {})).status, 200);
	assert.equal(enabled, 1);
	assert.equal((await send(gui, "link/dialog-answer", { device: "d1", dialogId: "D1", digest: "good", answer: { choice: 0 } }, { "x-sb-csrf": "wrong" })).status, 403, "an answer needs the page's secret");
	assert.equal((await send(gui, "link/explode", {})).status, 404);
	assert.equal((await send(gui, "link/invite", { team: "t1" }, { "x-sb-csrf": "wrong" })).status, 403, "the page's secret is needed");
	assert.deepEqual(seen.map(([n]) => n), ["invite", "trust"]);
	const phone = await paired(gui);
	const state = await phone.post("link/state", {});
	assert.equal(state.status, 200);
	assert.deepEqual((state.body as { view: { prefill: Record<string, unknown> } }).view.prefill, { kind: "join", reason: "r", session: "s" }, "a pending invite text is not shown to a paired device");
	assert.equal((await phone.post("link/confirm-answer", { dialogId: "d", digest: "e".repeat(64), allow: true })).status, 200);
	assert.equal((await phone.post("link/dialog-answer", { device: "d1", dialogId: "D1", digest: "good", answer: { choice: 0 } })).status, 200, "a paired phone answers a forwarded dialog like a forwarded confirm");
	const wrong = await phone.post("link/dialog-answer", { device: "d1", dialogId: "D1", digest: "stale", answer: { choice: 0 } });
	assert.deepEqual([wrong.status, wrong.body.error, wrong.body.reason], [409, "link_failed", "The question changed; look at it again"], "the holder's refusal of another digest reaches the page");
	for (const name of ["create", "invite", "decide", "join-start", "join-project", "join-cancel", "prefill-clear", "trust", "remove", "role", "rotate", "leave", "enable", "invite-text", "invite-cancel"]) {
		const r = await phone.post(`link/${name}`, {});
		assert.deepEqual([name, r.status, r.body.error], [name, 403, "local_only"], `${name} is this computer's own page's`);
	}
	assert.deepEqual(seen.map(([n]) => n), ["invite", "trust", "state", "confirm-answer", "dialog-answer", "dialog-answer"], "the holder heard nothing from the paired device but those");
});

test("a dialog the owner relays and no net reading bound yet is matched by the pane and file of the session the guard holds: a paired device's key, paste, and the queue's Edit get 403 local_only; this computer's page is not limited", async () => {
	const p = await padded();
	await p.attach();
	const phone = await paired(p.gui);
	p.w.relayedRequest = true;
	p.w.at = true;
	const post = (path: string, body: Record<string, unknown>, allow: number) => ((p.w.lookups = 0), (p.w.allow = allow), phone.post(path, body)); // only the handler finds the session; the guard must use what the handler found
	const refused = [await post("sessions/sess-1/keys", { key: "enter", stream: p.stream }, 1), await post("sessions/sess-1/keys", { paste: "yes", stream: p.stream }, 1), await post("sessions/sess-1/dequeue", { take: "take-0123456789abcde0" }, 1)];
	assert.deepEqual(refused.map((r) => [r.status, r.body.error]), [[403, "local_only"], [403, "local_only"], [403, "local_only"]], "key, paste, Edit");
	assert.deepEqual(p.sentKeys(), [], "nothing reached Herdr");
	// The later look before each write also refuses, so the status alone cannot tell: every question to the hub names the pane the guard holds.
	assert.ok(p.w.asked.length >= 3 && p.w.asked.every((pane) => pane === "wA:p1"), `asked: ${p.w.asked}`);
	p.w.at = false;
	assert.deepEqual((await p.key("enter")).body, { accepted: true }, "this computer's page");
	p.close();
});

/** A server whose dialog (robot_hand's) has a choice for each next step: the prompt (terminal), a new pane (pane), the clipboard, and No. The pane `opens` appears 100 ms after the ack, as robot_hand's split does. */
async function opening({ opens = ["wB:p9"] as string[], agent = "" } = {}) {
	const calls: [string, Record<string, unknown>][] = [], sent: unknown[] = [], stored = new Map<string, { status: number; body: unknown }>(), tab = ["wA:p1"], w = { terminal: "t9", gone: false, agent: undefined as string | undefined, tags: {} as Record<string, string> };
	const call = async (method: string, params: Record<string, unknown>) => {
		calls.push([method, params]);
		const id = String(params.pane_id);
		if (method === "pane.layout") return { layout: { panes: tab.map((pane_id) => ({ pane_id, rect: { width: 40 } })) } };
		if (method === "pane.get") {
			if (id === "wA:p1") return { pane: { pane_id: id, agent: "pi", agent_status: "blocked", agent_session: { value: FILE } } };
			if (!tab.includes(id) || w.gone) throw new HerdrError("pane_not_found", "no such pane");
			return { pane: { pane_id: id, agent: w.agent ?? agent, terminal_id: w.terminal, ...(w.tags[id] ? { tokens: { sb_answer: w.tags[id]! } } : {}) } };
		}
		return method === "pane.read" ? { read: { text: "$ npm run deploy\r\n" } } : {};
	};
	const answer = { dialog: "d1", digest: "a".repeat(64), select: { title: "T", choices: [{ label: "Put it in my prompt", next: "terminal" as const }, { label: "Type it into a new Herdr pane", next: "pane" as const }, { label: "Copy", localOnly: true as const }, { label: "No" }, { label: "Run it in a new Herdr pane", next: "pane" as const, tagged: true as const }] } };
	const hub = {
		target: { from: "S", bridgeId: "B", answer } as Target | undefined,
		running: true, me: "G", start() {}, stop() {}, receive() {}, relayed: () => ({ dialogsOf: () => undefined, merge: () => ({ callId: "", tool: "" }) }), has: () => false,
		replay: (id: string, key: string) => (key === "sess-1" ? stored.get(id) : undefined), ended: () => undefined, probe: async () => ({ editor: "empty" }),
		send: async (_key: string, t: Target, a: { answerId: string; choice?: number }) => {
			sent.push({ to: t.bridgeId, ...a });
			const reply = { status: 200, body: { outcome: "accepted" } };
			stored.set(a.answerId, reply);
			if (a.choice === 1 || a.choice === 4) setTimeout(() => tab.push(...opens), 100);
			return reply;
		},
	};
	const lookup = (key: string): Found | undefined => (key === "sess-1" ? { key, base: "wA", name: "billing", role: "main", file: FILE, pane: "wA:p1", live: true } : undefined);
	const gui = await startGui({ read: async () => ({ bases: [] }), net: { lookup, workspace: () => [] }, call, hub: { ...hub, target: () => hub.target } as unknown as Hub, dir: join(scratch, "bundle"), pollMs: 50 });
	running.push(gui);
	const events: string[] = [];
	const req = get(`${gui.url}events`, { headers: { host: `127.0.0.1:${gui.port}` } }, (res) => res.setEncoding("utf8").on("data", (c: string) => events.push(c)));
	const wait = async (what: () => boolean) => { for (let i = 0; i < 100 && !what(); i++) await new Promise((r) => setTimeout(r, 20)); assert.ok(what()); };
	await wait(() => events.join("").includes("event: hello"));
	const stream = /"stream":"([0-9a-f]+)"/.exec(events.join(""))![1]!;
	return { gui, calls, sent, tab, w, stream, events, wait, hub, close: () => req.destroy(), answer: (choice: number, answerId: string, via: { post(path: string, payload?: unknown): Promise<{ status: number; body: Record<string, unknown> }> } = { post: (p, b) => send(gui, p, b) as never }) => via.post("sessions/sess-1/answer", { dialog: "d1", digest: "a".repeat(64), answerId, choice }) };
}
const ID = (n: number) => String(n).padStart(16, "0");

test("answer: a choice that leaves a step in the terminal says so (then.terminal); one that opens a pane grants it (then.pane) once the pane shows, and the grant replays with the answer", async () => {
	const o = await opening();
	assert.deepEqual((await o.answer(0, ID(1))).body, { outcome: "accepted", then: { terminal: true } });
	assert.deepEqual((await o.answer(2, ID(2))).body, { outcome: "accepted" }, "the clipboard: no terminal step");
	assert.deepEqual((await o.answer(3, ID(3))).body, { outcome: "accepted" }, "No");
	const r = await o.answer(1, ID(4));
	const pane = (r.body as { then?: { pane?: string } }).then?.pane;
	assert.match(String(pane), /^[0-9a-f]{32}$/, "an opaque id, not Herdr's pane id");
	assert.equal(r.status, 200);
	assert.deepEqual((await o.answer(1, ID(4))).body, r.body, "Check again gets the same grant");
	assert.equal(o.sent.length, 4, "and nothing reaches the bridge twice");
	assert.deepEqual(o.calls.filter(([m]) => ["pane.send_input", "pane.send_text"].includes(m)), [], "no key was typed by answering");
	o.close();
});

test("answer: two new panes, or none within the window, grant nothing (then.pane is null) and the answer still stands", async () => {
	const two = await opening({ opens: ["wB:p8", "wB:p9"] });
	assert.deepEqual((await two.answer(1, ID(1))).body, { outcome: "accepted", then: { pane: null } });
	two.close();
	const pi = await opening({ agent: "pi" });
	assert.deepEqual((await pi.answer(1, ID(1))).body, { outcome: "accepted", then: { pane: null } }, "a pi session is not what the answer opened");
	pi.close();
});

test("a granted pane: mirror and keys by the grant alone, to that pane only, for this page and a paired device; a closed pane or another terminal ends it", async () => {
	const o = await opening();
	const grant = ((await o.answer(1, ID(1))).body as { then: { pane: string } }).then.pane;
	assert.equal((await send(o.gui, "panes/nope/mirror", { stream: o.stream, on: true })).status, 404);
	assert.equal((await send(o.gui, `panes/${grant}/keys`, { key: "enter", stream: o.stream })).body.error, "no_mirror", "keys need the live mirror first");
	assert.equal((await send(o.gui, `panes/${grant}/mirror`, { stream: o.stream, on: true })).status, 200);
	await o.wait(() => o.events.join("").includes(`"key":"grant:${grant}"`));
	assert.ok(o.calls.some(([m, p]) => m === "pane.read" && p.pane_id === "wB:p9"), "the new pane is read");
	assert.deepEqual((await send(o.gui, `panes/${grant}/keys`, { key: "enter", stream: o.stream })).body, { accepted: true });
	assert.deepEqual((await send(o.gui, `panes/${grant}/keys`, { text: "pw", stream: o.stream })).body, { accepted: true });
	const typed = o.calls.filter(([m]) => m.startsWith("pane.send"));
	assert.deepEqual(typed, [["pane.send_input", { pane_id: "wB:p9", keys: ["enter"] }], ["pane.send_text", { pane_id: "wB:p9", text: "pw" }]], "only the granted pane");
	assert.equal((await send(o.gui, `panes/${grant}/keys`, { key: "q", stream: o.stream })).status, 400, "the same key rules");
	assert.equal((await send(o.gui, `panes/${grant}/input`, { text: "x", as: "send" })).status, 404, "no other action");
	assert.equal((await send(o.gui, `panes/${grant}/keys`, { key: "up", stream: o.stream }, { origin: "http://evil.test" })).status, 403, "the write guards apply");
	assert.equal((await send(o.gui, `panes/${grant}/keys`, { key: "up", stream: o.stream }, { "x-sb-csrf": "no" })).status, 403);
	const phone = await paired(o.gui);
	assert.deepEqual((await phone.post(`panes/${grant}/keys`, { key: "enter", stream: o.stream })).body, { accepted: true }, "a paired device is trusted like the boss's keyboard");
	// The terminal under the pane id is another one now: refused, and the grant is gone.
	o.w.terminal = "t-other";
	const gone = await send(o.gui, `panes/${grant}/keys`, { key: "up", stream: o.stream });
	assert.deepEqual([gone.status, gone.body.error], [409, "pane_closed"]);
	assert.equal((await send(o.gui, `panes/${grant}/keys`, { key: "up", stream: o.stream })).status, 404, "the grant is dropped");
	o.close();
});

test("answer: a pane grant stops taking keys the moment its pane runs pi, and next/then never come from the request", async () => {
	const o = await opening({ agent: "" });
	const forged = await send(o.gui, "sessions/sess-1/answer", { dialog: "d1", digest: "a".repeat(64), answerId: ID(5), choice: 2, next: "pane", then: { terminal: true } });
	assert.deepEqual(forged.body, { outcome: "accepted" }, "the clipboard choice: no then, whatever the request says");
	assert.equal(o.calls.filter(([m]) => m === "pane.layout").length, 0, "and no pane was looked for");
	const real = (await o.answer(1, ID(6))).body as { then: { pane: string } };
	const grant = real.then.pane;
	assert.equal((await send(o.gui, `panes/${grant}/mirror`, { stream: o.stream, on: true })).status, 200);
	await o.wait(() => o.events.join("").includes(`"key":"grant:${grant}"`));
	assert.deepEqual((await send(o.gui, `panes/${grant}/keys`, { key: "enter", stream: o.stream })).body, { accepted: true });
	o.w.agent = "pi";
	const refused = await send(o.gui, `panes/${grant}/keys`, { key: "enter", stream: o.stream });
	assert.deepEqual([refused.status, refused.body.error], [409, "pane_closed"]);
	assert.equal(o.calls.filter(([m]) => m.startsWith("pane.send")).length, 1, "the second key was never sent");
	o.close();
});

test("answer: when the bare mirror of a grant ends (its pane runs pi), the route drops the grant (ATP3-F002, mutant M6)", async () => {
	const o = await opening();
	const grant = ((await o.answer(1, ID(1))).body as { then: { pane: string } }).then.pane;
	assert.equal((await send(o.gui, `panes/${grant}/mirror`, { stream: o.stream, on: true })).status, 200);
	await o.wait(() => o.events.join("").includes(`"key":"grant:${grant}"`));
	o.w.agent = "pi";
	await o.wait(() => o.events.join("").includes("The pane closed.") || o.events.join("").includes("ended"));
	assert.equal((await send(o.gui, `panes/${grant}/mirror`, { stream: o.stream, on: true })).status, 404, "the grant went with its reader");
	assert.equal(o.calls.filter(([m]) => m.startsWith("pane.send")).length, 0, "and nothing was typed");
	o.close();
});

test("answer: a forged then on a choice that does open a pane is not used; the grant is the one the server minted", async () => {
	const o = await opening();
	const r = await send(o.gui, "sessions/sess-1/answer", { dialog: "d1", digest: "a".repeat(64), answerId: ID(11), choice: 1, then: { pane: "forged" } });
	const pane = (r.body as { then: { pane: string } }).then.pane;
	assert.match(pane, /^[0-9a-f]{32}$/, "a minted grant, not the request's");
	assert.equal((await send(o.gui, `panes/${pane}/mirror`, { stream: o.stream, on: true })).status, 200, "and it is a live grant");
	assert.equal((await send(o.gui, "panes/forged/mirror", { stream: o.stream, on: true })).status, 404);
	o.close();
});

test("answer: a choice that is tagged grants the pane carrying the answerId and no other; tagged comes from the stored dialog, never from the request", async () => {
	const o = await opening({ opens: ["wB:p8", "wB:p9"] });
	o.w.tags["wB:p9"] = ID(12);
	const r = await o.answer(4, ID(12));
	const pane = (r.body as { then: { pane: string | null } }).then.pane;
	assert.match(String(pane), /^[0-9a-f]{32}$/, "two new panes, one tagged: the tagged one");
	assert.equal((await send(o.gui, `panes/${pane}/mirror`, { stream: o.stream, on: true })).status, 200);
	await o.wait(() => o.calls.some(([m, p]) => m === "pane.read" && p.pane_id === "wB:p9"));
	assert.ok(o.calls.every(([m, p]) => m !== "pane.read" || p.pane_id === "wB:p9"), "p8 was never read");
	// The same two panes for an untagged choice: the timing claim sees two panes and grants nothing, whatever the request says.
	const forged = await opening({ opens: ["wB:p8", "wB:p9"] });
	forged.w.tags["wB:p9"] = ID(13);
	const f = await send(forged.gui, "sessions/sess-1/answer", { dialog: "d1", digest: "a".repeat(64), answerId: ID(13), choice: 1, tagged: true, tag: ID(13) });
	assert.deepEqual(f.body, { outcome: "accepted", then: { pane: null } });
	o.close();
	forged.close();
});

test("a paired device's hereOnly choice is still refused, and a refused or failed answer grants nothing", async () => {
	const o = await opening();
	(o.hub.target as Target).answer.select!.choices[1] = { label: "Type it into a new Herdr pane", next: "pane", hereOnly: true };
	const phone = await paired(o.gui);
	const r = await o.answer(1, ID(7), phone);
	assert.deepEqual([r.status, r.body.error], [403, "local_only"]);
	assert.equal(o.calls.filter(([m]) => m === "pane.layout").length, 0, "no pane was looked for");
	assert.equal(o.sent.length, 0);
	o.close();
});

test("link/unit-stop (an admin's remote stop of one main): this computer's page and a paired phone both post it, the holder hears the team, box, handle, mode, and reason as sent, its answer (sent, queued, or a refusal with the reason) comes back, and the page's secret is needed", async () => {
	const seen: [string, Record<string, unknown>][] = [];
	const link = {
		enable: async () => undefined,
		call: async (name: string, args: Record<string, unknown>) => {
			seen.push([name, args]);
			if (name !== "unit-stop") return { ok: true };
			if (args.handle === "ffffffffffffffff") return { ok: false, error: "The relay does not take stop requests yet" };
			return { ok: true, status: args.mode === "interrupt" ? "queued" : "sent", stopId: "s".repeat(32), id: "abcd" };
		},
	};
	const { gui } = await setup({ link });
	const body = { team: "t1", device: "box", handle: "0123456789abcdef", mode: "quit", reason: "idle for a day" };
	const here = await send(gui, "link/unit-stop", body);
	assert.deepEqual([here.status, (here.body as Record<string, unknown>).status, (here.body as Record<string, unknown>).stopId], [200, "sent", "s".repeat(32)]);
	assert.equal(((await send(gui, "link/unit-stop", { ...body, mode: "interrupt" })).body as Record<string, unknown>).status, "queued");
	const refused = await send(gui, "link/unit-stop", { ...body, handle: "ffffffffffffffff" });
	assert.deepEqual([refused.status, refused.body.error, refused.body.reason], [409, "link_failed", "The relay does not take stop requests yet"]);
	assert.equal((await send(gui, "link/unit-stop", body, { "x-sb-csrf": "wrong" })).status, 403, "a stop needs the page's secret");
	const phone = await paired(gui);
	const remote = await phone.post("link/unit-stop", body);
	assert.deepEqual([remote.status, (remote.body as Record<string, unknown>).status], [200, "sent"], "a paired phone may stop a main, as it may quit a unit and answer a forwarded dialog (decision 10)");
	assert.deepEqual(seen.map(([n]) => n), ["unit-stop", "unit-stop", "unit-stop", "unit-stop"]);
	assert.deepEqual(seen[0]![1], body, "the holder is asked with the request as posted");
});

test("clean: a command button's text goes only into an empty editor; any other answer of the probe, or none, writes nothing", async () => {
	const { gui, hub, typed, state } = await answering();
	state.agent_status = "working";
	const press = (extra = {}) => input(gui, "/tree", "send", { clean: true, ...extra });
	for (const [e, code] of [[{ editor: "text" }, "draft"], [{ editor: "command" }, "draft"], [{ editor: "unknown" }, "unread"], [undefined, "unread"], [{ editor: "empty" }, "unread"], [{ editor: "empty", covered: true }, "covered"]] as [Editor | undefined, string][]) {
		hub.editor = e;
		const r = await press();
		assert.deepEqual([r.status, r.body.error], [409, code], JSON.stringify(e));
	}
	assert.deepEqual(typed(), []);
	assert.deepEqual(hub.asked[0], ["sess-1", undefined, true], "with the flags, which say what has the keyboard");
	assert.equal((await input(gui, "/tree")).status, 200, "typed text still joins what is there");
	hub.editor = { editor: "empty", covered: false };
	assert.equal((await press()).status, 200);
	assert.equal(typed().length, 2);
	state.agent_status = "blocked";
	assert.equal((await press()).body.error, "blocked");
	assert.equal((await input(gui, "/new", "send", { clean: true })).body.error, "confirm", "and an ending one still asks");
});

test("clean from a paired device: the same buttons, and nothing it may not send today", async () => {
	const { gui, hub, typed, state } = await answering();
	state.agent_status = "idle";
	hub.editor = { editor: "empty", covered: false };
	const { post } = await paired(gui);
	assert.equal((await post("sessions/sess-1/input", { text: "/compact", as: "send", clean: true })).status, 200);
	assert.equal((await post("sessions/sess-1/input", { text: "/boss gui remote", as: "send", clean: true })).body.error, "local_only");
	assert.equal(typed().length, 1);
});

test("commands: the page's question for the built-ins and its row's names reaches the bridge, in shape", async () => {
	const { gui, hub } = await answering();
	await send(gui, "sessions/sess-1/commands", { prefix: "", builtins: true, names: ["new"] });
	await send(gui, "sessions/sess-1/commands", { prefix: "" });
	assert.deepEqual(hub.asked, [["sess-1", "", { builtins: true, names: ["new"] }], ["sess-1", "", {}]]);
	for (const names of ["new", [3], Array(9).fill("a")]) assert.equal((await send(gui, "sessions/sess-1/commands", { prefix: "", names })).status, 400);
});

test("clean: /compact to a session that began to work after the page's last look asks first, and says so before anything is written", async () => {
	const { gui, hub, typed, state } = await answering();
	hub.editor = { editor: "empty", covered: false };
	const press = (extra = {}) => input(gui, "/compact", "send", { clean: true, ...extra });
	state.agent_status = "working";
	const r = await press();
	assert.deepEqual([r.status, r.body.error, typed()], [409, "confirm", []]);
	assert.equal((await press({ confirmed: true })).status, 200);
	state.agent_status = "idle";
	assert.equal((await press()).status, 200, "at rest it needs no question");
	assert.equal(typed().length, 2);
});

test("clean: /compact during a compaction, which Herdr may show as rest, asks first; other commands go", async () => {
	const { gui, hub, typed, state } = await answering();
	state.agent_status = "idle";
	hub.editor = { editor: "empty", covered: false, busy: true };
	const r = await input(gui, "/compact", "send", { clean: true });
	assert.deepEqual([r.status, r.body.error, typed()], [409, "confirm", []]);
	assert.equal((await input(gui, "/tree", "send", { clean: true })).status, 200);
	assert.equal((await input(gui, "/compact", "send", { clean: true, confirmed: true })).status, 200);
});

test("a plain terminal takes keys only while the page shows it live, from this computer or a phone, and an id it never listed is no terminal", async () => {
	const { gui, typed, state } = await setup({ plain: (id) => (id === "plain1" ? { pane: "p1", terminal: "term-p1" } : undefined) }), { post } = await paired(gui);
	Object.assign(state, { agent: undefined, tokens: undefined, terminal_id: "term-p1" });
	const key = { stream: "s", key: "enter" };
	for (const r of [await send(gui, "panes/plain1/keys", key), await post("panes/plain1/keys", key)]) assert.deepEqual([r.status, r.body.error], [409, "no_mirror"]);
	assert.equal((await send(gui, "panes/plain2/keys", key)).status, 404);
	state.agent = "pi";
	assert.deepEqual((await post("panes/plain1/keys", key)).body.error, "pane_closed", "an agent runs there by now: its own guards stand in front of it");
	assert.deepEqual(typed(), []);
});

test("T3: words sent `clean` go only to a session at rest: one that works, or compacts while Herdr shows rest, gets nothing", async () => {
	const { gui, hub, typed, state } = await answering(), press = () => input(gui, "go on", "send", { clean: true });
	for (const [status, busy] of [["working", undefined], ["idle", true]] as const) {
		state.agent_status = status;
		hub.editor = { editor: "empty", covered: false, ...(busy && { busy }) };
		const r = await press();
		assert.deepEqual([r.status, r.body.error, typed()], [409, "working", []], status);
	}
	hub.editor = { editor: "empty", covered: false };
	assert.equal((await press()).status, 200);
	assert.equal(typed().length, 1);
});
