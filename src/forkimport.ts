import { rmSync } from "node:fs";
import { resolve } from "node:path";
import { advanceFork, type Fork, FORK_ENTRY, forksDir, handoffPath, readFork } from "./fork.ts";
import { forkMilestone, forkReminder } from "./forktext.ts";
import type { Reach } from "./reach.ts";
import type { Kit } from "./state.ts";
import type { LedgerChange } from "./todoledger.ts";
import { ledgerOfBranch } from "./todo/replay.ts";
import { readTopic, topicsDir } from "./topic.ts";

// A fork's new main (docs/specs/2026-11-30-boss-fork.md): the import seen (its record, the replies it takes, the tower's milestone), the reminder while it has not imported, and the marks a fork leaves on a branch,
// which both sides write.

export const FORK_MESSAGE = "straw-boss-fork";
type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const short = (id: string) => id.slice(0, 8);

/** Only the ledger carries move receipts; never infer them from a tool result. */
export const ledgerList = (entries: readonly unknown[]): { tasks: Json[]; receivedMoves?: string[] } | undefined => {
	const v1 = ledgerOfBranch(entries);
	return v1 && { tasks: v1.tasks, ...(Array.isArray(v1.receivedMoves) ? { receivedMoves: v1.receivedMoves as string[] } : {}) };
};
/** A fork's mark on this branch (`straw-boss-fork`): `fork` on the source (the replies it handed away), `received` on the new main (those it took); written once per fork id, so a pickup after a stop adds none twice. */
export function forkMark({ pi, s }: Pick<Kit, "pi" | "s">, f: Fork, key: "fork" | "received", data: () => Json): void {
	if (!s.branch().some((e) => isObject(e) && e.customType === FORK_ENTRY && isObject(e.data) && e.data[key] === f.id)) pi.appendEntry(FORK_ENTRY, { v: 1, [key]: f.id, ...data() });
}

/** Whether this session's fork may be imported (fork-review-F001): the tower's topic for it is on disk, which the open writes before the handoff. The reminder and the import share it. */
export const importReady = (guiDir: string, f: Fork) => readTopic(topicsDir(guiDir), f.id)?.by === "tower";
/** The refusal of an append import that brings this session's fork in before the tower recorded its topic (the guard sb-fork, forkmain.ts): its tasks are known by their origin, so a copy of the move file is caught too. */
export function importRefusal({ guiDir, me }: Pick<Kit, "guiDir" | "me">, change: LedgerChange): string | undefined {
	const f = me() ? readFork(forksDir(guiDir), me()) : undefined;
	if (!f || f.step === "imported" || importReady(guiDir, f) || !Array.isArray(change.after)) return undefined;
	const had = new Set((Array.isArray(change.before) ? change.before : []).map((t) => (isObject(t) ? t.id : undefined)));
	const ours = change.after.some((t) => isObject(t) && !had.has(t.id) && isObject(t.origin) && t.origin.session === (f.origin ?? f.source.id) && f.ids.includes(t.origin.id as number));
	return ours ? `sb: these todos are fork ${short(f.id)}'s, and the tower has not recorded this main's topic yet: wait for its handoff, which comes once it has; nothing was imported` : undefined;
}

export function registerForkImport(kit: Kit, d: { callTower: Reach["callTower"] }): void {
	const { pi, cfg, s, me, guiDir, tell } = kit, dir = forksDir(guiDir);
	pi.on("before_agent_start", async (event, ctx) => {
		// A fork made for this session that is not imported yet.
		const f = me() ? readFork(dir, me()) : undefined;
		if (f?.step === "imported") return void (await told(f));
		if (!f || !f.movePath) return undefined;
		if (!importReady(guiDir, f)) return undefined; // the open writes the topic first, then sends the handoff (fork-review-F001)
		const entries = (ctx as { sessionManager?: { getBranch(): readonly unknown[] } } | undefined)?.sessionManager?.getBranch() ?? s.branch(), list = ledgerList(entries);
		if (f.moveId && list?.receivedMoves?.includes(f.moveId)) return void (await imported(f, list.tasks)); // an import a crash kept from being marked
		// The turn the handoff starts carries the import call itself; every other turn before the import is reminded, the first of a main whose handoff never came too (fork-review-F001).
		const last = entries.findLastIndex((e) => isObject(e) && e.type === "message" && isObject(e.message) && e.message.role === "assistant");
		const carries = [(event as { prompt?: unknown }).prompt, (event as { message?: unknown }).message, ...entries.slice(last + 1).filter((e) => !(isObject(e) && e.customType === FORK_MESSAGE))].some((e) => JSON.stringify(e ?? "").includes(f.movePath!));
		return carries ? undefined : { message: { customType: FORK_MESSAGE, content: forkReminder(f, handoffPath(dir, f.id)), display: false } };
	});
	/** The import seen: the record says so with each old and new id, the move file goes, the replies that moved are owed here, and the tower gets the milestone. */
	async function imported(f: Fork, tasks: readonly unknown[]): Promise<void> {
		const ids = tasks.flatMap((t) => (isObject(t) && isObject(t.origin) && t.origin.session === (f.origin ?? f.source.id) && f.ids.includes(t.origin.id as number) && t.status !== "deleted" ? [{ from: t.origin.id as number, to: t.id as number }] : [])).sort((a, b) => a.from - b.from);
		if (!ids.length) return;
		// The replies are this main's before the import counts (fork-review-F003): a stop between the two finds the import in receivedMoves and the mark already on the branch.
		if (f.replies.length) forkMark(kit, f, "received", () => ({ owes: f.replies }));
		const done = advanceFork(dir, f.id, "imported", { imported: { at: cfg.now(), ids } }) ?? f;
		if (f.movePath) rmSync(f.movePath, { force: true });
		await told(done);
	}
	/** The tower's milestone of an import, once: a record that says the import counted and the tower was not told yet is told at the next turn's start. */
	const told = async (f: Fork) => {
		if (!f.imported || f.imported.told) return;
		try {
			await d.callTower(forkMilestone(f, f.imported.ids), undefined, false, "milestone", { fork: f.id });
			advanceFork(dir, f.id, "imported", { imported: { ...f.imported, told: cfg.now() } });
		} catch (error) {
			if (!s.warnings?.background(error)) tell(`Straw Boss: the tower was not told of fork ${short(f.id)}'s import (${(error as Error).message}); sb tells it at the next turn`, "warning");
		}
	};
	pi.on("tool_result", async (event, ctx) => {
		const input = event.input as Json | undefined;
		if (event.toolName !== "todo" || event.isError || !isObject(input) || input.action !== "import" || input.append !== true || typeof input.path !== "string" || !me()) return;
		const f = readFork(dir, me());
		if (!f || f.step === "imported" || !f.movePath || resolve((ctx as { cwd?: string } | undefined)?.cwd ?? cfg.cwd(), input.path) !== f.movePath) return;
		await imported(f, ledgerList(ctx?.sessionManager?.getBranch() ?? s.branch())?.tasks ?? []);
	});
}
