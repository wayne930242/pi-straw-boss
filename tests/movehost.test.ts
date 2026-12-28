import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { panes, report, type Session } from "../src/herdr.ts";
import { ledgerPath, takeLock } from "../src/revive.ts";
import { loadRecord, recordPath } from "../src/roles.ts";
import { moveHost, type MoveDeps } from "../src/server/movehost.ts";
import { fixture } from "./core-contract.ts";
import { fakeCore } from "./fake-core.ts";

const id = "a1b2c3d4-0000-4000-8000-00000000d1ad", source = "wA:p1";
async function world(t: TestContext) {
	const f = await fixture(t, fakeCore), { cwd: dir, h } = f, { run } = f.host();
	mkdirSync(join(dir, "roles")); h.shellPids = true; h.workspace("wA").worktree = { checkout_path: dir };
	const file = join(dir, `2026-12-01T00-00-00-000Z_${id}.jsonl`), path = recordPath(dir, file);
	const contents = JSON.stringify({ type: "session", id, cwd: dir }) + '\n{"type":"custom","data":{"todos":[1],"wait":"work","topic":"Build"}}\n';
	writeFileSync(file, contents);
	const here = h.addPane(source, "wA:t1"), peers: Session[] = [], signals: number[] = [];
	function peer(paneId: string, pid: number) {
		peers.push({ id, pid, status: "idle", herdrLocation: { status: "current", paneId } });
	}
	function joinHerdr(p: typeof here) {
		const pid = 1000 + signals.length;
		p.agent_session = { value: file }; p.agent_status = "idle"; p.tokens.sb_role = "main";
		p.processes = [{ pid, name: "pi" }]; peer(p.pane_id, pid);
	}
	joinHerdr(here);
	writeFileSync(path, JSON.stringify({ role: "main", pane: source, tab: here.tab_id, terminal: here.terminal_id, workspace: "wA", file, openedBy: "tower", duty: "coordinator", at: Date.now() }));
	h.onAgentStart = (p, args) => { assert.equal(args.at(-1), file); joinHerdr(p); };
	const d: MoveDeps = { run, stateDir: dir, root: dir, sessions: async () => peers.slice(), now: Date.now,
		check: async () => ({ accepted: true }), alive: pid => peers.some(p => p.pid === pid),
		signal(pid) {
			const p = h.panes.find(p => p.processes?.[0]?.pid === pid)!;
			assert.ok(p); signals.push(pid); p.agent = "shell"; p.processes = []; delete p.agent_session;
			peers.splice(peers.findIndex(s => s.pid === pid), 1);
		},
		async sleep() {
			for (const row of f.server.rows.values()) {
				const pane = `core:${row.id}`, index = peers.findIndex(p => p.herdrLocation?.paneId === pane);
				if (row.state === "ended" && index >= 0) peers.splice(index, 1);
				if (row.state !== "running" || index >= 0) continue;
				assert.equal(row.argv.at(-1), file); assert.equal(row.resume?.argv.at(-1), id);
				assert.equal(peers.length, 0); peer(pane, row.pid); row.labels.file = file;
				await report(run, "pane", pane, { sb_role: "main" });
			}
		},
	};
	return { ...f, d, peers, path, file, contents, here, signals, read: () => loadRecord(path)! };
}

test("one idle main there and back, without a revive or any change to the conversation", async t => {
	const f = await world(t);
	for (const expected of [/^core:/, /^wA:/]) {
		const result = await moveHost(f.d, id); assert.match(result.pane, expected);
		const record = f.read(); assert.equal(record.pane, result.pane); assert.equal(record.moving, undefined);
		assert.equal(record.terminal, (await panes(f.d.run)).find(p => p.pane_id === result.pane)?.terminal_id);
		assert.equal(record.openedBy, "tower"); assert.equal(record.duty, "coordinator");
		assert.equal(readFileSync(f.file, "utf8"), f.contents); assert.equal(f.peers.length, 1);
		assert.throws(() => readFileSync(ledgerPath(f.cwd, f.file)), /ENOENT/);
	}
	assert.deepEqual(f.signals, [1000]); assert.deepEqual(f.h.closed, [source]);
	assert.equal([...f.server.rows.values()][0]?.state, "ended");
});

for (const reason of ["busy", "question", "monitor", "loop", "subagents", "editor", "train", "tower", "worker", "parked", "locked", "offline", "twin", "changed"]) test(`no end or open for ${reason}`, async t => {
	const f = await world(t);
	if (reason === "locked") t.after(takeLock(f.cwd, f.file, Date.now()));
	else if (reason === "offline") await f.away();
	else if (reason === "twin") f.h.addPane("wB:p1", "wB:t1").agent_session = { value: f.file };
	else if (reason === "changed") f.here.terminal_id += "-new";
	else if (reason === "busy") f.peers[0]!.status = "thinking";
	else if (reason === "parked") writeFileSync(f.path, JSON.stringify({ ...f.read(), ended: { reason: "parked", at: Date.now() } }));
	else if (reason === "worker") writeFileSync(f.path, JSON.stringify({ ...f.read(), duty: "worker" }));
	else if (reason === "train" || reason === "tower") f.here.tokens.sb_role = reason;
	else f.d.check = async () => ({ accepted: false, reason });
	await assert.rejects(moveHost(f.d, id), /busy|question|monitor|loop|subagents|editor|main|locked|offline|twin|changed/);
	assert.deepEqual(f.signals, []); assert.equal(f.server.opened.length, 0); assert.equal(f.read().moving, undefined);
});
