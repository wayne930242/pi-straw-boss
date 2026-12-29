import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Item } from "../pool/rule.ts";
import { claimPriority } from "../pool/rank.ts";
import { type Act, actWords, exceptions, fits, inForce, namesOf, type Place, readRules, type Rule, stamp, type Use } from "./record.ts";

// The gate of the boss's rules (docs/specs/2026-12-29-rules.md, The gates): whether a rule in force stops an act here. It reads the disk alone. No pi imports: the pool's store, the CLI and the server ask it too.

/** A declared exception opens one act of its session within this time. */
export const USE_MS = 10 * 60_000;
export interface ActAt extends Place {
	now: number;
	/** The priority is urgent: an exception marked `urgent` lets it pass. */
	urgent?: boolean;
	/** What the act is on (a ticket, a pool item, a call's id): a use spent on it lets the same act's later checks pass too. Without one, no declared exception counts. */
	key?: string;
}
/** One key for the forms a ticket comes in (`KEY-42`, `42`, `owner/repo#42`, a link): the call's hook and the claim itself name it differently. */
export const ticketKey = (ticket: string) => /[A-Za-z][A-Za-z0-9_]*-(\d+)/.exec(ticket)?.[1] ?? /(\d+)\D*$/.exec(ticket)?.[1] ?? ticket;
const usesDir = (stateDir: string) => join(stateDir, "rule-uses");
/** Spends a use on `key`: the first act takes it with an exclusive create, so two processes cannot both. The server writes rules.json alone, and may be down here. */
function spend(stateDir: string, r: Rule, u: Use, key: string, now: number): boolean {
	const dir = usesDir(stateDir), file = join(dir, `${r.id}-${u.id}`);
	try {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		writeFileSync(file, key, { flag: "wx", mode: 0o600 });
		for (const name of readdirSync(dir)) try { const f = join(dir, name); if (now - statSync(f).mtimeMs > 86_400_000) unlinkSync(f); } catch { /* another process took it */ }
		return true;
	} catch { /* spent, or no disk: read which */ }
	try { return readFileSync(file, "utf8") === key; } catch { return false; }
}
/** A ticket is made with a priority sb can see, so an urgent one is never declared there; a start does not show it. */
const usable = (r: Rule, act: Act, at: ActAt) => (at.key === undefined ? [] : (r.uses ?? []).filter((u) => u.session === at.sessions?.[0] && at.now - u.at < USE_MS && !(act === "ticket.create" && r.except?.[u.exception - 1]?.urgent)));

/** The refusal, which names the way out. */
export function stopText(r: Rule, who: "main" | "child" | "unnamed" = "main"): string {
	const where = namesOf(r.scope), ex = exceptions(r);
	const asked = r.about ? `He was asked 「${r.about}」 and said 「${r.quote}」.` : `He said 「${r.quote}」.`;
	const out = who === "child" ? "Report it to your main: only a main declares an exception." : who === "unnamed" ? "It waits for the end of the rule: only an urgent priority passes here, or his own word." : `${ex ? `If one applies: boss_rule {"action":"except","id":"${r.id}","exception":<number>,"for":"<title>","why":"<why it is one>"}, then call again. Else k` : "K"}eep it on your todo list.`;
	return `sb: the boss's rule ${r.id} 「${r.means}」 stops ${actWords(r.acts)}${where ? ` in ${where}` : ""} since ${stamp(r.since)}, until ${r.end.at !== undefined ? `${stamp(r.end.at)} or ` : ""}he lifts it. ${asked}${ex ? ` Exceptions: ${ex}.` : ""} ${out}`;
}
/** Why the act may not happen, or none. */
export function ruleStop(stateDir: string, act: Act, at: ActAt): string | undefined {
	const stops = readRules(stateDir).file.rules.filter((r) => r.effect === "stop" && r.acts?.includes(act) && inForce(r, at.now) && fits(stateDir, r.scope, at) && !(at.urgent && r.except?.some((e) => e.urgent)));
	const closed = stops.find((r) => !usable(r, act, at).length) ?? stops.find((r) => !usable(r, act, at).some((u) => spend(stateDir, r, u, `${act} ${at.key}`, at.now)));
	return closed && stopText(closed, at.role === "child" ? "child" : at.key === undefined ? "unnamed" : "main");
}
/** Why a pool item may not be claimed, offered or dispatched now (to `session`, when it is known). `spend`: the claim itself, which uses up a declared exception. */
export const itemStop = (stateDir: string, it: Item, now: number, session?: string, spend = false): string | undefined => {
	const { ticket, cwd } = it.task.metadata ?? {};
	return ruleStop(stateDir, "work.start", {
		projects: [it.project], path: typeof cwd === "string" ? cwd : it.project, role: "main", urgent: claimPriority(it) === 1, now, ...(typeof ticket === "string" ? { ticket } : {}),
		...(session ? { sessions: [session] } : {}), ...(spend ? { key: typeof ticket === "string" ? ticketKey(ticket) : it.id } : {}),
	});
};
