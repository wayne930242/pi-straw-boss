import type { RunDialog } from "./net.ts";

/** `after` runs once the response has been written (gui.ts), as `[AFTER]` does on the control socket. */
export interface Reply { status: number; body: unknown; after?(): void }
/**
 * The tower service the sb server runs for a workspace (docs/specs/2026-10-26-sb-backend.md, GUI): the composer writes to it as the boss (an event, which wakes a run), a run's notices have their buttons
 * (retry the crash loop, deliver a parked event again or drop it), and a tower with no live run has no terminal for keys or a mirror (409 `standing`).
 */
export interface TowerPanel {
	sweepParked?(): void;
	has(workspace: string): boolean;
	live(workspace: string): boolean;
	/** `door`: written on this computer's own page (with headless runs a run may then show the boss a card). */
	event(workspace: string, text: string, door?: "page", answers?: string): Promise<{ ok: boolean; error?: string; sentTo?: string }>;
	act(workspace: string, what: "retry" | "deliver" | "drop", id?: string): Promise<{ ok: boolean; error?: string }>;
	/** The boss leaves the conversation, or starts a fresh one (runs.ts `leave`, `fresh`): the pi twins are `/boss tower leave` and `/boss tower new`, which reach the same functions over the control socket. */
	conversation?(workspace: string, what: "leave" | "new"): Promise<{ ok: boolean; error?: string; left?: boolean; fresh?: boolean; already?: boolean }>;
	/** The memory panel's request (towermemory.ts `memoryRequest`): read the boss's standing instructions, decisions, and waits, or change them as the boss; a write names the rev it read. */
	answerWait?(workspace: string, id: string, text: string, door: "gui" | "phone" | "box"): Promise<string | false>;
	memory?(workspace: string, json: Record<string, unknown>, door?: "gui" | "phone" | "box"): Promise<Reply> | Reply;
	/** The boss closes the tower (the head's Close; a workspace tower closes through the base's own route). */
	close?(workspace: string): Promise<{ ok: boolean; error?: string }>;
	/** Whether the key is the head tower's (its constant key or its Herdr workspace): the head answers api/head/… only, so api/tower/… refuses it. */
	isHead?(workspace: string): boolean;
	/** Headless runs (docs/specs/2026-11-23-f-entry.md §2.8): the dialogs a tower's runs wait on (the head's: every run's), for this computer's own page only. */
	dialogs?(workspace: string): RunDialog[];
	/** The page's answer to one of those dialogs: refused for a key that is not one of the workspace's. */
	answer?(workspace: string, key: string, reply: { value?: string; confirmed?: boolean; cancelled?: boolean }): Promise<{ ok: boolean; error?: string }>;
	/** Open viewer: `ensure-tower {view: true}`, a viewer tab when none runs. */
	viewer?(workspace: string): Promise<{ ok: boolean; error?: string }>;
	/** The head composer's `@<workspace> <text>`: the boss's words straight to that tower; `page` when this computer's own page wrote it. */
	direct?(to: string, text: string, door?: "page"): Promise<{ ok: boolean; error?: string; label?: string }>;
	/** The text the workspace's live run is writing now, for the comms' `live` ("" when none). */
	liveText?(workspace: string): string;
}

export const no = (status: number, error: string, reason: string, extra = {}): Reply => ({ status, body: { error, reason, ...extra } });

/**
 * `POST api/tower/<workspace>/dialog {key, confirmed | value | cancelled}` answers a headless run's dialog, and `…/viewer` opens the tower's viewer tab (docs/specs/2026-11-23-f-entry.md §2.8). Both are this computer's own page's:
 * a paired device or a box's controller is refused (`far`), as the `NO_RELAY` approvals say. Exported for the head's routes, which take `head/dialog` the same way.
 */
export async function runRoute(tower: TowerPanel | undefined, workspace: string, action: "dialog" | "viewer", json: Record<string, unknown>, far: boolean): Promise<Reply> {
	if (far) return no(403, "local_only", action === "dialog" ? "A tower run's dialog is answered on this computer's own page or in a viewer, never from a paired device." : "A viewer tab opens on this computer's own page.");
	if (action === "viewer") {
		if (!tower?.viewer || !tower.has(workspace)) return no(404, "not_found", "No such tower.");
		const done = await tower.viewer(workspace);
		return done.ok ? { status: 200, body: { opened: true } } : no(409, "refused", done.error ?? "The tower refused it.");
	}
	const key = typeof json.key === "string" && json.key.length <= 200 ? json.key : undefined;
	if (!key) return no(400, "bad_request", "Name the dialog.");
	if (!tower?.answer || !tower.has(workspace)) return no(404, "not_found", "No such tower.");
	const reply = { ...(typeof json.value === "string" && json.value.length <= 4000 ? { value: json.value } : {}), ...(typeof json.confirmed === "boolean" ? { confirmed: json.confirmed } : {}), ...(json.cancelled === true ? { cancelled: true } : {}) };
	const done = await tower.answer(workspace, key, reply);
	return done.ok ? { status: 200, body: { answered: true } } : no(409, "refused", done.error ?? "The dialog was not answered.");
}
