import { allyLabel } from "../boardauto.ts";
import type { Holder } from "../heavyslots.ts";
import type { Proc } from "../procs/proc.ts";
import { line } from "../safetext.ts";
import { fileExes, type MemProc, procName, psMem } from "./rednotice.ts";

// The word about a heavy-slot holder that sleeps (docs/specs/2026-12-09-load-allocation.md §2, "A holder that sleeps"; slotuse.ts finds it): to its session and that session's main, once in a hold. It names the
// processes as the red notice does (the program and an interpreter's script, never an argument), and the command as the slot table keeps it (80 characters) through the scrub of the boards, which knows secrets by their
// shape, after the values that a command line gives by name (`shownCommand`).
// One `ps` per notice, with a deadline; sb ends nothing.

/** `to`: the sessions that have not heard yet. `tree`: the holder's processes in the table that showed it asleep. */
export interface Asleep { holder: Holder; tree: readonly Proc[]; asleepMs: number; lent: boolean; to: readonly string[] }
/** Tells about one sleeper; gives the sessions it reached. */
export type TellAsleep = (a: Asleep) => Promise<readonly string[]>;
export interface AsleepDeps { tell(session: string, text: string): Promise<boolean>; /** Who has the work of a session now that handed over. */ head?(session: string): string; procs?(): Promise<MemProc[]>; exes?(rows: readonly MemProc[]): Promise<Map<number, string>> }
const ROWS = 12;

/** One word or a quoted text, whose end may be cut off. */
const VALUE = `(?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^\\s;&|"']+)`, SECRET_NAME = "[\\w-]*(?:pass|pwd|secret|token|key|auth|cred|cookie)[\\w-]*";
const GIVEN = [new RegExp(`((?:^|[\\s;&|(])[A-Za-z_]\\w*=)${VALUE}`, "g"), new RegExp(`(\\s--?${SECRET_NAME}(?:=|\\s+)|\\s-u\\s+)${VALUE}`, "gi")], HEADER = new RegExp(`(${SECRET_NAME}:\\s*)[^"']+`, "gi");
/** A command without the values it gives to variables, to flags and headers with a secret's name, and what the boards' scrub hides. */
export const shownCommand = (head: string) => allyLabel([...GIVEN, HEADER].reduce((text, re) => text.replace(re, "$1…"), head), 80);

/** The tree, a child under its parent; `names` by pid. */
function treeText(tree: readonly Proc[], names: ReadonlyMap<number, string>): string[] {
	const pids = new Set(tree.map((p) => p.pid)), out: string[] = [], seen = new Set<number>();
	const walk = (p: Proc, depth: number) => {
		if (seen.has(p.pid)) return;
		seen.add(p.pid);
		out.push(`${"  ".repeat(Math.min(depth, 6))}- pid ${p.pid} · ${names.get(p.pid) || "?"} · ${Math.round(p.cpu)} s CPU`);
		for (const kid of tree) if (kid.ppid === p.pid) walk(kid, depth + 1);
	};
	for (const p of tree) if (!pids.has(p.ppid)) walk(p, 0);
	return out.length > ROWS ? [...out.slice(0, ROWS), `- and ${out.length - ROWS} more`] : out;
}
export function asleepText({ holder: h, tree, asleepMs, lent }: Omit<Asleep, "to">, names: ReadonlyMap<number, string>): string {
	const command = shownCommand(h.head);
	return [
		`capacity heavy-asleep · ${line(h.label)}${h.name ? ` (${line(h.name)})` : ""} has used no CPU for ${Math.floor(asleepMs / 60_000)} min while it holds heavy slot ${h.k} and others need one. ${lent ? "Its slot is lent: the next one runs beside it, and it may go on whenever it likes." : "It is a train gate, so its slot is not lent and the others wait."}`,
		...(command ? [`Command: ${command}`] : []),
		`Processes, held by pid ${h.pid}:`, ...treeText(tree, names),
		"sb ends nothing. If it hangs, end it; if it waits for the network or another computer, there is nothing to do.",
	].join("\n");
}
export const asleepTell = (d: AsleepDeps): TellAsleep => async (a) => {
	const pids = new Set(a.tree.map((p) => p.pid));
	let names = new Map<number, string>();
	try {
		const rows = (await (d.procs ?? psMem)()).filter((p) => pids.has(p.pid)), exes = await (d.exes ?? fileExes)(rows);
		names = new Map(rows.map((p) => [p.pid, procName(exes.get(p.pid) ?? "", p.args)]));
	} catch { /* the pids alone */ }
	const text = asleepText(a, names), reached: string[] = [];
	for (const id of a.to) if (await d.tell(d.head?.(id) ?? id, text).catch(() => false)) reached.push(id);
	return reached;
};
