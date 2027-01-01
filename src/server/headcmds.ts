import type { Requester } from "../autostate.ts";
import { HEAD_KEY } from "../headkey.ts";
import type { PressDoor } from "./waitpress.ts";
import type { Towers } from "./towertypes.ts";

// The control commands behind `/boss head` (docs/specs/2026-11-04-head-tower.md, Reaching it): the same functions the head page's routes reach through the tower panel. They are the boss's: a run's token is refused them (rungate.ts).

/** The tower took a message that answers a wait: the memory marks it `answered` (the GUI's composer does the same, headroutes.ts `markAnswered`). The wait's id, or false when the memory no longer has it. */
export async function markWaitAnswered(t: Towers, workspace: string, id: string, text?: string, via?: PressDoor, asker?: string, sheetDigest?: unknown): Promise<string | false> {
	return (await t.memory(workspace, text ? { op: "reply", id, text, ...(asker && { asker }), ...(sheetDigest !== undefined && { sheetDigest }) } : { op: "answer", id }, asker ? 'ask' : via)).status === 200 ? id : false;
}
/** An event the decision sheet sends as a wait's reply (`sheetDigest`) is queued only while the card is the one it showed. */
export async function holdSheetReply(t: Towers, workspace: string, id: string | undefined, text: string | undefined, sheetDigest: unknown): Promise<void> {
	if (sheetDigest === undefined) return;
	const checked = await t.memory(workspace, { op: "sheet-reply", id, text, sheetDigest });
	if (checked.status !== 200) throw new Error(String(checked.body.reason));
}
const NOT_OPEN = "The head tower is not open: its first message opens it.";
/** `head-open` makes the head workspace when there is none and names its tab; `head-event` is the boss's words (a boss event with `present`); `head-leave`, `head-new`, and `head-close` are the conversation's buttons, and `head-retry`, `head-deliver`, and `head-drop` the notices' (with `answers` a `head-event` marks the wait answered once the head took it; with `door` it was written at the head's own pane, as a `tower-event` says of a tower's). */
export async function headCommand(t: Towers, cmd: string, text: string | undefined, extra: { answers?: string; asker?: string; id?: string; requester?: Requester; door?: "pane" | "viewer" | "page"; sheetDigest?: unknown } = {}): Promise<Record<string, unknown>> {
	if (cmd === "head-open") {
		const got = await t.head.ensure();
		return { workspace: got.workspace, tab: got.tab, pane: got.pane, label: got.label, opened: got.opened };
	}
	if (cmd === "head-event") {
		if (!text) throw new Error("head-event needs text");
		await holdSheetReply(t, HEAD_KEY, extra.answers, text, extra.sheetDigest);
		const { id: queued, command } = await t.head.event(text, extra.requester, extra.door, extra.answers);
		return { queued, ...(command && { command }), ...(extra.answers ? { answered: await markWaitAnswered(t, HEAD_KEY, extra.answers, text, undefined, extra.asker, extra.sheetDigest) } : {}) };
	}
	if (cmd === "head-close") return { closed: Boolean(await t.head.close()) };
	const workspace = t.head.status()?.workspace;
	if (!workspace) throw new Error(NOT_OPEN);
	if (cmd === "head-retry") return t.runs.retry(workspace), {};
	if (cmd === "head-deliver" || cmd === "head-drop") {
		if (!extra.id) throw new Error(`${cmd} needs an event id`);
		return (cmd === "head-drop" ? t.runs.dropParked(workspace, extra.id) : t.runs.deliverAgain(workspace, extra.id)), {};
	}
	return { ...(cmd === "head-leave" ? await t.runs.leave(workspace) : await t.runs.fresh(workspace)) };
}
