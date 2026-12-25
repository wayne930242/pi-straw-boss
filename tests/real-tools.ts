import "./pkg-loader.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import type { Agent } from "./fakes.ts";

// The real `todo` (pi-todo-ledger) and `team_work` (pi-team-work) tools in a session of the fake world, over a real session journal: what a text of sb tells a main to call is tried on the tools that take the call.

type Handler = (event: unknown, ctx: unknown) => unknown;
/** What the fake world keeps to itself. */
interface Inner { ctx: { sessionManager: unknown }; handlers: Map<string, Handler[]> }
/** `SB_LEDGER` names another checkout of the ledger, as in ledger-real.ts. */
const source = (name: string, file: string) => (name === "pi-todo-ledger" && process.env.SB_LEDGER ? pathToFileURL(join(process.env.SB_LEDGER, "src", file)).href : new URL(`../node_modules/${name}/src/${file}`, import.meta.url).href);
const load = async <T>(name: string, file = "index.ts") => (await import(source(name, file))) as T;

/** The agent as an extension's `pi`: its events, tools, handlers and journal. */
function piOf(agent: Agent) {
	const { handlers } = agent as unknown as Inner;
	return {
		events: { on: (channel: string, fn: (data: unknown) => void) => agent.on(channel, fn), emit: (channel: string, data: unknown) => agent.emit(channel, data) },
		on: (type: string, fn: Handler) => void handlers.set(type, [...(handlers.get(type) ?? []), fn]),
		registerTool: (tool: { name: string }) => void agent.tools.set(tool.name, tool as never),
		registerCommand() {}, registerShortcut() {}, getAllTools: () => [], getCommands: () => [],
		appendEntry: (customType: string, data: unknown) => void agent.entries.push({ customType, data }),
	};
}

/** Gives `agent` the real ledger over a real journal. Call before `agent.start()`. */
export async function attachRealLedger(agent: Agent, cwd: string): Promise<SessionManager> {
	const manager = SessionManager.create(cwd, mkdtempSync(join(tmpdir(), "journal-")), { id: agent.id });
	// pi writes the journal from its first conversation on.
	manager.appendMessage({ role: "user", content: "go on", timestamp: Date.now() });
	manager.appendMessage({ role: "assistant", content: [{ type: "text", text: "ok" }], api: "x", provider: "x", model: "x", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() } as never);
	(agent as unknown as Inner).ctx.sessionManager = manager;
	const entries = agent.entries, push = entries.push.bind(entries);
	entries.push = (...more) => { for (const e of more) manager.appendCustomEntry(e.customType, e.data); return push(...more); };
	(await load<{ default(pi: unknown): void }>("pi-todo-ledger")).default(piOf(agent));
	return manager;
}

/** Gives `agent` the real `team_work`, whose ttt answers with `run`. */
export async function attachTeamWork(agent: Agent, run: (args: string[]) => string | undefined): Promise<void> {
	const { createTeamWork } = await load<{ createTeamWork(o: object): (pi: unknown) => void }>("pi-team-work");
	const runner = async (_bin: string, args: string[]) => { const out = run(args); return out === undefined ? { code: 1, stdout: "", stderr: `no answer to ${args.join(" ")}` } : { code: 0, stdout: out, stderr: "" }; };
	createTeamWork({ env: { HOME: process.env.HOME }, runner })(piOf(agent));
}
