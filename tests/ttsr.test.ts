import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { renderDoctor } from "../src/doctor.ts";
import { registerDoctor } from "../src/doctorlive.ts";
import rolePack from "../src/rolepack.ts";

// No pane, server, host, or personal files: exercise pi's extension events and the resulting tool decisions and messages.
type Handler = (event: unknown, ctx: unknown) => unknown;
function world(t: TestContext) {
	const root = mkdtempSync(join(tmpdir(), "sb-ttsr-")), cwd = join(root, "checkout"), agent = join(root, "agent");
	const user = join(agent, "rules"), local = join(cwd, ".pi", "rules"), checkout = join(cwd, ".agents", "rules");
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agent;
	t.after(() => {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous;
		delete process.env.PI_SUBAGENT_ID;
		delete process.env.PI_SUBAGENT_AGENT;
		rmSync(root, { recursive: true, force: true });
	});
	const file = (dir: string, name: string, content: string) => {
		mkdirSync(dir, { recursive: true });
		const path = join(dir, `${name}.md`);
		writeFileSync(path, content);
		return path;
	};
	const rule = (dir: string, name: string, fields = "", body = name) => file(dir, name, `---\ncondition: hit\n${fields}\n---\n${body}`);
	const session = (role: string | null = "main", rival?: string, before = true) => {
		if (role === "main") delete process.env.PI_SUBAGENT_ID; else process.env.PI_SUBAGENT_ID = "child";
		if (role && role !== "main") process.env.PI_SUBAGENT_AGENT = role; else delete process.env.PI_SUBAGENT_AGENT;
		const handlers = new Map<string, Handler[]>(), listeners = new Map<string, Set<(data: unknown) => void>>();
		const notices: string[] = [], messages: unknown[] = [], entries: unknown[] = [], commands: { name: string; path: string; handler?: Handler }[] = [];
		let aborted = 0;
		const ctx = { cwd, isProjectTrusted: () => false, ui: { notify: (message: string) => notices.push(message) }, sessionManager: { getBranch: () => entries }, abort: () => aborted++ };
		const events = {
			on(channel: string, fn: (data: unknown) => void) {
				const set = listeners.get(channel) ?? new Set();
				listeners.set(channel, set.add(fn));
				return () => set.delete(fn);
			},
			emit(channel: string, data: unknown) { for (const fn of listeners.get(channel) ?? []) fn(data); },
		};
		const pi = {
			events, on: (name: string, handler: Handler) => handlers.set(name, [...(handlers.get(name) ?? []), handler]),
			registerCommand: (name: string, options: { handler: Handler }) => commands.push({ name, path: join(root, "sb/src/rolepack.ts"), handler: options.handler }),
			getCommands: () => commands.map((c, i) => ({ name: commands.length > 1 ? `${c.name}:${i + 1}` : c.name, source: "extension", sourceInfo: { path: c.path } })),
			getAllTools: () => [], getActiveTools: () => [],
			appendEntry: (customType: string, data: unknown) => entries.push({ type: "custom", customType, data }),
			sendMessage: (message: unknown, options: unknown) => messages.push({ message, options }),
		} as unknown as ExtensionAPI;
		if (rival && before) commands.push({ name: "ttsr", path: rival });
		rolePack(pi);
		if (rival && !before) commands.push({ name: "ttsr", path: rival });
		const fire = async (name: string, event: unknown = {}) => {
			let result: unknown;
			for (const h of [...(handlers.get(name) ?? [])]) result = await h(event, ctx) ?? result;
			return result;
		};
		return {
			pi, ctx, events, notices, messages, entries, commands, fire, aborted: () => aborted,
			start: () => fire("session_start"),
			resolved: (data: object) => events.emit("pi-layers:resolved", { cwd, ...data }),
			samples(text: string) {
				const replies: (string[] | Promise<string[]>)[] = [];
				events.emit("pi-layers:check-stream-rule", { path: join(checkout, "proposal.md"), text, reply: (answer: string[] | Promise<string[]>) => replies.push(answer) });
				return replies;
			},
			async list() { await commands.find(c => c.name === "ttsr")!.handler!("", ctx); return notices.at(-1)!; },
			async tool(command = "hit", toolName = "bash", input: object = { command }) {
				return await fire("tool_call", { toolName, input, toolCallId: "call" }) as { block: boolean; reason: string } | undefined;
			},
			delta: (delta: string, type = "text_delta") => fire("message_update", { assistantMessageEvent: { type, delta, contentIndex: 0 } }),
		};
	};
	return { root, cwd, agent, user, local, checkout, file, rule, session };
}

test("only a named child sees its rule; main is not a bare child; absent lists apply to all", async t => {
	const w = world(t);
	for (const [name, agents] of Object.entries({ everyone: "", review: "agents: [reviewer]", both: "agents:\n  - reviewer\n  - worker", parent: "agents: [main]" })) w.rule(w.user, name, agents);
	for (const [role, expected] of [["reviewer", ["both", "everyone", "review"]], ["worker", ["both", "everyone"]], ["main", ["everyone", "parent"]], [null, ["everyone"]]] as const) {
		const s = w.session(role);
		await s.start();
		const blocked = await s.tool();
		assert.deepEqual(Array.from(blocked!.reason.matchAll(/<rule name="(\w+)"/g), m => m[1]), expected, String(role));
		assert.doesNotMatch(await s.list(), /unknown.*(?:reviewer|worker|main)/i);
		await s.delta("hit");
		assert.equal(s.aborted(), 0, "a tool match also counts as an injection for prose");
	}
});

test("role lists in flow and block form select the same children with quotes, comments, and CRLF", async t => {
	const w = world(t);
	for (const [i, fields] of ["agents: [reviewer, 'worker'] # both", 'agents:\n- "reviewer" # first\n- worker', "agents:\r\n  - worker\r\n  - reviewer", "agents: [reviewer,\n  worker]", "paths: [**/*.{ts,js}]\nagents: [reviewer, worker]"].entries()) {
		w.rule(w.user, `select${i}`, fields);
	}
	for (const role of ["reviewer", "worker", "main", null]) {
		const s = w.session(role);
		await s.start();
		assert.deepEqual(s.notices, []);
		assert.equal((await s.tool())?.reason.match(/<rule /g)?.length ?? 0, role === "worker" || role === "reviewer" ? 5 : 0);
	}
});

test("a malformed, empty or hidden agents field warns without turning a guard off for any role", async t => {
	const w = world(t);
	const cases = [
		"agents: []", "agents:", "agents: reviewer", "agents: reviewer, worker", "agents: [worker, 1]", "agents: [worker", "agents: ['']",
		"agents:\n  - reviewer\n  - false", "agents: [worker]\nagents: [reviewer]", "agents:\n  role: worker",
		'junk\nagents: [reviewer]', 'description: "open\nagents: [reviewer]', 'description: Use this: always\nagents: [reviewer]',
	];
	for (const [i, fields] of cases.entries()) w.rule(w.local, `guard${i}`, fields);
	for (const role of ["reviewer", "worker", "main", null]) {
		const s = w.session(role);
		await s.start();
		assert.equal(s.notices.length, 1);
		const list = await s.list();
		const blocked = await s.tool();
		for (const [i, fields] of cases.entries()) {
			assert.ok(list.includes(`guard${i}: agents must be a nonempty list of role names; applies to everyone`), fields);
			assert.ok(blocked?.reason.includes(`<rule name="guard${i}" blocking>`), fields);
		}
	}
});

test("a bad quoted scope or glob in a project file leaves the user's guard and /ttsr working", async t => {
	const w = world(t);
	w.rule(w.local, "bad-scope", String.raw`scope: tool:bash, "tool:write(*.\d)"`);
	w.rule(w.local, "bad-glob", String.raw`globs: *.ts, "*.\d"`);
	w.rule(w.user, "guard");
	const s = w.session();
	await s.start();
	assert.match((await s.tool())!.reason, /<rule name="guard" blocking>/);
	const list = await s.list();
	assert.match(list, /TTSR rules: 1/);
	for (const name of ["bad-scope", "bad-glob"]) {
		assert.ok(list.includes(`${name}.md:`));
		assert.ok(s.notices[0]!.includes(`${name}.md:`));
	}
});

test("/ttsr still reports a load failure if session history cannot be read", async t => {
	const w = world(t);
	w.rule(w.user, "guard");
	const s = w.session();
	s.ctx.sessionManager.getBranch = () => { throw new Error("history missing"); };
	await s.start();
	assert.match(await s.list(), /Problems:[\s\S]*history missing/);
	assert.equal((await s.tool())?.block, true);
});

test("trusted rule folders follow links but visit each real directory only once", async t => {
	const w = world(t), linked = join(w.root, "linked");
	w.rule(linked, "guard");
	w.rule(linked, "report-once", "interruptMode: oops");
	mkdirSync(w.checkout, { recursive: true });
	symlinkSync(linked, join(w.checkout, "forward"), "junction");
	symlinkSync(w.checkout, join(linked, "back"), "junction");
	const s = w.session();
	s.resolved({ ruleDirs: [w.checkout] });
	await s.start();
	assert.equal((await s.tool())?.block, true);
	assert.equal((await s.list()).match(/report-once:/g)?.length, 1);
});

test("the role catalog includes user and package roles; a misspelling warns even in another role", async t => {
	const w = world(t);
	w.file(join(w.agent, "agents"), "proof-reader", "---\nname: proof-reader\ndescription: Reads a proof\n---\nRead.");
	w.rule(w.user, "typo", "agents: [proof-reader, reviewer, reveiwer]");
	const s = w.session("worker");
	await s.start();
	assert.equal(await s.tool(), undefined);
	assert.match(s.notices.join("\n"), /TTSR rule problems:[\s\S]*typo:.*unknown.*reveiwer/i);
	assert.doesNotMatch(s.notices.join("\n"), /proof-reader|reviewer/);
	assert.match(await s.list(), /Problems:[\s\S]*reveiwer/);
});

test("pi-layers before or after sb: take only published folders, nearest first, with legacy .pi/rules first and user rules last", async t => {
	const w = world(t), outer = join(w.root, "outer", "custom"), inner = join(w.root, "inner", "custom");
	const dirs = [w.user, outer, inner, w.checkout, w.local];
	for (const [i, dir] of dirs.entries()) for (let j = i; j < dirs.length; j++) w.rule(dir, `name${j}`, "", `from-${i}`);
	w.rule(join(w.root, ".agents", "rules"), "unpublished");
	const event = { ruleDirs: [outer, inner, w.checkout] };
	for (const early of [true, false]) {
		const s = w.session();
		if (early) s.resolved(event);
		await s.start();
		if (!early) s.resolved(event);
		const result = (await s.tool())!.reason;
		assert.deepEqual(Array.from(result.matchAll(/from-\d/g), m => m[0]), ["from-4", "from-3", "from-2", "from-1", "from-0"]);
		assert.doesNotMatch(result, /unpublished/);
		await s.fire("session_shutdown");
	}
});

const stream = (fields: string, body = "Guard.") => `---\n${fields}\n---\n${body}`;
const published = (dir: string, name: string, body = name, fields = "condition: hit") => ({ path: join(dir, `${name}.md`), text: stream(fields, body) });

test("the query's effective Markdown replaces disk, including missing files and omissions; only published folders count", async t => {
	const w = world(t), s = w.session();
	w.rule(w.checkout, "changed", "", "stale"); w.rule(w.checkout, "removed");
	writeFileSync(join(w.checkout, "extra.mdc"), stream("condition: hit", "disk mdc"));
	const rules = [
		published(w.checkout, "changed", "effective"), published(join(w.checkout, "sub"), "added"),
		published(`${w.checkout}-other`, "sibling"), published("relative", "relative"),
		{ path: `${w.checkout}/../outside.md`, text: stream("condition: hit") },
		{ path: join(w.checkout, "extra.mdc"), text: stream("condition: hit", "event mdc") },
	];
	s.events.on("pi-layers:query", data => {
		const view = { cwd: w.cwd, ruleDirs: [w.checkout], rules };
		if (data && typeof data === "object" && "reply" in data && typeof data.reply === "function") data.reply(view);
		else s.resolved(view);
	});
	await s.start();
	assert.deepEqual(Array.from((await s.tool())!.reason.matchAll(/blocking>\n(.+)\n/g), m => m[1]), ["effective", "disk mdc", "added"]);
	s.resolved({ ruleDirs: [w.checkout], rules: [] });
	assert.equal((await s.tool())!.reason, '<rule name="extra" blocking>\ndisk mdc\n</rule>');
});

test("effective files keep source precedence and name order with disk mdc files; overlapping folders visit each file once", async t => {
	const w = world(t), s = w.session(), outer = join(w.root, "outer"), inner = join(outer, "nested");
	w.rule(w.local, "legacy"); w.rule(w.user, "common", "", "user copy"); w.rule(w.user, "user");
	mkdirSync(inner, { recursive: true });
	writeFileSync(join(inner, "middle.mdc"), stream("condition: hit", "middle"));
	const bad = published(inner, "bad", "", "condition: hit\ninterruptMode: bad");
	s.resolved({ ruleDirs: [outer, inner], rules: [
		published(outer, "common", "outer copy"), published(outer, "first"), published(outer, "legacy", "layer copy"),
		bad, published(inner, "common", "inner copy"), published(inner, "last"), published(inner, "next"), bad,
	] });
	await s.start();
	assert.deepEqual(Array.from((await s.tool())!.reason.matchAll(/blocking>\n(.+)\n/g), m => m[1]), ["legacy", "inner copy", "last", "middle", "next", "first", "user"]);
	assert.equal((await s.list()).match(/bad: invalid interruptMode/g)?.length, 1);
});

test("later snapshots replace the watch list but keep once and after-gap history", async t => {
	const w = world(t), s = w.session();
	const publish = (body: string) => s.resolved({ ruleDirs: [w.checkout], rules: [
		published(w.checkout, "once", body, "condition: hit\ninterruptMode: never"),
		published(w.checkout, "again", body, "condition: hit\ninterruptMode: never\nrepeatMode: after-gap\nrepeatGap: 2"),
		published(w.checkout, body, body, `condition: ${body}`),
	] });
	publish("old"); await s.start();
	const remind = async () => {
		await s.tool();
		return s.fire("tool_result", { toolCallId: "call", content: [] });
	};
	assert.ok(await remind());
	await s.fire("turn_end"); publish("new");
	assert.equal(await s.tool("old"), undefined);
	assert.ok((await s.tool("new"))?.block);
	assert.equal(await remind(), undefined);
	await s.fire("turn_end");
	assert.deepEqual(await remind(), { content: [{ type: "text", text: '<rule name="again">\nnew\n</rule>' }] });
});

test("older pi-layers contributes only explicitly listed files from trusted layers; another cwd and a missing publisher add nothing", async t => {
	const w = world(t), dir = join(w.root, "layer"), file = w.rule(dir, "published"), untrusted = w.rule(dir, "untrusted");
	w.rule(dir, "not-listed"); w.rule(w.checkout, "not-trusted"); w.rule(w.local, "legacy"); w.rule(w.user, "user");
	const s = w.session();
	await s.start();
	s.resolved({ cwd: join(w.root, "other"), ruleDirs: [dir, w.checkout] });
	assert.match(await s.list(), /TTSR rules: 2/);
	s.resolved({ layers: [{ trusted: true, contributes: { rules: [file] } }, { trusted: false, contributes: { rules: [untrusted] } }] });
	const text = (await s.tool())!.reason;
	assert.match(text, /published/);
	assert.doesNotMatch(text, /untrusted|not-listed|not-trusted/);
	s.resolved({ ruleDirs: [] });
	assert.doesNotMatch(await s.list(), /published/);
});

test("a second TTSR owns /ttsr alone in either load order; sb doctor names it and sb neither blocks nor injects", async t => {
	const w = world(t);
	w.rule(w.user, "active");
	for (const owner of ["weihung-basic-agent/pi/extensions/ttsr.ts", "pi-anchorloop/pi/ttsr.ts"]) for (const before of [true, false]) {
		const rival = join(w.root, owner), s = w.session("reviewer", rival, before);
		await s.start();
		s.resolved({ ruleDirs: [w.user] });
		assert.equal(await s.tool(), undefined);
		await s.delta("hit");
		assert.equal(s.aborted(), 0);
		assert.deepEqual(s.entries, []);
		assert.equal(s.commands.length, 1);
		assert.deepEqual(s.samples("invalid"), []);
		const doctor = registerDoctor(s.pi, { env: { PI_CODING_AGENT_DIR: w.agent }, role: () => "main" });
		const report = renderDoctor(doctor.report(undefined));
		assert.match(report, /TTSR.*stood down/i);
		assert.ok(report.includes(rival));
	}
});

test("only the watcher answers layers_edit synchronously, using the proposed rule without changing the watch list", async t => {
	const w = world(t), s = w.session();
	await s.start();
	const rule = stream("condition: ['^stop$', '^halt$']\nscope: tool:MonitorCreate\nagents: [reviewer]\nblocks:\n  - stop\n  - halt\nallows: go");
	const replies = s.samples(rule);
	assert.equal(replies.length, 1);
	assert.deepEqual(await replies[0], []);
	assert.equal(await s.tool("stop", "MonitorCreate"), undefined);
	assert.deepEqual(s.entries, []);
	await s.fire("session_shutdown");
	assert.deepEqual(s.samples(rule), []);
});

test("sample failures name every mistaken command in each shell scope; no path or interrupt is invented", async t => {
	const s = world(t).session(); await s.start();
	const check = async (fields: string) => {
		const [reply] = s.samples(stream(`condition: hit\nblocks: [hit, miss]\nallows: [hit twice, safe]\n${fields}`));
		assert.ok(reply);
		return await reply;
	};
	const failures = await check("scope: tool:bash, tool:MonitorCreate");
	assert.equal(failures.length, 4);
	for (const tool of ["bash", "MonitorCreate"]) for (const sample of ["miss", "hit twice"]) {
		assert.ok(failures.some(line => line.includes(tool) && line.includes(sample)));
	}
	for (const fields of ["scope: tool:bash(*.ts)", "globs: '*.ts'", "interruptMode: never"]) {
		assert.ok((await check(fields)).some(line => line.includes("hit") && !line.includes("twice")), fields);
	}
	assert.match((await check("scope: tool:write")).join(" "), /scope/i);
});

test("layers_edit refuses unbuilt rules, partial builds, and missing or empty sample sets", async t => {
	const s = world(t).session(); await s.start();
	const good = "blocks: hit\nallows: safe";
	for (const [fields, problem] of [
		[good, /rule/i], [`condition: hit\nenabled: false\n${good}`, /rule/i],
		[`condition: [hit, '(']\n${good}`, /invalid condition/], [`condition: hit\nscope: 'tool:bash, bad!'\n${good}`, /invalid scope/],
		[`condition: hit\nscope: tool:bash, "bad\\d"\n${good}`, /escape|JSON/i],
		["condition: hit\nallows: safe", /blocks/], ["condition: hit\nblocks: []\nallows: safe", /blocks/],
		["condition: hit\nblocks: hit", /allows/], ["condition: hit\nblocks: hit\nallows: []", /allows/],
	] as const) {
		const [answer] = s.samples(stream(fields));
		assert.ok(answer, fields);
		assert.match((await answer).join(" "), problem, fields);
	}
});

test("runaway sample matching fails closed and leaves the watcher able to check another edit", async t => {
	const s = world(t).session(); await s.start();
	const [answer] = s.samples(stream(`condition: '^(a+)+$'\nblocks: a\nallows: ${"a".repeat(32)}!`));
	assert.ok(answer);
	assert.match((await answer).join(" "), /timed out/i);
	assert.deepEqual(await s.samples(stream("condition: hit\nblocks: hit\nallows: safe"))[0], []);
});

test("the user rules link works for repeated shell mistakes, but not a pane monitor's instructions or a safe command", async t => {
	const w = world(t), linked = join(w.root, "rules");
	mkdirSync(w.agent);
	w.file(linked, "guard", "---\ncondition: 'forbidden'\nscope: 'tool:bash, tool:MonitorCreate'\n---\nUse the safe command.");
	symlinkSync(linked, w.user, "junction");
	const s = w.session();
	await s.start();
	for (const tool of ["bash", "MonitorCreate"]) for (let i = 0; i < 2; i++) {
		const blocked = await s.tool("forbidden", tool);
		assert.equal(blocked?.block, true);
		assert.match(blocked!.reason, /<rule name="guard" blocking>/);
	}
	assert.equal(await s.tool("", "MonitorCreate", { herdrPaneId: "pane", onSignal: "forbidden" }), undefined);
	assert.equal(await s.tool("safe"), undefined);
});

test("an old entry and repeated layer publications do not replay a rule; interrupted output stays out of context", async t => {
	const w = world(t);
	w.rule(w.user, "saved"); w.rule(w.checkout, "fresh", "scope: text");
	const s = w.session();
	s.entries.push({ type: "custom", customType: "ttsr_injection", data: { rules: ["saved"] } });
	await s.start();
	s.resolved({ ruleDirs: [w.checkout] });
	await s.delta("hi"); await s.delta("t");
	assert.equal(s.aborted(), 1);
	const partial = { role: "assistant", stopReason: "aborted", timestamp: 15 }, keep = { role: "assistant", timestamp: 12 };
	await s.fire("message_end", { message: partial }); await s.fire("agent_settled");
	assert.deepEqual(await s.fire("context", { messages: [keep, partial] }), { messages: [keep] });
	assert.deepEqual(s.entries.at(-1), { type: "custom", customType: "ttsr_injection", data: { rules: ["fresh"] } });
	assert.deepEqual(s.messages, [{ message: { customType: "ttsr-injection", content: '<rule name="fresh" interrupted>\nfresh\n</rule>', display: true, details: { rules: ["fresh"] } }, options: { triggerTurn: true } }]);
	s.resolved({ ruleDirs: [w.checkout] });
	await s.fire("turn_start"); await s.delta("hit");
	assert.equal(s.aborted(), 1);
});

test("passive matches follow the result or prose, and after-gap counts completed turns across a refresh", async t => {
	const w = world(t);
	w.rule(w.local, "later", "interruptMode: never\nrepeatMode: after-gap\nrepeatGap: 2");
	const s = w.session();
	await s.start();
	assert.equal(await s.tool(), undefined);
	const content = [{ type: "text", text: "output" }];
	assert.deepEqual(await s.fire("tool_result", { toolCallId: "call", content }), { content: [...content, { type: "text", text: '<rule name="later">\nlater\n</rule>' }] });
	for (let turn = 1; turn <= 2; turn++) {
		await s.fire("turn_end"); s.resolved({ ruleDirs: [w.checkout] }); await s.fire("message_start"); await s.delta("hit");
		await s.fire("message_end", { message: { role: "assistant", stopReason: "stop" } });
		assert.equal(s.messages.length, turn - 1);
	}
	assert.equal(s.aborted(), 0);
	assert.deepEqual(s.messages, [{ message: { customType: "ttsr-injection", content: '<rule name="later">\nlater\n</rule>', display: true, details: { rules: ["later"] } }, options: { deliverAs: "followUp", triggerTurn: true } }]);
});
