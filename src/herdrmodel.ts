export type HerdrRun = (args: string[], timeoutMs?: number) => Promise<string>;
/** One request on Herdr's socket API; rejects with the error Herdr answered. */
export type HerdrApi = (method: string, params: Record<string, unknown>) => Promise<void>;
/** The same request, resolving with Herdr's `result`; a rejection is a HerdrError with Herdr's code (or timeout, socket_error, bad_frame). */
export type HerdrCall = (method: string, params: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;
export class HerdrError extends Error {
	code: string;
	constructor(code: string, message: string) {
		super(message);
		this.code = code;
	}
}
export type Sleep = (ms: number) => Promise<void>;
export interface Place { paneId: string; tabId: string; workspaceId: string; terminalId?: string }
export interface Workspace { workspace_id: string; label: string; agent_status?: string; focused?: boolean; active_tab_id?: string; tokens?: Record<string, string>; worktree?: { checkout_path?: string; is_linked_worktree?: boolean; repo_key?: string } }
export interface Pane { pane_id: string; tab_id: string; workspace_id?: string; terminal_id?: string; agent?: string; agent_status?: string; agent_session?: { value: string }; label?: string; cwd?: string; tokens?: Record<string, string> }
export interface HerdrTab { tab_id: string; workspace_id: string; label?: string }
export interface Location { status: string; workspace?: { id: string; label: string }; tab?: { id: string; label: string }; paneId?: string }
/** A live pi-intercom session; `status` is idle, thinking, or tool:<name>. */
export interface Session { id: string; name?: string; status?: string; herdrLocation?: Location; /** The folder pi-intercom says the session runs in. */ cwd?: string }
// The tower tab is labelled with the Nerd Font radio tower glyph (md-radio_tower, U+F043B) alone. The role marks (the `sb_mark` token, and the
// dashboard's rows) are one glyph per kind (`KIND_MARK` below); a main with no known kind keeps Font Awesome's star (U+F005), a member the person (U+F007), and a subagent with no known kind `[sub]`.
export const TOWER_LABEL = "\u{f043b}";
// The head tower's tab is labelled with the Nerd Font crown (md-crown, U+F01A5; checked against Hack Nerd Font's glyph names, which also give U+F043B as md-radio_tower).
export const HEAD_LABEL = "\u{f01a5}";
/** The two kinds of tower service: a workspace's tower and the head tower. Each is seated only in a tab with its own glyph (typegate.ts `seatGate`). */
export type ServiceKind = "tower" | "head";
export const SEAT_LABEL: Record<ServiceKind, string> = { tower: TOWER_LABEL, head: HEAD_LABEL };
export const MARK = { main: "\uf005", member: "\uf007", train: "\uf238", integrator: "\uf126" } as const;
/**
 * The mark of each kind (docs/specs/2026-11-09-agent-kinds.md D16), the same drawings as the page's icons. Checked against the glyph names of Nerd Fonts 3.5.1 (glyphnames.json), the version NOTICE.md pins:
 * coordinator md-ship_wheel U+F0833, integrator fa-code_fork U+F126, standing md-lighthouse U+F09FF, train fa-train U+F238, worker md-wrench U+F05B7, scout md-binoculars U+F00A5,
 * planner md-pencil_ruler U+F1353, reviewer md-magnify U+F0349. A main with no known kind keeps `MARK.main`, a subagent with none `ARROW`.
 */
export const KIND_MARK = { coordinator: "\u{f0833}", integrator: MARK.integrator, standing: "\u{f09ff}", train: MARK.train, worker: "\u{f05b7}", scout: "\u{f00a5}", planner: "\u{f1353}", reviewer: "\u{f0349}" } as const;
export const ARROW = "[sub]";
/** The `sb_mark` prefix of an ally run's pane; the device's label follows it. */
export const ALLY_MARK = "[ally]";

// The stand-in agent: the sb server reports `tower` on a standing pane while the tower prompt runs there, so the tower keeps its row in Herdr's Agents list between runs (docs/how-it-works.md,
// The standing pane). Herdr clears a reported agent about a second after the pane's foreground is back at its idle shell prompt, whatever the label, which is why the prompt is a process of its
// own that stays in the foreground; and it takes the pane back from a real agent that starts in it by itself (checked on Herdr 0.9.5).
export const STANDIN_AGENT = "tower";
/** The head tower's standing pane shows its stand-in under this label (docs/specs/2026-11-04-head-tower.md, The head workspace). */
export const STANDIN_HEAD = "head";
export const STANDIN_SOURCE = "straw-boss";
/** Whether the pane shows the stand-in, a tower's or the head's. The label alone: the tokens that name the pane's role lapse after 10 minutes while the prompt goes on. */
export const isStandin = (pane: Pick<Pane, "agent">) => pane.agent === STANDIN_AGENT || pane.agent === STANDIN_HEAD;
/** A sub workspace is a linked git worktree that Herdr opened as its own workspace: it is treated like a subagent of its parent. */
export const isSub = (w: Workspace) => w.worktree?.is_linked_worktree === true;
export const parentOf = (all: Workspace[], w: Workspace) => all.find((p) => !isSub(p) && p.worktree?.repo_key !== undefined && p.worktree.repo_key === w.worktree?.repo_key);
/** The head workspace carries the token `sb_head` (the head service writes it, as a tower writes `tower`); a workspace of the boss's with the same label never does. */
export const isHead = (w: Workspace) => Boolean(w.tokens?.sb_head);
/** The head tower's workspace: the one that carries `sb_head`; undefined until the head exists. The first workspace in Herdr's list is not the head tower any more (docs/specs/2026-11-04-head-tower.md, What replaces "head tower = first workspace"). */
export const headTowerOf = (all: Workspace[]) => all.find(isHead);
export const headOf = headTowerOf;
