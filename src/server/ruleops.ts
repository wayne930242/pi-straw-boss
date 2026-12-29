import { readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { clean } from "../boardtext.ts";
import { lineageOf } from "../pool/lineage.ts";
import { sideLock } from "../pool/side.ts";
import { quoted } from "../quoted.ts";
import { rotatedFrom } from "../rotationmarks.ts";
import { ACTS, type Exception, expired, inForce, NO_RULES, overlap, parseRules, projectOf, type Rule, ruleLine, type RulesFile, rulesFile, type Said, type Scope, stamp } from "../rules/record.ts";
import { readSaid, saidDir } from "../rules/said.ts";
import type { AskRecord } from "./askstore.ts";
import type { Slot } from "./record.ts";
import type { Reply, Request } from "./socket.ts";
import { ensureDir, writeDurableText } from "./towerstore.ts";
import { secretShaped } from "./waitcard.ts";
import { randomBytes } from "node:crypto";

// The one writer of rules.json (docs/specs/2026-12-29-rules.md): the control-socket command `rule`. An agent's add and lift count only on words a witness saw the boss say (src/rules/said.ts, and the question cards
// this server keeps); `/boss rule` is his own typed command. A run's token never gets here (rungate.ts).

export const SAID_MS = 24 * 3_600_000;
/** A quote this short says nothing without the question it answered. */
export const SHORT = 12;
const MEANS_MAX = 80, WORDS_MAX = 600, EXCEPT_MAX = 6, USES = 20;
const ROLES = ["main", "tower", "member", "train", "child"];
class Refused extends Error {}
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
		const before = JSON.stringify(file), out = fn(file);
		if (JSON.stringify(file) !== before) (file.rev++, writeDurableText(rulesFile(stateDir), JSON.stringify(file)));
		return out;
	}, 500);
}

interface Row extends Said { text: string; about?: string; row: string }
/** His answers on the question cards of these sessions. A card the night rule decided (`ruled`) is not his. */
function askRows(dir: string, sessions: ReadonlySet<string>): Row[] {
	let names: string[];
	try { names = readdirSync(dir).filter((n) => /^[0-9a-f]{32}\.json$/.test(n)); } catch { return []; }
	return names.flatMap((name) => {
		let r: AskRecord;
		try { r = JSON.parse(readFileSync(join(dir, name), "utf8")) as AskRecord; } catch { return []; }
		if (r?.state !== "answered" || r.ruled || !r.answer || r.answer.cancel || !r.asker || !sessions.has(r.asker.session)) return [];
		const { at, replies } = r.answer;
		return (replies ?? []).flatMap((x, i) => {
			const q = r.questions?.[i];
			return [...(x.choices ?? []).map((c) => q?.options[c]), x.text, x.note].flatMap((text) => (text ? [{ via: "answer" as const, at, session: r.asker.session, row: `ask:${r.id}:${i}`, text, ...(q ? { about: q.question } : {}) }] : []));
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

const WAY = "Quote a whole sentence of his, or ask him with ask_user_question and quote that answer.";
/** The witnessed row a quote stands on. `after`: only words said later than that count. */
function witness(rows: readonly Row[], quote: string, way: string, after = 0): Row {
	const row = rows.find((r) => r.at > after && quoted(r.text, quote));
	if (!row) return no(`No message or answer of his to you from the last 24 hours${after ? `, after ${stamp(after)},` : ""} has these words as a whole sentence. ${way}`);
	if ((len(quote) <= SHORT || row.via !== "typed") && !row.about) return no(`「${quote}」 says nothing without the question it answered, and sb saw none before it. ${way}`);
	return row;
}

// Pairs that stand in any answer of his say nothing about which rule he meant.
const COMMON = new Set("可以 就這 這麼 麼做 這樣 樣做 好的 不要 要不 現在 我們 你們 他們 這個 那個 這條 那條 一下 一個 什麼 怎麼 是否 是不 不是 還是 或是 如果 因為 所以 沒有 已經 還要 要繼 繼續 解除 規定 取消 直到 到時 時候 今天 明天 目前 需要 建議 同意 確認 決定 先不 不用 全部 其他 this that with rule rules lift stop until from have will should what when your".split(" "));
function pairs(text: string): Set<string> {
	const out = new Set<string>();
	for (const [run] of text.matchAll(/\p{Script=Han}{2,}/gu)) { const c = Array.from(run); for (let i = 1; i < c.length; i++) if (!COMMON.has(c[i - 1]! + c[i]!)) out.add(c[i - 1]! + c[i]!); }
	for (const [word] of text.toLowerCase().matchAll(/[a-z][a-z0-9_-]{3,}/g)) if (!COMMON.has(word)) out.add(word);
	return out;
}
/** Whether his words, with what they answered, are about this rule: they name it, or share words with it. */
function names(r: Rule, row: Row, quote: string): boolean {
	const said = `${quote}\n${row.about ?? ""}`;
	if (new RegExp(`(?<![A-Za-z0-9])${r.id}(?![0-9])`, "i").test(said)) return true;
	const his = pairs(said);
	return [...pairs(`${r.quote}\n${r.about ?? ""}\n${r.means}`)].some((p) => his.has(p));
}

const text = (v: unknown, name: string, max: number): string => {
	if (typeof v !== "string" || !v.trim()) return no(`${name} is missing`);
	const t = v.trim();
	return len(t) > max ? no(`${name} is over ${max} characters`) : t;
};
const list = (v: unknown, name: string): string[] | undefined => {
	if (v === undefined || (Array.isArray(v) && !v.length)) return undefined;
	return Array.isArray(v) && v.length <= 20 && v.every((x) => typeof x === "string" && x.trim()) ? (v as string[]).map((x) => x.trim()) : no(`scope.${name} is a list of up to 20 texts`);
};
const DIR = (name: string) => (p: string) => (isAbsolute(p) ? resolve(p) : no(`scope.${name} takes absolute folders: ${clean(p, 80)}`));
function scopeOf(v: unknown): Scope {
	if (v === undefined) return {};
	if (!isObject(v)) return no("scope is an object");
	const known = ["projects", "paths", "roles", "tickets", "mains"], extra = Object.keys(v).find((k) => !known.includes(k));
	if (extra) return no(`scope has no field ${clean(extra, 40)}: ${known.join(", ")}`);
	const projects = list(v.projects, "projects")?.map(DIR("projects")).map(projectOf), paths = list(v.paths, "paths")?.map(DIR("paths")), roles = list(v.roles, "roles"), tickets = list(v.tickets, "tickets")?.map((t) => t.toUpperCase()), mains = list(v.mains, "mains");
	const role = roles?.find((r) => !ROLES.includes(r));
	if (role) return no(`scope.roles takes ${ROLES.join(", ")}`);
	return { ...(projects ? { projects: [...new Set(projects)] } : {}), ...(paths ? { paths } : {}), ...(roles ? { roles } : {}), ...(tickets ? { tickets } : {}), ...(mains ? { mains } : {}) };
}
function exceptOf(v: unknown): Exception[] | undefined {
	if (v === undefined || (Array.isArray(v) && !v.length)) return undefined;
	if (!Array.isArray(v) || v.length > EXCEPT_MAX) return no(`exceptions is a list of up to ${EXCEPT_MAX}`);
	return v.map((e) => { const o = typeof e === "string" ? { text: e } : isObject(e) ? e : no("an exception is a text"); return { text: text(o.text, "an exception", 120), ...(o.urgent === true ? { urgent: true as const } : {}) }; });
}
function endOf(v: unknown, now: number): Rule["end"] {
	if (v === undefined || v === "") return {};
	const at = typeof v === "string" ? Date.parse(/^\d{4}-\d\d-\d\d$/.test(v) ? `${v}T23:59:59` : v) : Number.NaN;
	return !Number.isFinite(at) ? no("until is a day or time: 2026-12-31 or 2026-12-31T18:00") : at <= now ? no("until is in the past") : { at };
}

export interface RuleOps { slot: Pick<Slot, "stateDir" | "dir">; now(): number }
type Done = { rule: Rule; was?: true; already?: true };

const find = (f: RulesFile, id: unknown): Rule => f.rules.find((r) => typeof id === "string" && r.id === id.trim().toUpperCase()) ?? no(`No rule ${clean(id, 12)}. boss_rule {"action":"list","all":true} shows them.`);
const saidOf = ({ via, at, session, row }: Row, name: string): Said => ({ via, at, session, name, row });

function add(o: RuleOps, q: Json, by: Rule["by"]): Done {
	const now = o.now(), quote = text(q.quote, "quote", WORDS_MAX), means = clean(text(q.means, "means", MEANS_MAX), MEANS_MAX);
	const kind = q.kind === undefined || q.kind === "rule" ? "rule" : q.kind === "preference" ? "preference" : no("kind is rule or preference");
	const acts = Array.isArray(q.acts) && q.acts.length ? [...new Set(q.acts as unknown[])].map((a) => ((ACTS as readonly unknown[]).includes(a) ? (a as string) : no(`acts takes ${ACTS.join(", ")}; anything else is a rule without acts, which sb only tells the sessions`))).sort() : undefined;
	if (acts && kind === "preference") no("a preference stops nothing: leave acts out");
	const scope = scopeOf(q.scope), except = exceptOf(q.exceptions), end = endOf(q.until, now);
	const row = witness(wordsOf(o.slot, by.session, now), quote, WAY);
	if ([quote, row.about ?? "", means, ...(except ?? []).map((e) => e.text)].some((t) => secretShaped(t))) no("These words look like they hold a secret: a rule never carries one. Ask him to state the rule without it.");
	return changeRules(o.slot.stateDir, (f) => {
		const same = f.rules.find((r) => r.said.row === row.row && r.quote === quote && r.kind === kind && JSON.stringify(r.acts) === JSON.stringify(acts));
		if (same) return inForce(same, now) ? { rule: same, was: true } : no(`These words made ${same.id}, which ended${same.ended ? ` at ${stamp(same.ended.at)} (${same.ended.why})` : ""}. A new rule needs new words of his.`);
		const old = q.replaces === undefined ? undefined : find(f, q.replaces);
		if (old && !inForce(old, now)) no(`${old.id} is not in force: leave replaces out`);
		if (old && (row.at <= old.said.at || !names(old, row, quote))) no(`His words do not say that they change ${old.id} 「${old.means}」. Ask him with ask_user_question naming ${old.id}, then replace it with that answer.`);
		const clash = acts && f.rules.find((r) => r !== old && inForce(r, now) && r.effect === "stop" && r.acts?.some((a) => acts.includes(a)) && overlap(r.scope, scope));
		if (clash) no(`${clash.id} already stops this there: ${ruleLine(clash)} Replace it (replaces: "${clash.id}"), or leave it.`);
		const rule: Rule = {
			id: `R${f.next++}`, rev: 1, kind, effect: acts ? "stop" : "note", quote, ...(row.about ? { about: row.about } : {}), said: saidOf(row, by.name), means, ...(acts ? { acts } : {}), scope, ...(except ? { except } : {}),
			since: now, end, ...(old ? { replaces: old.id } : {}), by,
		};
		if (old) Object.assign(old, { rev: old.rev + 1, replacedBy: rule.id, ended: { at: now, why: "replaced", by: by.name, said: { ...saidOf(row, by.name), quote, ...(row.about ? { about: row.about } : {}) } } satisfies Rule["ended"] });
		f.rules.push(rule);
		return { rule };
	});
}
/** Ended already: said, and no error. */
const ended = (r: Rule, now: number): Done | undefined => (inForce(r, now) ? undefined : { rule: r, already: true });
function lift(o: RuleOps, q: Json, by: Rule["by"]): Done {
	const now = o.now(), quote = text(q.quote, "quote", WORDS_MAX), rows = wordsOf(o.slot, by.session, now);
	return changeRules(o.slot.stateDir, (f) => {
		const r = find(f, q.id), was = ended(r, now);
		if (was) return was;
		const way = `Ask him with ask_user_question naming ${r.id}, then lift with that answer.`, row = witness(rows, quote, way, r.said.at);
		if (!names(r, row, quote)) no(`His words do not say that ${r.id} 「${r.means}」 ends. ${way}`);
		return { rule: Object.assign(r, { rev: r.rev + 1, ended: { at: now, why: "lifted", by: by.name, said: { ...saidOf(row, by.name), quote, ...(row.about ? { about: row.about } : {}) } } satisfies Rule["ended"] }) };
	});
}
function except(o: RuleOps, q: Json, by: Rule["by"]): Done {
	const now = o.now(), what = clean(text(q.for, "for", 200), 200), why = clean(text(q.why, "why", 300), 300);
	return changeRules(o.slot.stateDir, (f) => {
		const r = find(f, q.id), n = q.exception;
		if (!inForce(r, now)) return { rule: r, already: true };
		const e = typeof n === "number" && Number.isInteger(n) ? r.except?.[n - 1] : undefined;
		if (!e) return no(r.except?.length ? `${r.id} has the exceptions 1 to ${r.except.length}: ${ruleLine(r)}` : `${r.id} has no exception: he named none. Ask him with ask_user_question.`);
		if (e.urgent && !r.acts?.includes("work.start")) no(`Exception ${n} needs no declaring: make the ticket with priority 1 and sb lets it pass.`);
		if (r.effect !== "stop") no(`${r.id} stops nothing`);
		r.uses = [...(r.uses ?? []), { id: randomBytes(4).toString("hex"), at: now, session: by.session, exception: n as number, for: what, why }].slice(-USES);
		r.rev++;
		return { rule: r };
	});
}
/** `/boss rule lift` and `undo`: the act itself is his. An undone rule was never his, so no use of it counts. */
function own(o: RuleOps, q: Json, by: Rule["by"], why: "lifted" | "undone"): Done {
	const now = o.now();
	return changeRules(o.slot.stateDir, (f) => {
		const r = find(f, q.id);
		if (r.ended || (why === "lifted" && expired(r, now))) return { rule: r, already: true };
		if (why === "undone") delete r.uses;
		return { rule: Object.assign(r, { rev: r.rev + 1, ended: { at: now, why, by: by.name, said: { via: "own", at: now, session: by.session, name: by.name, quote: `/boss rule ${why === "undone" ? "undo" : "lift"} ${r.id}` } } satisfies Rule["ended"] }) };
	});
}

/** The `rule` command; undefined for any other. */
export function ruleReply(o: RuleOps, request: Request): Reply | undefined {
	if (request.cmd !== "rule") return undefined;
	const session = typeof request.session === "string" && /^[\w-]{1,128}$/.test(request.session) ? request.session : undefined;
	if (!session) return { ok: false, error: "rule needs the session" };
	const by = { session, name: clean(request.name, 80) || session.slice(0, 8) }, q = isObject(request.args) ? request.args : {};
	try {
		switch (request.op) {
			case "add": return { ok: true, ...add(o, q, by) };
			case "lift": return { ok: true, ...lift(o, q, by) };
			case "except": return { ok: true, ...except(o, q, by) };
			case "own-lift": return { ok: true, ...own(o, q, by, "lifted") };
			case "own-undo": return { ok: true, ...own(o, q, by, "undone") };
			default: return { ok: false, error: "op is add, lift, except, own-lift or own-undo" };
		}
	} catch (error) {
		return { ok: false, error: (error as Error).message };
	}
}
