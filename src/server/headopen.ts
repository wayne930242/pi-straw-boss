import { join } from "node:path";
import { clean } from "../board.ts";
import { writeCap } from "../capacity.ts";
import type { HerdrRun } from "../herdr.ts";
import { offerRound, withHistory } from "../pool/rule.ts";
import { findItem, poolKey, updateItem } from "../pool/store.ts";
import { openTowerFor, type OpenTowerDeps } from "./opentower.ts";
import type { ToolResult } from "./runtools.ts";

// The head tower's last resort for work no workspace takes (docs/specs/2026-12-02-todo-pool.md, change log, "Offers by target"; the boss, 2026-12-03: 「head tower 的最終手段是開一個 workspace and tower 來處理這個新工作」):
// `workspace_open {project, why, item?}` makes a new Herdr workspace at the project's root with its tower (opentower.ts, mode `new`: an open workspace of the project is never reused), tells that tower of the pool item
// when one is named, logs the open, and leaves one line on the boss's board. Only the head's run has the tool: a workspace tower's run is refused by the server (runtools.ts names no such tool).

export interface WorkspaceOpenDeps {
	stateDir: string; run: HerdrRun; ensure: OpenTowerDeps["ensure"]; now(): number; home: string; agentDir: string;
	log(event: string, facts: Record<string, string | number | boolean>): void;
	/** A notice to the tower of `workspace`, queued for its next run. */ notice(workspace: string, text: string, key: string): boolean;
}

const text = (args: Record<string, unknown>, name: string, max: number): string => {
	const v = args[name];
	if (typeof v !== "string" || !v.trim() || v.length > max) throw new Error(`${name} has to be text of 1 to ${max} characters`);
	return v.trim();
};

/** `workspace_open`: the item is checked before anything opens (open, and in the project named), so a refusal leaves no workspace behind. */
export async function workspaceOpen(d: WorkspaceOpenDeps, args: Record<string, unknown>): Promise<ToolResult> {
	const project = text(args, "project", 1000), why = clean(text(args, "why", 300), 300), id = args.item === undefined ? undefined : text(args, "item", 32);
	const found = id === undefined ? undefined : findItem(d.stateDir, id);
	if (id !== undefined && !found) throw new Error(`No pool item ${id} on this computer`);
	if (found && found.item.state !== "open") throw new Error(`Pool item ${id} is ${found.item.state}, not waiting for a main`);
	if (found && poolKey(project).key !== found.key) throw new Error(`Pool item ${id} is in ${found.item.project}: open that project's folder for it`);
	// One open per item and round (R-F003): its `workspace-opened` line is written under the item's lock before the open, and taken back when the open fails.
	const mark = (it: { history: { what: string; n?: number }[]; claims?: number }) => it.history.filter((h) => (h.what === "workspace-opened" || h.what === "workspace-open-failed") && h.n === offerRound(it)).at(-1)?.what === "workspace-opened";
	if (found && !updateItem(d.stateDir, found.key, found.item.id, undefined, (x) => (mark(x) ? undefined : { ...x, history: withHistory(x, { at: d.now(), what: "workspace-opened", n: offerRound(x), by: "head", why }) }))) throw new Error(`The head tower opened a workspace for pool item ${id} already in this round: tell that workspace's tower with tower_send`);
	const opened = (await openTowerFor({ run: d.run, ensure: d.ensure, now: d.now, home: d.home, agentDir: d.agentDir }, project, undefined, "new").catch((cause: Error) => {
		if (found) try { updateItem(d.stateDir, found.key, found.item.id, undefined, (x) => ({ ...x, history: withHistory(x, { at: d.now(), what: "workspace-open-failed", n: offerRound(x), by: "head" }) })); } catch { /* the line stays: the head names the item again after the boss looks */ } // the item's log only grows (docs/specs/2026-12-11-work-store.md §4)
		throw cause;
	}))!;
	const it = found?.item, told = it ? d.notice(opened.workspace, `sb: the head tower opened this workspace for pool item ${it.id} «${it.task.subject}» in ${it.project} (${why}). Place it: have a main claim it (pool ${JSON.stringify({ action: "claim", item: it.id })}), or open one: boss_open_main ${JSON.stringify({ pool: it.id, request: `Take pool item ${it.id}.` })}.`, `workspace_open:${it.id}:${offerRound(it)}`) : false;
	d.log("head-workspace-open", { workspace: opened.workspace, project: poolKey(project).project, why: why.slice(0, 120), ...(it ? { item: it.id, told } : {}) });
	// One line on the boss's board: a line-only capacity file of no live session, as the ledger sweep leaves one (ledgersweep.ts), shown until the capacity watch purges it a day later.
	writeCap(join(d.stateDir, "capacity"), { v: 1, session: `workspace-open-${opened.workspace}`, updated: d.now(), doing: [], ready: [], open: 0, line: { at: d.now(), now: clean(`new workspace ${opened.workspace}${it ? ` for ${it.id}` : ""}: ${why}`, 120), items: [], who: "Head tower" } });
	return { text: `Opened workspace ${opened.workspace} with its tower at ${poolKey(project).project}${it ? (told ? `; its tower is told to place ${it.id}` : `; its tower was not told of ${it.id}: tell it with tower_send`) : ""}. The boss's board shows it.`, details: { workspace: opened.workspace, ...(it ? { item: it.id, told } : {}) } };
}
