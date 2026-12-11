import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readSubagentSessionPolicy, readSubagentSystemPrompt } from "@weihung1017/maestro/adapters/pi/session";
import { loadAgentDefaults, resolveDenyTools } from "@weihung1017/maestro/pi/subagents/catalog";
import { createBriefChecks } from "./brief-checks.ts";
import { withoutHeader } from "./parentlink.ts";
import { snapshotOfBranch } from "../todo.ts";
import { encoded } from "../straggler.ts";
import type { ResumeMark, resumeTranscript } from "./resume-transcript.ts";

type Json = Record<string, unknown>;
export const record = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const string = (v: unknown) => typeof v === "string" && v ? v : undefined;

export function needsInteractiveResume(pi: ExtensionAPI, path: unknown): boolean {
	if (typeof path !== 'string') return false;
	let policy;
	try { policy = readSubagentSessionPolicy(path); } catch { return false; } // Maestro owns validation, including non-Pi resumes.
	if (policy.version !== 2 || !policy.agent || policy.owner !== 'public' || policy.persistent) return false;
	const role = loadAgentDefaults(policy.agent, pi);
	return !!role && role.autoExit !== true;
}

/** pi-todo-ledger binds a resume by its session file (including earlier attempts), not by name or the `item` which only supplies the resume brief's checks. */
function boundItem(branch: ReturnType<ExtensionContext['sessionManager']['getBranch']>, file: string, session: string, launchItem?: string): string | undefined {
	const list = snapshotOfBranch(branch);
	if (!record(list) || !Array.isArray(list.tasks)) return launchItem;
	const found = list.tasks.filter(t => {
		const h = t?.metadata?.herdr;
		return t?.status !== "deleted" && record(h) && (Array.isArray(h.runs) ? h.runs : [h]).some((r: unknown) => record(r) && typeof r.id === "string" && typeof r.name === "string" && (r.session === file || (Array.isArray(r.also) && r.also.includes(file))));
	});
	if (found.length > 1) throw new Error("more than one todo names the resumed session");
	const todo = found[0];
	return todo && (string(todo.uid) ?? `${session.slice(0, 8)}#${todo.id}`);
}

export function freshLaunchPlan(pi: ExtensionAPI, ctx: ExtensionContext, mark: ResumeMark, input: Json, name: string, old: NonNullable<Awaited<ReturnType<typeof resumeTranscript>>>) {
	const sm = ctx.sessionManager, branch = sm.getBranch();
	const saved = branch.flatMap((e, index) => {
		if (e.type !== "message" || e.message.role !== "toolResult" || e.message.toolName !== "subagent" || e.message.isError) return [];
		const d = e.message.details;
		return record(d) && d.status === "started" && d.sessionFile === mark.file ? [{launch:d, index}] : [];
	}).at(-1);
	const launch = saved?.launch;
	const policy = readSubagentSessionPolicy(mark.file);
	if (policy.owner !== "public" || policy.persistent) throw new Error("the saved launch is not an ordinary child");
	if (policy.version === 1 && !launch) throw new Error("the saved policy does not identify the role");
	const agent = policy.version === 2 ? policy.agent : string(launch?.agent);
	const checkRole = () => {
		const defs = agent ? loadAgentDefaults(agent, pi) : null;
		if (agent && !defs) throw new Error("the saved role is no longer installed");
		const denied = resolveDenyTools(defs), selfSpawn = defs?.selfSpawn === true && defs.spawning !== false;
		if (denied.size !== policy.deniedTools.length || !policy.deniedTools.every(t => denied.has(t)) || (policy.version === 2 && !!policy.selfSpawn) !== selfSpawn) throw new Error("the role's tool policy has changed");
		// Maestro derives a named launch's auto-exit from its role, even with interactive set. Do not silently add/remove subagent_done or leave an unattended pane behind.
		if (defs && (defs.autoExit ?? false) !== (input.autoExit !== false)) throw new Error("the role's auto-exit setting cannot reproduce the resumed child's tools");
	};
	checkRole();
	const model = old.model ?? string(launch?.model), thinking = old.thinking ?? string(launch?.thinking);
	if (!model || !/^[^/\s,]+\/[^\s,]+$/.test(model) || !thinking) throw new Error("the saved model or thinking level could not be recovered");
	const item = boundItem(branch, mark.file, sm.getSessionId(), string(launch?.item));
	const raw = string(launch?.task) ?? old.task, savedTask = raw === undefined ? undefined : withoutHeader(raw), follow = string(input.message); // the parent item's header comes again with the new launch
	const checks = createBriefChecks(), then = {getBranch:()=>branch.slice(0,saved?.index ?? 0), getSessionId:()=>sm.getSessionId()};
	const block = saved && typeof launch?.item === 'string' ? [checks(launch.item, then), checks(launch.item, then, false)].find(b => b && (savedTask === b || savedTask?.endsWith(`\n\n${b}`))) : undefined;
	const original = block && savedTask?.endsWith(`\n\n${block}`) ? savedTask.slice(0,-block.length-2) : block && savedTask === block ? undefined : savedTask;
	const task = ["Your previous session could not be resumed. Continue in this fresh session.", original && `Original task:\n${original}`, old.report && `Previous assistant report:\n${encoded(name, old.report, Infinity)}`, follow && `Resume message:\n${follow}`].filter(Boolean).join("\n\n");
	const systemPrompt = !agent && readSubagentSystemPrompt(mark.file)?.prompt;
	return { checkRole, args: { name, task, model, thinking, tools: policy.tools?.join(",") ?? "", cwd: old.cwd, fork: false, ...(agent && { agent }), ...(item && { item }), ...(input.autoExit === false && { interactive: true }), ...(systemPrompt && { systemPrompt }), ...(typeof input.topicOverride === "string" && { topicOverride: input.topicOverride }) } };
}
