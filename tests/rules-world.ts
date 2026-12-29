import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Rule, RulesFile } from "../src/rules/record.ts";
import { ruleReply } from "../src/server/ruleops.ts";
import { slotOf } from "../src/server/record.ts";
import { type Agent, World } from "./fakes.ts";
import { repos } from "./topic-fixture.ts";

// The world of the rule tests: sessions whose requests reach the server's own `rule` command, with no server running.

export const ASKED = "要不要先停開新票（急件和客戶問題除外），把做到一半的收完？", YES = "可以，就這麼做";
export class RuleWorld extends World {
	r = repos();
	/** What reached the server; `down`: nobody answers. */
	down = false;
	now = Date.parse("2026-12-24T15:18:00Z");
	constructor() {
		super();
		const other = this.ask;
		this.ask = async (request, options) => (request.cmd !== "rule" ? other(request, options) : this.down ? { ok: false, error: "no server" } : ruleReply({ slot: slotOf(this.stateDir, {}), now: () => this.now }, request as never)!);
	}
	async main(id: string, o: Partial<Parameters<World["agent"]>[0]> = {}): Promise<Talker> {
		const a = this.agent({ id, name: `${id} main`, pane: "wA:p1", tab: "wA:t1", ui: true, deps: { now: () => this.now }, ...o });
		a.cwd = this.r.ttt;
		const submit = a.terminalEditor();
		await a.start();
		return talker(a, submit);
	}
	/** A main's line on the board, as its session writes it. */
	board(id: string, who: string, updated = this.now) { mkdirSync(join(this.stateDir, "board"), { recursive: true }); writeFileSync(join(this.stateDir, "board", `${id}.json`), JSON.stringify({ v: 1, session: id, who, updated, src: "todo", now: "", items: [] })); }
	file = (): RulesFile | undefined => (existsSync(join(this.stateDir, "rules.json")) ? (JSON.parse(readFileSync(join(this.stateDir, "rules.json"), "utf8")) as RulesFile) : undefined);
	rule = (id: string): Rule => this.file()!.rules.find((r) => r.id === id)!;
}
export interface Talker { a: Agent; says(text: string): Promise<void>; writes(text: string): void; answers(question: string, answer: string): Promise<void>; rule(params: Record<string, unknown>): Promise<string>; block(tool: string, input: Record<string, unknown>): Promise<string | undefined>; begins(): Promise<{ content: string; display?: boolean } | undefined> }
const talker = (a: Agent, submit: (text: string) => void): Talker => ({
	a,
	/** He types in this pane. */
	async says(text) { submit(text); await a.fire("input", { source: "interactive", text }); },
	/** The agent writes. */
	writes: (text) => void a.transcript.push({ type: "message", message: { role: "assistant", content: [{ type: "text", text }] } }),
	answers: (question, answer) => a.fire("tool_result", { toolName: "ask_user_question", toolCallId: "q", input: {}, content: [], isError: false, details: { cancelled: false, answers: [{ questionIndex: 0, question, kind: "option", answer }] } }),
	rule: async (params) => (await a.tool("boss_rule", params)).content.map((c) => (c as { text: string }).text).join("\n"),
	block: async (toolName, input) => ((r) => (r?.block ? r.reason : undefined))((await a.fireResult("tool_call", { toolName, toolCallId: `c${Math.random()}`, input })) as { block?: boolean; reason?: string } | undefined),
	/** A run starts: the list it is told, kept in the transcript as pi keeps it. */
	async begins() {
		const sections = {}, got = (await a.fireAll("before_agent_start", { prompt: "hi", systemPromptOptions: { sections } })) as { message?: { customType: string; content: string; details: unknown } }[];
		const message = got.map((x) => x.message).find((m) => m?.customType === "sb-rules");
		if (message) a.transcript.push({ type: "custom_message", id: `m${a.transcript.length}`, customType: message.customType, details: message.details });
		return message;
	},
});
