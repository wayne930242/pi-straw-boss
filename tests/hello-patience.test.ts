import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { afterEach, beforeEach, test } from "node:test";
import { createServerLook, type ServerLookDeps } from "../src/server-look.ts";
import { loadFactor, underLoad } from "../src/server/load.ts";
import { fileOf, type ServerRecord, secretDir, writeRecord } from "../src/server/record.ts";
import { callControl, ControlError, endpointFor, PROTOCOL, proofOf } from "../src/server/socket.ts";
import type { Kit } from "../src/state.ts";
import { ServerWorld } from "./server-world.ts";

// A slow sb server is waited for (src/server/hellopatience.ts, docs/how-it-works.md, A slow sb server). On 2026-11-30, at a load of 4 to 5.5 per core, a session's look gave up on the server's hello
// after a fixed 2 s and failed every request of a tower run before sending it ("runs but did not answer hello"): the run's polls and its tower_done never reached the server, which ended it as crashed.

let sw: ServerWorld;
const closers: (() => Promise<void>)[] = [];
beforeEach(() => void (sw = new ServerWorld()));
afterEach(async () => {
	for (const close of closers.splice(0)) await close();
	await sw.close();
});

/**
 * A control endpoint that speaks the handshake and holds back its challenge on the connections `delay` names (a number of ms; Infinity: never), as a server under load answers its hello late. It answers
 * every request with its command, and keeps the commands it was sent.
 */
async function lateServer(delay: (n: number) => number | undefined, replyMs = 0) {
	const path = endpointFor(sw.slot), secret = "s".repeat(64), requests: string[] = [], sockets = new Set<Socket>();
	let connections = 0;
	const server = createServer((conn) => {
		const n = ++connections, serverNonce = "ab".repeat(16);
		sockets.add(conn);
		conn.on("close", () => sockets.delete(conn)).on("error", () => {});
		let buffer = "", clientNonce = "", state: "new" | "challenged" | "authed" = "new";
		const challenge = () => !conn.destroyed && conn.write(`${JSON.stringify({ ok: true, v: PROTOCOL, nonce: serverNonce, proof: proofOf(secret, "server", clientNonce, serverNonce) })}\n`);
		conn.setEncoding("utf8").on("data", (chunk: string) => {
			buffer += chunk;
			for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
				const frame = JSON.parse(buffer.slice(0, at)) as Record<string, string>;
				buffer = buffer.slice(at + 1);
				if (state === "new") {
					(clientNonce = frame.nonce!), (state = "challenged");
					const ms = delay(n);
					if (ms === undefined) challenge();
					else if (Number.isFinite(ms)) setTimeout(challenge, ms);
				} else if (state === "challenged") {
					assert.equal(frame.proof, proofOf(secret, "client", clientNonce, serverNonce));
					state = "authed";
					conn.write(`${JSON.stringify({ ok: true, pid: process.pid })}\n`);
				} else if (replyMs === Infinity) { requests.push(frame.cmd!); conn.destroy(); }
				else (requests.push(frame.cmd!), setTimeout(() => !conn.destroyed && conn.write(`${JSON.stringify({ ok: true, echo: frame.cmd })}\n`), replyMs));
			}
		});
	});
	secretDir(sw.slot.dir);
	await new Promise<void>((resolve) => server.listen(path, resolve));
	closers.push(() => new Promise<void>((resolve) => { for (const s of sockets) s.destroy(); server.close(() => resolve()); }));
	// The record of a server that runs: this process, with the start time the look reads for it.
	writeRecord(sw.slot, { pid: process.pid, started: "T-RUN", version: "0.44.0", herdr: sw.slot.herdr, mode: "detached", desk: false, intercom: { transport: "default" }, log: fileOf(sw.slot, "log"), socket: path, secret, intercomId: "sb-server-00000000" } as ServerRecord);
	return { requests, connections: () => connections };
}
/** A session's look at the server of `lateServer`, with the windows and the load a test names. */
function look(patience: NonNullable<ServerLookDeps["patience"]>, now?: () => number) {
	const { slot: _slot, version: _version, by: _by, env: _env, cli: _cli, now: _now, log: _log, ...rest } = sw.ctx();
	const kit = { pi: { on() {}, getSessionName: () => "test" }, cfg: { env: sw.env, version: "0.44.0", now: Date.now, stateDir: sw.stateDir, adoptMs: 60_000 }, s: {}, guiDir: sw.stateDir, me: () => "me", tell: () => {} } as unknown as Kit;
	return createServerLook(kit, { cli: "/fake/cli.mjs", ctx: { ...rest, alive: () => true, startOf: () => "T-RUN", ...(now ? { now } : {}) }, patience: { load: () => 0, ...patience } });
}

test("the load factor is the load per core, at least 1 and at most 4, and 1 where Node reports none", () => {
	assert.deepEqual([0, 0.5, 1, 2.5, 4, 9, Number.NaN].map(loadFactor), [1, 1, 1, 2.5, 4, 4, 1]);
	assert.equal(underLoad(2000, 5.5), 8000);
	assert.equal(underLoad(30_000, 0), 30_000);
});

test("a server whose hello comes late is asked again: the probe that timed out is tried again and the request goes through", async () => {
	const srv = await lateServer((n) => (n <= 2 ? Infinity : undefined));
	const answer = await look({ probeMs: 150, helloMs: 300 }).ask({ cmd: "run-poll", token: "T" }, { start: "never" });
	assert.deepEqual(answer, { ok: true, echo: "run-poll" });
	assert.deepEqual(srv.requests, ["run-poll"], "sent once");
	assert.equal(srv.connections(), 4, "two late probes, the probe that was answered, and the request");
});

test("the request's own hello that times out before anything was written is asked again", async () => {
	const srv = await lateServer((n) => (n === 2 ? Infinity : undefined));
	const answer = await look({ probeMs: 150, helloMs: 300 }).ask({ cmd: "run-done", token: "T", note: "n" }, { start: "never" });
	assert.deepEqual(answer, { ok: true, echo: "run-done" });
	assert.deepEqual(srv.requests, ["run-done"]);
	assert.equal(srv.connections(), 3, "the probe, the request whose hello timed out, the request again");
});

test("under load the hello's window stretches: a hello 2.5 s late is waited for at a load of 4 per core", async () => {
	const srv = await lateServer((n) => (n === 1 ? 2500 : undefined));
	const answer = await look({ probeMs: 1000, helloMs: 1000, load: () => 4 }).ask({ cmd: "status" }, { start: "never" });
	assert.deepEqual(answer, { ok: true, echo: "status" });
	assert.equal(srv.connections(), 2, "the first probe waited for its late hello");
});

test("a hello that stays late past the patience fails with the server's words; a claim may claim again, nothing else is told to", async () => {
	await lateServer(() => Infinity);
	const l = look({ probeMs: 100, helloMs: 100, patienceMs: 700 });
	const claim = await l.ask({ cmd: "claim", runId: "R" }, { start: "never" });
	assert.equal(claim.ok, false);
	assert.match(String(claim.error), /runs but did not answer hello/);
	assert.equal(claim.retryHello, true);
	const poll = await l.ask({ cmd: "run-poll", token: "T" }, { start: "never" });
	assert.equal(poll.ok, false);
	assert.equal(poll.retryHello, undefined);
	assert.equal(poll.unconfirmed, undefined, "nothing was written, so nothing may have been carried out");
});

// Review F005: the probe and the request's handshake share one time before anything is sent. A probe answered at the end of it left the request's handshake its full window, and the command went out
// after the time the request was given to reach the server.
test("the probe and the request's handshake share one time before sending: a command whose handshake would end past it is not sent", async () => {
	const srv = await lateServer((n) => (n === 1 ? Infinity : n === 3 ? 250 : undefined));
	const started = Date.now();
	const answer = await look({ probeMs: 250, helloMs: 300, patienceMs: 600 }).ask({ cmd: "run-poll", token: "T" }, { start: "never" });
	assert.equal(answer.ok, false, JSON.stringify(answer));
	assert.deepEqual(srv.requests, [], "nothing sent past the time before sending");
	assert.ok(Date.now() - started < 900, `it gave up at the shared time (${Date.now() - started} ms)`);
});

test("losing the reply after sending core-move does not say nothing was touched", async () => {
	const srv = await lateServer(() => undefined, Infinity);
	const answer = await look({}).ask({ cmd: "core-move", target: "wA:p1" }, { start: "never" });
	assert.deepEqual(srv.requests, ["core-move"]); assert.equal(answer.error, "unconfirmed");
});

test("a reply lost after the request was written is `unconfirmed`", async () => {
	const srv = await lateServer(() => undefined, Infinity), lost = await look({}).ask({ cmd: "tower-event" }, { start: "never" });
	assert.deepEqual(srv.requests, ["tower-event"]); assert.deepEqual([lost.ok, lost.unconfirmed], [false, true]); assert.ok(lost.error);
});

test("once sent, a command keeps its own time for the reply, past the time before sending", async () => {
	const srv = await lateServer(() => undefined, 400);
	const answer = await look({ probeMs: 250, helloMs: 300, patienceMs: 100 }).ask({ cmd: "status" }, { start: "never", timeoutMs: 5000 });
	assert.deepEqual(answer, { ok: true, echo: "status" });
	assert.deepEqual(srv.requests, ["status"]);
});

// Re-review F005: the time before sending is checked on the socket itself, right before the request is written: a challenge that comes after it, and before any timer of this side has fired,
// sends nothing. The clocks are injected: the reply is not late by the wall's time, only by the look's.
test("a challenge that comes after the time to send: the socket writes no request (an injected clock)", async () => {
	const srv = await lateServer(() => undefined), record = JSON.parse(readFileSync(fileOf(sw.slot, "record"), "utf8")) as ServerRecord;
	await assert.rejects(callControl(record.socket, record.secret, { cmd: "run-poll" }, 5000, 5000, { at: 1000, now: () => 1001 }), (e: unknown) => e instanceof ControlError && e.failure === "timeout" && !e.sent);
	assert.deepEqual(srv.requests, [], "nothing written past the time");
	assert.deepEqual((await callControl(record.socket, record.secret, { cmd: "run-poll" }, 5000, 5000, { at: 1000, now: () => 1000 })).reply, { ok: true, echo: "run-poll" }, "at the time itself it goes");
});

test("a look whose request's challenge comes after its time before sending sends nothing: the clock moves on while the server is about to answer", async () => {
	let offset = 0;
	// The request's own connection (the second): its clock passes the time before sending while the challenge is on its way.
	const srv = await lateServer((n) => (n === 2 ? ((offset = 60_000), undefined) : undefined));
	const answer = await look({ probeMs: 250, helloMs: 300, patienceMs: 1000 }, () => Date.now() + offset).ask({ cmd: "run-poll", token: "T" }, { start: "never" });
	assert.equal(answer.ok, false, JSON.stringify(answer));
	assert.deepEqual(srv.requests, []);
});
