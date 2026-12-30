import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import type { Ask } from "./host.ts";
import { handovers, successorOf } from "./peertargets.ts";
import type { Kit } from "./state.ts";
import { snapshotOfBranch } from "./todo.ts";
import { parkedAnswer } from './waitparking.ts';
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
	if (!ask || !local(kit)) return;
	const sessionId = kit.me(), found = await history(ask).catch(() => undefined);
	if (!found) return;
	const handed = handovers(kit.guiDir);
	for (const r of found.rows) {
		const answer = r.wait.response, from = r.wait.card?.from?.id, key = keyOf(r);
		if (!answer || !from || (from !== sessionId && successorOf(from, handed, "") !== sessionId)) continue;
		if (!local(kit) || kit.me() !== sessionId) return;
		const all = tasks(kit), t = match(r, found.rows, all);
		if (!t) {
			// An unbound answer is pending only until its raiser has checked. Ambiguous tokens stay pending.
			if (!r.wait.item && !all.some(x => tokens(x).some(token => names(r, [r]).has(token)))) {
				await ask({ cmd: 'tower-memory', workspace: r.tower.workspace, via: 'ask', json: { op: 'wait-noted', id: r.wait.id, session: sessionId, noItem: true, at: answer.at } }, { start: 'never' }).catch(() => undefined);
			}
			continue;
		}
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
			await ask({ cmd: "tower-memory", workspace: request.workspace, via: "ask", json: { op: "wait-noted", id: request.card, session: sessionId, item: t.uid, at: answer.at } }, { start: "never" });
		} catch { /* The card still holds the answer and shows the pending mark. A later look retries. */ }
	}
}
/** Sync by the card's identity only. A new question can ask the same thing with a different answer. */
export function registerWaitAnswers(kit: Kit, ask: Ask | undefined, remote: () => boolean) {
	if (!ask) return;
	kit.pi.on("message_start", async e => {
		if (remote() || e.message.role !== "custom" || e.message.customType !== "intercom_message") return;
		const text = (e.message.details as { message?: { content?: { text?: string } } } | undefined)?.message?.content?.text;
		if (text && (text.includes("kind=wait_card") || parkedAnswer(text))) await syncWaitAnswers(kit, ask);
	});
}
