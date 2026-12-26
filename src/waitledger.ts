import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import type { Ask } from "./host.ts";
import { handovers, successorOf } from "./peertargets.ts";
import type { Kit } from "./state.ts";
import { snapshotOfBranch } from "./todo.ts";
import { keyOf, read } from "./waitcmd.ts";
import type { Listed } from "./waitview.ts";

type Row = Listed["rows"][number];
interface Task { id: number; uid?: string; status: string; metadata?: { waitsOn?: string; waitAnswers?: Record<string, { at: string }> } }
const tasks = (kit: Kit) => ((snapshotOfBranch(kit.s.branch()) as { tasks?: Task[] } | undefined)?.tasks ?? []).filter(t => t.uid && (t.status === "in_progress" || t.status === "pending"));
const local = (kit: Kit) => kit.role() === "main" && !kit.s.remoteOrigin && !kit.s.stopped;
const history = (ask: Ask) => read({ ask: q => ask({ ...q, history: true }, { start: "never" }), own: undefined }, undefined);
const tokens = (t: Task) => t.metadata?.waitsOn?.trim().split(/\s+/) ?? [];
const names = (r: Row, rows: Row[]) => new Set([`card:${keyOf(r)}`, ...(rows.filter(x => x.wait.id === r.wait.id).length === 1 ? [r.wait.id, `card:${r.wait.id}`, `wait:${r.wait.id}`] : [])]);
/** Only an explicit binding or a unique matching wait token, never simply the todo in progress. */
function match(r: Row, rows: Row[], all: Task[]) {
	const keys = names(r, rows), item = r.wait.item;
	const found = all.filter(t => item ? t.uid === item.uid : tokens(t).some(x => keys.has(x)));
	return found.length === 1 ? found[0] : undefined;
}
export function offerWaitItem(kit: Kit, r: Row, rows: Row[]) {
	const item = match(r, rows, tasks(kit));
	return item && { session: kit.me(), uid: item.uid };
}
/** No writer ever edits another session's file. A ledger can handle the event itself; older ones use the nested todo tool while a tool is running. */
export async function syncWaitAnswers(kit: Kit, ask: Ask | undefined, ctx?: Pick<ExtensionToolContext, "executeTool">) {
	if (!ask || !local(kit) || !tasks(kit).length) return;
	const sessionId = kit.me(), found = await history(ask).catch(() => undefined);
	if (!found) return;
	const handed = handovers(kit.guiDir);
	for (const r of found.rows) {
		const answer = r.wait.response, from = r.wait.card?.from?.id, key = keyOf(r);
		if (!answer || !from || (from !== sessionId && successorOf(from, handed, "") !== sessionId)) continue;
		if (!local(kit) || kit.me() !== sessionId) return;
		const t = match(r, found.rows, tasks(kit));
		if (!t) continue;
		const request = { v: 1, sessionId, item: t.uid, workspace: r.tower.workspace, card: r.wait.id, answer, out: undefined as Promise<{ ok: boolean }> | undefined };
		try {
			if (t.metadata?.waitAnswers?.[key]?.at !== answer.at) {
				kit.pi.events.emit("todo:wait-answer", request);
				if (request.out) {
					if (!(await request.out).ok) continue;
				} else {
					if (!ctx?.executeTool) continue;
					const keys = names(r, found.rows), old = tokens(t), keep = old.filter(w => !keys.has(w));
					const metadata = { waitAnswers: { ...t.metadata?.waitAnswers, [key]: answer }, ...(old.length !== keep.length && { waitsOn: keep.join(" ") || null }) };
					const result = await ctx.executeTool("todo", { action: "update", id: t.id, metadata });
					if (result.isError || result.result.isError) continue;
				}
			}
			if (r.wait.item) await ask({ cmd: "tower-memory", workspace: request.workspace, via: "ask", json: { op: "wait-noted", id: request.card, session: sessionId, item: t.uid, at: answer.at } }, { start: "never" });
		} catch { /* The card still holds the answer and shows the pending mark. A later look retries. */ }
	}
}
const normalize = (x: string) => x.normalize("NFKC").replace(/\s+/g, " ").trim();
/** Check before drawing an unrelated tool's dialog. Matching the whole question avoids guessing that similar decisions are the same. */
export function registerWaitAnswers(kit: Kit, ask: Ask | undefined, remote: () => boolean) {
	if (!ask) return;
	kit.pi.on("tool_call", async e => {
		if (!["ask_user_question", "ask_user", "question", "call_tower"].includes(e.toolName) || !local(kit) || remote()) return;
		const input = e.input as { questions?: { question?: unknown }[]; question?: unknown; boss?: { question?: unknown } };
		const words = (e.toolName === "call_tower" ? [input.boss?.question] : Array.isArray(input.questions) ? input.questions.map(q => q?.question) : [input.question]).filter((q): q is string => typeof q === "string" && !!q.trim()).map(normalize);
		if (!words.length) return;
		const list = await history(ask).catch(() => undefined);
		const matches = list?.rows.filter(r => words.includes(normalize(r.wait.card?.do ?? r.wait.text)) || words.includes(r.wait.id));
		if (matches?.length) return { block: true, reason: matches.map(r => `${keyOf(r)}: ${r.wait.response ? `answered: ${r.wait.response.text}` : `${r.wait.state}; use boss_wait_ask, not a second question`}`).join("\n") };
	});
	kit.pi.on("message_start", async e => {
		if (remote() || e.message.role !== "custom" || e.message.customType !== "intercom_message") return;
		const text = (e.message.details as { message?: { content?: { text?: string } } } | undefined)?.message?.content?.text;
		if (text?.includes("kind=wait_card")) await syncWaitAnswers(kit, ask);
	});
}
