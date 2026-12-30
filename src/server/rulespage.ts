import { existsSync, readFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { clean } from "../boardtext.ts";
import type { RuleAct, RulesCount, RulesView, RuleView } from "../contracts/rules.ts";
import type { Locale } from "../locale.ts";
import { readPools } from "../pool/store.ts";
import { ACTS, type Change, type Exception, expired, inForce, parseRules, projectOf, readRules, rulesFile, type Rule, type RulesFile, scopeKey, understood } from "../rules/record.ts";
import { mask } from "../rules/said.ts";
import { ruleWords } from "../rules/words.ts";
import type { Reply } from "../towerroute.ts";
import type { Slot } from "./record.ts";
import { closeCards } from "./rulecard.ts";
import { changeRules, clashOf, eraseRule, EXCEPT_MAX, MEANS_MAX, nameOfMain, Refused, undoReplacement } from "./ruleops.ts";

// The boss's page of his rules (src/contracts/rules.ts; docs/specs/2026-12-29-rules.md, The page): the list, and his acts on it. The record and its one writer are ruleops.ts's. Only this computer's page and its paired
// phones reach it (control.ts `rules`): never an agent, a teammate or an operated box. No quote of his is ever edited here.

/** The first sb that keeps his rules. */
export const RULES_SINCE = "0.206.0";

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const textOf = (v: unknown) => (typeof v === "string" ? v : "");
const refuse = (status: number, error: string, reason: string, extra: Json = {}): Reply => ({ status, body: { error, reason, ...extra } });
export interface RulesPageDeps { slot: Pick<Slot, "stateDir"> & Slot; now(): number; locale(): Locale; /** The sessions whose sb is older than the rules. */ oldSessions?(): Promise<RulesView["oldSessions"]> }

const WORDS = {
	en: { all: "All projects", group: "Tickets", acts: { "ticket.create": "opening tickets", "work.start": "starting new work" }, means: `One line of 1 to ${MEANS_MAX} characters says what the agents read.`, secret: "These words look like they hold a secret. A rule never carries one.", except: `At most ${EXCEPT_MAX} exceptions, of 1 to 120 characters each.`, scope: "Choose projects from the list.", acts_: "Choose the acts from the list.", end: "Choose a time that is still to come.", link: "This rule waits for nothing that could be kept.", none: "That entry is gone.", may: "This cannot be done to the entry as it stands.", bad: "The request was not understood." },
	"zh-TW": { all: "所有專案", group: "票", acts: { "ticket.create": "開新票", "work.start": "開始新工作" }, means: `用 1 到 ${MEANS_MAX} 個字寫清楚 agent 要讀到的那一行。`, secret: "這段話看起來有密碼或金鑰，規定裡不能放。", except: `例外最多 ${EXCEPT_MAX} 條，每條 1 到 120 個字。`, scope: "請從清單裡選專案。", acts_: "請從清單裡選要擋的事。", end: "請選還沒到的時間。", link: "這條規定沒有在等別的事完成。", none: "這條已經不在了。", may: "這條現在不能這樣改。", bad: "看不懂這個要求。" },
} as const;

const stateOf = (r: Rule, now: number): RuleView["state"] => (r.ended ? r.ended.why : expired(r, now) ? "expired" : "in-force");
const mayOf = (r: Rule, now: number): RuleAct[] => (inForce(r, now) ? ["lift", ...(r.by.him ? [] : ["undo" as const]), "edit"] : (r.ended?.why === "lifted" || r.ended?.why === "undone") && !(r.end.at !== undefined && r.end.at <= now) ? ["delete", "restore"] : ["delete"]);
/** New to him: what an agent recorded, or a lift it recorded, since he last left the page. A record from before the page has no number, and is new until he was there once. */
const unseen = (f: RulesFile, r: Rule) => (r.news !== undefined ? r.news > (f.seen ?? 0) : f.seen === undefined && r.changed?.how === "said");

const changeOf = ({ changed, by }: Rule) => { const { by: who, ...c } = changed!; return { ...c, ...(c.how === "said" ? { name: who ?? by.name } : {}) }; };
/** One entry as the page takes it: whatever an older record leaves out is filled in. */
function viewOf(f: RulesFile, r: Rule, now: number, locale: Locale, main: (session: string) => string | undefined): RuleView {
	const words = ruleWords(locale), his = r.ended?.said, said = his?.quote && his.via !== "own" && his.quote !== "sb's card" ? his.quote : undefined, at = r.ended?.at ?? (expired(r, now) ? r.end.at : undefined), over = r.ended?.said?.name ?? r.ended?.by;
	return {
		id: r.id, rev: r.rev, kind: r.kind, effect: r.effect, quote: r.quote, ...(r.about ? { about: r.about } : {}), means: r.means,
		scope: { keys: [...(r.scope.projects ?? [])], words: scopeKey(r.scope) === scopeKey({}) ? "" : words.scope(r) }, except: (r.except ?? []).map((e) => e.text),
		since: r.since, end: r.end.at !== undefined ? { at: r.end.at } : r.end.event ? { link: "event", label: r.end.event } : { word: true }, state: stateOf(r, now),
		...(at !== undefined ? { ended: { at, ...(said ? { words: said } : {}), ...(over && said ? { name: over } : {}) } } : {}),
		by: { name: r.by.name, ...(r.by.him ? { him: true as const } : {}) }, said: { at: r.said.at, name: r.said.name ?? r.by.name }, stops: [...(r.acts ?? [])],
		uses: { declared: (r.uses ?? []).map((u) => ({ at: u.declared ?? u.at, name: main(u.session) ?? u.session.slice(0, 8), except: u.text ?? r.except?.[u.exception - 1]?.text ?? "", what: u.for, why: u.why })), checked: [] },
		...(r.changed ? { changed: changeOf(r) } : {}), ...(unseen(f, r) ? { unseen: true as const } : {}), may: mayOf(r, now),
	};
}

/** What the snapshot carries. */
export function rulesCount(stateDir: string, now: number): RulesCount {
	const { file } = readRules(stateDir);
	return { rev: file.rev, inForce: file.rules.filter((r) => inForce(r, now)).length, unseen: file.rules.filter((r) => unseen(file, r)).length };
}

/** The projects of this computer, and those a rule names; two of one name show the folder above. */
function scopesOf(stateDir: string, rules: readonly Rule[]): RulesView["scopes"] {
	const roots = [...new Set([...readPools(stateDir).map((p) => p.project).filter((p) => existsSync(p)).map(projectOf), ...rules.flatMap((r) => r.scope.projects ?? [])])], twice = (p: string) => roots.filter((x) => basename(x) === basename(p)).length > 1;
	return roots.map((key) => ({ key, label: twice(key) ? `${basename(dirname(key))}/${basename(key)}` : basename(key) })).sort((a, b) => a.label.localeCompare(b.label));
}

export function createRulesPage(d: RulesPageDeps) {
	const dir = d.slot.stateDir, w = () => WORDS[d.locale()], main = () => nameOfMain(dir);
	async function read(): Promise<Reply> {
		const { file, odd, problem } = readRules(dir), now = d.now(), locale = d.locale(), name = main();
		if (problem && !file.rules.length) return refuse(503, "unreadable", problem);
		const rules = file.rules.flatMap((r) => { try { return [viewOf(file, r, now, locale, name)]; } catch { return []; } }); // one damaged entry hides itself alone
		if (odd.length) try { rules.push(...parseRules(readFileSync(rulesFile(dir), "utf8")).rules.filter((r) => odd.includes(r.id)).map((r) => ({ id: r.id, quote: textOf(r.quote), means: textOf(r.means) }) as RuleView)); } catch { /* it changed meanwhile: the next read has them */ } // the page says that it does not know these
		return { status: 200, body: { rev: file.rev, rules, mayAdd: true, scopes: scopesOf(dir, file.rules), stoppable: ACTS.map((act) => ({ act, label: w().acts[act], group: w().group })), oldSessions: (await d.oldSessions?.().catch(() => [])) ?? [] } satisfies RulesView };
	}

	const meansOf = (v: unknown): string => { const t = typeof v === "string" ? clean(v, MEANS_MAX + 1) : ""; if (!t || Array.from(t).length > MEANS_MAX) throw new Refused(w().means); if (mask(t) !== t) throw new Refused(w().secret); return t; };
	/** A text that was there keeps the check it had. */
	const exceptOf = (v: unknown, was: readonly Exception[] = []): Exception[] => {
		if (!Array.isArray(v) || v.length > Math.max(EXCEPT_MAX, was.length)) throw new Refused(w().except);
		return v.map((x) => { const t = typeof x === "string" ? clean(x, 121) : "", old = was.find((e) => e.text === x); if (old) return old; if (!t || Array.from(t).length > 120) throw new Refused(w().except); if (mask(t) !== t) throw new Refused(w().secret); return { text: t }; });
	};
	const projectsOf = (v: unknown, rules: readonly Rule[]): string[] => {
		const names = new Set(scopesOf(dir, rules.filter((r) => understood(r as never))).map((s) => s.key));
		if (!Array.isArray(v) || !v.every((k) => typeof k === "string" && names.has(k))) throw new Refused(w().scope);
		return [...new Set(v as string[])];
	};
	const endOf = (v: unknown, now: number, was?: Rule["end"]): Rule["end"] => {
		if (isObject(v) && v.word === true) return {};
		if (isObject(v) && v.link === "event" && was?.event && v.label === was.event) return was;
		if (isObject(v) && "link" in v) throw new Refused(w().link);
		const at = isObject(v) ? v.at : undefined;
		if (typeof at !== "number" || !Number.isFinite(at) || (at <= now && at !== was?.at)) throw new Refused(w().end);
		return { at };
	};
	type Out = { rule?: Rule; reply?: Reply; over?: string };
	/** One change by him. The answer is drawn from the file as it was written. */
	function change(fn: (f: RulesFile, now: number) => Out): Reply {
		try {
			const now = d.now(), out = changeRules(dir, (f) => fn(f, now));
			if (out.over) closeCards(d.slot, [out.over], now);
			if (out.reply) return out.reply;
			return { status: 200, body: out.rule ? { rule: viewOf(readRules(dir).file, out.rule, now, d.locale(), main()) } : {} };
		} catch (error) {
			return refuse(400, "refused", (error as Error).message);
		}
	}
	const known = (f: RulesFile) => f.rules.filter((r) => understood(r as never));

	function add(q: Json, how: Change["how"]): Reply {
		return change((f, now) => {
			const kind = q.kind === "rule" || q.kind === "preference" ? q.kind : undefined, acts = Array.isArray(q.acts) ? [...new Set(q.acts as unknown[])].sort() : undefined;
			if (!kind || !acts) throw new Refused(w().bad);
			if (!acts.every((a) => (ACTS as readonly unknown[]).includes(a)) || (kind === "preference" && acts.length)) throw new Refused(w().acts_);
			const means = meansOf(q.means), projects = projectsOf(q.scope, f.rules), except = exceptOf(q.except ?? []), end = endOf(q.end, now);
			const same = known(f).find((r) => r.by.him && inForce(r, now) && JSON.stringify([r.kind, r.means, r.acts ?? [], r.scope.projects ?? [], (r.except ?? []).map((e) => e.text), r.end.at]) === JSON.stringify([kind, means, acts, projects, except.map((e) => e.text), end.at]));
			if (same) return { rule: same }; // the same press again, after a lost answer
			const rule: Rule = { id: `R${f.next++}`, rev: 1, kind, effect: acts.length ? "stop" : "note", quote: means, said: { via: "own", at: now, session: "", name: "" }, means, ...(acts.length ? { acts: acts as string[] } : {}), scope: projects.length ? { projects } : {}, ...(except.length ? { except } : {}), since: now, changed: { at: now, how }, end, by: { session: "", name: "", him: true } };
			f.rules.push(rule);
			return { rule };
		});
	}

	function act(id: string, what: RuleAct, q: Json, how: Change["how"]): Reply {
		return change((f, now) => {
			const r = known(f).find((x) => x.id === id);
			if (!r) return { reply: refuse(404, "unknown", w().none) };
			const drawn = () => viewOf(f, r, now, d.locale(), main());
			if (q.rev !== r.rev) { const v = drawn(); return { reply: { status: 409, body: { error: "changed", rule: v, changed: v.changed } } }; }
			// It ran out meanwhile; a lifted or undone one too, which `restore` cannot bring back after its end.
			if (what !== "delete" && (!r.ended || (what === "restore" && r.ended.why !== "replaced")) && expired(r, now)) return { reply: { status: 409, body: { error: "changed", rule: drawn(), changed: { at: r.end.at!, how: "sb" } } } };
			if (!mayOf(r, now).includes(what)) return { reply: refuse(403, "forbidden", w().may) };
			const next = (over: Partial<Rule> = {}) => Object.assign(r, { rev: r.rev + 1, changed: { at: now, how } satisfies Change }, over);
			switch (what) {
				case "lift": case "undo":
					if (what === "undo") { delete r.uses; undoReplacement(f, r, now, { at: now, how }); } // a rule he never stated: what it let through counts for nothing
					return { rule: next({ ended: { at: now, why: what === "undo" ? "undone" : "lifted", said: { via: "own", at: now, session: "", name: "", quote: "" } } }), over: r.id };
				case "restore": {
					const clash = r.effect === "stop" ? clashOf(f, now, r, r) : undefined;
					if (clash) return { reply: { status: 409, body: { error: "clash", clash: clash.id } } };
					// Older words of his do not end it again: his press here is the newest word on it.
					r.past = [...(r.past ?? []), { ...r.ended!, back: now }];
					// Its undo brought back what it had replaced: only one of the two holds.
					const old = r.ended!.why === "undone" ? known(f).find((x) => x.id === r.replaces && x.effect === "note" && (r.kind === "rule" || x.kind === "preference") && inForce(x, now)) : undefined;
					if (old) Object.assign(old, { rev: old.rev + 1, replacedBy: r.id, changed: { at: now, how } satisfies Change, ended: { at: now, why: "replaced", said: { via: "own", at: now, session: "", name: "", quote: "" } } satisfies Rule["ended"] });
					delete r.ended;
					return { rule: next({ again: now }), ...(old ? { over: old.id } : {}) };
				}
				case "delete": {
					eraseRule(f, r, now);
					return { over: r.id };
				}
				case "edit": {
					const over: Partial<Rule> = { ...(q.means !== undefined ? { means: meansOf(q.means) } : {}), ...(q.end !== undefined ? { end: endOf(q.end, now, r.end) } : {}) };
					if (over.end && !over.end.at && !over.end.event && (r.end.at || r.end.event)) r.review = { kept: now };
					if (q.scope !== undefined) { const projects = projectsOf(q.scope, f.rules); over.scope = projects.length ? { projects } : {}; delete r.mainNames; }
					const except = q.except !== undefined ? exceptOf(q.except, r.except) : undefined;
					if (r.effect === "stop" && (over.scope || over.end || except?.some((e) => !r.except?.some((x) => x.text === e.text)))) {
						const opened = r.opened?.map((x) => ({ scope: r.scope, ...x }));
						if (opened) over.opened = opened;
						over.edited = [...(r.edited ?? []), { at: now, acts: [...new Set([...(r.acts ?? []), ...(opened ?? []).flatMap((x) => x.acts)])], scope: r.scope }].slice(-10);
					}
					// A use stands on its exception's place in the list, which may have moved or gone.
					if (except) r.uses = r.uses?.map((u) => { const was = r.except?.[u.exception - 1], at = was ? except.findIndex((e) => e.text === was.text) : -1; return at < 0 ? { ...u, at: 0, declared: u.declared ?? u.at, exception: 0, ...(was ? { text: was.text } : {}) } : { ...u, exception: at + 1 }; });
					if (except) { if (except.length) over.except = except; else delete r.except; }
					return { rule: next({ ...over, again: now }), over: r.id };
				}
			}
		});
	}

	/** `POST api/rules`, `…/seen` and `…/<id>/<act>`. */
	const write = async (key: string, action: string, json: Json, far: boolean): Promise<Reply> => {
		const how = far ? "phone" : "page";
		if (!key && !action) return add(json, how);
		if (key === "seen" && !action) return Number.isSafeInteger(json.rev) ? change((f) => { const seen = Math.min(json.rev as number, f.rev); if (seen > (f.seen ?? -1)) f.seen = seen; return {}; }) : refuse(400, "bad_request", w().bad);
		return /^R\d+$/.test(key) && ["lift", "undo", "restore", "edit", "delete"].includes(action) ? act(key, action as RuleAct, json, how) : refuse(404, "not_found", w().none);
	};
	return { read, write, count: () => rulesCount(dir, d.now()) };
}
export type RulesPage = ReturnType<typeof createRulesPage>;
