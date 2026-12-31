import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { clean } from "../boardtext.ts";
import { lineageOf } from "../pool/lineage.ts";
import { sideLock } from "../pool/side.ts";
import { readPools } from "../pool/store.ts";
import { fileId, handovers, successorOf } from "../peertargets.ts";
import { quoted } from "../quoted.ts";
import { readRecords } from "../roles.ts";
import { rotatedFrom } from "../rotationmarks.ts";
import { cancels, concerns, liftOf, shares } from "../rules/lift.ts";
import { ACTS, type Change, type Exception, expired, inForce, namesOf, NO_RULES, overlap, parseRules, projectOf, readRules, type Rule, ruleLine, type RulesFile, rulesFile, type Said, SCOPE_FIELDS, scopeKey, stamp, standingOf, understood } from "../rules/record.ts";
import { mask, readSaid, saidDir } from "../rules/said.ts";
import type { AskRecord } from "./askstore.ts";
import { askCard, closeCards, KEEP, LIFT, OPEN } from "./rulecard.ts";
import type { Slot } from "./record.ts";
import { Refused as CardRefused, type RuleAsk } from "./towermemory.ts";
import type { Reply, Request } from "./socket.ts";
import { ensureDir, writeDurableText } from "./towerstore.ts";
import { readAuto } from "../autostate.ts";
import { randomBytes } from "node:crypto";

// The one writer of rules.json (docs/specs/2026-12-29-rules.md): the control-socket command `rule`. An agent's add and lift count only on words a witness saw the boss say (src/rules/said.ts, and the question cards
// this server keeps); `/boss rule` is his own typed command. A run's token never gets here (rungate.ts).

export const SAID_MS = 24 * 3_600_000;
/** A quote this short says nothing without the question it answered. */
export const SHORT = 12;
export const MEANS_MAX = 80, EXCEPT_MAX = 6;
const WORDS_MAX = 600, USES = 20;
const ROLES = ["main", "tower", "member", "train", "child"];
export class Refused extends Error {}
const no = (why: string): never => { throw new Refused(why); };
type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const len = (text: string) => Array.from(text).length;

/** One change under a lock: a second Herdr's server writes the same file. What cannot be read is never replaced. */
export function changeRules<T>(stateDir: string, fn: (file: RulesFile) => T): T {
	ensureDir(stateDir);
	return sideLock(stateDir, "rules", () => {
		let file: RulesFile;
		try { file = parseRules(readFileSync(rulesFile(stateDir), "utf8")); }
		catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Refused(`${rulesFile(stateDir)} cannot be read (${(error as Error).message}): nothing was changed`); file = NO_RULES(); }
		const before = JSON.stringify(file), told = (r: Rule) => JSON.stringify([r.changed?.at, r.changed?.how, r.changed?.by]), was = new Map(file.rules.map((r) => [r.id, told(r)])), out = fn(file);
		for (const r of file.rules) if (told(r) !== was.get(r.id)) { if (r.changed?.how === "said") r.news = file.rev + 1; else delete r.news; }
		if (JSON.stringify(file) !== before) (file.rev++, writeDurableText(rulesFile(stateDir), JSON.stringify(file)));
		return out;
	}, 500);
}

interface Row extends Said { text: string; about?: string; row: string }
/** His answers on the question cards of these sessions. A card the night rule decided (`ruled`) is not his, and words that an agent wrote down for him (`said`) are no witness of themselves. */
function askRows(dir: string, sessions: ReadonlySet<string>): Row[] {
	let names: string[];
	try { names = readdirSync(dir).filter((n) => /^[0-9a-f]{32}\.json$/.test(n)); } catch { return []; }
	return names.flatMap((name) => {
		let r: AskRecord;
		try { r = JSON.parse(readFileSync(join(dir, name), "utf8")) as AskRecord; } catch { return []; }
		if (r?.state !== "answered" || r.ruled || !r.answer || r.answer.cancel || r.answer.said || !r.asker || !sessions.has(r.asker.session)) return [];
		const { at, replies } = r.answer;
		return (replies ?? []).flatMap((x, i) => {
			const q = r.questions?.[i];
			return [...(x.choices ?? []).map((c) => q?.options[c]), x.text, x.note].flatMap((text) => (text ? [{ via: "answer" as const, at, session: r.asker.session, row: `ask:${r.id}:${i}`, text: mask(text), ...(q ? { about: mask(q.question) } : {}) }] : []));
		});
	});
}
/** What he said to this session and the ones it took over from, in the last 24 hours, newest first. */
function wordsOf(slot: Pick<Slot, "stateDir" | "dir">, session: string, now: number): Row[] {
	const memo = {}, sessions = new Set([session, ...rotatedFrom(slot.stateDir, session)]);
	let files: string[] = [];
	try { files = readdirSync(saidDir(slot.stateDir)).filter((n) => n.endsWith(".jsonl")); } catch { /* nothing said yet */ }
	for (const name of files) {
		const id = name.slice(0, -6);
		if (sessions.has(id)) continue;
		try { if (now - statSync(join(saidDir(slot.stateDir), name)).mtimeMs < SAID_MS && lineageOf(slot.stateDir, id, memo).includes(session)) sessions.add(id); } catch { /* it went */ }
	}
	const said = [...sessions].flatMap((id) => readSaid(slot.stateDir, id).map(({ id: row, ...r }): Row => ({ ...r, session: id, row })));
	return [...said, ...askRows(join(slot.dir, "asks"), sessions)].filter((r) => now - r.at < SAID_MS && r.at <= now + 60_000).sort((a, b) => b.at - a.at);
}

/** What he said in any session after `at`. */
function saidSince(slot: Pick<Slot, "stateDir">, at: number): Row[] {
	let files: string[] = [];
	try { files = readdirSync(saidDir(slot.stateDir)).filter((n) => n.endsWith(".jsonl") && statSync(join(saidDir(slot.stateDir), n)).mtimeMs > at - 60_000); } catch { /* nothing said yet */ }
	return files.flatMap((n) => readSaid(slot.stateDir, n.slice(0, -6)).filter((r) => r.at > at).map(({ id: row, ...r }): Row => ({ ...r, session: n.slice(0, -6), row })));
}

const WAY = "Quote a whole sentence of his, or ask him with ask_user_question and quote that answer.";
/** The newest row a quote stands on. */
const witness = (rows: readonly Row[], quote: string): Row => rows.find((r) => quoted(r.text, quote)) ?? no(`No message or answer of his to you from the last 24 hours has these words as a whole sentence. ${WAY}`);

const text = (v: unknown, name: string, max: number): string => {
	if (typeof v !== "string" || !v.trim()) return no(`${name} is missing`);
	const t = v.trim();
	return len(t) > max ? no(`${name} is over ${max} characters`) : t;
};
const list = (v: unknown, name: string): string[] | undefined => {
	if (v === undefined || (Array.isArray(v) && !v.length)) return undefined;
	return Array.isArray(v) && v.length <= 20 && v.every((x) => typeof x === "string" && x.trim()) ? (v as string[]).map((x) => x.trim()) : no(`scope.${name} is a list of up to 20 texts`);
};
/** An existing folder; `fit`: those worth naming when it is none. */
const folder = (name: string, fit: () => string[]) => (p: string) => {
	const at = isAbsolute(p) ? resolve(p) : undefined;
	if (at && existsSync(at)) return at;
	const known = fit();
	return no(`scope.${name} takes absolute folders that exist, and ${clean(p, 200)} is none.${known.length ? ` Projects sb knows: ${known.join(", ")}` : ""}`);
};
/** The mains this computer knows, by session id, the later board line first, with their names there; one that handed over counts as its successor. */
function mainsOf(stateDir: string, by: Rule["by"]): Map<string, string | undefined> {
	const out = new Map<string, string | undefined>([[by.session, by.name]]), heads = handovers(stateDir), dir = join(stateDir, "board");
	let files: string[] = [];
	try { files = readdirSync(dir).filter((n) => n.endsWith(".json")); } catch { /* no board */ }
	const lines = files.flatMap((n) => { try { const e = JSON.parse(readFileSync(join(dir, n), "utf8")) as { session?: unknown; who?: unknown; updated?: unknown }; return typeof e.session === "string" ? [{ id: e.session, name: clean(e.who, 80) || undefined, at: Number(e.updated) || 0 }] : []; } catch { return []; } });
	for (const { id, name } of lines.sort((a, b) => b.at - a.at)) if (!out.has(id) && successorOf(id, heads, "") === id) out.set(id, name);
	for (const { record } of readRecords(stateDir)) if (record.role === "main" && !out.has(fileId(record.file))) out.set(fileId(record.file), undefined);
	return out;
}
/** The names of the mains by session, for his page. */
export const nameOfMain = (stateDir: string): ((session: string) => string | undefined) => { let names: Map<string, string | undefined> | undefined; return (session) => (names ??= mainsOf(stateDir, { session: "", name: "" })).get(session); };
function mainOf(known: ReadonlyMap<string, string | undefined>, asked: string): string {
	if (known.has(asked)) return asked;
	const same = [...known].filter(([, name]) => name?.toLowerCase() === asked.toLowerCase());
	if (same.length === 1) return same[0]![0];
	const named = (same.length ? same : [...known].filter(([, name]) => name)).slice(0, 12).map(([id, name]) => `${name} (${id})`);
	return no(`scope.mains: ${same.length ? `${same.length} mains are named` : "sb knows no main"} ${clean(asked, 80)}. Give a session id${named.length ? `: ${named.join(", ")}` : ""}`);
}
function scopeOf(v: unknown, stateDir: string, by: Rule["by"]): Pick<Rule, "scope" | "mainNames"> {
	if (v === undefined) return { scope: {} };
	if (!isObject(v)) return no("scope is an object");
	const extra = Object.keys(v).find((k) => !(SCOPE_FIELDS as readonly string[]).includes(k));
	if (extra) return no(`scope has no field ${clean(extra, 40)}: ${SCOPE_FIELDS.join(", ")}`);
	const fit = () => readPools(stateDir).map((p) => p.project).filter((p) => existsSync(p)).slice(0, 20), known = v.mains === undefined ? undefined : mainsOf(stateDir, by);
	const projects = list(v.projects, "projects")?.map(folder("projects", fit)).map(projectOf), paths = list(v.paths, "paths")?.map(folder("paths", fit)), roles = list(v.roles, "roles"), tickets = list(v.tickets, "tickets")?.map((t) => t.toUpperCase()), mains = list(v.mains, "mains")?.map((m) => mainOf(known!, m));
	const role = roles?.find((r) => !ROLES.includes(r));
	if (role) return no(`scope.roles takes ${ROLES.join(", ")}`);
	return { scope: { ...(projects ? { projects: [...new Set(projects)] } : {}), ...(paths ? { paths } : {}), ...(roles ? { roles } : {}), ...(tickets ? { tickets } : {}), ...(mains ? { mains } : {}) }, ...(mains ? { mainNames: mains.map((m) => known!.get(m) ?? m.slice(0, 8)) } : {}) };
}
function exceptOf(v: unknown): Exception[] | undefined {
	if (v === undefined || (Array.isArray(v) && !v.length)) return undefined;
	if (!Array.isArray(v) || v.length > EXCEPT_MAX) return no(`exceptions is a list of up to ${EXCEPT_MAX}`);
	return v.map((e) => { const o = typeof e === "string" ? { text: e } : isObject(e) ? e : no("an exception is a text"); return { text: text(o.text, "an exception", 120), ...(o.urgent === true ? { urgent: true as const } : {}) }; });
}
function endOf(v: unknown, now: number): Rule["end"] {
	if (v === undefined || v === "lift") return {};
	if (typeof v === "string" && v.startsWith("event:")) return { event: clean(text(v.slice(6), "event", 80), 80) };
	const at = typeof v === "string" ? Date.parse(/^\d{4}-\d\d-\d\d$/.test(v) ? `${v}T23:59:59` : v) : Number.NaN;
	return !Number.isFinite(at) ? no("until takes a day or time (2026-12-31, 2026-12-31T18:00), event:description or lift") : at <= now ? no("until is in the past") : { at };
}

export interface RuleOps { slot: Slot; now(): number }
type Done = { rule: Rule; /** Noted, and still refused with these words. */ refused?: string; was?: true; already?: true; restored?: true; /** He said it again while it stood. */ again?: true; /** The ban `replaces` named: it stands, and the new rule beside it. */ beside?: string; /** What the entry he took back had replaced: in force again. */ back?: string; /** The acts his words opened, of a rule that goes on. */ opened?: string[]; /** sb's card about it (rulecard.ts). */ card?: { workspace: string; id: string; other?: true }; /** The stop in force that keeps a lifted one from coming back. */ clash?: string };
/** The records this sb understands; the others stay as they are in the file. */
const known = (f: RulesFile) => f.rules.filter((r) => understood(r as never));
/** Another stop in force on one of these acts whose scope can meet this one; `after`: recorded since then. */
export const clashOf = (f: RulesFile, now: number, r: Pick<Rule, "acts" | "scope">, but?: Rule, after = 0) => known(f).find((x) => x !== but && x.since >= after && x.effect === "stop" && inForce(x, now) && meets(x, r));
const meets = (a: Pick<Rule, "acts" | "scope">, b: Pick<Rule, "acts" | "scope">) => Boolean(a.acts?.some((x) => b.acts?.includes(x))) && overlap(a.scope, b.scope);
/** When he said that a rule ends, and in which row; for one that ran out, when he stated it: words from before that bring no ended ban back. When an agent recorded it says nothing. */
export const endSaid = (r: Rule, now: number): { at: number; row?: string } | undefined => (r.ended ? { at: r.ended.said?.at ?? r.ended.at, row: r.ended.said?.row } : expired(r, now) ? { at: r.said.at } : undefined);

const find = (f: RulesFile, id: unknown): Rule => known(f).find((r) => typeof id === "string" && r.id === id.trim().toUpperCase()) ?? no(`No rule ${clean(id, 12)}. boss_rule {"action":"list","all":true} shows them.`);
const saidOf = ({ via, at, session, row }: Row, name: string): Said => ({ via, at, session, name, row });

/** A later line of his that opens an act of the ban he states in `row`, though nobody had recorded that ban yet. */
const takenBack = (rows: readonly Row[], row: Row, acts: string[]) => rows.find((x) => x.via === "typed" && x.at > row.at && liftOf({ id: "", effect: "stop", acts }, [], x.text));

/** Delete the words, including copies on the entry it replaced. Keep only the replay guards. */
export function eraseRule(f: RulesFile, r: Rule, now: number): void {
	const base = { at: now, id: r.id, kind: r.kind }, ban = r.effect === "stop" ? { acts: r.acts ?? [], scope: r.scope } : {};
	for (const x of known(f)) if (x.replacedBy === r.id) { if (x.changed?.words === r.quote) delete x.changed.words; if (x.ended?.said) (x.ended.said.quote = ""), delete x.ended.said.about; }
	f.gone = [...(f.gone ?? []).filter((g) => now - g.at < 48 * 3_600_000), { ...base, ...ban, until: endSaid(r, now)?.at ?? now, ...(r.said.row ? { row: r.said.row } : {}) },
		...(r.opened ?? []).map((x) => ({ ...base, until: x.at, acts: x.acts, scope: x.scope ?? r.scope })), ...(r.edited ?? []).map((x) => ({ ...base, until: x.at, acts: x.acts, scope: x.scope }))];
	f.rules.splice(f.rules.indexOf(r), 1);
}
const light = (r: Rule) => r.kind === "preference" && r.effect === "note";
const later = (r: Rule, row: Row) => row.at > Math.max(r.since, r.changed?.at ?? 0, r.again ?? 0, r.past?.at(-1)?.back ?? 0) && row.row !== r.said.row;
function add(o: RuleOps, q: Json, by: Rule["by"]): Done {
	const now = o.now(), quote = text(q.quote, "quote", WORDS_MAX), means = clean(text(q.means, "means", MEANS_MAX), MEANS_MAX);
	const kind = q.kind === "rule" || q.kind === "preference" ? q.kind : no("Give kind: rule (temporary) or preference (personal). System change: todo/ticket. Lasting team practice: project file.");
	if (!isObject(q.scope) || Object.values(q.scope).some((v) => Array.isArray(v) && !v.length)) no("Give scope: projects or {} for everyone; no empty lists");
	if (kind === "rule" && !q.until) no("Give until: a date, event:description or lift (open until he lifts it)");
	const acts = Array.isArray(q.acts) && q.acts.length ? [...new Set(q.acts as unknown[])].map((a) => ((ACTS as readonly unknown[]).includes(a) ? (a as string) : no(`acts takes ${ACTS.join(", ")}; anything else is a rule without acts, which sb only tells the sessions`))).sort() : undefined;
	if (acts && kind === "preference") no("a preference stops nothing: leave acts out");
	const { scope, mainNames } = scopeOf(q.scope, o.slot.stateDir, by), except = exceptOf(q.exceptions), end = endOf(kind === "preference" && q.until === "" ? undefined : q.until, now);
	if ([quote, means, end.event ?? "", ...(except ?? []).map((e) => e.text)].some((t) => mask(t) !== t)) no("These words look like they hold a secret: a rule never carries one. Ask him to state the rule without it.");
	const rows = wordsOf(o.slot, by.session, now), row = witness(rows, quote);
	return changeRules(o.slot.stateDir, (f) => {
		const named = q.replaces === undefined ? undefined : find(f, q.replaces);
		if (!(kind === "preference" && named && light(named)) && (len(quote) <= SHORT || row.via !== "typed") && !row.about && !shares(quote, means)) no(`「${quote}」 says nothing without the question it answered, and sb saw none before it. ${WAY}`);
		const same = known(f).find((r) => r.said.row === row.row && r.quote === quote && r.kind === kind && JSON.stringify(r.acts) === JSON.stringify(acts));
		if (same) return inForce(same, now) ? { rule: same, was: true } : no(`These words made ${same.id}, which ended${same.ended ? ` at ${stamp(same.ended.at)} (${same.ended.why})` : ""}. A new rule needs new words of his.`);
		const gone = f.gone?.find((g) => (g.row !== undefined && g.row === row.row && g.kind === kind && JSON.stringify(g.acts) === JSON.stringify(acts)) || (acts && g.acts && g.until !== undefined && row.at <= g.until && meets({ acts: g.acts, scope: g.scope ?? {} }, { acts, scope })));
		if (gone) no(`He deleted ${gone.id}, which had ended after these words, at ${stamp(gone.at)}. A new rule needs new words of his.`);
		const beside = named?.effect === "stop" ? named : undefined, old = beside ? undefined : named; // a ban ends by his own act alone, never by a record of an agent
		if (named && !inForce(named, now)) no(`${named.id} is not in force: leave replaces out`);
		if (old && kind === "preference" && !light(old)) no(`${old.id} is a rule, and no preference ends a rule. Leave replaces out, or call ${askCall(old)}: sb asks him.`);
		if (old && (light(old) ? !later(old, row) : row.at <= Math.max(old.said.at, old.again ?? 0, old.past?.at(-1)?.back ?? 0) || !concerns(old, quote, row.about))) no(`His words do not say that they change ${old.id} 「${old.means}」. Ask him with ask_user_question naming ${old.id}, then replace it with that answer.`);
		const edited = acts && known(f).find((r) => r.effect === "stop" && r.edited?.some((x) => x.at >= row.at && meets(x, { acts, scope })));
		if (edited) no(`He changed what ${edited.id} covers himself after these words. ${ruleLine(edited)} A wider one needs new words of his.`);
		const over = acts && known(f).find((r) => r.effect === "stop" && (r.opened?.some((x) => x.at >= row.at && meets({ acts: x.acts, scope: x.scope ?? r.scope }, { acts, scope })) || (meets(r, { acts, scope }) && ((end) => end !== undefined && end.row !== row.row && (end.at > row.at || (end.at === row.at && row.via === "typed")))(endSaid(r, now))))); // one dialog answers two questions at one moment
		if (over) no(`${over.id} 「${over.means}」 ${over.ended ? `ended by what he said at ${stamp(endSaid(over, now)!.at)}` : `ran out, and he stated it at ${stamp(over.said.at)}`}, not before this. A new rule needs new words of his; /boss rule undo ${over.id}, typed by him, takes a lift back.`);
		const back = acts && takenBack(rows, row, acts);
		if (back) no(`He took it back at ${stamp(back.at)}: 「${clean(back.text, 120)}」. A new rule needs new words of his.`);
		const repeat = acts && known(f).find((r) => r.effect === "stop" && inForce(r, now) && row.at > r.said.at && r.end.at === end.at && r.end.event === end.event && scopeKey(r.scope) === scopeKey(scope) && JSON.stringify([r.acts, r.except ?? []]) === JSON.stringify([acts, except ?? []]));
		if (repeat) return { rule: Object.assign(repeat, { again: Math.max(repeat.again ?? 0, row.at) }), again: true };
		const clash = acts && !beside && clashOf(f, now, { acts, scope });
		if (clash) {
			const why = `${clash.id} already stops this there: ${ruleLine(clash)} Leave it. If his words ban more than it does, add them with replaces: "${clash.id}": both then hold.`;
			// The same ban with an exception, an end or a part let through: that he said it again counts, so no older line ends it. The note is saved first; the refusal follows the write.
			if (row.at <= clash.said.at || JSON.stringify(clash.acts) !== JSON.stringify(acts) || scopeKey(clash.scope) !== scopeKey(scope)) no(why);
			return { rule: Object.assign(clash, { again: Math.max(clash.again ?? 0, row.at) }), refused: `${why} That he said it again is noted.` };
		}
		const rule: Rule = {
			id: `R${f.next++}`, rev: 1, kind, effect: acts ? "stop" : "note", quote, ...(row.about ? { about: row.about } : {}), said: saidOf(row, by.name), means, ...(acts ? { acts } : {}), scope, ...(mainNames ? { mainNames } : {}), ...(except ? { except } : {}),
			since: now, changed: { at: now, how: "said", words: quote, by: by.name }, end, ...(old ? { replaces: old.id } : {}), by,
		};
		if (old) Object.assign(old, { rev: old.rev + 1, replacedBy: rule.id, changed: { at: now, how: "said", words: quote, by: by.name } satisfies Change, ended: { at: now, why: "replaced", by: by.name, said: { ...saidOf(row, by.name), quote, ...(row.about ? { about: row.about } : {}) } } satisfies Rule["ended"] });
		f.rules.push(rule);
		return { rule, ...(beside ? { beside: beside.id } : {}) };
	});
}
/** Ended already: said, and no error. */
const ended = (r: Rule, now: number): Done | undefined => (inForce(r, now) ? undefined : { rule: r, already: true });
/** The one call that ends a rule when no line of his does. */
const askCall = (r: Rule, part = "") => `boss_rule {"action":"ask","id":"${r.id}"${part}}`;
/** A line he typed that ends the rule by itself (rules/lift.ts), unless he said the ban again since. */
function lift(o: RuleOps, q: Json, by: Rule["by"]): Done {
	const now = o.now(), rows = wordsOf(o.slot, by.session, now);
	return changeRules(o.slot.stateDir, (f) => {
		const r = find(f, q.id), was = ended(r, now);
		if (was) return was;
		if (q.action === "withdraw" && (!light(r) || r.by.him || r.by.session !== by.session || r.rev !== 1)) no("Only the session that recorded an unchanged preference can withdraw it");
		if (light(r)) {
			const quote = text(q.quote, "quote", WORDS_MAX), row = witness(rows.filter((x) => later(r, x)), quote);
			if (mask(quote) !== quote) no("A preference never carries a secret");
			const back = q.action === "withdraw" ? undoReplacement(f, r, now, { at: now, how: "said", by: by.name }) : undefined;
			if (q.action === "withdraw") eraseRule(f, r, now);
			return { ...back, rule: Object.assign(r, { rev: r.rev + 1, changed: { at: now, how: "said", words: quote, by: by.name } satisfies Change, ended: { at: now, why: "lifted", by: by.name, said: { ...saidOf(row, by.name), quote } } satisfies Rule["ended"] }) };
		}
		const others = known(f).filter((x) => x !== r && inForce(x, now)), after = Math.max(r.said.at, r.again ?? 0, r.past?.at(-1)?.back ?? 0, r.opened?.at(-1)?.at ?? 0);
		const [hit] = rows.filter((x) => x.via === "typed" && x.at > after).flatMap((row) => ((l) => (l ? [{ row, ...l }] : []))(liftOf(r, others, row.text)));
		if (!hit || hit.fits || saidSince(o.slot, hit.row.at).some((x) => cancels(r, hit.acts ?? r.acts ?? [], x.text))) return no(`No line he typed ends ${r.id} 「${r.means}」 by itself${hit?.fits ? `: his words fit ${[r, ...hit.fits].map((x) => x.id).join(" and ")}` : hit ? ": a later line of his speaks of it again" : ""}. Call ${askCall(r)}: sb asks him.`);
		const { row, acts } = hit, quote = clean(row.text, WORDS_MAX), changed: Change = { at: now, how: "said", words: quote, by: by.name };
		if (acts) return { rule: Object.assign(r, { rev: r.rev + 1, changed, acts: r.acts!.filter((a) => !acts.includes(a)), opened: [...(r.opened ?? []), { acts, at: row.at }] }), opened: acts };
		return { rule: Object.assign(r, { rev: r.rev + 1, changed, ended: { at: now, why: "lifted", by: by.name, said: { ...saidOf(row, by.name), quote, ...(row.about ? { about: row.about } : {}) } } satisfies Rule["ended"] }) };
	});
}
/** sb puts its own card to him (rulecard.ts). `scope`: a part the caller needs, which becomes the third option. */
function ask(o: RuleOps, q: Json, by: Rule["by"]): Done {
	const now = o.now(), { rules: all } = readRules(o.slot.stateDir).file, r = all.find((x) => x.id === String(q.id).toUpperCase()) ?? no(`No rule ${clean(q.id, 12)}`), was = ended(r, now);
	if (was) return was;
	if (light(r)) no(`A preference needs no card. Use lift with id ${r.id} and quote his later words.`);
	const { scope, mainNames } = scopeOf(q.scope, o.slot.stateDir, by), text = namesOf({ scope, mainNames }), role = typeof q.role === "string" ? clean(q.role, 20) : "main";
	return { rule: r, card: askCard(o.slot, { rule: r, ...(r.effect === "stop" && text ? { part: { scope, text } } : {}), raiser: { ...by, role, id: by.session }, spoke: (since) => saidSince(o.slot, since).some((x) => x.via === "typed" && (cancels(r, r.acts ?? [], x.text) || concerns(r, x.text) || liftOf(r, [], x.text))), ...(typeof q.workspace === "string" ? { workspace: q.workspace } : {}), lang: q.lang === "en" ? "en" : "zh-TW", now }) };
}
const WEEK = 7 * 86_400_000;
const due = (r: Rule, now: number) => r.kind === "rule" && inForce(r, now) && r.end.at === undefined && !r.end.event && r.review?.asked !== standingOf(r) && now - Math.max(standingOf(r), r.since, r.review?.kept ?? 0, r.past?.at(-1)?.back ?? 0) >= WEEK;
/** Only the primary server schedules. Remember delivery across restarts and after a card lapses. */
export function reviewOpenRules(slot: Slot, now: number, lang: "en" | "zh-TW"): void {
	if (!readRules(slot.stateDir).file.rules.some((r) => due(r, now))) return;
	const auto = readAuto(slot.stateDir);
	if (auto.kind === "ok" && auto.state.on) return; // a card parked while he is away lapses in a day, and he would never see it
	const failure = changeRules(slot.stateDir, (file) => {
		for (const r of known(file)) if (due(r, now)) {
			try {
				const card = askCard(slot, { rule: r, lang, now, review: { standing: standingOf(r), until: now + WEEK } });
				if (!card.other) r.review = { asked: standingOf(r) };
			} catch (error) { return error; } // Commit earlier deliveries even if the queue filled up.
		}
	});
	if (failure && !(failure instanceof CardRefused)) throw failure;
}
/** His press on that card, by the option's place. A rule that ended meanwhile stays as it ended. */
export function pressRule(slot: Pick<Slot, "stateDir">, now: number, asked: RuleAsk, option: number, via: string, by: string | undefined, row: string): void {
	changeRules(slot.stateDir, (f) => {
		const r = known(f).find((x) => x.id === asked.id);
		if (asked.review && (!r || !inForce(r, now) || asked.review.standing !== standingOf(r) || r.kind !== "rule" || r.end.at !== undefined || r.end.event)) throw new CardRefused(`${asked.id} changed; read the current rule before choosing`);
		if (!r || !inForce(r, now)) return;
		if (option === KEEP) { r.again = now; r.review = { kept: now }; return; }
		Object.assign(r, { rev: r.rev + 1, changed: { at: now, how: via === "phone" ? "phone" : via === "gui" ? "page" : "command" } satisfies Change });
		if (option === LIFT) r.ended = { at: now, why: "lifted", said: { via: "answer", at: now, session: by ?? "", row, quote: "sb's card" } };
		else if (asked.review && option === OPEN) { r.end = { at: asked.review.until }; r.again = now; }
		else if (asked.scope && asked.text) {
			r.again = now;
			// Older words with `replaces` do not ban again what this lets through, as after an exception made on his page.
			if (r.effect === "stop") r.edited = [...(r.edited ?? []), { at: now, acts: [...new Set([...(r.acts ?? []), ...(r.opened ?? []).flatMap((x) => x.acts)])], scope: r.scope }].slice(-10);
			if (!r.except?.some((e) => e.scope && scopeKey(e.scope) === scopeKey(asked.scope))) r.except = [...(r.except ?? []), { text: asked.text, scope: asked.scope, afterOpenings: r.opened?.length ?? 0 }];
		}
	});
}
function except(o: RuleOps, q: Json, by: Rule["by"]): Done {
	const now = o.now(), what = clean(text(q.for, "for", 200), 200), why = clean(text(q.why, "why", 300), 300);
	return changeRules(o.slot.stateDir, (f) => {
		const r = find(f, q.id), n = q.exception;
		if (!inForce(r, now)) return { rule: r, already: true };
		const e = typeof n === "number" && Number.isInteger(n) ? r.except?.[n - 1] : undefined;
		if (!e) return no(r.except?.length ? `${r.id} has the exceptions 1 to ${r.except.length}: ${ruleLine(r)}` : `${r.id} has no exception: he named none. Call ${askCall(r, ',"scope":{…}')} with the project or ticket: sb asks him.`);
		if (e.scope) no(`Exception ${n} passes by itself where it fits, and is never declared. For another part call ${askCall(r, ',"scope":{…}')}: sb asks him.`);
		if (e.urgent && !r.acts?.includes("work.start")) no(`Exception ${n} needs no declaring: make the ticket with priority 1 and sb lets it pass.`);
		if (r.effect !== "stop") no(`${r.id} stops nothing`);
		r.uses = [...(r.uses ?? []), { id: randomBytes(4).toString("hex"), at: now, session: by.session, exception: n as number, for: what, why }].slice(-USES);
		r.rev++;
		return { rule: r };
	});
}
/** Brings back what `r` replaced, and says which entry that is. */
export function undoReplacement(f: RulesFile, r: Rule, now: number, changed: Change): { back?: string } {
	const old = known(f).find((x) => x.id === r.replaces && x.replacedBy === r.id && x.ended?.why === "replaced" && !expired(x, now));
	if (!old) return {};
	delete old.ended; delete old.replacedBy; old.rev++; old.changed = changed; old.again = now; // his undo is the newest word on it
	return { back: old.id };
}
/** `/boss rule lift` and `undo`: the act itself is his. Undo takes back the last thing an agent recorded: a rule he never stated, whose uses then count for nothing, or a lift, after which the rule stands as before. */
function own(o: RuleOps, q: Json, by: Rule["by"], act: "lift" | "undo"): Done {
	const now = o.now(), changed: Change = { at: now, how: "command" };
	return changeRules(o.slot.stateDir, (f) => {
		const r = find(f, q.id);
		if (act === "undo" && r.ended?.why === "lifted" && !expired(r, now)) {
			const clash = r.effect === "stop" ? clashOf(f, now, r, undefined, r.ended.at) : undefined;
			if (clash) return { rule: r, clash: clash.id };
			r.past = [...(r.past ?? []), { ...r.ended, back: now }];
			delete r.ended;
			return { rule: Object.assign(r, { rev: r.rev + 1, changed }), restored: true };
		}
		const last = r.except?.at(-1);
		if (act === "undo" && inForce(r, now) && last?.scope && (last.afterOpenings ?? 0) === (r.opened?.length ?? 0)) {
			r.except!.pop();
			if (!r.except!.length) delete r.except;
			return { rule: Object.assign(r, { rev: r.rev + 1, changed, again: now }), restored: true };
		}
		if (act === "undo" && r.opened?.length && inForce(r, now)) {
			const back = r.opened.at(-1)!, acts = [...r.acts!, ...back.acts].sort(), clash = clashOf(f, now, { acts: back.acts, scope: r.scope }, r, back.at);
			if (clash) return { rule: r, clash: clash.id };
			r.opened.pop();
			return { rule: Object.assign(r, { rev: r.rev + 1, changed, acts, again: now }), restored: true };
		}
		if (r.ended || (act === "lift" && expired(r, now))) return { rule: r, already: true };
		let back = {};
		if (act === "undo") {
			delete r.uses;
			back = undoReplacement(f, r, now, changed);
		}
		return { ...back, rule: Object.assign(r, { rev: r.rev + 1, changed, ended: { at: now, why: act === "undo" ? "undone" : "lifted", by: by.name, said: { via: "own", at: now, session: by.session, name: by.name, quote: `/boss rule ${act} ${r.id}` } } satisfies Rule["ended"] }) };
	});
}

/** The `rule` command; undefined for any other. */
export function ruleReply(o: RuleOps, request: Request): Reply | undefined {
	if (request.cmd !== "rule") return undefined;
	const session = typeof request.session === "string" && /^[\w-]{1,128}$/.test(request.session) ? request.session : undefined;
	if (!session) return { ok: false, error: "rule needs the session" };
	const by = { session, name: clean(request.name, 80) || session.slice(0, 8) }, q = isObject(request.args) ? request.args : {};
	/** A card about a rule that ended asks nothing any more. */
	const done = (d: Done): Reply => { const over = d.rule.ended ? d.rule.id : d.rule.replaces; if (over) closeCards(o.slot, [over], o.now()); if (d.opened || d.restored) closeCards(o.slot, [d.rule.id], o.now(), true); return { ok: true, ...d }; };
	try {
		switch (request.op) {
			case "add": return done(((d) => (d.refused ? no(d.refused) : d))(add(o, q, by)));
			case "withdraw": case "lift": return done(lift(o, { ...q, action: request.op }, by));
			case "ask": return done(ask(o, q, by));
			case "except": return { ok: true, ...except(o, q, by) };
			case "own-lift": return done(own(o, q, by, "lift"));
			case "own-undo": return done(own(o, q, by, "undo"));
			default: return { ok: false, error: "op is add, lift, withdraw, ask, except, own-lift or own-undo" };
		}
	} catch (error) {
		return { ok: false, error: (error as Error).message };
	}
}
