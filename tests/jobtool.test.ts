import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createRemoteTurns } from "../src/link/hooks.ts";
import { JOB_LIMITS } from "../src/link/jobwire.ts";
import { JOB_TOOL, queryOf, registerJobTool, viaServer } from "../src/link/jobtool.ts";
import { MESSAGE_TYPE } from "../src/link/turn.ts";
import { recordPath } from "../src/roles.ts";
import { createDeliver } from "../src/server/jobdeliver.ts";
import { createJobs } from "../src/server/jobops.ts";
import { bob, TEAM_HEX } from "./link/holder-world.ts";

// link_job (docs/specs/2026-12-06-straw-link-later.md §0): the tool's own refusals and its call to the sb server; a remote turn refused before the tool runs; the requester's refusals before anything is
// sent; the line delivered to the session that asked, else its successor by the role records, else its workspace's standing main, else logged.

let root = "";
beforeEach(() => void (root = mkdtempSync(join(tmpdir(), "psb-jobtool-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

function tool(o: { remote?: boolean; env?: NodeJS.ProcessEnv } = {}) {
	const asked: Record<string, unknown>[] = [];
	let registered: { name: string; execute: (id: string, p: Record<string, unknown>, s?: unknown, u?: unknown, ctx?: unknown) => Promise<{ content: { text: string }[] }> } | undefined;
	registerJobTool({ pi: { registerTool: (t: unknown) => void (registered = t as typeof registered) } as unknown as Pick<ExtensionAPI, "registerTool">, remote: () => o.remote === true, env: o.env ?? { SB_TIER: "high" }, ask: async (op) => (asked.push(op), { ok: true, text: "sent" }) });
	return { asked, run: (p: Record<string, unknown>) => registered!.execute("c", p, undefined, undefined, { cwd: root }) };
}

test("the tool sends its fields and the tier to the server, reads a query file in the session's folder, and refuses a teammate's turn", async () => {
	const t = tool();
	assert.equal((await t.run({ action: "run", device: "box-2", job: "v3-unit", ref: "feat/x", why: "gate" })).content[0]!.text, "sent");
	assert.deepEqual(t.asked[0], { op: "link-job", action: "run", tier: "high", device: "box-2", job: "v3-unit", ref: "feat/x", why: "gate" });
	writeFileSync(join(root, "q.sql"), "select count(*) from orders;\n");
	await t.run({ action: "evidence", target: "ws01-staging", queryFile: "q.sql", why: "slip evidence" });
	assert.equal(t.asked[1]!.query, "select count(*) from orders;\n");
	assert.equal(t.asked[1]!.tier, "high");
	await assert.rejects(t.run({ action: "evidence", target: "t", query: "x", queryFile: "q.sql", why: "w" }), /query or queryFile, not both/);
	writeFileSync(join(root, "big.sql"), "x".repeat(JOB_LIMITS.query + 1));
	assert.throws(() => queryOf({ queryFile: "big.sql" }, root), /over 65536 bytes/);
	assert.throws(() => queryOf({ query: "  " }, root), /needs the query/);
	await assert.rejects(tool({ remote: true }).run({ action: "status" }), /teammate's turn sends no link job/);
	assert.equal(tool({ env: {} }).asked.length, 0);
	const plain = tool({ env: {} });
	await plain.run({ action: "status" });
	assert.equal(plain.asked[0]!.tier, "normal", "no SB_TIER: normal");
	assert.equal(JOB_TOOL, "link_job");
});

test("a subagent's call goes to the server's link command and unwraps the holder's answer", async () => {
	const seen: unknown[] = [];
	const ask = viaServer(async (request) => (seen.push(request), { ok: true, answer: { ok: true, text: "J1 sent" } }), () => "child-1");
	assert.equal((await ask({ op: "link-job", action: "status" })).text, "J1 sent");
	assert.deepEqual(seen[0], { cmd: "link", from: "child-1", body: { op: "link-job", action: "status" } });
	await assert.rejects(viaServer(async () => ({ ok: true, answer: { ok: false, error: "no such job" } }), () => "c")({}), /no such job/);
	await assert.rejects(viaServer(async () => ({ ok: false, error: "no server" }), () => "c")({}), /no server/);
});

test("a remote turn is refused link_job and find_past whatever its sender's level", async () => {
	const handlers = new Map<string, (e: unknown, ctx: unknown) => unknown>();
	const pi = { events: { on: () => () => {}, emit: () => {} }, on: (t: string, h: (e: unknown, ctx: unknown) => unknown) => void handlers.set(t, h) } as unknown as ExtensionAPI;
	createRemoteTurns({
		pi, now: Date.now, config: () => ({ teams: new Map([[TEAM_HEX, { project: root, share: "status" as const, name: "t" }]]), trust: new Map([[bob.id, "dispatch" as const]]), problems: [] }),
		policy: { read: () => { throw Object.assign(new Error("none"), { code: "ENOENT" }); } }, home: root, agentDir: root, linkDir: root, gateMs: 40,
		setOrigin: () => {}, tower: () => "tower", log: () => {}, tell: () => {}, ask: async () => ({ ok: false, error: "none" }),
	});
	const call = () => handlers.get("tool_call")!({ toolName: "link_job", toolCallId: "c", input: { action: "run" } }, { cwd: root, hasUI: false });
	const past = () => handlers.get('tool_call')!({ toolName: 'find_past', toolCallId: 'p', input: { query: 'tea' } }, { cwd: root, hasUI: false });
	assert.equal(await past(), undefined);
	assert.equal(await call(), undefined, "a local turn reaches the tool");
	handlers.get("message_start")!({ message: { role: "custom", customType: MESSAGE_TYPE, details: { id: bob.id.padStart(32, "0"), team: TEAM_HEX, from: bob.id, label: "bob", short: bob.id.slice(0, 6) } } }, {});
	assert.deepEqual(await call(), { block: true, reason: "a remote turn cannot send, cancel or approve a link job, whatever its sender's level" });
	assert.equal((await past() as { block?: boolean })?.block, true);
});

test("refused before anything is sent: a device whose caps list no job.v1, one that serves no evidence, an attended box, a box held by another controller", async () => {
	const caps = new Map<string, string[]>([["d-old", []], ["d-box", ["job.v1"]], ["d-mac", ["job.v1"]], ["d-held", ["job.v1"]]]), sent: unknown[] = [];
	const holder = {
		resolveTeammate: (device: string) => ({ ok: true as const, id: device, short: "k3f9qa", label: device.slice(2), team: "t" }), capsFor: (_t: string, d: string) => caps.get(d) ?? [],
		attendedOf: (_t: string, d: string) => d === "d-mac", poolTargets: () => [{ team: "t", device: "d-held", label: "held", short: "k3f9qa", attended: false, poolOk: true, heldBy: "someone" }],
		deviceId: "me", deviceLabel: "mac", sendJob: async (...a: unknown[]) => void sent.push(a),
	};
	const jobs = createJobs({ stateDir: root, now: Date.now, log: () => {}, holder: () => holder as never, attended: () => true, deliver: { deliver: async () => "x" } });
	const c = { session: "s", name: "work-on" }, run = (device: string) => jobs.op({ action: "run", device, job: "v3-unit", ref: "main", why: "gate" }, c);
	assert.match(String((await run("d-old")).error), /^old \(k3f9qa\) takes no link jobs: its fresh caps list no job\.v1/);
	assert.match(String((await run("d-mac")).error), /is attended: jobs run on unattended boxes only/);
	assert.match(String((await run("d-held")).error), /held by another controller/);
	assert.match(String((await jobs.op({ action: "evidence", device: "d-box", target: "ws01", query: "select 1", why: "w" }, c)).error), /serves no evidence/);
	assert.match(String((await jobs.op({ action: "approve", id: "x" }, c)).error), /serves no evidence/);
	assert.equal(sent.length, 0);
	assert.ok((await run("d-box")).ok);
	assert.equal(sent.length, 1);
});

test("a line reaches the session that asked; when it is gone, its successor by the role records; else the workspace's standing main; else it is logged; a quiet note goes to the session only", async () => {
	const live = new Set(["s-old", "s-new", "s-standing"]), sends: { to: string; text: string; noWake?: boolean }[] = [], logged: string[] = [];
	const d = createDeliver({
		stateDir: root, serverId: "sb-server", log: (e) => void logged.push(e),
		sessions: async () => [...live].map((id) => ({ id, herdrLocation: { paneId: `p-${id}` } })),
		panes: async () => [{ pane_id: "p-s-standing", workspace_id: "w1", tokens: { sb_role: "main", sb_duty: "standing" } }, { pane_id: "p-s-new", workspace_id: "w1", tokens: { sb_role: "main", sb_duty: "coordinator" } }],
		client: () => ({ isConnected: () => true, send: async (to: string, m: { text: string; noWake?: boolean }) => (sends.push({ to, text: m.text, ...(m.noWake ? { noWake: true } : {}) }), { id: "x", delivered: true, delivery: "socket_delivered" }) }) as never,
	});
	assert.equal(await d.deliver({ session: "s-old", ws: "w1" }, "link_job J1: pass"), "s-old");
	assert.match(sends[0]!.text, /^\[straw net from="straw boss" id=sb-server role=session .*kind=link_job .*\] link_job J1: pass$/);
	live.delete("s-old");
	const file = "/sessions/2026-12-06T00-00-00-000Z_s-old.jsonl";
	mkdirSync(join(root, "roles"), { recursive: true });
	writeFileSync(recordPath(root, file), JSON.stringify({ role: "main", pane: "wA:p90", tab: "wA:t90", workspace: "w1", file, at: 1, handedOver: { at: 2, to: "s-new" } }));
	assert.equal(await d.deliver({ session: "s-old", ws: "w1" }, "two"), "s-new", "its successor");
	live.delete("s-new");
	assert.equal(await d.deliver({ session: "s-old", ws: "w1" }, "three"), "s-standing", "the workspace's standing main");
	assert.equal(await d.deliver({ session: "s-old", ws: "w1" }, "quiet", { quiet: true }), "logged", "a quiet note goes to the session only");
	live.delete("s-standing");
	assert.equal(await d.deliver({ session: "s-old", ws: "w1" }, "four"), "logged");
	assert.deepEqual(logged, ["job-line-kept", "job-line-kept"]);
	await d.deliver({ session: "s-x" }, "n", { quiet: true });
	live.add("s-x");
	await d.deliver({ session: "s-x" }, "n", { quiet: true });
	assert.equal(sends.at(-1)!.noWake, true, "a queued note does not wake");
});

test("the result line: a job's names the box, the sha, the time and the log; evidence's says ok, the provider's line, the file under ~, and a cut it reports", async () => {
	const { resultLine } = await import("../src/server/jobops.ts"), home = (await import("node:os")).homedir();
	const sent = { kind: "evidence" as const, name: "ws01-staging", why: "", tier: "normal" as const, by: "" };
	assert.equal(resultLine({ kind: "evidence", n: 4, sent, deviceLabel: "mac" }, { outcome: "pass", ms: 1, line: "84 lines, 12.3 KB · approved by standing main watch", file: { path: `${home}/.pi/agent/straw-boss/jobs/in/x/ws01-staging.txt`, bytes: 1, truncated: true } }),
		"evidence E4 «ws01-staging» from mac: ok · 84 lines, 12.3 KB · approved by standing main watch · file ~/.pi/agent/straw-boss/jobs/in/x/ws01-staging.txt (cut; the full file stays on mac)");
	assert.equal(resultLine({ kind: "evidence", n: 5, sent, deviceLabel: "mac" }, { outcome: "fail", exit: 2, ms: 1, line: "psql: could not connect" }), "evidence E5 «ws01-staging» from mac: fail (exit 2) · psql: could not connect");
	assert.equal(resultLine({ kind: "job", n: 7, sent: { ...sent, kind: "job", name: "v3-unit" }, deviceLabel: "box-2" }, { outcome: "fail", exit: 1, ms: 372_000, sha: "a1b2c3d4e5f6".padEnd(40, "0"), line: "Failed! 3 failed, 812 passed", file: { path: "/x/out.log", bytes: 1, truncated: false } }),
		"link_job J7 «v3-unit» on box-2 @a1b2c3d4e5f6: fail (exit 1) in 6m12s · Failed! 3 failed, 812 passed · log /x/out.log");
});

test("took rounds to whole seconds first: never 1m60s (review RV2-F012)", async () => {
	const { took } = await import("../src/server/jobops.ts");
	assert.deepEqual([took(59_600), took(119_700), took(372_000), took(4_400)], ["1m00s", "2m00s", "6m12s", "4s"]);
});
