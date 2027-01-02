import { isHead, isSub, parentOf } from "../herdr.ts";
import { DELIVERY_UNKNOWN } from "./confirmsend.ts";
import { quietKey } from "./headasks.ts";
import { type CallExtra, headWake, runTool, sendOf, type ToolHost, type ToolResult, turnAct } from "./runtools.ts";

// The tools of a head run (docs/specs/2026-11-04-head-tower.md, Tools and limits, Forwarding, and the answers): it lists the towers, reads the board, forwards to one workspace tower, keeps its memory, and sees the server. It has no
// broadcast, no `device`, no way to open a main or a tab, and no tool to answer a peer: the server refuses everything else by the run's kind, as the run's hook does.

/** What the head's forwards need of the server. */
export interface HeadPort {
	/** The tower of a workspace, opened when there is none (`ensure-tower`: the tab and its standing pane, no pi). */
	ensureTower(workspace: string): Promise<{ id: string; opened: boolean }>;
	/** Opens the ask `H<n>` for a forward, or answers the open one the same forward (`dlv`) opened before (`again`); `attempt` counts a try of the delivery on it, which `endTry` ends (headasks.ts, MIDRUN6-F002b). */
	openAsk(d: { workspace: string; label: string; first: string; relay?: string; boss?: string; supersedes?: string; dlv?: string; attempt?: true }): { id: string; again?: true };
	/** A try ended: the ask closes only when the delivery failed as a whole (no try delivered, may have, or is still under way). True when it closed. */
	endTry(id: string, outcome: "sent" | "unknown" | "failed"): boolean;
	/** Throws for a `supersedes` that names no earlier ask of the file; asked before a tower is opened for the forward. */
	checkSupersedes(id: string): void;
	/** `boss:<event id>` when `turn` names a boss event this run took; the model never says it, the run's extension reports which taken event started the turn and the server checks it. */
	relay(turn: string | undefined): string | undefined;
	/** The boss's own words of the boss event `turn` names, for the card of the ask (docs/specs/2026-11-07-head-log-cards.md); read from the queue by the server, never said by the model. */
	boss(turn: string | undefined): string | undefined;
	/** Headless runs (docs/specs/2026-11-23-f-entry.md §2.5, FE-1): whether a notice to this workspace is parked rather than delivered (no service, nobody joined there), and the parking itself. Absent: never parked. */
	parkable?(workspace: string): Promise<boolean>;
	park?(d: { workspace: string; label: string; message: string; ask: string; key: string }): void;
	/** `boss_auto`: switches auto mode on or off only on the boss's own matching words in this turn, which the server reads itself (automode.ts `bossAuto`); throws when it refuses. */
	auto(on: boolean): ToolResult;
	/** `workspace_open`: a new workspace with its tower, the head's last resort (headopen.ts). */
	openWorkspace(args: Record<string, unknown>): Promise<ToolResult>;
}
/** The result of `boss_auto` as the model reads it: a refusal throws, and either direction switches at once (AR-D1). */
export function autoAnswer(on: boolean, out: { ok: true; [key: string]: unknown } | { ok: false; error: string }): ToolResult {
	if (!out.ok) throw new Error(out.error);
	return { text: out.changed === false ? "Auto mode is already in that state." : on ? "Auto mode is on." : "Auto mode is off.", details: { changed: out.changed !== false } };
}
export type HeadHost = ToolHost & { head: HeadPort };
/** The head tower's tool host: it opens no tab and closes no main (HT-D2), so those seams refuse; its forwards go to the workspace towers, opened when needed. */
export const headHost = (host: ToolHost, head: HeadPort): HeadHost => {
	const no = () => Promise.reject(new Error("The head tower opens and closes no mains: forward to the tower that owns the work"));
	return { ...host, open: no, closeMain: no as never, head };
};

const str = (args: Record<string, unknown>, name: string, max: number): string => {
	const v = args[name];
	if (typeof v !== "string" || !v.trim() || v.length > max) throw new Error(`${name} has to be text of 1 to ${max} characters`);
	return v;
};
const json = (result: unknown): ToolResult => ({ text: JSON.stringify(result, null, 2), details: result });

export async function headTool(host: HeadHost, name: string, args: Record<string, unknown>, extra: CallExtra = {}): Promise<ToolResult> {
	switch (name) {
		case "tower_list": {
			// The list as a tower sees it, with each workspace's checkout folder (the head decides which workspace owns an instruction); `head` is itself. The head workspace is never a row.
			const listed = await host.reach.towerList(), net = await host.reach.read();
			const folders = new Map(net.all.map((w) => [w.workspace_id, w.worktree?.checkout_path] as const));
			const details = listed.details as { towers: { workspace: { id: string } }[] };
			return json({ ...details, towers: details.towers.map((t) => ({ ...t, folder: folders.get(t.workspace.id) ?? null })) });
		}
		case "tower_send": return { ...(await forward(host, args, extra)), settles: turnAct(host, extra) };
		case "boss_auto": {
			if (typeof args.on !== "boolean") throw new Error("on has to be true or false");
			return { ...(await host.head.auto(args.on)), settles: turnAct(host, extra) };
		}
		case "boss_revive_main": return { ...headWake(host, args, extra.his), settles: turnAct(host, extra) };
		case "workspace_open": return { ...(await host.head.openWorkspace(args)), settles: turnAct(host, extra) };
		case "board_read": case "tower_memory": case "boss_server": return runTool(host, "local", name, args, extra);
		default: throw new Error(`${name} is not available to the head tower: it lists, reads the board, forwards with tower_send, keeps its memory, switches auto mode on the boss's words with boss_auto, opens a workspace as a last resort with workspace_open, wakes a put-away main with boss_revive_main, and sees the server`);
	}
}

/** One forward to one workspace's tower. The ask is opened before the send (its id is in the header) and closed again only when the forward failed as a whole. */
async function forward(host: HeadHost, args: Record<string, unknown>, extra: CallExtra): Promise<ToolResult> {
	for (const key of ["device", "for", "inReplyTo", "head", "forward", "waitsOn", "standing"]) if (args[key] !== undefined) throw new Error(`${key} is not for the head tower: it forwards to the towers of this computer, one workspace at a time`);
	const workspace = str(args, "workspace", 300), message = str(args, "message", 12_000), net = await host.reach.read();
	const found = net.all.filter((w) => w.workspace_id === workspace || w.label === workspace);
	if (found.length !== 1) throw new Error(`${found.length ? "Several workspaces match" : "No workspace matches"} "${workspace}". Workspaces: ${net.all.filter((w) => !isHead(w)).map((w) => `${w.workspace_id} (${w.label})`).join(", ")}`);
	const supersedes = args.supersedes === undefined ? undefined : str(args, "supersedes", 12);
	const asked = found[0]!, target = isSub(asked) ? parentOf(net.all, asked) : asked;
	if (isHead(asked)) throw new Error("That is the head tower's own workspace: it has no tower to forward to");
	if (!target) throw new Error(`${asked.label} is a sub workspace with no open parent workspace, so it has no tower; ask the boss to open the parent workspace first`);
	if (supersedes) host.head.checkSupersedes(supersedes);
	const relay = host.head.relay(extra.turn);
	// A notice (no reply, not the boss's words) to a workspace nobody works in opens nothing: no service, no tab, no run. It waits there quietly for the next run, at most a day.
	if (args.reply === false && !relay && (await host.head.parkable?.(target.workspace_id))) {
		// Its copy in the queue is kept by the notice's key, and so is its ask: the same notice parked again replaces the copy and goes under that ask, whose 24 hours start again with the copy's (MIDRUN6, MIDRUN7).
		const key = quietKey(message, supersedes), parked = host.head.openAsk({ workspace: target.workspace_id, label: target.label, first: message, ...(supersedes ? { supersedes } : {}), dlv: key.dlv });
		host.head.park!({ workspace: target.workspace_id, label: target.label, message, ask: parked.id, key: key.queue });
		return { text: `parked at ${target.label} as ask ${parked.id}: nobody works there now, so no tower was opened; the next run there takes it (it is kept for 24 hours). Do not forward it again.`, details: { ask: parked.id, workspace: target.workspace_id, parked: true } };
	}
	const ensured = await host.head.ensureTower(target.workspace_id);
	// The forward goes under the delivery id of what it settles (the turn's event) and of what it is, and a try of the same forward again (its answer lost, a restart before the run's ack) goes under the same id and the same ask, so
	// the tower keeps one copy and the head one ask (MIDRUN4-F002, docs/specs/2026-11-29-tower-delivery.md (b)).
	const dlv = host.deliveryOf?.(turnAct(host, extra), sendOf("head_forward", target.workspace_id, message, { reply: args.reply !== false, supersedes }));
	const boss = relay ? host.head.boss(extra.turn) : undefined, ask = host.head.openAsk({ workspace: target.workspace_id, label: target.label, first: message, ...(relay ? { relay } : {}), ...(boss ? { boss } : {}), ...(supersedes ? { supersedes } : {}), ...(dlv ? { dlv } : {}), attempt: true });
	// Every try of the delivery, this call's or a parallel one's, is counted on the ask, so a try that fails for certain closes it only when no try delivered it, may have (its outcome unknown: the tower keeps that copy under this ask), or
	// is still under way; the ask a tower holds stays open for its answer, and the same forward again goes under it (MIDRUN5-F002, MIDRUN6-F002b).
	const sent = await host.reach.forward(ensured.id, message, { ask: ask.id, ...(relay ? { relay } : {}), ...(dlv ? { dlv } : {}) }, args.reply !== false).catch((cause: Error) => (host.head.endTry(ask.id, "failed"), Promise.reject(cause)));
	const outcome = sent.status === "sent" ? "sent" : sent.code === DELIVERY_UNKNOWN ? "unknown" : "failed", closed = host.head.endTry(ask.id, outcome);
	if (outcome !== "sent") throw new Error(`The tower of ${target.label} did not take the message: ${sent.status} ${sent.code ?? ""} ${sent.detail ?? ""}`.trim() + (closed ? "" : outcome === "unknown" ? `. It may have reached it: ask ${ask.id} stays open, and the same forward again goes under it.` : `. Ask ${ask.id} stays open: another try of this forward reached the tower or may still, and the same forward again goes under it.`));
	const via = target !== asked ? ` (${asked.label} is a sub workspace)` : "";
	return { text: `sent to the tower of ${target.label}${via} as ask ${ask.id}${ensured.opened ? " (its tower was opened)" : ""}`, details: { ask: ask.id, workspace: target.workspace_id, towerId: ensured.id, opened: ensured.opened, ...(relay ? { relay } : {}), ...(supersedes ? { supersedes } : {}) } };
}
