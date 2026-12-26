import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import type { Agent } from "./fakes.ts";

// pi-todo-ledger itself in place of its fake (ledger-fake.ts), for the random days of car-random.ts: SB_LEDGER names a checkout of it with its packages installed. It needs pi's own session file, since a move or an import reads that. Nothing in it is changed.

export const realLedger = process.env.SB_LEDGER;
export async function attachReal(agent: Pick<Agent, "id" | "on" | "emit" | "tools">, journals: string, cwd: string, source = realLedger): Promise<{ file: string; branch(): unknown[] }> {
	const { default: extension } = await import(pathToFileURL(join(source!, "src/index.ts")).href), handlers = new Map<string, ((e: unknown, ctx: unknown) => unknown)[]>();
	const manager = SessionManager.create(cwd, journals, { id: agent.id });
	manager.appendMessage({ role: "user", content: "start", timestamp: Date.now() }); // pi writes the journal from here on
	const ctx = { hasUI: false, cwd, ui: { notify: () => {} }, sessionManager: manager };
	const tools = new Map<string, { execute(...a: unknown[]): Promise<object>; prepareArguments?(p: unknown): unknown }>();
	extension({
		registerTool: (t: { name: string }) => void tools.set(t.name, t as never), registerCommand: () => {}, registerShortcut: () => {}, getCommands: () => [], getAllTools: () => [],
		appendEntry: (customType: string, data: unknown) => void manager.appendCustomEntry(customType, data),
		on: (event: string, fn: (e: unknown, ctx: unknown) => unknown) => void handlers.set(event, [...(handlers.get(event) ?? []), fn]),
		events: { on: agent.on, emit: agent.emit },
	}, async () => { throw new Error("no overlay here"); });
	for (const fn of handlers.get("session_start") ?? []) await fn({ type: "session_start" }, ctx);
	const todo = tools.get("todo")!;
	agent.tools.set("todo", { execute: async (id: string, params: unknown) => {
		try { return await todo.execute(id, todo.prepareArguments?.(params) ?? params, undefined, undefined, ctx); } catch (e) { return { isError: true, content: [{ type: "text", text: (e as Error).message }] }; }
	} } as never);
	return { file: manager.getSessionFile()!, branch: () => manager.getBranch() };
}
