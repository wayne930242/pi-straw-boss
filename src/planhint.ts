import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { ExtensionAPI, ExtensionContext, ToolResultEvent } from "@earendil-works/pi-coding-agent";
import { isCoordinatorDuty } from "./duty.ts";
import { type Todo, todosOf } from "./items.ts";
import { realish, resolveArg } from "./link/allow.ts";
import { legacyDetails, snapshotScan } from "./todo.ts";

// The planning rule at the moment it is missed (docs/specs/2026-11-26-plan-graph-jit.md; boss 2026-11-26 「sb 在派工當下送規則」): a coordinator or standing main whose `todo` create leaves it with open
// todos and none names a graph gets planning.md §2 on that result, condensed from the file itself, so the wording has one source. Once, and once more only after its open todos named a graph
// (or it had none open) and then again named none. main.md keeps only its pointer; nothing here reaches a member, a worker, a train, or a tower.
//
// The `coordinating` skill the same way (boss 1/1 「交接、壓縮 以後這種狀況會比較明顯」): the order to run it stood in the system prompt, and half the sessions that launched never read it. The first result that starts or hands out work
// carries the whole file, unless it is in view since the last compaction. The branch is the only record: a compaction, a takeover or a new session leaves it without, and `/reload` changes nothing.

/** The block's last line: what the main does with it. */
export const PLAN_HINT_END = "Set the `graph` field on these todos.";
const OPENING = "sb: your open todos name no graph. From planning.md:";
/** The text of planning.md §2 the block leaves out, to stay near 1.2 KB: the capacity details, the worked example, and deferring. Each must be there: a cut that no longer matches is a file error. */
const DROPPED = [" Run the rest within the unattended capacity budget.", " (boss or project rule; default 1, API-bound 0.25)", /^```json\n[\s\S]*?^```\n?/m, /^- Defer: .*\n?/m];

/** One `## <n>.` section of planning.md, without its heading; a missing one is a file error. */
function section(text: string, n: number): string {
	const found = new RegExp(`^## ${n}\\. ([^\\n]+)\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, "m").exec(text);
	if (!found) throw new Error(`planning.md has no section ${n}`);
	return `${found[1]}: ${found[2].trim()}`;
}

/** The block from planning.md's text: §2, condensed, then its end line. `withSkill`: the skill goes with it, so only §2's todo fields do, and no rule stands in both. */
export function planHint(planning: string, withSkill = false): string {
	let body = section(planning, 2);
	for (const cut of DROPPED) {
		const next = body.replace(cut, "");
		if (next === body) throw new Error(`planning.md section 2 can no longer hold ${String(cut)}`);
		body = next;
	}
	body = body.replace(/\n{2,}/g, "\n").trim();
	if (withSkill) body = `The todo fields of a plan: ${[...body.matchAll(/`([\w.]+)`:/g)].map((m) => `\`${m[1]}\``).join(", ")}; the \`coordinating\` skill sent with it says what each holds, \`graph\` being a name of its section 1 and \`points\` the weight sb's budget counts.`;
	return `${OPENING}\n${body}\n${PLAN_HINT_END}`;
}

/** Whether a `todo` call creates a todo: a single create or a batch. */
const creates = (input: unknown) => typeof input === "object" && input !== null && (input as { action?: unknown }).action === "create";
/** The open todos of a plan: not completed, and not a train's step. */
const openOf = (list: readonly Todo[]) => list.filter((t) => t.status !== "completed" && !t.sb);

const SKILL_OPENING = "sb: this is the whole `coordinating` skill";
const HANDS_OUT = ["subagent", "subagent_resume", "boss_pair", "todo"];
/** A call that starts or hands out work: of `todo`, one that creates todos or sets one in progress. */
const handsOut = (tool: string, input: unknown) => {
	const { action, status } = input as { action?: unknown; status?: unknown };
	return HANDS_OUT.includes(tool) && (tool !== "todo" || action === "create" || action === "import" || (action === "update" && status === "in_progress"));
};
type Part = { type?: string; text?: string; id?: string; name?: string; arguments?: { path?: unknown; command?: unknown } };
type Entry = { type?: string; id?: string; message?: { role?: string; content?: string | Part[]; toolName?: string; toolCallId?: string; isError?: boolean } };
/** Since the last compaction: whether the skill's text came into view (a `read` or `bash` call on its file, `/skill:coordinating`, or sb's own delivery), and the assistant message whose calls run now. */
function inView(branch: readonly Entry[], file: string, cwd: string): { seen: boolean; turn?: string } {
	const home = homedir(), real = realish(file), spellings = [file, real].flatMap((path) => [path, path.replace(home, "~")]), failed = new Set<string>();
	const reads = ({ type, id, name, arguments: a }: Part) => type === "toolCall" && !failed.has(id!) && (name === "bash" ? spellings.some((path) => String(a?.command).includes(path))
		: name === "read" && typeof a?.path === "string" && a.path.endsWith(basename(file)) && realish(resolveArg(a.path, cwd, home)) === real);
	let turn: string | undefined;
	for (let i = branch.length - 1; i >= 0 && branch[i]!.type !== "compaction"; i--) {
		const { id, message: m } = branch[i]!;
		if (!m) continue;
		const parts = typeof m.content === "string" ? [{ text: m.content }] : (m.content ?? []), says = (start: string) => parts.some((p) => p.text?.startsWith(start));
		if (m.role === "assistant") turn ??= id;
		else if (m.isError) failed.add(m.toolCallId!);
		if (m.role === "assistant" ? parts.some(reads) : m.role === "user" ? says('<skill name="coordinating" ') : HANDS_OUT.includes(m.toolName!) && says(SKILL_OPENING)) return { seen: true, turn };
	}
	return { seen: false, turn };
}

/** `kind`: this session's main kind now (none while it is no main or runs a tower run); `planning`: the folder of planning.md (its §1-§2 hold no integration blocks), or its text for a test, read at the moment the block is sent. */
export function registerPlanHint(pi: ExtensionAPI, kind: () => string | undefined, planning: string | (() => string)): void {
	const scan = snapshotScan();
	let armed = true, insertArmed = true, checked = false;
	const checkSkill = (ctx: { ui: { notify(message: string, type: "warning"): void } }) => {
		if (checked || !isCoordinatorDuty(kind())) return;
		checked = true;
		const commands = pi.getCommands?.(); if (commands && !commands.some((c) => c.source === "skill" && c.name === "skill:coordinating"))
			ctx.ui.notify("sb: the `coordinating` skill is not installed, so planning has no skill to follow; dispatch still works.", "warning");
	};
	pi.on("session_start", (_event, ctx) => { armed = insertArmed = true; checked = false; checkSkill(ctx); });
	pi.on("before_agent_start", (_event, ctx) => checkSkill(ctx)); // includes a main promoted after startup
	pi.on("input", ({ source }) => { if (source !== "extension") insertArmed = true; });
	// pi runs the result hooks of one message's parallel calls before it stores any result: `sent` names the message that has the text on one of them.
	let sent: string | undefined;
	/** The text to add to this result; `true`: another result of the same message carries it. */
	const skillFor = (event: ToolResultEvent, ctx: ExtensionContext | undefined): string | true | undefined => {
		// A launch can fail in its details alone, and the model sees no result of a call that a script or a tool makes.
		if (event.parentToolCallId || (event.details as { error?: unknown } | undefined)?.error || !handsOut(event.toolName, event.input) || !ctx) return;
		const file = pi.getCommands?.().find((c) => c.source === "skill" && c.name === "skill:coordinating")?.sourceInfo?.path;
		if (!file) return;
		const { seen, turn } = inView(ctx.sessionManager.getBranch(), file, ctx.cwd);
		if (seen) return;
		if (turn !== undefined && turn === sent) return true;
		let text: string;
		try { text = readFileSync(file, "utf8"); } catch { return; }
		sent = turn;
		return `${SKILL_OPENING} (${file}). It holds from now on; you need not open the file. Its relative links start at that folder.\n\n${text.replace(/^---\r?\n[\s\S]*?\n---\r?\n/, "").trim()}`;
	};
	const planTexts = (event: ToolResultEvent, ctx: ExtensionContext | undefined, withSkill: boolean): string[] => {
		const snapshot = ctx ? scan(ctx.sessionManager.getBranch()) : legacyDetails(event.details), list = todosOf(snapshot);
		if (!list) return [];
		const open = openOf(list), missing = open.length > 0 && !open.some((t) => t.graph);
		if (!missing) armed = true;
		if (!creates(event.input) || (event.details as { error?: string } | undefined)?.error) return [];
		// A successful create allocates consecutive ids ending just before nextId, including a batch.
		const firstNew = (snapshot as { nextId: number }).nextId - (Array.isArray(event.input.tasks) ? event.input.tasks.length : 1);
		const insert = insertArmed && open.some((t) => t.id < firstNew && t.status === "in_progress");
		if (!(armed && missing) && !insert) return [];
		const doc = typeof planning === "string" ? readFileSync(join(planning, "planning.md"), "utf8") : planning(), texts: string[] = [];
		if (armed && missing) { texts.push(planHint(doc, withSkill)); armed = false; }
		if (insert) { texts.push("Follow the `coordinating` mid-plan insert step.\n" + section(doc, 5).replace(/\n- /g, "\n").replace(": - ", ":\n")); insertArmed = false; }
		return texts;
	};
	pi.on("tool_result", (event, ctx) => {
		const k = kind();
		if (event.isError || (k !== "coordinator" && k !== "standing")) return;
		const skill = skillFor(event, ctx);
		const texts = [...(typeof skill === "string" ? [skill] : []), ...(event.toolName === "todo" ? planTexts(event, ctx, skill !== undefined) : [])];
		if (texts.length) return { content: [...event.content, ...texts.map((text) => ({ type: "text" as const, text }))] };
	});
}
