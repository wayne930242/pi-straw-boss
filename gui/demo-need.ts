import type { NeedAnswer, NeedCardView, NeedCount, NeedResult, NeedView } from "../src/contracts/need.ts";
import type { Net } from "../src/contracts/snapshot.ts";
import { getLocale } from "./paraglide/runtime.js";

// The questions kept until the morning in the demo (`?ade&need=<state>`): invented questions of invented agents, and a server's answers (src/contracts/need.ts), which tests/need-page.test.ts plays too.
// `seven` (also with no state): seven cards of three projects. `one`. `none`: no line. `round`: seven while a round collects, so the line stands first. `elsewhere`: the first answer finds its first card answered in a terminal. `gone`: the first card ends 20 seconds after the first read.
// `changed`: the first answer finds its first card reworded. `lost`: the first answer is taken and its reply never comes. `refused`: sb takes no answer. `unread`: never a reply. `offline`: none from 4 to 60 seconds after the first.
export const NEED_STATES = ["seven", "one", "none", "round", "elsewhere", "gone", "changed", "lost", "refused", "unread", "offline"] as const;
export type NeedState = (typeof NEED_STATES)[number];
const MIN = 60_000, HOUR = 60 * MIN, said = (zh: string, en: string) => (getLocale() === "zh-TW" ? zh : en);

export function demoCards(now: number): NeedCardView[] {
	let n = 40;
	const harbor = { ws: "harbor", project: "Harbor API" }, web = { ws: "web", project: "Web Shop" }, canal = { ws: "canal", project: "Canal Site" };
	const card = (ago: number, c: Omit<NeedCardView, "id" | "n" | "digest" | "since">): NeedCardView => ({ id: `need-${++n}`, n, digest: `d-${n}-1`, since: now - ago, ...c });
	return [
		card(5 * HOUR, {
			...harbor, asker: said("付款改版", "payments-main"), question: said("付款服務的新版要今晚上線，還是等明天早上有人在的時候？", "Put the new payment service live tonight, or tomorrow morning when someone is here?"),
			options: [said("今晚就上線", "Go live tonight"), said("明天早上再上線", "Go live tomorrow morning"), said("先只給一成的客戶用", "Start with one customer in ten")], recommend: 1, because: said("出問題時有人能處理", "someone can step in if it goes wrong"),
			why: said("舊版下週一就不能再收款", "The old version stops taking payments on Monday"), touches: ["production", "money"], where: ["elsewhere"], undo: said("換回上一版，大約 5 分鐘", "Put the previous version back, about 5 minutes"), without: said("新版會停在測試環境", "The new version stays in the test environment"),
		}),
		card(4 * HOUR, {
			...harbor, asker: said("資料整理", "cleanup-main"), question: said("三年前的訂單備份可以刪掉嗎？", "May the order backups from three years ago be deleted?"),
			options: [said("可以刪", "Delete them"), said("先留著", "Keep them for now")], recommend: 1, because: said("還不確定會計要不要用", "accounting may still need them"),
			why: said("備份的空間剩不到一成", "Less than a tenth of the backup space is left"), touches: ["delete"], where: ["elsewhere"], undo: false, without: said("空間大約兩週後會滿", "The space fills up in about two weeks"),
		}),
		card(3 * HOUR, {
			...web, asker: said("網站開發", "site-main"), question: said("結帳頁的按鈕要用哪一種說法？", "What should the button on the checkout page say?"),
			options: [said("確認付款", "Pay now"), said("送出訂單", "Place order")], recommend: 0, because: said("客戶一看就知道會扣款", "customers see at once that they will be charged"),
			why: said("兩種說法都有人提", "Both have been suggested"), touches: [], where: ["own"], undo: said("改回原來的字", "Change the words back"), without: said("結帳頁先用原來的字", "The page keeps the words it has"),
		}),
		card(2 * HOUR, {
			...web, asker: said("網站開發", "site-main"), question: said("要把新的試用帳號寄給五位客戶嗎？", "Send the new trial accounts to the five customers?"),
			options: [said("現在寄", "Send them now"), said("我看過信再寄", "After I have read the letter")], recommend: 1, because: said("信裡提到價格", "the letter mentions prices"),
			why: said("他們上週就在等了", "They have been waiting since last week"), touches: ["access", "outside"], where: ["elsewhere"], undo: false, without: said("客戶會繼續等", "The customers keep waiting"),
		}),
		card(100 * MIN, {
			...web, asker: said("圖片搬家", "images-main"), question: said("商品圖片要搬到新的儲存空間，每個月多大約 600 元，要搬嗎？", "Move the product pictures to the new storage for about 20 dollars more a month?"),
			options: [said("搬", "Move them"), said("不搬", "Leave them")], recommend: 0, because: said("圖片載入會快一倍", "pictures load twice as fast"),
			why: said("手機上的圖片要等三秒", "Pictures take three seconds on a phone"), touches: ["money"], where: ["test", "elsewhere"], undo: said("把網址指回舊的空間", "Point the addresses at the old storage"), without: said("圖片照舊，慢一點", "The pictures stay as they are, a little slow"),
		}),
		card(50 * MIN, {
			...canal, asker: said("活動頁", "events-main"), question: said("報名表要不要加上電話？", "Should the sign-up form ask for a phone number?"),
			options: [said("不用加", "No"), said("加，可以不填", "Yes, as optional"), said("加，一定要填", "Yes, as required")], recommend: 0, because: said("現在沒有人會打電話", "nobody would call them anyway"),
			why: said("主辦單位問過一次", "The organiser asked once"), touches: [], where: ["own", "ticket"], undo: said("把欄位拿掉", "Take the field out"), without: said("表單照現在的樣子", "The form stays as it is"),
		}),
		card(20 * MIN, {
			...canal, asker: said("活動頁", "events-main"), question: said("舊的活動頁要讓誰看得到？", "Who should still see the old event pages?"),
			options: [said("只有自己人", "Only our own people"), said("所有人", "Everyone")], recommend: 0, because: said("上面有過期的價格", "they show prices that no longer hold"),
			why: said("搜尋還會找到它們", "Searches still find them"), touches: ["access"], where: ["elsewhere"], undo: said("再打開權限", "Open them again"), without: said("大家都還看得到", "Everyone still sees them"),
		}),
	];
}

export interface Reply { status: number; body: Record<string, unknown> }
/** The server's part: `undefined` is a reply that never comes. `changed` is told what the snapshot counts by then. */
export function needServer(state: NeedState, now: () => number, changed: (count: NeedCount | undefined) => void = () => {}) {
	const cards = state === "none" ? [] : demoCards(now()).slice(0, state === "one" ? 1 : 7), ended = new Map<string, NeedResult["by"]>(), taken = new Map<string, NeedResult>();
	const view: NeedView = { ...(state === "round" ? { round: "collecting" as const } : {}), cards };
	let first: number | undefined, trick = state === "elsewhere" || state === "changed" || state === "lost";
	const count = (): NeedCount | undefined => (cards.length ? { open: cards.length, oldest: Math.min(...cards.map((c) => c.since)), ...(view.round ? { round: view.round } : {}) } : undefined);
	const end = (id: string, by: NeedResult["by"]) => { const i = cards.findIndex((c) => c.id === id); if (i >= 0) (cards.splice(i, 1), ended.set(id, by)); };
	function one({ id, digest, answerId }: NeedAnswer): NeedResult {
		const c = cards.find((x) => x.id === id), again = taken.get(answerId);
		if (again) return again;
		if (trick && state === "elsewhere") (trick = false), end(id, "terminal");
		if (ended.has(id)) return { id, status: 409, outcome: "closed", by: ended.get(id)!, at: now() };
		if (!c) return { id, status: 404, outcome: "refused" };
		if (trick && state === "changed") (trick = false), Object.assign(c, { digest: `${c.digest}+`, question: `${c.question}${said("（內容更新過）", " (updated)")}` });
		if (c.digest !== digest) return { id, status: 409, outcome: "changed" };
		const done: NeedResult = { id, q: `Q${c.n}`, status: 200, outcome: "accepted", by: "gui", at: now() };
		taken.set(answerId, done);
		end(id, "gui");
		return done;
	}
	function answer(path: string, body?: Record<string, unknown>): Reply | undefined {
		first ??= now();
		if (state === "unread" || (state === "offline" && now() - first > 4000 && now() - first < MIN)) return;
		if (state === "gone" && now() - first > 20_000 && !ended.size) (end("need-41", "terminal"), changed(count()));
		if (path === "need") return { status: 200, body: view as unknown as Reply["body"] };
		if (state === "refused") return { status: 400, body: { error: "refused", reason: "asks.json: EACCES" } };
		const asked = body!.answers as NeedAnswer[], names = new Map(cards.map((c) => [c.id, c.asker])), results = asked.map(one);
		changed(count());
		if (trick && state === "lost") return void (trick = false);
		return { status: 200, body: { results, telling: [...new Set(results.filter((r) => r.outcome === "accepted").map((r) => names.get(r.id)).filter(Boolean))] } };
	}
	/** What is sent is a copy, as over a wire. */
	return { view, count, end, answer: (path: string, body?: Record<string, unknown>) => structuredClone(answer(path, body)) };
}

/** `?need=<state>` puts the count on the demo net and answers `api/need…`. */
export function needFromUrl(net: Net, change: (edit: (net: Net) => void) => void, search = location.search) {
	const asked = new URLSearchParams(search).get("need");
	if (asked === null) return;
	const set = (n: Net, count: NeedCount | undefined) => { count ? (n.need = count) : delete n.need; };
	const state = (NEED_STATES as readonly string[]).includes(asked) ? (asked as NeedState) : "seven", server = needServer(state, Date.now, (count) => change((n) => set(n, count)));
	set(net, server.count());
	const real = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		const path = /api\/(need(?:\/answer)?)$/.exec(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)?.[1];
		if (!path) return real(input, init);
		await new Promise((done) => setTimeout(done, 300));
		const reply = server.answer(path, init?.body ? JSON.parse(String(init.body)) : undefined);
		if (!reply) throw new TypeError("Failed to fetch");
		return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } });
	};
}
