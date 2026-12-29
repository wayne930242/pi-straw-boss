import type { CoreClient } from "./sbcore/client.ts";
export type HerdrRun = ((args: string[], timeoutMs?: number) => Promise<string>) & { core?: CoreClient; herdr?: HerdrRun };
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

// Compatibility for callers of both herdrmodel.ts and herdr.ts.
export type { Location, Session } from "./intercom/session.ts";
export type { ServiceKind } from "./coordination/roles.ts";
export { HEAD_LABEL, SEAT_LABEL, TOWER_LABEL } from "./terminal/seats.ts";
export { ALLY_MARK, ARROW, KIND_MARK, LEAD_MARK, MARK } from "./terminal/marks.ts";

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
