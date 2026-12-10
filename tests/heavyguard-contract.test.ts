import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { heavyGuard, LEDGER_ORDER } from "../src/heavyguard.ts";
import { openTable, slotsInForce } from "../src/heavyslots.ts";
import { runHeavy } from "../src/server/heavycli.ts";

// pi-todo-ledger's CONTRACT.md, "Witnessed runs" → "sb's wrapper forms" (version 1): the ledger reads a heavy command sb rewrote only in these two forms, which sb's tests pin. The guard rewrites the
// call's own input object in place (pi hands the tool that same object), and its `tool_call` handler must run after the ledger's, so the ledger reads the command the agent wrote.
//
// - `MonitorCreate`: `<q node> <q cli> heavy run --class <c> --tier <t> --session <q> --name <q> --label <q> [--bypass <b>] -- sh -c <q command>`, `<c>`, `<t>`, `<b>` words of letters, digits, `_`, `.`, `-`.
// - `bash`: a first line `export SB_HEAVY_HELD=<digits> SB_HEAVY_ID=<lowercase hex>`, then zero or more lines `export <NAME>=<value>` (`<NAME>` upper-case letters, digits and `_`; `<value>` such a word,
//   or `<q>`), each ended by a newline, then the command. `<q …>` is POSIX single quoting: `'` around the text, each `'` in it written `'\''`.

const Q = String.raw`'(?:[^']|'\\'')*'`, WORD = String.raw`[A-Za-z0-9_.-]+`;
const MONITOR_FORM = new RegExp(String.raw`^${Q} ${Q} heavy run --class ${WORD} --tier ${WORD} --session ${Q} --name ${Q} --label ${Q}(?: --bypass ${WORD})? -- sh -c (${Q})$`);
const BASH_FORM = new RegExp(String.raw`^export SB_HEAVY_HELD=\d+ SB_HEAVY_ID=[0-9a-f]+\n(?:export [A-Z0-9_]+=(?:${WORD}|${Q})\n)*([\s\S]+)$`);
const unquote = (q: string) => q.slice(1, -1).replaceAll(String.raw`'\''`, "'");

type Handler = (event: Record<string, unknown>, ctx: unknown) => unknown;
function guard(o: { level?: "green" | "amber" | "red"; boss?: boolean; ledgerAfter?: boolean } = {}) {
	const base = mkdtempSync(join(process.env.SB_TEST_ROOT!, "hgc-")), handlers = new Map<string, Handler[]>(), bus = new Map<string, ((d: unknown) => void)[]>(), warned: string[] = [];
	const pi = { on: (e: string, h: Handler) => void handlers.set(e, [...(handlers.get(e) ?? []), h]), getSessionName: () => "it's web", events: { on: (e: string, h: (d: unknown) => void) => void bus.set(e, [...(bus.get(e) ?? []), h]) } };
	const level = o.level ?? "green", table = openTable({ dir: join(base, "locks", "heavy"), now: () => 0, slots: () => ({ total: 4, inForce: slotsInForce(4, level), level, rowAt: 0 }) });
	heavyGuard(pi as never, { env: {}, stateDir: base, table, config: () => ({ slots: 4, rules: {} }), bossTurn: () => o.boss ?? false, tower: () => false, node: "/opt/node's/bin/node", cli: "/sb/cli.mjs", threads: () => 8, warn: (t) => void warned.push(t) });
	if (o.ledgerAfter) for (const h of bus.get("todo:ready") ?? []) h({ v: 1 }); // the ledger loaded after sb: its load-time event reaches sb's listener
	const ctx = { cwd: "/work/web", sessionManager: { getSessionId: () => "sess-1" } };
	const fire = async (toolName: string, input: Record<string, unknown>) => { for (const h of handlers.get("tool_call") ?? []) await h({ toolName, toolCallId: "c1", input }, ctx); };
	const end = async () => { for (const h of handlers.get("agent_end") ?? []) await h({}, ctx); rmSync(base, { recursive: true, force: true }); };
	return { fire, end, warned, base };
}

test("CONTRACT.md's MonitorCreate form: sb rewrites the call's own input to exactly it, with --bypass or without, and the agent's command reads back out whole", async () => {
	for (const [boss, command] of [[false, "npm test -- --grep 'it''s'"], [true, "vitest run"]] as const) {
		const g = guard({ boss }), input: Record<string, unknown> = { command, description: "unit" }, same = input;
		await g.fire("MonitorCreate", input);
		assert.equal(input, same, "the same object pi hands the tool");
		const m = MONITOR_FORM.exec(String(input.command));
		assert.ok(m, `not CONTRACT.md's MonitorCreate form: ${String(input.command)}`);
		assert.equal(unquote(m[1]!), command, "the command the agent wrote");
		assert.equal(/ --bypass boss -- /.test(String(input.command)), boss);
		await g.end();
	}
});

test("CONTRACT.md's bash form: sb rewrites the call's own input to the held line, the cap exports, then the command", async () => {
	for (const level of ["green", "red"] as const) {
		const g = guard({ level }), command = "npm test -- tests/a.test.ts\necho done", input: Record<string, unknown> = { command }, same = input;
		await g.fire("bash", input);
		assert.equal(input, same, "the same object pi hands the tool");
		const m = BASH_FORM.exec(String(input.command));
		assert.ok(m, `not CONTRACT.md's bash form: ${String(input.command)}`);
		assert.equal(m[1], command, "the command the agent wrote, after the exports");
		if (level === "red") assert.match(String(input.command), /\nexport [A-Z0-9_]+=/, "a capped run carries its exports in the form");
		await g.end();
	}
});

test("heavy run finds the matched rule again from the command when the wrapper passes no --matched", async () => {
	const base = mkdtempSync(join(process.env.SB_TEST_ROOT!, "hgr-")), out: string[] = [];
	const table = () => openTable({ dir: join(base, "locks", "heavy"), now: () => 0, slots: () => ({ total: 1, inForce: 1, level: "green", rowAt: 0 }) });
	const other = table().ticket({ session: "s-x", name: "x", label: "api build", class: "build", tier: "normal", head: "dotnet build" }).try().held!;
	let leave = (_: string) => {}, wrote = () => {};
	const first = new Promise<void>((done) => (wrote = done)); // its first line, which heavy run prints at once
	const io = { stateDir: base, env: { ...process.env, SB_HEAVY_HELD: undefined }, out: (t: string) => void (out.push(t), wrote()), err: (t: string) => void out.push(t), table: table(), now: () => 0, sleep: () => new Promise<void>((done) => setTimeout(done, 2)), cwd: base, signals: (l: (signal: string) => void) => void (leave = l) };
	const running = runHeavy(["run", "--class", "test", "--tier", "normal", "--session", "s", "--name", "n", "--label", "l", "--", "sh", "-c", "npm test"], io);
	try {
		await Promise.race([first, running]); // a run that ended before printing fails below, never hangs
		assert.deepEqual(JSON.parse(out[0]!), { progress: { message: "waiting for a heavy slot: 1st of 1 · matched: npm test" } });
	} finally {
		leave("SIGTERM"); // whatever the assertion said: the waiting run ends, so the process does
		assert.equal(await running, 143, "stopped while it waited: the command never ran");
		other.release();
		rmSync(base, { recursive: true, force: true });
	}
});

test("a ledger heard loading after sb is told once, at the first rewrite: its handler would read the wrapped command", async () => {
	const g = guard({ ledgerAfter: true });
	await g.fire("MonitorCreate", { command: "npm test" });
	await g.fire("MonitorCreate", { command: "npm test" });
	assert.deepEqual(g.warned, [LEDGER_ORDER]);
	await g.end();
	const first = guard();
	await first.fire("MonitorCreate", { command: "npm test" });
	assert.deepEqual(first.warned, [], "a ledger that loaded first is never heard: nothing to say");
	await first.end();
});
