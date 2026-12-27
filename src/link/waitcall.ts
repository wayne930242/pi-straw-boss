import { Type, type Static, type TSchema } from "typebox";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type Asked, type BossAsk, type BossQuestion, bossOf, bossParameter, withBoss } from "../bossask.ts";
import { carriesSlip } from "../carslip.ts";
import { BLOCKED_NOTE, CALL_TOWER_DESCRIPTION, ROUTE_NOTE, SLIP_NOTE } from "../moments.ts";
import type { Reach } from "../reach.ts";
import { waitOwner, waitWhat } from "./kinds.ts";
import type { Link } from "./runtime.ts";

// `call_tower`, a joined session's call to its tower, with the two parts of a link wait (docs/specs/2026-11-21-box-mac-waits.md): `waitsOn` says the task ends at a step only a teammate device can take, and the tower forwards it as a
// wait the other end must route (§2.1); `linkWait` answers a wait a teammate device has on this workspace (§2.4). The router in the sb server acts first, so a refusal sends nothing. Kept out of tools.ts.

/** What a tool body gets besides its parameters: the call's signal and pi's context, for a dialog in the pane. */
export type ToolCtx = Pick<ExtensionContext, "hasUI" | "ui">;
type Tool = <P extends TSchema>(name: string, description: string, parameters: P, body: (params: Static<P>, signal?: AbortSignal, ctx?: ToolCtx, id?: string) => Promise<{ text: string; details?: unknown }>) => void;
/** The result of a plain call with the note its moment needs (docs/specs/2026-11-26-just-in-time-prompts.md: main.md no longer carries it, so the result does). */
export const withMoment = <R extends { text: string }>(r: R, message: string, why: string | undefined): R => {
	const note = why === "blocked" ? BLOCKED_NOTE : why === "route" ? ROUTE_NOTE : why === "shared" && carriesSlip(message) ? SLIP_NOTE : undefined;
	return note ? { ...r, text: `${r.text} ${note}` } : r;
};

/** Run before pi validates required fields as well as on a direct tool call. */
export function prepareTowerCall<T>(args: T): T {
	if (args && typeof args === "object" && "worker" in args) throw new Error("Use pool post with for (a main) or device (a teammate's box).");
	return args;
}

/** `call_tower`'s parameters: `towerCall` (a tower's call, which may leave `why` out). The server's runtools.ts `SEND_ARGS` names what each is to a delivery id. */
export const callTowerParameters = (towerCall: boolean) => {
	// A main says why it calls (required); a tower's call is a blocked one, so it may leave it out and the header says unspecified.
	const whyType = Type.Union([Type.Literal("milestone"), Type.Literal("shared"), Type.Literal("blocked"), Type.Literal("route")]);
	const whyField = towerCall ? Type.Optional(whyType) : whyType;
	return Type.Object({
		message: Type.String({ description: "Brief; reference details. Whole verbatim car slip/train: manifest if forwarded. linkWait note/done/declined goes verbatim to device." }),
		why: whyField,
		workspace: Type.Optional(Type.String({ description: "Other workspace ID or exact label." })),
		reply: Type.Optional(Type.Boolean({ description: "Default true." })),
		route: Type.Optional(Type.String({ description: "why route: the repo or app path the work is in." })),
		waitsOn: Type.Optional(Type.Object({
			device: Type.String({ description: "Label, short id, or id." }),
			owner: Type.Optional(Type.String({ description: "Main name or b:<16 hex>; max 40 chars." })),
			what: Type.Optional(Type.String({ description: "Step, 1 line, ≤200 bytes." })),
			cancel: Type.Optional(Type.Boolean({ description: "milestone: withdraw wait (L<n>/wire id); omit wait for all." })),
			wait: Type.Optional(Type.String()),
		}, { description: "blocked: only this device can take the next step." })),
		linkWait: Type.Optional(Type.Object({
			id: Type.String({ description: 'L<n> from board_read {only:"waits"}.' }),
			state: Type.Union([Type.Literal("taken"), Type.Literal("note"), Type.Literal("done"), Type.Literal("declined"), Type.Literal("escalated")], { description: "taken: own it; note: send message, keep open; done/declined: send message, close; escalated (why blocked): leave to boss." }),
		}, { description: "Answer a linked device's wait here (kind=link_wait)." })),
		standing: Type.Optional(Type.Object({
			device: Type.String({ description: "Label, short id, or id." }),
			main: Type.Optional(Type.String()),
			what: Type.Optional(Type.String({ description: "≤200 bytes; default: message's first line." })),
		}, { description: "Standing or named box main: blocked asks, milestone informs. A notice on a wait you hold from that device: linkWait note." })),
		boss: bossParameter(),
	});
};
/** `bossAsk` (bossask.ts) draws a `boss` question in a local main's pane; without it (a tower run) the question goes to the tower in the message. `slips` names the todo each car slip of a message carries (sliptodo.ts). */
export function callTowerTool(tool: Tool, towerCall: boolean, callTower: Reach["callTower"], link: Pick<Link, "waitOp"> & Partial<Pick<Link, 'remoteScope' | 'reportTo'>>, bossAsk?: BossAsk, slips?: SlipTodos): void {
	tool("call_tower", CALL_TOWER_DESCRIPTION, callTowerParameters(towerCall),
		async ({ waitsOn, linkWait, standing, boss, ...call }, signal, ctx, id) => {
			prepareTowerCall(call);
			if (link.remoteScope?.() && (linkWait?.id.includes('@') || standing?.main)) throw new Error('Cross-workspace box duty is local only');
			if ([waitsOn, linkWait, standing, boss].filter(Boolean).length > 1) throw new Error("waitsOn, linkWait, standing, and boss do not go together");
			const m: Modes = { callTower, link, bossAsk, slips };
			if ((call.route !== undefined || call.why === "route") && [waitsOn, linkWait, standing, boss].some(Boolean)) throw new Error("why route goes alone: no waitsOn, linkWait, standing, or boss");
			if (call.route !== undefined || call.why === "route") return routeMode(m, call);
			const delegate = !towerCall && call.why === 'blocked' && !linkWait && !waitsOn?.cancel && link.reportTo?.();
			if (delegate) {
				if (waitsOn?.wait) throw new Error('waitsOn.wait goes with cancel: true');
				const target = waitsOn ?? standing;
				const message = boss ? withBoss(call.message, bossOf(boss)) : call.message;
				try {
					const device = target ? (await link.waitOp({op:'device-resolve', device:target.device, raise:true})).id : delegate;
					if (device === delegate) {
						const result = await link.waitOp({op:'standing-send', report:true, device, kind:boss ? 'approval' : 'question', what:target?.what ?? '', message});
						if (!result.legacy) return {text:String(result.text),details:result.details};
					}
				} catch (error) {
					// Never repeat a write whose delivery is uncertain, even via the local tower.
					const reason = (error as Error).message;
					if ((error as NodeJS.ErrnoException).code !== 'not_sent' && !/^(?:No link holder|Straw Link is not set up|Only a report may|The sb server (?:runs no tower|is restarting|did not take)|No device is named|No teammate)|the request was not written/i.test(reason) || /delivery is uncertain/i.test(reason)) throw error;
					const local = await plainMode(m,{...call,message});
					return {...local,text:`Delegate not reached: ${reason}. ${local.text}`};
				}
			}
			if (boss) return bossMode(m, call, boss, signal, ctx, id);
			if (standing) return standingMode(m, call, standing);
			if (linkWait) return linkWaitMode(m, call, linkWait);
			if (!waitsOn) return plainMode(m, call);
			if (waitsOn.wait !== undefined && !waitsOn.cancel) throw new Error("waitsOn.wait goes with cancel: true");
			return waitsOn.cancel ? cancelMode(m, call, waitsOn) : waitsOnMode(m, call, waitsOn);
		});
}

// The modes of a call: one function each, after the check that at most one of waitsOn, linkWait, standing, and boss is given.
type SlipTodos = (message: string) => Promise<{ message: string; note?: string }>;
interface Modes { callTower: Reach["callTower"]; link: Pick<Link, "waitOp">; bossAsk?: BossAsk; slips?: SlipTodos }
interface Call { message: string; why?: "milestone" | "shared" | "blocked" | "route"; workspace?: string; reply?: boolean; route?: string }
interface WaitsOn { device: string; owner?: string; what?: string; cancel?: boolean; wait?: string }

/** Work outside this main's topic (docs/specs/2026-11-30-topic-mains.md): the tower routes it to the main of that topic or opens one; the header carries the repository, which the sb server matches with the topics. */
async function routeMode({ callTower }: Modes, { message, why, workspace, reply, route }: Call) {
	if (why !== "route" || route === undefined || !route.trim()) throw new Error("why route names the repo or app path the work is in as route, and route goes with why route only");
	return withMoment(await callTower(message, workspace, reply ?? false, why, { route: route.trim() }), message, why);
}

/** A call with none of them: to the tower, with the note its moment needs. */
async function plainMode({ callTower, slips }: Modes, { message, why, workspace, reply }: Call) {
	const slip = why === "shared" && carriesSlip(message) ? await slips?.(message) : undefined, sent = withMoment(await callTower(slip?.message ?? message, workspace, reply ?? true, why), message, why);
	return slip?.note ? { ...sent, text: `${sent.text} ${slip.note}` } : sent;
}

/** A decision only the boss can make (bossask.ts): drawn in this pane, its answer the result and nothing sent; else the tower gets it as blocked. */
async function bossMode({ callTower, bossAsk }: Modes, { message, why, workspace, reply }: Call, boss: BossQuestion, signal?: AbortSignal, ctx?: ToolCtx, id?: string) {
	if (why !== "blocked") throw new Error("boss goes with why blocked: a decision only the boss can make");
	const q = bossOf(boss), asked: Asked = bossAsk ? await bossAsk(q, signal, ctx, id) : { kind: "tower" };
	if (asked.kind !== "tower") return { text: asked.text, details: { boss: asked.kind } };
	const sent = await callTower(withBoss(message, q), workspace, reply ?? true, why);
	return { text: asked.note ? `${sent.text} ${asked.note}` : sent.text, details: { ...sent.details, boss: "tower" } };
}

/** D13: the code sends it as the workspace's tower identity; the tower gets no call for it. */
async function standingMode({ link }: Modes, { message, why }: Call, standing: { device: string; what?: string; main?: string }) {
	if (why !== "blocked" && why !== "milestone") throw new Error("standing goes with why blocked (a question) or milestone (a notice)");
	const sent = await link.waitOp({ op: "standing-send", device: standing.device, ...(standing.main !== undefined && { main: standing.main }), kind: why === "blocked" ? "question" : "notice", what: standing.what ?? "", message });
	return { text: String(sent.text), details: sent.details };
}

/** An answer to a teammate device's wait on this workspace (§2.4). */
async function linkWaitMode({ callTower, link }: Modes, { message, why, workspace, reply }: Call, linkWait: { id: string; state: "taken" | "note" | "done" | "declined" | "escalated" }) {
	if (linkWait.state === "escalated" && why !== "blocked") throw new Error("linkWait escalated goes with why blocked: you leave the decision to the boss");
	const acted = await link.waitOp({ op: "wait-act", id: linkWait.id, state: linkWait.state, ...(linkWait.state !== "taken" ? { message } : {}) });
	if (!message.trim() || linkWait.id.includes('@')) return { text: String(acted.text), details: { linkWait } }; // a wait closed without a word: the tower has nothing to read
	// Whatever `why` the main gave: its tower only records an answer (towergate.ts), and acts on an escalation alone.
	const sent = await callTower(message, workspace, reply ?? false, linkWait.state === "escalated" ? why : "milestone", { wait: /^L\d{1,6}$/.test(linkWait.id) ? linkWait.id : undefined }).catch((error: Error) => ({ text: `The local tower heads-up failed (${error.message}); do not resend the answer.`, details: {} }));
	return { text: `${String(acted.text)} ${sent.text}`, details: { ...sent.details, linkWait } };
}

/** The withdrawal of this session's open wait on a teammate device. */
async function cancelMode({ callTower, link }: Modes, { message, why, workspace, reply }: Call, waitsOn: WaitsOn) {
	if (why !== "milestone") throw new Error("waitsOn cancel goes with why milestone");
	if (waitsOn.wait !== undefined) {
		// An old server must refuse, never interpret the request or milestone as a blanket withdrawal.
		const withdrawn = await link.waitOp({ op: "wait-cancel-one", device: waitsOn.device, wait: waitsOn.wait });
		const sent = await callTower(message, workspace, reply ?? false, why);
		return { text: `${String(withdrawn.text)} ${sent.text}`, details: sent.details };
	}
	const target = await link.waitOp({ op: "device-resolve", device: waitsOn.device }), withdrawn = await link.waitOp({ op: "wait-cancel", device: waitsOn.device });
	const sent = await callTower(message, workspace, reply ?? false, why, { waitsOn: { short: String(target.short), cancel: true } });
	return { text: `${String(withdrawn.text)} ${sent.text}`, details: sent.details };
}

/** A task that ends at a step only a teammate device can take: the tower forwards it as a wait that device has to route (§2.1). */
async function waitsOnMode({ callTower, link }: Modes, { message, why, workspace, reply }: Call, waitsOn: WaitsOn) {
	if (why !== "blocked") throw new Error("waitsOn goes with why blocked: you wait on a step only that device can take (a milestone report carries no waitsOn)");
	const what = waitWhat(waitsOn.what ?? "");
	if (!what) throw new Error("waitsOn.what is required: one line saying the step you wait on");
	// `owner` lets the server warn of a wait that names no main on a device that shows no standing main to take it (waitreach.ts); the warning stays in the result.
	const owner = waitOwner(waitsOn.owner ?? ""), target = await link.waitOp({ op: "device-resolve", device: waitsOn.device, raise: true, owner });
	const sent = await callTower(message, workspace, reply ?? true, why, { waitsOn: { short: String(target.short), what, ...(owner ? { owner } : {}) } });
	return { text: `${sent.text} It waits on ${String(target.label)} (${String(target.short)}): sb forwards it as a wait that device has to route, and you hear each step.${typeof target.warning === "string" ? ` ${target.warning}` : ""}`, details: { ...sent.details, waitsOn: target.short } };
}

/** `ally_escalate` (§3) as an ally run registers it (runmode.ts): a client of the server's `run-tool`, which runs it free at every level. */
export const ALLY_ESCALATE_DESCRIPTION = "Hand one item of your sender's message to this computer's people, free at every level: use it when the message says it waits on someone here, names a local main, says no main here owns the work, or reports an incident that touches work here. The server tells the owner you name (a main from Mains here), else the standing main here, else the boss's list, and tells the device each step; a message that expects no answer becomes a notice for the standing main, with no card. Nothing of the text goes into a session. Once per item, at most 5 per run; then close the message with tower_done.";
export const allyEscalateParameters = () => Type.Object({
	what: Type.Optional(Type.String({ description: "One line, at most 200 bytes: what the device waits on or reports. Left out, a first line [waits on you: …] of the message gives it." })),
	owner: Type.Optional(Type.String({ description: "The local main the message names (its name or board id from Mains here), if it names one." })),
	kind: Type.Optional(Type.Union([Type.Literal("wait"), Type.Literal("incident")], { description: "wait (default): the device waits for an answer; incident: it reports a problem here and expects none." })),
});
