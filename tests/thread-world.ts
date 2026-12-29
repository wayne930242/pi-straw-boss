import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach } from "node:test";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import { createStrawBoss } from "../src/panefull.ts";
import { HOST_STATE_KEY, hostState, setHostState } from "../src/host/state.ts";
import { type Agent, World } from "./fakes.ts";
import { type Hosted, startHosted } from "./gui-world.ts";

// A review thread end to end (docs/specs/2026-11-23-lite-b2-d-e-f.md §2, §2.7 test 2): a main pairs a worker and a reviewer with `boss_pair`; each child's own module (src/threadtools.ts, loaded as pi loads it, through src/panefull.ts) asks
// the running sb server over its real control socket (`callServer`: the record, the hello secret), which ties the child to its dispatcher by pi-herdr-agents' files laid out here.

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "psb-thread-")));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
const old = hostState();
let world: World | undefined, hosted: Hosted | undefined, n = 0;
afterEach(async () => {
	await hosted?.stop(); await world?.stopAll(); hosted = world = undefined;
	if (old) setHostState(old); else Reflect.deleteProperty(globalThis, HOST_STATE_KEY);
});

/** A restricted role's real `tools:` list, plus `caller_ping` as passed to the child. */
export const toolsFor = (role: string) => [...(/^tools: (.+)$/m.exec(readFileSync(new URL(`../roles/${role}.md`, import.meta.url), "utf8"))?.[1] ?? "").split(",").map((t) => t.trim()), "caller_ping"];

/** A computer: an sb server over a fake Herdr and broker, a main `P` and a member `M` in one tab, a main `Q` in another, and pi's agent folder, where the server's state folder is the one a child's `callServer` looks in. */
export async function computer() {
	setHostState({ state: "active", from: "test" });
	const agent = join(scratch, `agent-${++n}`), env = { HOME: join(scratch, `home-${n}`), PI_CODING_AGENT_DIR: agent };
	world = new World();
	world.stateDir = join(agent, "straw-boss");
	mkdirSync(world.stateDir, { recursive: true });
	writeFileSync(join(world.stateDir, "config.json"), JSON.stringify({ towerRuns: { enabled: false } }));
	world.herdr.addTab("wA:t1", "work");
	world.herdr.addTab("wA:t2", "other");
	const restart = async () => {
		await hosted?.stop();
		hosted = await startHosted(world!, { pid: process.pid, env, options: { threads: { holdMs: 20_000 } } });
	};
	await restart();
	const parent = world.agent({ id: "P", name: "auth", pane: "wA:p1", tab: "wA:t1" }), member = world.agent({ id: "M", name: "helper", pane: "wA:p2", tab: "wA:t1" }), other = world.agent({ id: "Q", name: "billing", pane: "wA:p3", tab: "wA:t2" });
	await parent.start();
	await member.start();
	await other.start();
	await parent.promote();
	await other.promote();
	return { env, parent, member, other, restart, world, sessions: join(agent, "sessions", "--Users-me-proj--") };
}
type Computer = Awaited<ReturnType<typeof computer>>;

export interface Tool { name: string; defaultActive?: boolean; execute?: (id: string, params: never, signal: AbortSignal | undefined, onUpdate: ((partial: unknown) => void) | undefined, ctx: unknown) => Promise<{ content: { text: string }[]; details: Record<string, unknown> }> }
/**
 * A child pi that pi-herdr-agents launched from `parent` under `name`, with the files it leaves (the launch script, the activity file, the session file) and no pane (a Core-launched child). Its tool registry follows pi 1.3.0
 * (agent-session.js `_refreshToolRegistry`): with `--tools` (`allow`), a tool the list does not name stays out of the registry and every registered one is active; without, a tool is active unless it says `defaultActive: false`.
 */
export function launch(c: Computer, parent: string, o: { id: string; name: string; agent: string; allow?: string[] }) {
	const art = join(c.sessions, "artifacts", parent), session = join(c.sessions, `2026-11-23T00-00-00-000Z_${o.id}-1a2b-3c4d-5e6f.jsonl`), activity = join(art, "subagent-activity", `${o.id}.json`);
	mkdirSync(join(art, "subagent-scripts"), { recursive: true });
	mkdirSync(dirname(activity), { recursive: true });
	writeFileSync(activity, JSON.stringify({ version: 1, id: o.id, phase: "active", updatedAt: Date.now() }));
	writeFileSync(join(art, "subagent-scripts", `${o.name}-${o.id}.sh`), `#!/bin/sh\nexport PI_SUBAGENT_ID='${o.id}'\nexport PI_SUBAGENT_NAME='${o.name}'\nexport PI_SUBAGENT_SESSION='${session}'\nexport PI_SUBAGENT_AGENT='${o.agent}'\nexec pi\n`);
	const env = { ...c.env, PI_SUBAGENT_ID: o.id, PI_SUBAGENT_NAME: o.name, PI_SUBAGENT_SESSION: session, PI_SUBAGENT_ACTIVITY_FILE: activity, PI_SUBAGENT_AGENT: o.agent };
	const handlers = new Map<string, ((event: unknown, ctx: unknown) => unknown)[]>(), registry = new Map<string, Tool>(), state = { active: [] as string[] };
	let calls = 0;
	const register = (tool: Tool) => {
		if (o.allow && !o.allow.includes(tool.name)) return;
		registry.set(tool.name, tool);
		state.active = o.allow ? [...registry.keys()] : [...new Set([...state.active, ...(tool.defaultActive === false ? [] : [tool.name])])];
	};
	const pi = {
		events: createEventBus(),
		on: (type: string, handler: (event: unknown, ctx: unknown) => unknown) => void handlers.set(type, [...(handlers.get(type) ?? []), handler]),
		registerTool: register,
		getAllTools: () => [...registry.values()].map((tool) => ({ name: tool.name })),
		getActiveTools: () => [...state.active],
		setActiveTools: (names: string[]) => void (state.active = names.filter((name) => registry.has(name))),
		appendEntry: () => {},
	};
	const ctx = { hasPendingMessages: () => false, abort: () => {}, shutdown: () => {}, sessionManager: { getEntries: () => [], getSessionId: () => env.PI_SUBAGENT_ID ?? "child" } };
	for (const name of ["read", "bash", "write", "edit", "grep", "find", "ls", "show_doc", "caller_ping"]) register({ name }); // pi's own tools and the other extensions'
	createStrawBoss({ env })(pi as never);
	const fire = async (type: string, event: Record<string, unknown> = {}) => { for (const handler of handlers.get(type) ?? []) await handler({ type, ...event }, ctx); };
	return {
		state, registry, activity,
		start: async () => (await fire("session_start", { reason: "startup" }), await fire("before_agent_start", { prompt: "task" })),
		tool: async (name: string, params: Record<string, unknown>, update?: (progress: unknown) => void) => {
			assert.ok(registry.get(name)?.execute, `${o.name} has the tool ${name}`);
			return registry.get(name)!.execute!(`c${++calls}`, params as never, undefined, update, ctx);
		},
		/** pi-herdr-agents marks the run done as the child ends (auto-exit). */
		end: () => writeFileSync(activity, JSON.stringify({ version: 1, id: o.id, phase: "done", updatedAt: Date.now() })),
	};
}
export const thread = (c: { tool(name: string, params: Record<string, unknown>): Promise<{ details: Record<string, unknown> }> }, name: string, params: Record<string, unknown>) => c.tool(name, { thread: "T1", ...params }).then((r) => r.details);
/** What reached the main after `from`: messages over the broker, and messages sb handed its pi. */
export const heard = (c: Computer, p: Agent, from: { delivered: number; sent: number }) => [...c.world.broker.delivered.slice(from.delivered).filter((d) => d.to === p.id).map((d) => d.message), ...p.sent.slice(from.sent).map((m) => m.customType)];
