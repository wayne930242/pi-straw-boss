import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { isTier } from "../priority.ts";
import { JOB_LIMITS } from "./jobwire.ts";
import { readEffectiveConfig, readPolicy } from "./policy.ts";
import { LinkStore } from "./store.ts";

// `link_job` (docs/specs/2026-12-06-straw-link-later.md §0): a named gate on a box (`run`, A4), a named query on the device that serves evidence (`evidence`, A3), the names a device serves (`list`), this
// computer's own requests (`status`), a cancel, and on the provider the standing main's `approve` and `decline`. Registered only where Straw Link is set up (a subagent too: it asks the sb server over its
// control socket as its parent would); refused in every remote turn (hooks.ts) and absent from ally and tower runs. The sb server checks the caller again (server/jobops.ts) and runs nothing itself here.

export const JOB_TOOL = "link_job";
export const JOB_DESCRIPTION = "Straw Link jobs, no model involved. run: a gate a linked unattended box declares (device, job, ref), its one-line result and log come back. evidence: a query on the device that serves evidence (target, query or queryFile), approved there, its result file comes back. list: what a device serves. status: your requests and jobs served here. cancel: your request. approve, decline: standing main of the provider. why is shown to the approver and grants nothing; dispute a refusal with call_tower why=blocked.";
export const jobParameters = () => Type.Object({
	action: Type.Union(["run", "evidence", "list", "status", "cancel", "approve", "decline"].map((a) => Type.Literal(a))),
	device: Type.Optional(Type.String()), job: Type.Optional(Type.String()), ref: Type.Optional(Type.String({ description: "run: a branch on origin or a 40-hex sha." })),
	target: Type.Optional(Type.String()), query: Type.Optional(Type.String()), queryFile: Type.Optional(Type.String()),
	why: Type.Optional(Type.String({ description: "One line." })), ticket: Type.Optional(Type.String()), id: Type.Optional(Type.String({ description: "J<n>, E<n>, or the provider's request id." })),
});

/** Whether Straw Link is set up on this computer, as a session's link module reads it (runtime.ts `inUse`), for a subagent that loads no link module. */
export function linkSetUp(stateDir: string, env: NodeJS.ProcessEnv): boolean {
	try {
		const home = homedir(), agentDir = env.PI_CODING_AGENT_DIR ?? join(home, ".pi", "agent"), policy = readPolicy({ home, agentDir });
		const store = new LinkStore(join(stateDir, "link"));
		return policy.mode === "unattended" || readEffectiveConfig(policy, stateDir, { home, agentDir }).teams.size > 0 || store.teamIds().length > 0 || store.enabled;
	} catch { return false; }
}

/** The query a call names: its text, or a file read here (absolute, or under the session's folder), 64 KiB at most. */
export function queryOf(p: { query?: string | undefined; queryFile?: string | undefined }, cwd: string): string {
	if (p.query !== undefined && p.queryFile !== undefined) throw new Error("evidence takes query or queryFile, not both");
	let text = p.query;
	if (p.queryFile !== undefined) {
		const file = isAbsolute(p.queryFile) ? p.queryFile : resolve(cwd, p.queryFile);
		if (statSync(file).size > JOB_LIMITS.query) throw new Error(`${p.queryFile} is over ${JOB_LIMITS.query} bytes; a query is 64 KiB at most`);
		text = readFileSync(file, "utf8");
	}
	if (!text?.trim()) throw new Error("evidence needs the query (query, or queryFile)");
	if (Buffer.byteLength(text) > JOB_LIMITS.query) throw new Error(`the query is over ${JOB_LIMITS.query} bytes`);
	return text;
}

export interface JobToolDeps {
	pi: Pick<ExtensionAPI, "registerTool">;
	/** The turn is a teammate's (a remote turn): no job is sent from it. hooks.ts refuses the call first; this is the tool's own check. */ remote(): boolean;
	/** The request to the sb server's link ops (`link-job`); throws with the refusal. */ ask(op: Record<string, unknown>): Promise<Record<string, unknown>>;
	env: NodeJS.ProcessEnv;
}
export function registerJobTool(d: JobToolDeps): void {
	d.pi.registerTool({
		name: JOB_TOOL, label: JOB_TOOL, description: JOB_DESCRIPTION, parameters: jobParameters(),
		execute: async (_id, p, _signal, _update, ctx) => {
			if (d.remote()) throw new Error("A teammate's turn sends no link job");
			const tier = isTier(d.env.SB_TIER) ? d.env.SB_TIER : "normal", cwd = (ctx as { cwd?: string } | undefined)?.cwd ?? process.cwd();
			const body: Record<string, unknown> = { op: "link-job", action: p.action, tier };
			for (const k of ["device", "job", "ref", "target", "why", "ticket", "id"] as const) if (p[k] !== undefined) body[k] = p[k];
			if (p.action === "evidence") body.query = queryOf(p, cwd);
			const answer = await d.ask(body);
			return { content: [{ type: "text" as const, text: String(answer.text ?? "") }], details: { action: p.action, ...(typeof answer.id === "string" ? { id: answer.id } : {}) } };
		},
	});
}
/** A subagent's way to the link ops: the sb server's `link` command over its control socket, as the session's link module asks it (runtime.ts), with the answer unwrapped. */
export const viaServer = (ask: (request: Record<string, unknown>, options: { start: "never" }) => Promise<Record<string, unknown>>, from: () => string) => async (op: Record<string, unknown>): Promise<Record<string, unknown>> => {
	const r = await ask({ cmd: "link", from: from(), body: op }, { start: "never" }), a = (r.answer ?? {}) as Record<string, unknown>;
	if (r.ok !== true || a.ok !== true) throw new Error(String(a.error ?? r.error ?? "the sb server gave no answer"));
	return a;
};
