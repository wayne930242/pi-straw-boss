import { dirname, join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { RUNTIME_KEY, readGlobalSlot, type SubagentRuntime } from "@weihung1017/maestro/pi/subagents/state";
import { RUN_END_EVENT, type RunEnd, runEndOf } from "./run-end.ts";
import { steerSender } from "./steer-bus.ts";
import { agyPeerNames } from "./agy-peers.ts";
import { codexRefusal, isPaneChild, sendToAgy } from "./agy-send.ts";

interface Launch { id: string; name: string; file: string; scripts: string }
/** A replacement pi can retain Maestro's process-wide running map, and a fork can copy another session's tool results. Require the launch acknowledgement
 * AND its script in this caller's own artifacts folder. A resume acknowledges its NEW run id, not the id in the name of the reused transcript. */
function launches(ctx: ExtensionContext): Launch[] {
	const sm = ctx.sessionManager, scripts = join(sm.getSessionDir(), "artifacts", sm.getSessionId(), "subagent-scripts"), owned = new Map<string, Launch>();
	for (const e of sm.getEntries()) {
		// Pi doesn't append nested tool results. The replacement's real launch acknowledgement is carried by the failed resume's notice instead.
		const ack = e.type === "custom_message" && e.customType === "subagent_result" ? (e.details as { freshLaunch?: unknown } | undefined)?.freshLaunch
			: e.type === "message" && e.message.role === "toolResult" && !e.message.isError && (e.message.toolName === "subagent" || e.message.toolName === "subagent_resume") ? e.message.details : undefined;
		const d = ack as { id?: string; name?: string; sessionFile?: string; sessionPath?: string; launchScriptFile?: string } | undefined;
		const file = d?.sessionFile ?? d?.sessionPath;
		if (d && typeof d.id === "string" && typeof d.name === "string" && typeof file === "string" && typeof d.launchScriptFile === "string" && dirname(d.launchScriptFile) === scripts) owned.set(d.id, { id: d.id, name: d.name, file, scripts });
	}
	return [...owned.values()];
}
// The launch proves ownership; only an end bearing that same run id can supersede its initial transcript.
function lastEndFile(ctx: ExtensionContext, target: Launch): string | undefined {
	const entries = ctx.sessionManager.getEntries();
	for (let i = entries.length - 1; i >= 0; i--) {
		const e = entries[i]!;
		if (e.type !== "custom_message") continue;
		const end = runEndOf(e);
		if (end?.id !== target.id) continue;
		const file = finalFile(end);
		if (file) return file;
	}
	return undefined;
}
const finalFile = (end: RunEnd) => end.attempts?.findLast(a => a.sessionFile)?.sessionFile ?? end.sessionFile;
const answer = (status: "delivered" | "unconfirmed" | "refused", text: string, resume?: { sessionPath: string; name: string; message: string }) => ({ content: [{ type: "text" as const, text }], details: { status, ...(resume && { resume }) } });

function children(ctx: ExtensionContext) {
	const owned = launches(ctx), runs = readGlobalSlot<SubagentRuntime>(RUNTIME_KEY)?.runningSubagents;
	const record = (r: Launch) => { const row = runs?.get(r.id); return row?.launchScriptFile && dirname(row.launchScriptFile) === r.scripts && row.name === r.name ? row : undefined; };
	const live = (r: Launch) => { const row = record(r); return row && !row.cancelState && !row.persistent && row.activity?.phase !== "done" && ["starting", "running"].includes(row.lifecycle.process.kind) ? row : undefined; };
	return { owned, record, live };
}
export function registerSteer(pi: ExtensionAPI): void {
	const sendSteer = steerSender(pi), nameFree = agyPeerNames(pi);
	pi.on("tool_call", (event, ctx) => {
		if (event.toolName !== "intercom") return;
		const { action, to } = event.input;
		if ((action !== "send" && action !== "ask") || typeof to !== "string") return;
		const { owned, live } = children(ctx), panes = owned.filter(r => isPaneChild(live(r)));
		const hit = panes.find(r => r.id === to) ?? panes.find(r => r.name.toLowerCase() === to.toLowerCase() && nameFree(to));
		if (hit) return { block: true, reason: live(hit)?.harness === "codex" ? codexRefusal : `${hit.name} is an agy child; intercom cannot reach it — use subagent_steer (it types into its pane through Herdr)` };
	});
	pi.registerTool({ name: "subagent_steer", label: "Steer a running child", description: "Give a running child that you launched or resumed a correction, by exact name or run id. A busy child takes it at the next step; an idle child starts a turn. Do not resend an unconfirmed steer blindly.",
		parameters: Type.Object({ name: Type.Optional(Type.String()), id: Type.Optional(Type.String()), message: Type.String({ minLength: 1 }) }),
		async execute(_call, { name, id, message }, signal, _update, ctx) {
			const { owned, record, live } = children(ctx);
			const candidates = (rs: Launch[]) => rs.map(r => `${JSON.stringify(r.name)} (${r.id})`).join(", ") || "none";
			const current = owned.filter(live), matches = (rows: Launch[]) => rows.filter(r => id !== undefined ? r.id === id : r.name === name);
			if ((id === undefined) === (name === undefined) || !message.trim()) return answer("refused", `Give exactly one full name or run id and a nonempty message. Running children: ${candidates(current)}`);
			let hits = matches(current); if (!hits.length) hits = matches(owned);
			if (hits.length !== 1) return answer("refused", hits.length ? `Ambiguous name; use an id: ${candidates(hits)}` : `No such child of this session. Running children: ${candidates(current)}`);
			const target = hits[0]!, row = live(target);
			let eventFile: string | undefined;
			const ended = () => {
				const resume = { sessionPath: eventFile ?? lastEndFile(ctx, target) ?? record(target)?.sessionFile ?? row?.sessionFile ?? target.file, name: target.name, message };
				return answer("refused", `This run ended or is no longer available. Once its pane has stopped, use subagent_resume ${JSON.stringify(resume)}.`, resume);
			};
			if (!row) return ended();
			// An agy child has no pi-intercom: Maestro types the steer into its Herdr pane, or says why it did not (agy at its own prompt, pane state unread).
			if (row.harness === "codex") return answer("refused", codexRefusal);
			if (row.harness === "agy") { const sent = await sendToAgy(readGlobalSlot<SubagentRuntime>(RUNTIME_KEY), row, message);
				return sent.ok ? answer("delivered", `Delivered to agy child ${JSON.stringify(target.name)} (${target.id}): typed into its Herdr pane.`) : answer("refused", `Not sent to agy child ${JSON.stringify(target.name)} (${target.id}): ${sent.error}`); }
			const off = pi.events.on(RUN_END_EVENT, raw => {
				const end = raw as RunEnd;
				if (end?.id === target.id) eventFile = finalFile(end);
			});
			let outcome;
			try { outcome = row.activityFile ? await sendSteer({ id: row.id, activityFile: row.activityFile, sessionFile: row.sessionFile }, message, signal) : "unconfirmed"; }
			finally { off(); }
			if (outcome === "unsupported") return answer("refused", "Steering requires an active pi-intercom 0.19.0 or newer and a broker with extension bus support. Update pi-intercom and /reload. No steer was sent.");
			if (outcome === "delivered") return answer(outcome, `Delivered to ${JSON.stringify(target.name)} (${target.id}).`);
			return outcome === "expired" || !live(target) ? ended() : answer("unconfirmed", "Unconfirmed: no injection receipt from the child. Check its activity before retrying.");
		},
	});
}
