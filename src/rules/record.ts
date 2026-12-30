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
export interface Exception { text: string; /** Checked by code against the priority; every other exception is declared (`boss_rule` except). */ urgent?: true; /** What he let through on sb's card: an act in it passes by itself. */ scope?: Scope; /** Number of typed partial lifts before this press, for undo even on equal timestamps. */ afterOpenings?: number }
export interface Use { id: string; at: number; session: string; exception: number; for: string; why: string; /** The exception's words, kept once he took it out of the list (`exception` is then 0). */ text?: string; /** When it was declared, kept then too: `at` is 0, so that sb 0.206.0, which takes a use of no exception, finds it too old to open anything. */ declared?: number }
/** `how`, as the page names it: `said` (an agent recorded his words) or `command` (he typed `/boss rule`) here; `page`, `phone` and `sb` come with the page. */
export interface Change { at: number; how: "said" | "command" | "page" | "phone" | "sb"; words?: string; /** The agent that recorded it. */ by?: string }
export interface Ended { at: number; why: "lifted" | "replaced" | "undone"; by?: string; said?: Said & { quote: string; about?: string } }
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
	since: number; end: { at?: number; event?: string };
	/** The standing (`standingOf`) asked about, or when he last chose Keep on the weekly card. */
	review?: { asked?: number; kept?: number };
	ended?: Ended;
	/** The acts his words opened while the rule goes on with the others, newest last. */
	opened?: { acts: string[]; at: number; /** What the rule covered then, kept once his page changes that. */ scope?: Scope }[];
	/** What it stopped until he changed its scope or end, or let more through, on his page: older words of his ban nothing there again. */
	edited?: { at: number; acts: string[]; scope: Scope }[];
	/** When he last said it again, or kept it on sb's card: older words do not end it. */
	again?: number;
	/** The ends he took back since, and when. */
	past?: (Ended & { back: number })[];
	changed?: Change;
	/** The names of `scope.mains`, for him. */
	mainNames?: string[];
	replaces?: string; replacedBy?: string;
	/** `him`: he added it on his page or by a command. */
	by: { session: string; name: string; him?: true };
	/** The file's rev at which an agent last recorded something about it (server/ruleops.ts `changeRules`): new to him while his page has not seen that rev. */
	news?: number;
	uses?: Use[];
}
/** `at`: when he deleted it. Words from up to `until` ban none of `acts` in `scope` again, and the line in `row` makes no such entry again. */
export interface Gone { at: number; id: string; kind: Rule["kind"]; row?: string; until?: number; acts?: string[]; scope?: Scope }
/** `seen`: the rev his page last showed him. `gone`: what he deleted within two days, without a word of it, so the same old words make no new rule. */
export interface RulesFile { v: 1; rev: number; next: number; rules: Rule[]; seen?: number; gone?: Gone[] }

/** When what he reads about the rule last changed. `rev` also counts a used exception, which changes no word of it. */
export const standingOf = (r: Rule): number => r.changed?.at ?? r.since;
export const rulesFile = (stateDir: string) => join(stateDir, "rules.json");
export const NO_RULES = (): RulesFile => ({ v: 1, rev: 0, next: 1, rules: [] });
type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
export const SCOPE_FIELDS = ["projects", "paths", "roles", "tickets", "mains"] as const;
/** The order of the names in a part does not change what it covers. */
export const scopeKey = (scope?: Scope): string => JSON.stringify(SCOPE_FIELDS.map(k => [...new Set(scope?.[k])].sort()));
const texts = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === "string"), maybe = (v: unknown, ok: (v: unknown) => boolean) => v === undefined || ok(v), all = (ok: (v: Json) => boolean) => (v: unknown) => Array.isArray(v) && v.every((x) => isObject(x) && ok(x));
/** Whether this sb knows the shape of a record. One from a newer sb, or damaged, blocks nobody here and is told to nobody; it stays in the file and the lists name it (`odd`). */
export const understood = (r: Json): boolean => typeof r.id === "string" && typeof r.quote === "string" && typeof r.means === "string" && typeof r.since === "number" && (r.kind === "rule" || r.kind === "preference") && (r.effect === "stop" || r.effect === "note")
	&& isObject(r.said) && typeof r.said.at === "number" && isObject(r.by) && typeof r.by.name === "string" && isObject(r.end) && maybe(r.end.at, (v) => typeof v === "number") && maybe(r.acts, texts) && maybe(r.mainNames, texts)
	&& isObject(r.scope) && Object.entries(r.scope).every(([k, v]) => (SCOPE_FIELDS as readonly string[]).includes(k) && texts(v)) && maybe(r.except, all((e) => typeof e.text === "string" && maybe(e.scope, isObject))) && maybe(r.uses, all((u) => typeof u.id === "string" && typeof u.at === "number" && typeof u.exception === "number")) && maybe(r.opened, all((o) => texts(o.acts))) && maybe(r.ended, isObject) && maybe(r.past, all(() => true));
/** Throws when the text is no rules file: the writer must never replace what it could not read. */
export function parseRules(text: string): RulesFile {
	const f = JSON.parse(text) as Partial<RulesFile> | null;
	if (f?.v !== 1 || !Number.isSafeInteger(f.next) || !Number.isSafeInteger(f.rev) || !Array.isArray(f.rules) || !f.rules.every((r) => isObject(r) && typeof r.id === "string")) throw new Error("not a rules file");
	return f as RulesFile;
}
const kept = new Map<string, { stamp: string; file: RulesFile; odd: string[] }>(), NONE: string[] = [];
/** The records, read again only when the file moved. An unreadable file leaves the last good reading in place, or none, and says so in `problem`. `odd`: the ids this sb does not understand; `file.rules` holds the others alone. */
export function readRules(stateDir: string): { file: RulesFile; odd: string[]; problem?: string } {
	const path = rulesFile(stateDir), was = kept.get(path);
	try {
		const s = statSync(path), stamp = `${s.ino}:${s.mtimeMs}:${s.size}`;
		if (was?.stamp === stamp) return was;
		const all = parseRules(readFileSync(path, "utf8")), odd = all.rules.filter((r) => !understood(r as unknown as Json)), now = { stamp, file: odd.length ? { ...all, rules: all.rules.filter((r) => !odd.includes(r)) } : all, odd: odd.map((r) => r.id) };
		kept.set(path, now);
		return now;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return (kept.delete(path), { file: NO_RULES(), odd: NONE });
		return { file: was?.file ?? NO_RULES(), odd: was?.odd ?? NONE, problem: `${path}: ${(error as Error).message}` };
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
export const namesOf = ({ scope, mainNames: mains = scope.mains }: Pick<Rule, "scope" | "mainNames">): string => [scope.projects?.map((p) => basename(p)), scope.paths, scope.tickets, scope.roles, mains].flatMap((x) => (x?.length ? [x.join(", ")] : [])).join("; ");
export const exceptions = (r: Rule): string => (r.except ?? []).map((e, i) => `${i + 1} ${e.text}${e.urgent ? " (sb checks the priority)" : e.scope ? " (passes by itself)" : ""}`).join("; ");
const ACT_WORDS: Record<Act, string> = { "ticket.create": "new tickets", "work.start": "starting tickets and pool work" };
export const actWords = (acts: readonly string[] | undefined): string => (acts ?? []).map((a) => ACT_WORDS[a as Act] ?? a).join(" and ");

/** What a rule says to an agent, in one line. */
export const ruleLine = (r: Rule): string => {
	const scope = namesOf(r), ex = exceptions(r);
	return `${r.id} ${r.kind === "preference" ? "preference" : r.effect === "stop" ? `stops ${actWords(r.acts)}` : "rule"}: ${r.means}${scope ? ` [${scope}]` : ""}${ex ? ` Exceptions: ${ex}.` : ""}${r.end.at !== undefined ? ` Until ${stamp(r.end.at)}.` : r.end.event ? ` Until ${r.end.event}.` : ""}`;
};
export const TEXT_BYTES = 4096;
/** The rules in force for a session, as it is told them; empty when there are none. A child hears no preference. */
export function rulesText(stateDir: string, at: Place, now: number): string {
	const mine = readRules(stateDir).file.rules.filter((r) => inForce(r, now) && !(at.role === "child" && r.kind === "preference") && fits(stateDir, r.scope, at, true));
	if (!mine.length) return "";
	const rank = (r: Rule) => (r.effect === "stop" ? 0 : r.kind === "rule" ? 1 : r.scope.projects?.length ? 2 : 3);
	const rows = mine.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i).map(({ r }) => `- ${ruleLine(r)}`);
	const keeps = at.role === "main" || at.role === "tower"; // the sessions that have boss_rule: a chatter, a child and a tower run (no role here) have not
	const head = `The boss's rules and preferences in force, as sb keeps them. This list replaces any earlier one. Only the boss ends a rule; when he does, ${keeps ? "record it with boss_rule lift" : "tell the main he said it to"}.`;
	const out = [head];
	let size = Buffer.byteLength(head);
	const more = (n: number) => `- ${n} more: ${keeps ? 'boss_rule {"action":"list"}' : "a main can list them"}`;
	for (const [i, row] of rows.entries()) {
		const left = rows.length - i, add = Buffer.byteLength(row) + 1;
		if (size + add + (left > 1 ? Buffer.byteLength(more(left)) + 1 : 0) > TEXT_BYTES) { out.push(more(left)); break; }
		out.push(row);
		size += add;
	}
	return out.join("\n");
}
