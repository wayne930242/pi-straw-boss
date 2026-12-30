import type { RuleAdd, RuleEdit, RuleEnd, RulesCount, RulesView, RuleUse, RuleView } from "../src/contracts/rules.ts";
import type { Net } from "../src/contracts/snapshot.ts";
import { getLocale } from "./paraglide/runtime.js";

// The page of his rules and preferences in the demo (`?ade&rules=<state>`): invented words in invented projects, and a server's answers to every act (src/contracts/rules.ts), which tests/rules-page.test.ts plays too.
// `list` (also with no state): each kind of entry, one of them new; 恢復 on R8 is refused, since R12 stops the same thing. `long`: the longest texts. `empty`. `look`: a viewer who may change nothing. `unread`: never an answer.
// `offline`: no answer from 4 to 60 seconds after the first. `old`: two sessions on an older sb. `changed`: the first act on an entry finds that it changed elsewhere. `lost`: the first act is done, and its answer never comes. `refused`: sb takes no act.

export const RULE_STATES = ["list", "long", "empty", "look", "unread", "offline", "old", "changed", "lost", "refused"] as const;
export type RulesState = (typeof RULE_STATES)[number];
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, said = (zh: string, en: string) => (getLocale() === "zh-TW" ? zh : en);
const midnight = (at: number, days: number) => ((d) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime())(new Date(at));

const SCOPES = [{ key: "harbor", label: "Harbor API" }, { key: "web", label: "Web Shop" }, { key: "canal", label: "Canal Site" }, { key: "orchard", label: "Orchard" }];
const labels = (keys: string[]) => SCOPES.filter((s) => keys.includes(s.key)).map((s) => s.label).join(said("、", ", "));

export function demoRulesView(state: RulesState, now: number): RulesView {
	const harbor = said("塔台 · Harbor", "tower · Harbor"), site = said("網站開發", "site-main"), open = said("開新票", "opening tickets"), start = said("開始新工作", "starting new work");
	const entry = (id: string, ago: number, means: string, quote: string, over: Partial<RuleView> = {}): RuleView => ({
		id, rev: 1, kind: "rule", effect: "note", quote, means, scope: { keys: [], words: "" }, except: [], since: now - ago, end: { word: true }, state: "in-force",
		by: { name: harbor }, said: { at: now - ago, name: over.by?.name ?? harbor }, stops: [], uses: { declared: [], checked: [] }, may: ["lift", "undo", "edit"], ...over,
	});
	const pref = (id: string, ago: number, means: string, quote: string, over: Partial<RuleView> = {}) => entry(id, ago, means, quote, { kind: "preference", ...over });
	const over = (r: RuleView, ago: number, state: RuleView["state"], ended: Partial<NonNullable<RuleView["ended"]>> = {}): RuleView => ({ ...r, state, ended: { at: now - ago, ...ended }, may: state === "lifted" || state === "undone" ? ["delete", "restore"] : ["delete"] });
	const use = (ago: number, except: string, what: string, name: string, why?: string): RuleUse => ({ at: now - ago, except, what, name, ...(why ? { why } : {}) });
	const both = { keys: ["harbor", "web"], words: labels(["harbor", "web"]) }, urgent = said("急件", "Urgent work"), report = said("客戶回報", "Customer reports"), red = said("紅燈", "A red build");
	const rules: RuleView[] = [
		entry("R16", 28 * MIN, said("以後都不跑完整測試", "Never run the full test suite"), said("這個先不用", "Not this one for now"), {
			unseen: true, by: { name: said("快取改寫", "cache-main") }, about: said("現在要跑完整測試嗎？大約 40 分鐘。", "Run the full test suite now? It takes about 40 minutes."),
		}),
		entry("R12", 5 * DAY + 2 * HOUR, said("先不開新票", "Open no new tickets for now"), said("可以，先把手上的收完", "Yes, finish what is under way first"), {
			effect: "stop", stops: ["ticket.create", "work.start"], scope: both, except: [urgent, report, red], end: { link: "release", label: said("切版完成", "the release is cut"), state: "open" },
			about: said("要不要先停開新票，把做到一半的收完？急件和客戶問題除外。", "Shall we stop opening tickets and finish what is half done? Urgent work and customer problems aside."),
			uses: {
				declared: [use(2 * DAY + 6 * HOUR, report, said("報價單的 PDF 打不開", "The quote’s PDF does not open"), harbor, said("客戶今天就要寄出去", "the customer sends it today"))],
				checked: [use(DAY + 2 * HOUR, red, said("登入失敗", "Sign-in fails"), site)],
			},
		}),
		entry("R14", 6 * DAY, said("結帳頁先做，其他工作往後排", "The checkout page comes first, everything else later"), said("下禮拜就要給客戶看結帳頁", "The customer sees the checkout page next week"), { scope: { keys: ["web"], words: "Web Shop" }, end: { link: "checkout", label: said("結帳頁完成", "the checkout page is done") } }),
		entry("R13", 6 * DAY + 8 * HOUR, said("月底報表提前做完", "Finish the month-end report early"), said("能比原訂快多少就快多少", "As much sooner as you can"), { scope: { keys: ["orchard"], words: "Orchard" }, end: { at: midnight(now, 3) } }),
		entry("R9", 11 * DAY, said("審查沒問題的分支可以直接合併", "Branches with a clean review may be merged"), said("都按照建議做", "Do as you recommend"), {
			effect: "allow", scope: { keys: [], words: said("所有專案", "All projects") }, about: said("審查沒有嚴重問題的分支，要直接合併，還是等你挑？", "Merge branches whose review found nothing serious, or wait for you to pick?"),
		}),
		pref("R17", 3 * HOUR, said("狀態顯示越簡潔越好", "Keep status lines as short as possible"), said("狀態可以再簡潔一點", "The status could be shorter"), { scope: { keys: ["canal"], words: "Canal Site" }, by: { name: site } }),
		pref("R3", 16 * DAY, said("要我決定的事，當下就問我", "Ask me at once what I have to decide"), said("要我決定就直接問我", "If I have to decide, just ask me"), { by: { name: site } }),
		pref("R2", 17 * DAY, said("回覆和問題都用白話中文", "Answer and ask in plain words"), said("說白話一點", "Say it more plainly"), { by: { name: "", him: true }, said: { at: now - 17 * DAY, name: "" }, may: ["lift", "edit"] }),
		over(entry("R11", 9 * DAY, said("測試機先不要關機", "Leave the test machine on"), said("測試機今天先開著", "Leave the test machine on today")), DAY, "expired"),
		over(entry("R10", 7 * DAY, said("照片整理先不要做", "Leave the photo clean-up for now"), said("照片先不要動", "Don’t touch the photos yet"), { by: { name: site } }), 4 * DAY, "lifted", { words: said("照片可以開始整理了", "You can start on the photos"), name: site }),
		over(entry("R8", 20 * DAY, said("Harbor 不開新票", "No new tickets in Harbor"), said("Harbor 先不要開票", "No tickets in Harbor for now"), { effect: "stop", stops: ["ticket.create"], scope: { keys: ["harbor"], words: "Harbor API" } }), 12 * DAY, "lifted"),
	];
	if (state === "long") rules.unshift(entry("R18", 5 * MIN, said("回報客戶問題前先找有沒有同一件事的票，有就寫在原來那張，沒有才開新的，並寫清楚是哪一家客戶", "Look for a ticket on the same thing first; write there, or open one and name who"), said("先找有沒有一樣的票，有的話寫在那張就好，不要一直開新的。開的時候要寫是哪一家客戶，不然我每次都要回頭問。", "Look for the same ticket first and write it there, don’t keep opening new ones. When you do open one, say which customer it is, or I have to come back and ask every time."), {
		unseen: true, effect: "stop", stops: ["ticket.create"], scope: { keys: ["harbor", "web", "canal"], words: labels(["harbor", "web", "canal"]) }, except: [said("服務停擺", "The service is down"), said("客戶已經給了票號", "The customer named a ticket"), said("同一天第二次回報", "The second report of a day"), said("資安問題", "A security problem")],
		by: { name: said("值班", "duty-main") }, about: said("報價單的 PDF 有兩家客戶都打不開。我要每一家各開一張票，還是先找有沒有舊的票？", "Two customers can’t open the quote’s PDF. One ticket each, or look for an old one first?"),
	}));
	if (state === "look") for (const r of rules) r.may = [];
	return {
		rev: 40, rules: state === "empty" ? [] : rules, mayAdd: state !== "look", scopes: SCOPES,
		stoppable: [{ act: "ticket.create", label: open, group: said("票", "Tickets") }, { act: "work.start", label: start, group: said("票", "Tickets") }, { act: "merge", label: said("合併分支", "merging branches"), group: said("上線", "Going live") }, { act: "deploy", label: said("部署到正式站", "deploying"), group: said("上線", "Going live") }],
		oldSessions: state === "old" ? [{ session: "s-old-1", agent: "a-old-1", name: `main · ${site}` }, { session: "s-old-2", agent: "a-old-2", name: said("影像整理", "images-main") }] : [],
	};
}
export const countOf = (v: RulesView): RulesCount => ({ rev: v.rev, inForce: v.rules.filter((r) => r.state === "in-force").length, unseen: v.rules.filter((r) => r.unseen).length });

export interface Reply { status: number; body: Record<string, unknown> }
/** The server's part: `undefined` is an answer that never comes. `changed` is told after each write, for the snapshot. */
export function rulesServer(state: RulesState, now: () => number, changed: (count: RulesCount) => void = () => {}) {
	const view = demoRulesView(state, now());
	let first: number | undefined, trick = state === "changed" || state === "lost";
	const ok = (rule?: RuleView): Reply => (changed(countOf(view)), { status: 200, body: rule ? { rule } : {} }), touched = (r: RuleView) => Object.assign(r, { rev: r.rev + 1, changed: { at: now(), how: "page" } }) && view.rev++;
	const live = (r: RuleView) => r.state === "in-force", shares = (a: string[], b: string[]) => a.some((x) => b.includes(x));
	const words = (keys: string[]) => labels(keys) || said("所有專案", "All projects");
	/** The entry was changed elsewhere, by his words to an agent. */
	function elsewhere(r: RuleView) {
		touched(r);
		r.means = said("急件以外都先不開新票", "Open no new tickets but urgent ones");
		r.changed = { at: now(), how: "said", name: r.by.name, words: said("急件還是要開", "Urgent ones should still be opened") };
		return { status: 409, body: { rule: r, changed: r.changed } };
	}
	function act(r: RuleView, what: string, body: Record<string, unknown>): Reply {
		if (trick && state === "changed") return (trick = false), elsewhere(r);
		if (body.rev !== r.rev) return { status: 409, body: { rule: r, changed: r.changed } };
		if (!r.may.includes(what as RuleView["may"][number])) return { status: 403, body: { error: "forbidden" } };
		if (what === "restore") {
			const clash = view.rules.find((x) => x !== r && live(x) && x.effect === "stop" && r.effect === "stop" && shares(x.stops, r.stops) && (!x.scope.keys.length || !r.scope.keys.length || shares(x.scope.keys, r.scope.keys)));
			if (clash) return { status: 409, body: { clash: clash.id } };
		}
		touched(r);
		if (what === "delete") view.rules.splice(view.rules.indexOf(r), 1);
		else if (what === "lift" || what === "undo") Object.assign(r, { state: what === "lift" ? "lifted" : "undone", ended: { at: now() }, may: ["delete", "restore"], unseen: undefined });
		else if (what === "restore") (delete r.ended, Object.assign(r, { state: "in-force", may: r.by.him ? ["lift", "edit"] : ["lift", "undo", "edit"] }));
		else {
			const { means, scope, except, end } = body as RuleEdit;
			Object.assign(r, means !== undefined && { means }, scope && { scope: { keys: scope, words: words(scope) } }, except && { except }, end && { end });
		}
		return ok(r);
	}
	function add({ kind, means, scope, acts, except, end }: RuleAdd): Reply {
		const at = now(), id = `R${Math.max(16, ...view.rules.map((r) => Number(r.id.slice(1)))) + 1}`;
		const rule: RuleView = { id, rev: 1, kind, effect: acts.length ? "stop" : "note", quote: means, means, scope: { keys: scope, words: kind === "preference" && !scope.length ? "" : words(scope) }, except, since: at, end: end as RuleEnd, state: "in-force", by: { name: "", him: true }, said: { at, name: "" }, stops: acts, uses: { declared: [], checked: [] }, may: ["lift", "edit"] };
		view.rules.push(rule);
		view.rev++;
		return ok(rule);
	}
	function answer(path: string, body?: Record<string, unknown>): Reply | undefined {
		first ??= now();
		if (state === "unread" || (state === "offline" && now() - first > 4000 && now() - first < MIN)) return;
		if (path === "toolbox/reload") return (view.oldSessions = []), { status: 200, body: { question: { idle: 1, busy: 1, agents: [{ name: said("網站開發", "site-main"), busy: false }, { name: said("影像整理", "images-main"), busy: true }] } } };
		if (!body) return { status: 200, body: view as unknown as Reply["body"] };
		if (path === "rules/seen") {
			if (view.rev <= Number(body.rev)) for (const r of view.rules) delete r.unseen;
			return ok();
		}
		if (state === "refused") return { status: 400, body: { error: "refused", reason: "rules.json: EACCES" } };
		const [, id, what] = path.split("/"), r = view.rules.find((x) => x.id === id);
		const done = id === undefined ? (view.mayAdd ? add(body as unknown as RuleAdd) : { status: 403, body: {} }) : r ? act(r, what!, body) : { status: 404, body: { error: "unknown" } };
		if (trick && state === "lost") return void (trick = false);
		return done;
	}
	/** What is sent is a copy, as over a wire. */
	return { view, answer: (path: string, body?: Record<string, unknown>) => structuredClone(answer(path, body)) };
}

/** `?rules=<state>` puts the count on the demo net and answers `api/rules…`. */
export function rulesFromUrl(net: Net, change: (edit: (net: Net) => void) => void, search = location.search) {
	const asked = new URLSearchParams(search).get("rules");
	if (asked === null) return;
	const state = (RULE_STATES as readonly string[]).includes(asked) ? (asked as RulesState) : "list", server = rulesServer(state, Date.now, (count) => change((n) => void (n.rules = count)));
	net.rules = countOf(server.view);
	const real = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		const path = /api\/(rules(?:\/.*)?|toolbox\/reload)$/.exec(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)?.[1];
		if (!path) return real(input, init);
		await new Promise((done) => setTimeout(done, 300));
		const reply = server.answer(path.split("/").map(decodeURIComponent).join("/"), init?.body ? JSON.parse(String(init.body)) : undefined);
		if (!reply) throw new TypeError("Failed to fetch");
		return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } });
	};
}
