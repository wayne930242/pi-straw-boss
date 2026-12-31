import type { Holder } from "../heavyslots.ts";
import { named, type Proc, run } from "../procs/table.ts";
import { line } from "../safetext.ts";

// The word about a heavy-slot holder that sleeps (docs/specs/2026-12-09-load-allocation.md §2, "A holder that sleeps"; slotuse.ts finds it): to its session and that session's main, once in a hold. It carries no
// command line, which may hold a secret in any form: it has the label, the entry of the heavy table that matched, and the processes by the file name of their program. sb ends nothing.

/** `to`: the sessions that have not heard yet. `tree`: the holder's processes in the table that showed it asleep. */
export interface Asleep { holder: Holder; tree: readonly Proc[]; asleepMs: number; lent: boolean; long?: { awakeMs: number; waiting: number }; to: readonly string[] }
/** Tells about one sleeper; gives the sessions it reached. */
export type TellAsleep = (a: Asleep) => Promise<readonly string[]>;
export interface AsleepDeps { tell(session: string, text: string): Promise<boolean>; /** Who has the work of a session now that handed over. */ head?(session: string): string; names?(tree: readonly Proc[]): Promise<ReadonlyMap<number, string>> }
const ROWS = 12;

/** The file name of each process's program, by pid, as the kernel keeps it: `ucomm` on macOS, the link in /proc on Linux. `comm` and the arguments are a process's own to set (`process.title`, `exec -a`), so they are not used. */
export async function programNames(tree: readonly Proc[], platform: NodeJS.Platform = process.platform): Promise<ReadonlyMap<number, string>> {
	if (platform === "linux") return new Map(tree.flatMap((p) => ((exe) => (exe ? [[p.pid, exe] as const] : []))(named(p).exe)));
	const rows = (await run("ps", ["-o", "pid=,ucomm=", "-p", tree.map((p) => p.pid).join()])).split("\n");
	return new Map(rows.flatMap((row) => ((m) => (m ? [[Number(m[1]), m[2]!] as const] : []))(/^\s*(\d+)\s+(.+?)\s*$/.exec(row))));
}

/** The tree, a child under its parent; `names` by pid. */
function treeText(tree: readonly Proc[], names: ReadonlyMap<number, string>): string[] {
	const pids = new Set(tree.map((p) => p.pid)), out: string[] = [], seen = new Set<number>();
	const walk = (p: Proc, depth: number) => {
		if (seen.has(p.pid)) return;
		seen.add(p.pid);
		out.push(`${"  ".repeat(Math.min(depth, 6))}- pid ${p.pid} · ${line(names.get(p.pid) ?? "").slice(0, 60) || "?"} · ${Math.round(p.cpu)} s CPU`);
		for (const kid of tree) if (kid.ppid === p.pid) walk(kid, depth + 1);
	};
	for (const p of tree) if (!pids.has(p.ppid)) walk(p, 0);
	return out.length > ROWS ? [...out.slice(0, ROWS), `- and ${out.length - ROWS} more`] : out;
}
export function asleepText({ holder: h, tree, asleepMs, lent }: Omit<Asleep, "to">, names: ReadonlyMap<number, string>): string {
	return [
		`capacity heavy-asleep · ${line(h.label)}${h.name ? ` (${line(h.name)})` : ""} has used no CPU for ${Math.floor(asleepMs / 60_000)} min while it holds heavy slot ${h.k} and others need one. ${lent ? "Its slot is lent: the next one runs beside it, and it may go on whenever it likes." : "It is a train gate, so its slot is not lent and the others wait."}`,
		...(h.matched ? [`Program: ${line(h.matched)}`] : []),
		`Processes, held by pid ${h.pid}:`, ...treeText(tree, names),
		"sb ends nothing. If it hangs, end it; if it waits for the network or another computer, there is nothing to do.",
	].join("\n");
}
export const asleepTell = (d: AsleepDeps): TellAsleep => async (a) => {
	const reached: string[] = [];
	const text = a.long
		? `capacity heavy-long · ${line(a.holder.label)} (${a.holder.tree === "marked" ? `run inside its pi session, pid ${a.holder.pid}: ending that pid ends the session` : `holder pid ${a.holder.pid}`}) has held heavy slot ${a.holder.k} for ${Math.floor(a.long.awakeMs / 60_000)} min awake; ${a.long.waiting} waiting. This is based on holding time alone: sb cannot see command output or tell whether it was redirected. Check progress. sb has not stopped the command or lent its slot.`
		: asleepText(a, await (d.names ?? programNames)(a.tree).catch(() => new Map<number, string>()));
	for (const id of a.to) if (await d.tell(d.head?.(id) ?? id, text).catch(() => false)) reached.push(id);
	return reached;
};
