import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { runTool, type ToolHost } from "../src/server/runtools.ts";
import { World } from "./fakes.ts";
import { FakeRelay } from "./link/fake-relay.ts";
import { alice, type Computer, computer, remoteMessage } from "./link/remote-world.ts";

// The pi surfaces of the owner lookup (docs/specs/2026-12-09-owner-lookup.md, slice 4): `board_read {ticket}` (section `owners` alone) and `/boss owner <id>` ask the sb server's `owner`; with no server they read the files
// themselves and say the cars are unknown; a tower run's board_read passes the ticket to the server; a remote turn gets no section `owners`.

let world = new World();
const computers: Computer[] = [], roots: string[] = [];
afterEach(async () => {
	await world.stopAll();
	world = new World();
	for (const c of computers.splice(0)) await c.world.stopAll();
	for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});
const now = Date.parse("2026-12-09T09:30:00Z");
const text = (r: { content: { type: string; text?: string }[] }) => r.content.map((x) => x.text).join("");
type Owners = { owners?: { ticket: string; cars?: string; owners: { kind: string; relation: string; session?: string; state?: string }[] } };
async function main(ask: (r: Record<string, unknown>, o: { start: string }) => Promise<{ ok: boolean; [k: string]: unknown }>) {
	const a = world.agent({ id: "a1", name: "api-main", pane: "wA:p1", tab: "wA:t1", deps: { now: () => now, ask } });
	await a.start();
	await a.promote();
	return a;
}

test("board_read {ticket} answers with the server's owner op, section owners alone; a bad id is refused", async () => {
	const asked: unknown[] = [];
	const a = await main(async (r, o) => (asked.push([r, o.start]), r.cmd === "owner" ? { ok: true, ticket: r.ticket, at: new Date(now).toISOString(), conflict: false, owners: [{ kind: "car", relation: "riding", match: "ticket", session: "c1", evidence: [] }] } : { ok: false, error: "not in this test" }));
	const got = JSON.parse(text(await a.tool("board_read", { ticket: "mp-1" }))) as Owners & Record<string, unknown>;
	assert.deepEqual(Object.keys(got), ["owners"]);
	assert.deepEqual(got.owners!.owners.map((o) => `${o.kind}:${o.relation}:${o.session}`), ["car:riding:c1"]);
	assert.ok(asked.some((x) => JSON.stringify(x) === JSON.stringify([{ cmd: "owner", ticket: "mp-1" }, "never"])), JSON.stringify(asked));
	await assert.rejects(a.tool("board_read", { ticket: "mp 1" }), /letters, digits/);
});

test("with no server, board_read {ticket} and /boss owner read the files themselves: cars unknown, a main the net does not show is dead", async () => {
	const a = await main(async () => ({ ok: false, error: "no sb server is running" }));
	const cap = join(world.stateDir, "capacity");
	mkdirSync(cap, { recursive: true });
	writeFileSync(join(cap, "gone-1.json"), JSON.stringify({ v: 1, session: "gone-1", updated: now, doing: [], ready: [], open: 1, tickets: [{ id: "MP-1", todo: 7, status: "in_progress", since: now - 3600_000 }], line: { at: now, now: "x", items: [], who: "old main" } }));
	const got = JSON.parse(text(await a.tool("board_read", { ticket: "MP-1" }))) as Owners;
	assert.equal(got.owners!.cars, "unknown (sb server not running)");
	assert.deepEqual(got.owners!.owners.map((o) => `${o.kind}:${o.relation}:${o.session}:${o.state}`), ["main:doing:gone-1:dead"]);
	a.notices.length = 0;
	await a.command("owner MP-1");
	const said = a.notices.map((n) => n.text).join("\n");
	assert.match(said, /^MP-1  doing +main "old main" \(dead\) todo #7 since \d\d:\d\d$/m);
	assert.match(said, /^cars: unknown \(sb server not running\)$/m);
	a.notices.length = 0;
	await a.command("owner");
	assert.match(a.notices.map((n) => n.text).join("\n"), /^Usage: \/boss owner <ticket id>/);
});

test("a tower run's board_read passes the ticket to the server's op and returns section owners alone", async () => {
	const seen: unknown[] = [];
	const host = { server: { status: () => ({}), logs: () => [], restart: async () => {}, owner: async (t: unknown) => (seen.push(t), { ticket: t, owners: [] }) } } as unknown as ToolHost;
	const got = await runTool(host, "local", "board_read", { ticket: "MP-2" });
	assert.deepEqual(JSON.parse(got.text), { owners: { ticket: "MP-2", owners: [] } });
	assert.deepEqual(seen, ["MP-2"]);
});

test("in a remote turn board_read {ticket} leaves section owners out, as section pool is", async () => {
	const root = mkdtempSync(join(tmpdir(), "psb-boardread-owner-"));
	roots.push(root);
	const c = computer(root, new FakeRelay(), "b", { gateMs: 60 });
	computers.push(c);
	await c.tower.start();
	const local = JSON.parse(text(await c.tower.tool("board_read", { ticket: "MP-1" }))) as Owners;
	assert.ok(local.owners, "a local turn gets it");
	await c.tower.fire("message_start", { message: remoteMessage(alice) });
	const remote = JSON.parse(text(await c.tower.tool("board_read", { ticket: "MP-1" }))) as Owners & { local?: unknown };
	assert.equal(remote.owners, undefined);
	assert.ok(remote.local, "the board as the sender may read it");
	await c.tower.fire("agent_settled", { aborted: false });
});
