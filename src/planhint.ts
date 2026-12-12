import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isCoordinatorDuty } from "./duty.ts";
import { type Todo, todosOf } from "./items.ts";
import { legacyDetails, snapshotScan } from "./todo.ts";

// The planning rule at the moment it is missed (docs/specs/2026-11-26-plan-graph-jit.md; boss 2026-11-26 「sb 在派工當下送規則」): a coordinator or standing main whose `todo` create leaves it with open
// todos and none names a graph gets planning.md §2 on that result, condensed from the file itself, so the wording has one source. Once, and once more only after its open todos named a graph
// (or it had none open) and then again named none. main.md keeps only its pointer; nothing here reaches a member, a worker, a train, or a tower.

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

/** The block from planning.md's text: §2, condensed, then its end line. */
export function planHint(planning: string): string {
	let body = section(planning, 2);
	for (const cut of DROPPED) {
		const next = body.replace(cut, "");
		if (next === body) throw new Error(`planning.md section 2 can no longer hold ${String(cut)}`);
		body = next;
	}
	body = body.replace(/\n{2,}/g, "\n").trim();
	return `${OPENING}\n${body}\n${PLAN_HINT_END}`;
}

/** Whether a `todo` call creates a todo: a single create or a batch. */
const creates = (input: unknown) => typeof input === "object" && input !== null && (input as { action?: unknown }).action === "create";
/** The open todos of a plan: not completed, and not a train's step. */
const openOf = (list: readonly Todo[]) => list.filter((t) => t.status !== "completed" && !t.sb);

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
	pi.on("tool_result", (event, ctx) => {
		const k = kind();
		if (event.toolName !== "todo" || event.isError || (k !== "coordinator" && k !== "standing")) return;
		const snapshot = ctx ? scan(ctx.sessionManager.getBranch()) : legacyDetails(event.details), list = todosOf(snapshot);
		if (!list) return;
		const open = openOf(list), missing = open.length > 0 && !open.some((t) => t.graph);
		if (!missing) armed = true;
		if (!creates(event.input) || (event.details as { error?: string } | undefined)?.error) return;
		// A successful create allocates consecutive ids ending just before nextId, including a batch.
		const firstNew = (snapshot as { nextId: number }).nextId - (Array.isArray(event.input.tasks) ? event.input.tasks.length : 1);
		const insert = insertArmed && open.some((t) => t.id < firstNew && t.status === "in_progress");
		if (!(armed && missing) && !insert) return;
		const doc = typeof planning === "string" ? readFileSync(join(planning, "planning.md"), "utf8") : planning(), content = [...event.content];
		if (armed && missing) { content.push({ type: "text", text: planHint(doc) }); armed = false; }
		if (insert) { content.push({ type: "text", text: "Follow the `coordinating` mid-plan insert step.\n" + section(doc, 5).replace(/\n- /g, "\n").replace(": - ", ":\n") }); insertArmed = false; }
		return { content };
	});
}
