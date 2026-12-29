import { readFileSync, statSync } from "node:fs";
import { basename, join, sep } from "node:path";
import { projectRoot } from "@weihung1017/work-store";
import { handovers, successorOf } from "../peertargets.ts";

// The boss's rules and preferences (docs/specs/2026-12-29-rules.md): `<state dir>/rules.json`, written by the sb server alone (src/server/ruleops.ts) and read here from disk by every session, the CLI and the server, so
// a gate and an end date hold with the server down. No pi imports.

/** The acts an sb tool can refuse. A record may name another one, from a newer sb: it is text only here. */
export const ACTS = ["ticket.create", "work.start"] as const;
export type Act = (typeof ACTS)[number];
export type SaidVia = "typed" | "answer" | "form" | "own";
export interface Said { via: SaidVia; at: number; session: string; name?: string; /** The witness row (said.ts), or the question card. */ row?: string }
export interface Scope { projects?: string[]; paths?: string[]; roles?: string[]; tickets?: string[]; mains?: string[] }
export interface Exception { text: string; /** Checked by code against the priority; every other exception is declared (`boss_rule` except). */ urgent?: true }
export interface Use { id: string; at: number; session: string; exception: number; for: string; why: string }
export interface Rule {
	id: string; rev: number;
	kind: "rule" | "preference";
	/** stop: a gate refuses. note: text only. */
	effect: "stop" | "note";
	/** His words, verbatim, and what he was answering, taken from the witness by the server. */
	quote: string; about?: string; said: Said;
	/** One line in his language: what the agents read. */
	means: string;
	acts?: string[]; scope: Scope; except?: Exception[];
	since: number; end: { at?: number };
	ended?: { at: number; why: "lifted" | "replaced" | "undone"; by?: string; said?: Said & { quote: string; about?: string } };
	replaces?: string; replacedBy?: string;
	by: { session: string; name: string };
	uses?: Use[];
}
export interface RulesFile { v: 1; rev: number; next: number; rules: Rule[] }

export const rulesFile = (stateDir: string) => join(stateDir, "rules.json");
export const NO_RULES = (): RulesFile => ({ v: 1, rev: 0, next: 1, rules: [] });
const isRule = (r: Partial<Rule> | null): r is Rule => typeof r?.id === "string" && typeof r.quote === "string" && typeof r.means === "string" && typeof r.since === "number" && typeof r.scope === "object" && r.scope !== null && typeof r.end === "object" && r.end !== null;
/** Throws when the text is no rules file: the writer must never replace what it could not read. */
export function parseRules(text: string): RulesFile {
	const f = JSON.parse(text) as Partial<RulesFile> | null;
	if (f?.v !== 1 || !Number.isSafeInteger(f.next) || !Number.isSafeInteger(f.rev) || !Array.isArray(f.rules) || !f.rules.every(isRule)) throw new Error("not a rules file");
	return f as RulesFile;
}
const kept = new Map<string, { stamp: string; file: RulesFile }>();
/** The records, read again only when the file moved. An unreadable file leaves the last good reading in place, or none, and says so in `problem`. */
export function readRules(stateDir: string): { file: RulesFile; problem?: string } {
	const path = rulesFile(stateDir), was = kept.get(path);
	try {
		const s = statSync(path), stamp = `${s.ino}:${s.mtimeMs}:${s.size}`;
		if (was?.stamp === stamp) return { file: was.file };
		const file = parseRules(readFileSync(path, "utf8"));
		kept.set(path, { stamp, file });
		return { file };
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return (kept.delete(path), { file: NO_RULES() });
		return { file: was?.file ?? NO_RULES(), problem: `${path}: ${(error as Error).message}` };
	}
}

export const expired = (r: Rule, now: number) => r.end.at !== undefined && r.end.at <= now;
export const inForce = (r: Rule, now: number) => !r.ended && !expired(r, now);

/** Where an act happens, or a session stands. A field that is not known fits no rule that names one. */
export interface Place { projects?: readonly string[]; path?: string; role?: string; ticket?: string; /** Its own id first, then the main it works for. */ sessions?: readonly string[] }
export const projectOf = (folder: string): string => { try { return projectRoot(folder).root; } catch { return folder; } };
const under = (path: string, dir: string) => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);
/** Every field a scope gives must fit, and any value inside a field is enough; an empty scope is everyone. `text`: a session that is told a rule has no path and no ticket yet, and a tower places work in every project. */
export function fits(stateDir: string, scope: Scope, at: Place, text = false): boolean {
	const any = (list: readonly string[] | undefined, ok: (x: string) => boolean) => !list?.length || list.some(ok);
	const heads = scope.mains?.length ? ((map) => (id: string) => successorOf(id, map, ""))(handovers(stateDir)) : (id: string) => id;
	return (any(scope.projects, (p) => at.projects?.includes(p) ?? false) || (text && at.role === "tower"))
		&& any(scope.roles, (r) => at.role === r)
		&& any(scope.mains, (m) => at.sessions?.some((s) => s === m || heads(s) === heads(m)) ?? false)
		&& (text || any(scope.paths, (p) => at.path !== undefined && under(at.path, p)))
		&& (text || any(scope.tickets, (t) => at.ticket?.toUpperCase() === t.toUpperCase()));
}
/** Whether two scopes can meet: they cannot when one field, given in both, shares no value. */
export function overlap(a: Scope, b: Scope): boolean {
	const apart = (x: readonly string[] | undefined, y: readonly string[] | undefined, meet = (p: string, q: string) => p === q) => Boolean(x?.length && y?.length && !x.some((p) => y.some((q) => meet(p, q))));
	return !apart(a.projects, b.projects) && !apart(a.roles, b.roles) && !apart(a.mains, b.mains) && !apart(a.tickets, b.tickets) && !apart(a.paths, b.paths, (p, q) => under(p, q) || under(q, p));
}

const two = (n: number) => String(n).padStart(2, "0");
/** A day and a time of this computer. */
export const stamp = (at: number) => ((d) => `${d.getMonth() + 1}/${d.getDate()} ${two(d.getHours())}:${two(d.getMinutes())}`)(new Date(at));
export const namesOf = (scope: Scope): string => [scope.projects?.map((p) => basename(p)), scope.paths, scope.tickets, scope.roles, scope.mains].flatMap((x) => (x?.length ? [x.join(", ")] : [])).join("; ");
export const exceptions = (r: Rule): string => (r.except ?? []).map((e, i) => `${i + 1} ${e.text}${e.urgent ? " (sb checks the priority)" : ""}`).join("; ");
const ACT_WORDS: Record<Act, string> = { "ticket.create": "new tickets", "work.start": "starting tickets and pool work" };
export const actWords = (acts: readonly string[] | undefined): string => (acts ?? []).map((a) => ACT_WORDS[a as Act] ?? a).join(" and ");

/** What a rule says to an agent, in one line. */
export const ruleLine = (r: Rule): string => {
	const scope = namesOf(r.scope), ex = exceptions(r);
	return `${r.id} ${r.kind === "preference" ? "preference" : r.effect === "stop" ? `stops ${actWords(r.acts)}` : "rule"}: ${r.means}${scope ? ` [${scope}]` : ""}${ex ? ` Exceptions: ${ex}.` : ""}${r.end.at !== undefined ? ` Until ${stamp(r.end.at)}.` : ""}`;
};
export const TEXT_BYTES = 4096;
/** The rules in force for a session, as it is told them; empty when there are none. A child hears no preference. */
export function rulesText(stateDir: string, at: Place, now: number): string {
	const mine = readRules(stateDir).file.rules.filter((r) => inForce(r, now) && !(at.role === "child" && r.kind === "preference") && fits(stateDir, r.scope, at, true));
	if (!mine.length) return "";
	const rank = (r: Rule) => (r.effect === "stop" ? 0 : r.kind === "rule" ? 1 : r.scope.projects?.length ? 2 : 3);
	const rows = mine.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i).map(({ r }) => `- ${ruleLine(r)}`);
	const head = `The boss's rules and preferences in force, as sb keeps them. This list replaces any earlier one. Only the boss ends a rule${at.role === "child" ? "" : "; when he does, record it with boss_rule lift"}.`;
	const out = [head];
	let size = Buffer.byteLength(head);
	const more = (n: number) => `- ${n} more: ${at.role === "child" ? "ask your main" : 'boss_rule {"action":"list"}'}`;
	for (const [i, row] of rows.entries()) {
		const left = rows.length - i, add = Buffer.byteLength(row) + 1;
		if (size + add + (left > 1 ? Buffer.byteLength(more(left)) + 1 : 0) > TEXT_BYTES) { out.push(more(left)); break; }
		out.push(row);
		size += add;
	}
	return out.join("\n");
}
