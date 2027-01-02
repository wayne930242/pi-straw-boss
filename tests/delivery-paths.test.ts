import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { fieldsOf } from "../src/header.ts";
import { HEAD_TOWER_TOOLS, RUN_TOWER_TOOLS } from "../src/runallow.ts";
import * as allyLedger from "../src/server/allyledger.ts";
import { sealInbox } from "../src/server/allyledger.ts";
import type { AllyPort } from "../src/server/runtypes.ts";
import { headHost, type HeadPort, headTool } from "../src/server/headtools.ts";
import { callTowerParameters } from "../src/link/waitcall.ts";
import { headSendParameters } from "../src/runhead.ts";
import { towerReplyParameters } from "../src/runmode.ts";
import { runTool, SEND_ARGS, type ToolHost, TOOLS } from "../src/server/runtools.ts";
import { deliveryId } from "../src/server/towerseen.ts";
import { towerSendParameters } from "../src/tools.ts";

// The structure of the tower delivery design (docs/specs/2026-11-29-tower-delivery.md, (b) and (c)), held where a new path would be written: what a teammate's message says reaches the server sealed and only the delivery ledger opens
// it, behind the one trust gate (by type and by object, so an alias of the port cannot read it either: MIDRUN5); every tower tool is listed with what it is (a read, an act, or a send); every send of a run's tool to a session carries a
// delivery id, the same for a retry of the same send and another for any other, and every argument of a settling send is named with what it is to that id (MIDRUN4-F001, F002, F010, MIDRUN5-F010).
// A path that bypasses the gate or the id fails here (or at npm run check), before a review has to find it.

const root = fileURLToPath(new URL("..", import.meta.url));
const filesIn = (dir: string): string[] => readdirSync(join(root, dir)).flatMap((n) => (statSync(join(root, dir, n)).isDirectory() ? filesIn(join(dir, n)) : n.endsWith(".ts") ? [join(dir, n)] : []));
const lines = (file: string) => readFileSync(join(root, file), "utf8").split("\n");

/** The holder's two sources of what a teammate's message says (link/holdsend.ts `servedFor`, link/store.ts `readThread`), outside the link modules themselves: allyport.ts reads them and seals what it read at once. */
const SOURCES = /\.(servedFor|readThread)\(/;

test("MIDRUN4-F001, MIDRUN5 (I5): what a teammate's message says reaches the server sealed, and only the delivery ledger opens it, behind the trust gate", () => {
	// By type: the port has no read of the inbox or the thread, through any alias of it (npm run check fails a line below once one is there).
	const port = {} as AllyPort, alias = port;
	// @ts-expect-error the port carries the inbox sealed, with no read of its own
	void (() => alias.waiting("sb-tower-wa"));
	// @ts-expect-error nor of a device's thread
	void (() => alias.thread("d1"));
	// @ts-expect-error and a sealed inbox has nothing to call
	void (() => alias.inbox.waiting("sb-tower-wa"));
	// By object: a sealed inbox holds its brand and nothing else, so no alias reaches the reads it seals; the raw inboxes are kept in allyledger.ts alone, which exports no way to open one.
	const sealed = sealInbox({ waiting: () => [], thread: () => [] });
	assert.deepEqual(Reflect.ownKeys(sealed), ["sealed"]);
	assert.ok(Object.isFrozen(sealed));
	assert.deepEqual(Object.entries(allyLedger).filter(([, v]) => v instanceof WeakMap || v instanceof Map).map(([k]) => k), [], "no map of raw inboxes is exported");
	assert.equal("unseal" in allyLedger, false);
	// By source: the holder's inbox and thread are read only where allyport.ts seals them.
	const sources = filesIn("src").filter((f) => !f.startsWith("src/link/")).flatMap((file) => lines(file).filter((l) => SOURCES.test(l)).map(() => file));
	assert.deepEqual(sources, ["src/server/allyport.ts", "src/server/allyport.ts"], "a read of the holder's inbox or thread outside allyport.ts: seal it there (allyledger.ts sealInbox)");
	assert.match(lines("src/server/allyport.ts").join("\n"), /inbox: sealInbox\(\{\n\t\t\twaiting\(identity\)/);
});

/**
 * Every tool a run of any kind may call, with what it does to a session: `read` sends nothing and settles nothing; `act` changes something here through a ledger of its own (the opener's, the board's, the holder's), with no
 * message under a delivery id; `send` writes to a session and carries a delivery id; `link` goes over Straw Link to a device, whose holder reads no delivery id (docs/how-it-works.md, Limits: left open). A new tool fails until it is named.
 */
const KINDS: Record<string, readonly ("read" | "act" | "send" | "link")[]> = {
	"main-open-facts": ["read"], // the run's internal preflight, not a tool registered with pi
	find_past: ["read"], boss_status: ["read"], tower_list: ["read"], board_read: ["read"], boss_server: ["read", "act"], tower_memory: ["read", "act"], boss_close_main: ["read", "act"], boss_revive_main: ["read", "act"], link_request: ["act"], ally_escalate: ["act"],
	call_tower: ["send"], tower_reply: ["send"], tower_send: ["send", "link"], boss_open_main: ["act", "send"],
	tower_done: ["act"], boss_wait_ask: ["act"], boss_auto: ["act"], ledger_sweep: ["act"],
	tower_topic: ["act"], // a main's topic file (docs/specs/2026-11-30-topic-mains.md), no message
	tower_line: ["act"], // a resource line's table (docs/specs/2026-12-23-baton.md); what a session has to hear is written there and sent by the server's line look (server/linewatch.ts)
	workspace_open: ["act"], // the head's last resort (server/headopen.ts): a new workspace and its tower; its tower's notice is queued by the server, keyed per item and round
	pool: ["act"], // reserve one promotion before pi-team-work creates the ticket
	pool_drop: ["act"],
	pool_unplaceable: ["act"], // a pool item's mark (docs/specs/2026-12-02-todo-pool.md §4); the server's look tells the head tower, keyed per mark
};

test("MIDRUN4-F010: every tower tool of a run is named with what it does, and every send of a run's tool to a session carries a delivery id", () => {
	assert.deepEqual(Object.keys(KINDS).sort(), [...new Set([...TOOLS, ...RUN_TOWER_TOOLS, ...HEAD_TOWER_TOOLS])].sort());
	// The send calls of the tools' code: each names the delivery id on its line. One without fails here.
	const SENDS = /\b(?:host\.)?reach\.(post|towerSend|callTower|forward|answerHead)\(/;
	const sends = ["src/server/runtools.ts", "src/server/towerdirect.ts", "src/server/headtools.ts"].flatMap((file) => lines(file).filter((l) => SENDS.test(l)).map((l) => ({ file, line: l.trim() })));
	assert.equal(sends.length, 6, sends.map((s) => s.line).join("\n"));
	for (const s of sends) assert.match(s.line, /\bdlv\b/, `${s.file}: a send without its delivery id: ${s.line}`);
	// The sends over Straw Link are the ones the holders' protocol does not dedupe (left open): a new one is counted here.
	const linkSends = lines("src/server/runtools.ts").filter((l) => /host\.link\(\{ op: "send"/.test(l));
	assert.equal(linkSends.length, 1, linkSends.join("\n"));
});

// --- the delivery id of each send, run through the tools ----------------------------------------------------------------------------------------------------------

const TURN = "0123456789abcdef", SLIP = "fedcba9876543210", MAIN = { id: "01a21221-b15a-75be-8619-f7ab0167be41", name: "work-on" };
const beta = { workspace_id: "wB", label: "Beta", tokens: { tower: "sb-tower-wb" } };
/** A tool host whose sends are recorded with the delivery id each carried; the run took `TURN` and the slip `SLIP`, and `deliveryOf` is the hub's (runs.ts): the first event the run took, with what the send is. */
const hostOf = () => {
	const ids: (string | undefined)[] = [];
	const net = { sessions: [{ id: MAIN.id, name: MAIN.name }, { id: "sb-tower-wb", name: "tower · Beta" }], ps: [], all: [beta] };
	const took = new Set([TURN, SLIP]);
	const reach = {
		read: async () => net,
		callTower: async (_m: string, _w: string | undefined, _r: boolean, _why: unknown, extra: { dlv?: string }) => (ids.push(extra.dlv), { text: "sent", details: { towerId: "sb-tower-wb" } }),
		towerSend: async (_m: string, _w: string | undefined, _r: boolean, stamped: { dlv?: string }) => (ids.push(stamped.dlv), { text: "sent", details: { results: [{ id: "sb-tower-wb", status: "sent" }] } }),
		post: async (...a: unknown[]) => (ids.push((a[7] as { dlv?: string }).dlv), { status: "sent" }),
		answerHead: async (_m: string, _id: string, dlv?: string) => (ids.push(dlv), { status: "sent", name: "head" }),
		forward: async (_t: string, _m: string, extra: { dlv?: string }) => (ids.push(extra.dlv), { status: "sent", name: "tower · Beta" }),
	};
	const host = {
		reach, who: { id: "run-1", workspace: "wA", kind: "local", pane: "p" }, identity: "sb-tower-wa", label: "Alpha", now: () => 1_000_000, expect() {}, decided() {}, noteForward() {},
		took: (id: unknown) => (typeof id === "string" && took.has(id) ? { id, from: MAIN.id, slip: id === SLIP, wait: false } : undefined),
		forwardEvent: (id: string) => (id === SLIP ? { id: SLIP, from: MAIN.id, text: "[straw net from=work-on id=x role=main kind=call_tower scope=tower to=x reply=none why=shared] the slip" } : undefined),
		copiesOf: () => [], headAsked: () => true, headEvents: () => [TURN],
		deliveryOf: (events: readonly string[], send: string) => ((id) => (id ? deliveryId(id, send) : undefined))(events.find((x) => took.has(x))),
	} as unknown as ToolHost;
	const asks: { id: string; dlv?: string }[] = [];
	const head: HeadPort = {
		ensureTower: async () => ({ id: "sb-tower-wb", opened: false }), endTry: () => false, checkSupersedes() {}, relay: () => undefined, boss: () => undefined, auto: () => ({ text: "" }), openWorkspace: async () => ({ text: "" }),
		openAsk: (d) => ((had) => had ? { ...had, again: true as const } : (asks.push({ id: `H${asks.length + 1}`, ...(d.dlv ? { dlv: d.dlv } : {}) }), asks.at(-1)!))(d.dlv ? asks.find((a) => a.dlv === d.dlv) : undefined),
	};
	return { host, head: headHost(host, head), ids, asks };
};
const SENDS: { name: string; call: (h: ReturnType<typeof hostOf>, message: string) => Promise<unknown> }[] = [
	{ name: "call_tower", call: (h, message) => runTool(h.host, "local", "call_tower", { message, workspace: "wB" }, { turn: TURN }) },
	{ name: "tower_send {workspace}", call: (h, message) => runTool(h.host, "local", "tower_send", { message, workspace: "wB" }, { turn: TURN }) },
	{ name: "tower_send {forward}", call: (h, message) => runTool(h.host, "local", "tower_send", { message, ...(message === "A" ? { workspace: h.ids.length ? "Beta" : "wB" } : {}), forward: SLIP }, { turn: TURN }) },
	{ name: "tower_reply", call: (h, message) => runTool(h.host, "local", "tower_reply", { to: MAIN.id, message }, { turn: TURN }) },
	{ name: "tower_reply {event}", call: (h, message) => runTool(h.host, "local", "tower_reply", { to: MAIN.id, message, event: TURN }) },
	{ name: "tower_send {head}", call: (h, message) => runTool(h.host, "local", "tower_send", { head: true, inReplyTo: "H1", message }, { turn: TURN }) },
	{ name: "the head's tower_send", call: (h, message) => headTool(h.head, "tower_send", { workspace: "Beta", message }, { turn: TURN }) },
];

test("MIDRUN4-F010 (I4): each send of a run's tools that settles an event carries a delivery id; the same send again carries the same, and another send of the same event another", async () => {
	for (const { name, call } of SENDS) {
		const h = hostOf();
		await call(h, "A");
		await call(h, "A");
		await call(h, "B");
		const [one, two, three] = h.ids;
		assert.match(String(one), /^[0-9a-f]{16}$/, `${name}: a delivery id`);
		assert.equal(two, one, `${name}: the same send, the same id`);
		assert.notEqual(three, one, `${name}: another send, another id`);
	}
});

/** The schema of each tool `SEND_ARGS` names, as the model is given it: a tower run's `call_tower` (which may leave `why` out). */
const SCHEMAS: Record<keyof typeof SEND_ARGS, { properties: Record<string, { type?: string; enum?: unknown[]; anyOf?: { const?: unknown }[] }> }> = { tower_send: towerSendParameters() as never, tower_reply: towerReplyParameters() as never, call_tower: callTowerParameters(true) as never, head_tower_send: headSendParameters() as never };
/** Each tool's send with one argument set: the base arguments of a send that settles the run's turn, the argument added. */
const WITH: Record<keyof typeof SEND_ARGS, (h: ReturnType<typeof hostOf>, arg: Record<string, unknown>) => Promise<unknown>> = {
	tower_send: (h, arg) => runTool(h.host, "local", "tower_send", { message: "A", workspace: "wB", ...arg }, { turn: TURN }),
	tower_reply: (h, arg) => runTool(h.host, "local", "tower_reply", { to: MAIN.id, message: "A", ...arg }, { turn: TURN }),
	// `route` goes with why route only (docs/specs/2026-11-30-topic-mains.md), so its two values are sent as route calls.
	call_tower: (h, arg) => runTool(h.host, "local", "call_tower", { message: "A", workspace: "wB", ...("route" in arg ? { why: "route" } : {}), ...arg }, { turn: TURN }),
	head_tower_send: (h, arg) => headTool(h.head, "tower_send", { workspace: "Beta", message: "A", ...arg }, { turn: TURN }),
};
/** Two values an argument can take, read off its schema: a boolean's two, the first two words of an enum or of a union, two ask ids for text. */
const twoOf = (p: { type?: string; enum?: unknown[]; anyOf?: { const?: unknown }[] }): unknown[] => (p.type === "boolean" ? [false, true] : p.enum ? p.enum.slice(0, 2) : p.anyOf ? p.anyOf.slice(0, 2).map((x) => x.const) : p.type === "string" ? ["H1", "H2"] : []);

test("MIDRUN5-F010 (I4): every argument of a settling send is named with what it is to the delivery id, read off the tool's schema, and each flag of the header is in the id", async () => {
	for (const [tool, schema] of Object.entries(SCHEMAS) as [keyof typeof SEND_ARGS, (typeof SCHEMAS)[keyof typeof SEND_ARGS]][]) {
		assert.deepEqual(Object.keys(SEND_ARGS[tool]).sort(), Object.keys(schema.properties).sort(), `${tool}: name each argument in SEND_ARGS (runtools.ts) as text, target, event, flag, or apart`);
		for (const [arg, what] of Object.entries(SEND_ARGS[tool])) {
			if (what !== "flag" && arg !== "basis") continue;
			const values = twoOf(schema.properties[arg]!);
			assert.equal(values.length, 2, `${tool}.${arg}: two values from its schema`);
			const h = hostOf();
			for (const value of values) await WITH[tool](h, { [arg]: value });
			const [one, two] = h.ids;
			assert.match(String(one), /^[0-9a-f]{16}$/, `${tool}.${arg}: a delivery id`);
			// A flag of the header changes how the receiver handles the message: another value is another send. `basis` the server keeps: a retry that gives another is the same send.
			if (what === "flag") assert.notEqual(two, one, `${tool}.${arg}: ${JSON.stringify(values)} are two sends, with two delivery ids`);
			else assert.equal(two, one, `${tool}.${arg}: kept by the server, so the same send`);
		}
	}
});

test("MIDRUN4-F002 (I4): the head's forward tried again goes under its first ask, and another forward of the same turn under an ask of its own", async () => {
	const h = hostOf();
	for (const message of ["run the nightly check", "run the nightly check", "and report"]) await headTool(h.head, "tower_send", { workspace: "Beta", message }, { turn: TURN });
	assert.deepEqual(h.asks.map((a) => a.id), ["H1", "H2"]);
	assert.equal(fieldsOf(`[straw net dlv=${h.ids[0]}] x`)?.dlv, h.asks[0]!.dlv, "the ask keeps the forward's delivery id");
});

test("the relative paths the structure test reads exist", () => {
	for (const file of ["src/server/allyledger.ts", "src/server/allyport.ts", "src/server/runtools.ts", "src/server/headtools.ts"]) assert.ok(statSync(join(root, file)).isFile(), relative(root, join(root, file)));
});
