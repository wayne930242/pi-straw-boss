import { utimesSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type Static, type TSchema, Type } from "typebox";
import { writeJson } from "./capacity.ts";
import { roleTool } from "./deferred.ts";
import { leadSessions } from "./lead.ts";
import { localeOf } from "./locale.ts";
import { callServer, type ServerCall } from "./server-call.ts";
import { stateDirOf } from "./server/paths.ts";
import { HERE, type TabKind } from "./ship/events.ts";
import type { ShipReply, TodoFacts } from "./ship/ops.ts";
import { beganOf } from "./startof.ts";
import type { Kit } from "./state.ts";
import { todosOfBranch } from "./todo.ts";
import { askBranches, askPhases } from "./todocontract.ts";

// `ship` (docs/specs/2027-01-01-ship-registry.md, "The tool"): a main hands a finished branch over with one call and no arguments. The session adds what only it knows, its todos and what their ledger says of their checks; the server
// works out the rest from git and answers (src/ship/ops.ts). A reviewer child has the one verb `verdict`. Found by search, so a session that does not ship carries nothing of it.

export const SHIP_TOOL = "ship";
/** A first call may ask the remote for its default branch and fetch it. */
const WAIT_MS = 120_000;
export const SHIP_DESCRIPTION = "Hand over a finished branch: sb tests it on the newest base and merges it. No arguments: the branch of your todo in progress, else of this folder. The same head again shows its state, and a field alone corrects it. list: what waits, is joined, came back. withdraw: before the merge. go (lead or tower): starts a stopped lane, or the target `on`.";
const one = (description?: string) => Type.Optional(Type.String(description ? { description } : {}));
export const shipParameters = () => Type.Object({
	do: Type.Optional(Type.String({ enum: ["ready", "list", "withdraw", "go"] })), branch: one(),
	undo: one("if going back a version is not enough"), alone: Type.Optional(Type.Boolean({ description: "nothing undoes it" })),
	needs: Type.Optional(Type.Array(Type.String(), { description: "#12, web, web@1.4.0" })), note: one(), urgent: one("why"), entry: one("#12"), repo: one("another folder"), on: one(),
});
export const VERDICT_DESCRIPTION = "Report your review of one commit for ship, once, at the end. head: the commit you read, noted before reading. ok: no P0 or P1 is left.";
const findings = () => Type.Optional(Type.Array(Type.Object({ level: Type.String({ enum: ["P0", "P1", "P2", "P3"] }), text: Type.String(), entry: one() })));
export const verdictParameters = () => Type.Object({ do: Type.String({ enum: ["verdict"] }), head: Type.String(), ok: Type.Boolean(), findings: findings() });

/** The way to the server that keeps the registries: the default Herdr's, whichever Herdr this session is in. `ask`: a test's own server. */
export const shipCall = (env: NodeJS.ProcessEnv, stateDir: string, ask?: Kit["cfg"]["ask"]): ServerCall => ask ? async (request) => (await ask(request as never, { start: "never" })) as never : callServer({ ...env, HERDR_SOCKET_PATH: undefined, HERDR_SESSION: undefined }, stateDir, {});
export async function askShip(call: ServerCall, request: Record<string, unknown>): Promise<Extract<ShipReply, { ok: true }>> {
	const reply = (await call({ cmd: "ship", ...request }, WAIT_MS)) as ShipReply | undefined;
	if (!reply) throw new Error("The sb server does not answer. Call ship again in a minute: the same head is registered once.");
	if (!reply.ok) throw new Error(reply.error);
	return reply;
}
/** The todos in progress of this session, with the branch each is bound to and what its ledger says of its check. */
async function todosHere(pi: ExtensionAPI, session: string, ctx: ExtensionContext): Promise<TodoFacts[]> {
	const open = (todosOfBranch(ctx.sessionManager.getBranch()) ?? []).filter((t) => t.status === "in_progress"), uids = open.flatMap((t) => (t.uid ? [t.uid] : []));
	const [branches, phases] = await Promise.all([askBranches(pi.events, session, true), askPhases(pi.events, session, uids, true)]);
	return open.map((t): TodoFacts => {
		const at = branches?.find((b) => b.session === session && b.id === t.id), p = t.uid ? phases?.[t.uid] : undefined;
		const check = p && p.phase !== "none" ? { shown: p.phase === "shown", bound: p.bound, ...(p.head ? { head: p.head } : {}), ...(p.missing.commands[0] ? { command: p.missing.commands[0] } : {}), ...(p.missing.red[0] ? { red: p.missing.red[0] } : {}), ...(p.missing.verdicts[0] ? { verdict: p.missing.verdicts[0].text } : {}) } : undefined;
		return { id: t.id, ...(t.uid ? { uid: t.uid } : {}), subject: t.subject, ...(at ? { branch: at.ref, ...(at.state === "merged" ? { merged: true as const } : {}), repo: at.repo, ...(at.worktree ? { worktree: at.worktree } : {}) } : {}), ...(check ? { check } : {}) };
	});
}
const said = (reply: Extract<ShipReply, { ok: true }>) => { const { ok: _ok, text, ...details } = reply; return { content: [{ type: "text" as const, text }], details }; };

export function createShipTool({ pi, cfg, s, guiDir, me, role }: Kit, d: { remote(): boolean }) {
	const may = () => role() === "main" || role() === "tower", call = shipCall(cfg.env, cfg.stateDir ?? guiDir, cfg.ask);
	let sync: (() => void) | undefined;
	pi.on("before_agent_start", () => sync?.());
	return { addTool() {
		sync ??= roleTool(pi, may, {
			name: SHIP_TOOL, label: SHIP_TOOL, description: SHIP_DESCRIPTION, parameters: shipParameters(), defaultActive: false,
			execute: async (_id, params: Static<ReturnType<typeof shipParameters>>, _signal, _update, ctx) => {
				if (!may()) throw new Error("Only a tab's main or a tower ships: tell your main the branch is done");
				if (s.remoteOrigin || d.remote()) throw new Error("A teammate's turn ships nothing on this computer");
				const verb = params.do ?? "ready", as = role() === "tower" ? "tower" : leadSessions(guiDir).has(me()) ? "lead" : "main";
				if (as === "tower" && (verb === "ready" || verb === "withdraw")) throw new Error("A tower ships nothing itself: list and go");
				const todos = verb === "ready" ? await todosHere(pi, me(), ctx) : undefined;
				return said(await askShip(call, { ...params, do: verb, role: as, session: me(), workspace: s.at?.workspaceId, cwd: ctx?.cwd ?? cfg.cwd(), lang: localeOf(cfg.env, guiDir), ...(todos ? { todos } : {}) }));
			},
		});
	} };
}

/** A reviewer child's `ship`: its verdict on the commit it read. */
export function registerShipVerdict(pi: ExtensionAPI, env: NodeJS.ProcessEnv, ask?: Kit["cfg"]["ask"]): void {
	if (!/^(adversarial-)?reviewer$/.test(env.PI_SUBAGENT_AGENT ?? "")) return;
	const dir = stateDirOf(env), call = shipCall(env, dir, ask);
	pi.registerTool({
		name: SHIP_TOOL, label: SHIP_TOOL, description: VERDICT_DESCRIPTION, parameters: verdictParameters(),
		execute: async (_id, params, _signal, _update, ctx) => said(await askShip(call, { ...params, do: "verdict", role: "child", session: env.PI_SUBAGENT_SESSION, child: env.PI_SUBAGENT_ID, activityFile: env.PI_SUBAGENT_ACTIVITY_FILE, cwd: ctx?.cwd ?? process.cwd(), lang: localeOf(env, dir) })),
	});
}

const TAB_TOOL: Record<TabKind, () => { description: string; parameters: TSchema }> = {
	read: () => ({ description: "Your one verdict on the joined head, at the end. ok: no P0 or P1. Each P0 or P1 names the entry that goes back.", parameters: Type.Object({ do: Type.String({ enum: ["verdict"] }), ok: Type.Boolean(), findings: findings() }) }),
	joiner: () => ({ description: "Your one call, at the end. gate: run the tests on this folder's head. back: this entry goes back to its owner. stop: nobody here can solve it.", parameters: Type.Object({ do: Type.String({ enum: ["gate", "back", "stop"] }), entry: one("#12, for back"), why: one("for back and stop") }) }),
	deployer: () => ({ description: "Your one call, at the end. again: the network or the machine failed. blame: this entry is at fault. hold: the target waits for a person.", parameters: Type.Object({ do: Type.String({ enum: ["again", "blame", "hold"] }), entry: one("#12, for blame"), why: one("for blame and hold") }) }),
};
/** A tab that sb opened for its list (src/ship/tabs.ts): its own verbs and no other. Its session says which run it is for, and `here.json` that its pi lives and works. */
export function registerShipTab(pi: ExtensionAPI, env: NodeJS.ProcessEnv, kind: TabKind, ask?: Kit["cfg"]["ask"]): void {
	const dir = stateDirOf(env), call = shipCall(env, dir, ask), run = env.SB_SHIP_TAB!, touch = () => { try { utimesSync(join(run, HERE), new Date(), new Date()); } catch { /* the run is over and tidied away */ } };
	pi.on("session_start", () => writeJson(run, HERE, { pid: process.pid, ...beganOf(process.pid) }));
	pi.on("tool_call", touch);
	pi.on("tool_result", touch);
	pi.registerTool({
		name: SHIP_TOOL, label: SHIP_TOOL, ...TAB_TOOL[kind](),
		execute: async (_id, params, _signal, _update, ctx) => said(await askShip(call, { ...(params as object), role: "tab", session: ctx.sessionManager.getSessionId(), cwd: ctx.cwd, lang: localeOf(env, dir) })),
	});
}

const USAGE = { zh: "/boss ship：看清單。on、off：打開或關掉這個專案。hold lane [until 14:00|2h]、go lane：暫停和繼續合併；換成目標的名稱就是那裡的部署。", en: "/boss ship prints the list. on, off: the switch for this repository. hold lane [until 14:00|2h], go lane: pause and go on; with a target's name, its deploys." };
/** `/boss ship …`: his own typed command, so the act itself is his word. */
export async function runShipCommand(args: string, d: { call: ServerCall; stateDir: string; env: NodeJS.ProcessEnv; cwd: string; session: string; interactive: boolean; tell(text: string, level?: "info" | "warning" | "error"): void }): Promise<void> {
	const lang = localeOf(d.env, d.stateDir), usage = USAGE[/^zh/i.test(lang) ? "zh" : "en"], [, verb = "list", on, until] = /^(?:(on|off|hold|go)(?:\s+(?!until\b)(\S+))?(?:\s+until\s+(\S+))?)?$/.exec(args.trim()) ?? [undefined, ""];
	if (!verb) return d.tell(usage, "warning");
	if (verb !== "list" && !d.interactive) return d.tell("/boss ship needs the boss at this terminal", "error");
	if ((verb === "hold" || verb === "go") && !on) return d.tell(usage, "warning");
	try { d.tell((await askShip(d.call, { do: verb, role: "boss", session: d.session, cwd: d.cwd, lang, on, until })).text); } catch (error) { d.tell((error as Error).message, "error"); }
}
