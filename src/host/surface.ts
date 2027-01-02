import { closeSync, openSync, readSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { Type } from "typebox";
import { type ExtensionAPI, getAgentDir, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { RUNTIME_KEY, readGlobalSlot, type SubagentRuntime } from "@weihung1017/maestro/pi/subagents/state";
import { requestWithdrawal } from "../queue/withdraw-bus.ts";
import { reviewPermit } from "../review/host.ts";
import { reviewed } from "../review/start.ts";
import { loadAgentDefaults, SubagentParams } from "@weihung1017/maestro/pi/subagents/catalog";
import { createBriefChecks, freshCheck } from "./brief-checks.ts";
import { noteParent, parentHeader, parentLink, type ParentLink } from "./parentlink.ts";
import { noteRun } from "./rollup.ts";
import { askCheck } from "../todocontract.ts";
import { needsInteractiveResume } from "./resume-launch.ts";
import { resumeFallback } from "./resume-fallback.ts";
import { RUN_END_EVENT, runEndOf } from "./run-end.ts";
import { parkedEnded, parkedResult, setHostCancel, unmarkParked } from "./park.ts";
import { moveKept, steerKept, type ResultDelivery } from "./result-delivery.ts";
import { controlsHost, registerHost, transferredRun } from './rotation.ts';
import { TOPIC_GATE_EVENT, type TopicGateQuery } from "../topicgate.ts";

// sb's simple host (docs/how-it-works.md#the-subagent-host): Maestro registers its whole surface, and this API in front of Pi keeps only what the
// boss chose, under the names and parameters prompts and skills already use: `subagent` (one task, auto-exit, the result as a message), `subagent_cancel`,
// `subagent_resume` and `subagents_list`, and the `/subagent` command. Persistent specialists, interrupts, managed worktrees, accept checks and the
// task-model writer are not registered; a call that still passes one of their parameters is refused with what to do instead.

/** Maestro's tools that the simple host does not register. */
export const DROPPED_TOOLS: readonly string[] = ["subagent_send", "subagent_stop", "subagent_interrupt", "worktree_list", "worktree_remove", "subagents_write_task_models"];
/** Maestro's commands that the simple host does not register. */
export const DROPPED_COMMANDS: readonly string[] = ["worktree", "subagents-init"];
/** The kept tools, and what to do instead of each parameter they no longer take. */
export const DROPPED_PARAMS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
	subagent: {
		persistent: "a child runs one task and exits: send follow-up work to a fresh child with the original brief",
		notify: "a child runs one task and exits, so it has no notices between tasks",
		worktree: "create the worktree yourself (git worktree add) and pass its path as cwd",
		accept: "put the check in the task and verify the result yourself",
	},
};

export const SUBAGENT_DESCRIPTION =
	"Launch a Pi subagent in a split pane for one task; its result arrives later as a new message. " +
	"Do not poll or guess it: end the turn or do other independent work. Follow-up work goes to a fresh child with the original brief.";
export const RESUME_DESCRIPTION =
	"Resume a saved subagent session in a new Herdr split pane: continue it for state only it holds, such as its question's answer or a rescue. " +
	"The call returns at once and the result arrives later as a message. Do not poll for it.";

/** Maestro's parameters in sb's words: every main carries them on every turn. */
const REWORDED: Record<string, string> = {
	name: "Short label.",
	task: "The brief.",
	agent: "Role (see subagents_list). Omit for a bare agent.",
	systemPrompt: "Role text of a bare agent; a named one keeps its own.",
	cwd: "Defaults to this session's.",
	model: "Exact provider/model-id, comma-separated fallbacks, or task:<category> alone. Omit: the role's, then configured models.agents and models.default, then the parent's.",
	thinking: "Within the model's range; overrides task category, role and parent. low: mechanical, medium: ordinary, high+: hard. Omit: those, or an extension's choice from solutionSpace.",
	solutionSpace: "One or two sentences on how open the work is, not the work itself: the fix or design is given, or which causes or designs remain open. An extension can choose thinking from it.",
	skills: "Comma-separated; overrides the role's.",
	tools: "Comma-separated; overrides the role's.",
	fork: "true copies this conversation into the child, false starts it fresh. Omit: the role's session-mode.",
	interactive: "True when the user drives the child in its pane: its stall or recovery does not wake you. Omit: the role's setting, else the opposite of its auto-exit.",
};
/** Maestro's launch rules in sb's words: what `coordinating` or the tool's own fields say goes, and a rule this does not know stays as it is. */
function launchRule(rule: string): string[] {
	if (rule.startsWith("Act as the coordinator.")) return ["Run coordinating; brief by agent-terse."];
	if (rule.startsWith("Omitting model uses")) return []; // the fields `model` and `thinking`
	return [rule
		.replace("Review each result or worktree yourself (diff against the reported base, run the relevant tests).", "Accept each result by coordinating section 5.")
		.replace("For non-review work, prefer the configured task-category shortlists below.", "Prefer the configured task-category shortlists in subagents_list.")
		.replace(/ Omit thinking on task:<category> only when that category has configured thinking, .*?when no category thinking is set\./, " Omit thinking on task:<category> only when that category has configured thinking or you pass solutionSpace.")
		.replace(" Use exact IDs for reviews when the authoring family is known.", "")
		.replace("Without configured model or thinking defaults, omitted fields inherit the parent runtime; this is a discouraged fallback for orchestrated children.", "Nothing configured and nothing given: the child inherits your model and thinking. Avoid that.")
		.replace("Before launching a new group of subagents, choose a short task slug and name each new child <task>-<role>[-n], for example login-api or login-test2. Use only plan,", "Name each child of a new group <task>-<role>[-n], such as login-api or login-test2; roles: only plan,")
		.replace("or merge as roles; leave existing names unchanged.", "merge. Leave existing names unchanged.")
		.replace("print a markdown table with the header row `| name | agent kind | role | model | worktree |`, the separator row `|---|---|---|---|---|`, and one row per child", "print the markdown table `| name | agent kind | role | model | worktree |`, one row per child")];
}
/** One of several words, as an `enum`: Maestro's union of literals says the same in twice the characters. */
const oneOf = (v: Record<string, unknown>): Record<string, unknown> => {
	const words = Array.isArray(v.anyOf) ? v.anyOf.map((x: { const?: unknown }) => x.const) : [];
	if (!words.length || !words.every((w) => typeof w === "string")) return v;
	const { anyOf: _union, ...rest } = v;
	return { ...rest, type: "string", enum: words };
};

interface Schema { properties?: Record<string, Record<string, unknown>>; required?: string[] }
/** The boss's words that put work outside the main's topic here (topicgate.ts); stripped before Maestro. */
const TOPIC_OVERRIDE = Type.Optional(Type.String({ description: "Optional audit quote. Work outside the topic needs none." }));

/** The schema without the dropped parameters (the model never sees them), the rest as Maestro wrote it. Symbol keys (TypeBox's kind) are kept. */
export function simpleSchema<T extends object>(schema: T, dropped: readonly string[]): T {
	const s = schema as T & Schema;
	const properties = Object.fromEntries(Object.entries(s.properties ?? {}).filter(([k]) => !dropped.includes(k)).map(([k, v]) => [k, REWORDED[k] ? { ...oneOf(v), description: REWORDED[k] } : v]));
	return { ...s, properties, ...(s.required ? { required: s.required.filter((k) => !dropped.includes(k)) } : {}) };
}

/** The refusal of a call that passes a dropped parameter, or undefined. A `null` or `false` is what "not passed" means for these, and passes. */
export function droppedParamError(tool: string, params: unknown): string | undefined {
	const table = DROPPED_PARAMS[tool];
	if (!table || !params || typeof params !== "object") return undefined;
	const used = Object.keys(table).filter((k) => {
		const v = (params as Record<string, unknown>)[k];
		return v !== undefined && v !== null && v !== false;
	});
	return used.length ? `sb's subagent host runs in simple mode and does not take ${used.map((k) => `\`${k}\``).join(", ")}: ${used.map((k) => table[k]).join("; ")}.` : undefined;
}

export interface SimpleDeps {
	registerSteer?(): void;
	resumeNotices?(): void;
	/** The `cwd` a role's own definition names (its frontmatter), which Maestro uses when the launch gives none: the topic gate judges the folder the child really starts in. */
	roleCwd?(agent: string): string | undefined;
	/** Whether a role's own definition makes its child persistent (`persistent: true` in its frontmatter): such a role is refused too. */
	persistentRole(agent: string, params: Record<string, unknown>): boolean;
	/** Keeps each run end handed to pi while it runs a turn until pi delivers it (result-delivery.ts); the engine passes it, a test of the surface alone may not. */
	delivery?: ResultDelivery;
}

/**
 * The folder a launch's child starts in, the rule of Maestro's `resolveLaunchRequest` (adapters/pi/launch.js) step for step (review F007): the call's `cwd` when it gives one, an empty one included, else the role's;
 * an empty or missing folder is the parent's own; a relative call `cwd` is read against the folder pi was started in, a relative role `cwd` against pi's agent folder (`getAgentDir`, which expands a `~` in
 * PI_CODING_AGENT_DIR, as Maestro's `getAgentConfigDir` does).
 */
export function launchCwd(params: { cwd?: unknown }, roleCwd: string | undefined, parentCwd: string, agentDir: () => string = getAgentDir): string {
	const given = typeof params.cwd === "string" ? params.cwd : undefined, raw = given ?? roleCwd;
	if (!raw) return parentCwd;
	if (isAbsolute(raw)) return raw;
	return join(given === undefined ? agentDir() : process.cwd(), raw);
}
/** The folder a resumed child runs in: the `cwd` of its session file's header (its first line); none when the file cannot be read. */
export function resumeCwd(sessionPath: unknown): string | undefined {
	if (typeof sessionPath !== "string" || !sessionPath) return undefined;
	try {
		const fd = openSync(sessionPath, "r"), buf = Buffer.alloc(16_384);
		try {
			const line = buf.subarray(0, readSync(fd, buf, 0, buf.length, 0)).toString("utf8").split("\n")[0]!;
			const head = JSON.parse(line) as { type?: string; cwd?: unknown };
			return head.type === "session" && typeof head.cwd === "string" && head.cwd ? head.cwd : undefined;
		} finally { closeSync(fd); }
	} catch { return undefined; }
}

/** The folder the child of a `subagent` (by `launchCwd`, with its role's own `cwd`) or `subagent_resume` (by `resumeCwd`) call starts in; undefined when a resume's file cannot be read. */
export function childCwd(pi: ExtensionAPI, tool: string, input: { cwd?: unknown; agent?: unknown; sessionPath?: unknown }, parentCwd: string): string | undefined {
	if (tool === "subagent_resume") return resumeCwd(input.sessionPath);
	const agent = typeof input.agent === "string" && input.agent ? input.agent : undefined;
	let roleCwd: string | undefined;
	try { const cwd = agent ? (loadAgentDefaults(agent, pi) as { cwd?: unknown } | null)?.cwd : undefined; roleCwd = typeof cwd === "string" && cwd ? cwd : undefined; } catch { /* an unreadable role: the call's cwd or the parent's */ }
	return launchCwd(input, roleCwd, parentCwd);
}

/** The API Maestro registers through: drops the tools and commands above, refuses the dropped parameters before Maestro sees the call, and tells each run's end (run-end.ts). */
export function simpleApi(pi: ExtensionAPI, deps: SimpleDeps): ExtensionAPI {
	const checkBlock = createBriefChecks();
	/** The same header, parent link and joins for launch and resume. Only the check text can change after the synchronous probe. */
	const briefOf = async (item: unknown, cwd: string | undefined, resume: boolean, ctx: { sessionManager: Parameters<typeof checkBlock>[1] & { getSessionFile(): string | undefined } }): Promise<{ header?: string; block?: string; link?: ParentLink } | undefined> => {
		if (typeof item !== "string" || !item) return undefined;
		const row = checkBlock.row(item, ctx.sessionManager);
		if (!row) return undefined;
		const reply = cwd ? askCheck(pi.events, item, cwd, resume) : undefined;
		let rendered = reply?.ok && "rendered" in reply ? reply.rendered : undefined;
		if (cwd && rendered) {
			const session = ctx.sessionManager.getSessionId();
			const fresh = await freshCheck(pi.events, session, row, cwd);
			if (ctx.sessionManager.getSessionId() !== session || checkBlock.row(item, ctx.sessionManager)?.uid !== row.uid) return;
			rendered = fresh ?? rendered;
		}
		let file: string | undefined;
		try { file = ctx.sessionManager.getSessionFile(); } catch { /* a replaced session: no link */ }
		const link = parentLink(row.uid ?? item, file), block = checkBlock(item, ctx.sessionManager, rendered === undefined);
		return { header: parentHeader(row.id, row.subject, rendered, link), ...(block ? { block } : {}), ...(link ? { link } : {}) };
	};
	let modelCatalog: string | undefined, steerRegistered = false;
	const registerTool = (tool: ToolDefinition) => {
		if (DROPPED_TOOLS.includes(tool.name)) return;
		const dropped = Object.keys(DROPPED_PARAMS[tool.name] ?? {});
		const launch = tool.name === "subagent", resume = tool.name === "subagent_resume", list = tool.name === "subagents_list";
		// Resume has no Maestro item parameter. sb uses the launch item's schema for the brief, not to rebind the old run.
		const kept = dropped.length ? simpleSchema(tool.parameters, dropped) : tool.parameters;
		const parameters = resume ? {
			...tool.parameters,
			properties: { ...(tool.parameters as Schema).properties, item: { ...SubagentParams.properties.item, description: "Todo uid or <session8>#<id> supplying the checks for this follow-up." }, topicOverride: TOPIC_OVERRIDE },
		} : launch ? { ...kept, properties: { ...(kept as Schema).properties, topicOverride: TOPIC_OVERRIDE, review: Type.Optional(Type.String({ maxLength: 64, description: "Paired reviewer only: current review revision from board_read thread." })) } } : kept;
		if (launch && !steerRegistered && !(process.env.PI_SUBAGENT_ID && process.env.PI_DENY_TOOLS?.split(",").some(n => n.trim() === "subagent_steer"))) { steerRegistered = true; deps.registerSteer?.(); }
		const description = tool.name === "subagent_cancel" ? `${tool.description} With the name of a queued launch of this session and no running child of that name, withdraw its ticket instead.` : launch ? SUBAGENT_DESCRIPTION : resume ? RESUME_DESCRIPTION : list ? `${tool.description} See authenticated models and task-category shortlists here before choosing a model.` : tool.description;
		let promptGuidelines = tool.promptGuidelines;
		if (launch && promptGuidelines?.length) {
			// Maestro's buildSubagentRoutingGuidelines puts the catalog last. session_start re-registers this tool with the scoped catalog.
			modelCatalog = promptGuidelines.at(-1);
			promptGuidelines = promptGuidelines.slice(0, -1).flatMap(launchRule);
			promptGuidelines.push("When choosing a model, call subagents_list for authenticated IDs and task-category shortlists.");
		}
		const execute: ToolDefinition["execute"] = async (id, params, signal, onUpdate, ctx) => {
			const requireControl = () => {
				if (!controlsHost(ctx?.sessionManager, pi)) throw new Error("This session does not control the subagent host.");
			};
			requireControl();
			const refusal = droppedParamError(tool.name, params);
			if (refusal) throw new Error(refusal);
			if (tool.name === "subagent_cancel") {
				const { name, id: runId } = params as { name?: string; id?: string };
				const runs = readGlobalSlot<SubagentRuntime>(RUNTIME_KEY)?.runningSubagents;
				if (!runId && name?.trim() && runs && ![...runs.values()].some(r => r.name.trim().toLowerCase() === name.trim().toLowerCase())) {
					const withdrawn = requestWithdrawal(pi, name);
					if (withdrawn) return { content: [{ type: "text", text: `withdrew the queued launch «${withdrawn}»` }], details: { withdrawn } };
				}
			}
			const agent = (params as { agent?: unknown }).agent;
			if (launch && typeof agent === "string" && agent && deps.persistentRole(agent, params as Record<string, unknown>))
				throw new Error(`sb's subagent host runs in simple mode: role \`${agent}\` is defined as a persistent specialist, which it does not run. Launch it with a bare subagent and the role's instructions in the task, or use another role.`);
			const { topicOverride, review, ...input } = params as Record<string, unknown>, key = launch ? "task" : "message";
			// The topic gate (docs/specs/2026-11-30-topic-mains.md): a main's extension notes a writing launch outside its topic, here, after pi checked the call and before Maestro sees it; the override goes no further.
			// It judges the folder the child starts in (F007): the call's cwd, else its role's, as Maestro resolves them; a resume is judged again under the topic of now, in the folder its session file names, as a
			// launch of no known role (the file does not say which).
			const cwd = launch ? launchCwd(input, typeof agent === "string" && agent ? deps.roleCwd?.(agent) : undefined, ctx.cwd) : resume ? resumeCwd(input.sessionPath) : undefined;
			if (cwd !== undefined) {
				const q: TopicGateQuery = { v: 1, ...(launch && typeof agent === "string" && agent ? { agent } : {}), ...(resume ? { resumed: true } : {}), callId: id, cwd, home: ctx.cwd, ...(typeof topicOverride === "string" ? { override: topicOverride } : {}) };
				pi.events.emit(TOPIC_GATE_EVENT, q);
				if (q.refusal) throw new Error(q.refusal);
			}
			// The parent item's header before the task and its link in the child's environment (parentlink.ts), and the checks the parent runs after it (brief-checks.ts).
			const withItem = (launch || resume) && input.item;
			const brief = withItem ? await briefOf(input.item, cwd, resume, ctx) : undefined;
			if (withItem) requireControl(); // The host may have rotated while the ledger refreshed the check.
			const block = [brief?.header, input[key], brief?.block].filter((x) => typeof x === "string" && x).join("\n\n");
			const permission = launch || resume ? reviewPermit(pi, id, input.name, resume, review, signal) : undefined;
			const permit = permission && await permission;
			if (permit?.deferred) return { content: [{ type: "text", text: String(permit.deferred.reason) }], details: permit.deferred };
			let finish: ReturnType<typeof fallback.watch>, ack: unknown;
			let outcome: { details?: unknown; failed: boolean } = { failed: true }; // a throw, unless the engine returned
			try {
				if (permission) requireControl(); // A review claim may also outlive its host. Finish a rejected claim as a non-start.
				if (permit?.start) permit.start.requireControl = requireControl;
				if (launch || resume) noteParent(typeof input.name === "string" && input.name ? input.name : "Resume", brief?.link);
				if (resume && input.autoExit === undefined && needsInteractiveResume(pi, input.sessionPath)) input.autoExit = false;
				if (launch || resume) finish = fallback.watch(resume, id, { ...input, topicOverride }, ctx);
				const run = () => tool.execute(id, block && block !== input[key] ? { ...input, [key]: block } : input, signal, onUpdate, ctx);
				const result = await (launch || resume ? reviewed(permit?.start, run) : run());
				outcome = { details: result.details, failed: result.isError === true };
				if (!result.isError) ack = result.details;
				if (brief?.link && !result.isError) noteRun(String((ack as { id?: unknown } | undefined)?.id ?? ""), brief.link.item, brief.link.session); // the widget's child rollup (rollup.ts)
				if (!list || !modelCatalog || result.isError) return result;
				return { ...result, content: [...result.content, { type: "text", text: modelCatalog }] };
			} finally {
				try { if (permit?.finish) await permit.finish(outcome); }
				finally { finish?.(ack); }
			}
		};
		// `/boss park` cancels through this very tool (park.ts), with no tool call of the model: Maestro's cancel reads only the run's id.
		if (tool.name === "subagent_cancel") setHostCancel((id) => tool.execute(`sb-park-${id}`, { id } as never, undefined, undefined, undefined as never) as never);
		pi.registerTool({ ...tool, description, promptGuidelines, parameters, execute, ...(resume && { reachesTools: () => ["subagent"] }) } as ToolDefinition);
	};
	const registerCommand: ExtensionAPI["registerCommand"] = (name, options) => {
		if (DROPPED_COMMANDS.includes(name)) return;
		pi.registerCommand(name, options);
	};
	const deliver = (message: Parameters<ExtensionAPI['sendMessage']>[0], options?: Parameters<ExtensionAPI['sendMessage']>[1], deferred = false) => {
		// A run `/boss park` cancelled says so, and wakes nobody: it is no failure for the coordinator to act on (park.ts).
		const parked = parkedResult(message), end = runEndOf(message);
		const queued = !parked && deps.delivery && (deps.delivery.busy() || (options?.triggerTurn && end && transferredRun(end.id)));
		if (deferred) steerKept(pi, parked ?? message, parked ? { triggerTurn: false } : options);
		else pi.sendMessage(parked ?? message, parked ? { triggerTurn: false } : options);
		if (parked) unmarkParked(String((parked.details as { id: string }).id));
		else parkedEnded(message);
		// After the send, as the event below: a send that threw is Maestro's to retry, not ours to keep.
		if (queued && !deferred) try { deps.delivery!.keep(message, options); }
		catch (error) { console.warn('[pi-straw-boss] could not retain a sent message:', error); }
		// After the send: Maestro retries a send that throws, so a listener's throw must not reach it (it would deliver the end twice); the ledger counts a run id once.
		if (end) try { pi.events.emit(RUN_END_EVENT, end); } catch (error) { console.warn(`[pi-straw-boss] ${RUN_END_EVENT} listener failed: ${error instanceof Error ? error.message : String(error)}`); }
	};
	const fallback = resumeFallback(pi, deliver);
	const sendMessage = registerHost(pi, { send: fallback.send, busy: fallback.busy, resume: () => deps.resumeNotices?.(), moveKept });
	return Object.assign(Object.create(pi) as ExtensionAPI, { registerTool, registerCommand, sendMessage });
}
