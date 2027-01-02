import type { ShipAgent, ShipEntryView, ShipLog, ShipNet, ShipPlanStep, ShipPlanView, ShipStop, ShipTargetView, ShipVersionView, ShipView } from "../src/contracts/ship.ts";
import type { Base, Net, Unit } from "../src/contracts/snapshot.ts";
import type { Rest } from "../src/rest.ts";
import { getLocale } from "./paraglide/runtime.js";

// 上線清單 in the demo (`?ade&ship=<state>`, or without `ade` for the Dashboard's chips): an invented web shop, its api and its warehouse, and a server's answers to his presses and his look at a log (src/contracts/ship.ts), which tests/gui-ship.test.ts plays too. `&piece=<key>` opens a piece of the page, as `plan`, `lane`, `entry:e9`, `version:v41`, `target:test`.
// `page` (also with no state): a usual day. The plan: `plan`, `plan-changed` (another takes its place, 4 s after the start), `plan-running`, `plan-waiting`, `plan-half`, `plan-command`. What stopped: `stopped`, `held`, `nobody`, `mine`. His yes: `allow`, `allow-free`. Then `shipping`, `back`, `raw`, `failed`, `places-wait`, `first`, `asked`, `none`, `offline`, `no-target`, `unread`, `long`, `customers`, `closed`, `retest`, `later`, `tags` (versions named by their tags, and entries over #1000).
// Presses: `lost` (the first is done and its answer never comes), `changed` (the plan is another by then), `refused`. `trains`: this project is off and on trains.

export const SHIP_STATES = ["page", "plan", "plan-changed", "plan-running", "plan-waiting", "plan-half", "plan-command", "stopped", "held", "nobody", "mine", "allow", "allow-free", "shipping", "back", "raw", "failed", "places-wait", "first", "asked", "none", "offline", "no-target", "unread", "long", "customers", "closed", "retest", "later", "tags", "lost", "changed", "refused", "trains"] as const;
export type ShipState = (typeof SHIP_STATES)[number];
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const said = (zh: string, en: string) => (getLocale() === "zh-TW" ? zh : en);
/** The next time it is `hour` o'clock on that weekday (0: Sunday). */
const next = (now: number, day: number, hour: number) => ((d) => (d.setDate(d.getDate() + ((day - d.getDay() + 7) % 7 || 7)), d.setHours(hour, 0, 0, 0)))(new Date(now));

const MAINS = () => ({
	login: said("登入頁調整", "sign-in-page"), fee: said("運費計算", "shipping-fee"), orders: said("訂單匯出", "order-export"), members: said("會員資料整理", "member-data"), checkout: said("結帳流程", "checkout-flow"), help: said("客服頁", "help-page"), filter: said("商品篩選", "product-filter"), points: said("會員點數", "member-points"), cart: said("購物車", "cart"), pay: said("付款通知", "payment-notice"), stock: said("庫存同步", "stock-sync"),
});
type Main = keyof ReturnType<typeof MAINS>;
const owner = (key: Main): ShipAgent => ({ session: `ship/${key}`, name: MAINS()[key], is: "owner" });
const tower = (): ShipAgent => ({ session: "ship/tower", name: said("塔台 · 小森網站", "tower · Komori Web"), is: "tower" });
const reader = (): ShipAgent => ({ session: "ship/reader", name: said("審查的 agent", "reviewer"), is: "reader" });
const PLACES = (): [string, string][] => [["tea", said("青田茶行", "Green Field Tea")], ["books", said("巷口書店", "Corner Books")], ["bikes", said("河岸單車", "Riverside Bikes")], ["bread", said("山頂麵包", "Hilltop Bread")], ["flowers", said("日光花坊", "Sunlight Flowers")], ["shoes", said("老街鞋店", "Old Street Shoes")], ["coffee", said("港邊咖啡", "Harbour Coffee")], ["wood", said("木工小館", "The Little Joinery")], ["clay", said("三月陶器", "March Pottery")], ["glasses", said("北門眼鏡", "North Gate Glasses")], ["fruit", said("阿福水果", "Lucky Fruit")], ["paper", said("晴天文具", "Sunny Stationery")]];
const LONG = () => said("結帳時如果購物車裡同時有預購商品和現貨，就分成兩張訂單，運費只收一次，並且在確認信裡寫清楚哪一張會先出貨和預計到貨的日期", "When the cart holds both pre-orders and goods in stock, split it into two orders, charge shipping once, and say in the confirmation mail which one leaves first and when each should arrive");
const RAW = "FAIL tests/filter.test.ts › product filter › two colours at once › keeps every product that has either of the colours";

const LOGS: Record<string, string[]> = {
	filter: ["$ npm test", "FAIL tests/filter.test.ts", "  two colours at once", "  expected 12 items, got 9", "", "1 failed, 214 passed"],
	raw: [RAW, "  expected 12 items, got 9", "", "1 failed, 214 passed"],
	held: ["deploy v42 to test", "waiting for the site to answer", "FAIL no answer after 10 min", "back to v40: ok"],
	checkout: ["deploy v41 to test", "GET /checkout", "FAIL 500, no page", "back to v40: ok"],
	bikes: ["deploy v41 to bikes", "GET /", "FAIL no answer after 10 min", "back to v38: ok"],
};

export function demoShip(state: ShipState, now: number): ShipNet {
	const ago = (min: number) => now - min * MIN, friday = next(now, 5, 17), monday = next(now, 1, 17);
	const entry = (place: number, title: string, who: Main | undefined, s: ShipEntryView["state"], min: number, over: Partial<ShipEntryView> = {}): ShipEntryView => ({ id: `e${place}`, place, title, state: s, since: ago(min), ...(who ? { owner: owner(who) } : {}), ...over });
	const version = (n: number, min: number, titles: [number, string][], over: Partial<ShipVersionView> = {}): ShipVersionView => ({ id: `v${n}`, name: `v${n}`, at: ago(min), entries: titles.map(([place, title]) => ({ id: `e${place}`, place, title })), live: [{ target: "test", at: ago(min) }], ...over });
	const first = (over: Partial<ShipTargetView> = {}): ShipTargetView => ({ target: "test", name: said("測試站", "Test site"), kind: "first", now: { version: "v41", commit: "4f1c2a9d", at: ago(15) }, ...over });
	const asking = (n: number, over: (key: string) => Partial<ShipTargetView> = () => ({})): ShipTargetView[] => PLACES().slice(0, n).map(([target, name]) => ({ target, name, kind: "ask", after: "test", now: { version: target === "paper" ? "v37" : "v38", commit: "b70e11c2", at: ago(4 * 1440) }, planAt: friday, ...over(target) }));
	const view = (id: string, project: string, over: Partial<ShipView>): ShipView => ({ id, repo: id, project, base: "main", on: "on", onAt: now - 40 * DAY, found: { gate: ["npm test"], targets: [] }, lane: { state: "idle" }, entries: [], targets: [], versions: [], older: 0, readAt: now, ...over });
	const stop = (is: ShipStop["why"]["is"], min: number, over: Partial<ShipStop> = {}): ShipStop => ({ why: { is }, since: ago(min), next: { is: "press" }, ...over });

	const T = { step: said("結帳頁改成兩步", "Checkout in two steps"), fee: said("運費說明寫清楚", "Shipping costs explained"), phone: said("客服電話改成 24 小時", "Support by phone around the clock"), cart: said("購物車數字不會更新", "The number at the cart stays old"), login: said("登入頁改版", "New sign-in page"), round: said("運費四捨五入修正", "Shipping is rounded right"), dates: said("訂單匯出加上日期", "Dates in the order export"), field: said("拿掉舊的會員欄位", "Drop the old member field"), filter: said("新的商品篩選", "New product filter") };
	const v41 = version(41, 15, [[8, T.step], [7, T.fee], [6, T.phone]], { customersWithout: 5 }), v40 = version(40, 15, [[5, T.cart]], { inside: "v41" });
	const v39 = version(39, 1232, [[4, said("首頁換成春節圖", "New Year picture at the front")], [3, said("搜尋不到缺貨商品", "Search leaves out what is sold out")], [2, said("忘記密碼的信太慢", "The password mail is slow")], [1, said("地址可以選門市", "Pick up in a shop")], [0, said("發票抬頭可以改", "The name on an invoice can change")]]);
	const v38 = version(38, 4320, [[98, said("商品頁可以放影片", "Videos on a product page")], [97, said("折價券只能用一次", "A coupon works once")]]);
	const joining = [entry(10, T.login, "login", "joining", 180), entry(11, T.round, "fee", "joining", 60)], ready = [entry(12, T.dates, "orders", "ready", 8, { waits: ["api #4"] }), entry(13, T.field, "members", "ready", 5, { alone: true })];
	const back = entry(9, T.filter, "filter", "back", 120, { why: { is: "red", text: said("選兩個顏色，少了 3 件商品", "with two colours picked, 3 products are missing") }, run: "filter", left: { others: 3, version: "v41" } });
	const live = entry(8, T.step, "checkout", "live", 15, { version: "v41" });
	const join = (v: string, min: number, entries: ShipEntryView[], doing: "gate" | "read" = "gate") => ({ version: v, since: ago(min), round: 1, entries: entries.map((e) => e.id), agents: [reader()], steps: [{ is: "join", state: "done", at: ago(min), end: ago(min) }, { is: "gate", state: doing === "gate" ? "doing" : "done", at: ago(min), ...(doing === "read" ? { end: ago(1) } : {}) }, { is: "read", state: "doing", at: ago(doing === "gate" ? min : 1) }, { is: "push", state: "todo" }, { is: "deploy", state: "todo", target: "test" }] } as NonNullable<ShipView["lane"]["join"]>);
	const shop = said("小森網站", "Komori Web"), web = view("web", shop, { lane: { state: "joining", join: join("v42", 12, joining) }, entries: [...joining, ...ready, back, live], targets: [first(), ...asking(5)], versions: [v41, v40, v39, v38], older: 6, found: { gate: ["npm test"], targets: [] } });
	const api = view("api", said("小森 API", "Komori API"), { entries: [entry(4, said("付款通知沒收到會再寄一次", "A payment notice that got lost is sent again"), "pay", "shipping", 2, { version: "v17" }), entry(5, said("庫存少於 5 件會提醒", "A note when fewer than 5 are left"), "stock", "ready", 14)], targets: [first({ now: { version: "v16", commit: "81aa02f3", at: ago(1500) }, running: { version: "v17", since: ago(2), run: "api" } }), ...asking(3).filter((t) => t.target !== "books").map((t) => ({ ...t, now: { version: "v15", commit: "0c11d2e3", at: ago(9000) } }))], versions: [version(16, 1500, [[3, said("查庫存更快", "Stock is found sooner")]])], older: 15 });
	const ship: ShipNet = { repos: [web, api] };

	// ---------- the plan ----------
	const webSteps = (key: string, to = "v41"): ShipPlanStep => ({ repo: "web", target: key, from: "v38", to, brings: "b-web", state: "todo" }), apiSteps = (key: string): ShipPlanStep[] => [{ repo: "api", target: key, from: "v15", to: "v16", brings: "b-api", state: "todo" }, { repo: "api", target: key, from: "v16", to: "v17", brings: "b-api", state: "todo" }];
	const all = (to?: string) => PLACES().slice(0, 5).flatMap(([key]) => [...(key === "tea" || key === "bikes" ? apiSteps(key) : []), webSteps(key, to)]);
	const brings: ShipPlanView["brings"] = [
		{ id: "b-api", repo: "api", from: "v15", to: "v17", entries: [{ id: "a4", title: said("付款通知沒收到會再寄一次", "A payment notice that got lost is sent again"), lasting: said("刪掉舊的傳真號碼，換回舊版也不會回來", "Deletes the old fax numbers; the version before does not bring them back") }] },
		{ id: "b-web", repo: "web", from: "v38", to: "v41", entries: [v41, v40, v39].flatMap((v) => v.entries.map((e) => ({ id: e.id, title: e.title }))) },
	];
	const plan: ShipPlanView = { id: "p7", at: ago(2), state: "asking", steps: all(), brings, next: monday };
	const ran = (ends: (number | ShipPlanStep["state"])[], over: Partial<Record<number, Partial<ShipPlanStep>>> = {}) => plan.steps.map((s, i) => ((e) => ({ ...s, ...(typeof e === "number" ? { state: "done" as const, at: ago(e + 1), end: ago(e) } : e === "doing" ? { state: e, at: ago(1) } : { state: e }), ...over[i] }))(ends[i]!));

	switch (state) {
		case "plan": case "plan-changed": case "lost": case "changed": case "refused":
			ship.plan = plan;
			api.entries.shift(); // v17 is live where its customers' versions come from
			api.versions.unshift(version(17, 40, [[4, brings[0]!.entries[0]!.title]]));
			Object.assign(api.targets[0]!, { running: undefined, now: { version: "v17", commit: "a1b2c3d4", at: ago(40) } });
			break;
		case "plan-command": ship.plan = { ...plan, steps: plan.steps.map((s) => (s.target === "books" ? { ...s, command: { now: "scripts/deploy books --image registry.example/web:$SHIP_VERSION --wait 600", before: "scripts/deploy books" } } : s)) }; break;
		case "plan-running": ship.plan = { ...plan, state: "running", steps: ran([8, 6, 4, 3, 2, "doing", "todo", "todo", "todo"]) }; break;
		case "plan-waiting": ship.plan = { ...plan, state: "running", steps: ran([10, 8, 6, 4, "notnow", "todo", "todo", 2, "doing"], { 4: { notNow: { line: "shop is open, try again after 21:00", again: now + 15 * MIN, until: now + DAY } } }) }; break;
		case "plan-half": {
			const hold = stop("deploy", 6, { told: { session: "ship/finder", name: said("找原因的 agent", "cause-finder"), is: "deployer" }, next: { is: "repair" }, run: "bikes" });
			web.targets.find((t) => t.target === "bikes")!.hold = hold;
			ship.plan = { ...plan, state: "half", steps: ran([18, 16, 14, 12, 10, 8, "failed", "todo", "todo"], { 6: { at: ago(7), end: ago(6), why: { is: "readback" }, undoneTo: "v38", run: "bikes" } }) };
			break;
		}
		// ---------- what stopped ----------
		case "stopped": case "nobody": case "mine": {
			web.entries = [...joining.map((e) => ({ ...e, state: "ready" as const })), ...ready, back];
			web.lane = { state: "stopped", stop: state === "mine" ? stop("hold", 4, { his: true }) : stop("base-red", 35, { next: { is: "repair" }, ...(state === "stopped" ? { told: tower() } : {}) }) };
			if (state === "stopped") Object.assign(web.targets[0]!, held());
			break;
		}
		case "held":
			Object.assign(web.targets[0]!, held());
			Object.assign(web.targets[1]!, { hold: stop("hold", 50, { his: true, next: { is: "until", at: next(now, 1, 9) } }) });
			web.versions = [{ ...v41, live: [], customersWithout: undefined, failed: [{ target: "test", at: ago(50), why: { is: "readback" }, run: "held", undoneTo: "v40" }] }, version(40, 900, [[5, T.cart]]), v39, v38].map((v) => JSON.parse(JSON.stringify(v)) as ShipVersionView);
			break;
		// ---------- his yes ----------
		case "allow": case "allow-free": {
			const free = { id: "y2", why: { is: "asked-before" as const }, command: "scripts/deploy sunny-stationery", after: "test", since: ago(6) };
			web.entries = [...joining.map((e) => ({ ...e, state: "merged" as const, version: "v42" })), { ...ready[1]!, state: "joining", alone: undefined }, ready[0]!, back].map((e) => JSON.parse(JSON.stringify(e)) as ShipEntryView);
			web.lane = { state: "joining", join: join("v43", 4, [ready[1]!]) };
			web.versions.unshift(version(42, 9, [[11, T.round], [10, T.login]], { live: [] }));
			web.targets = [...(state === "allow" ? [
				{ target: "show", name: said("展示站", "Show site"), kind: "first" as const, next: "v42", yes: { id: "y1", why: { is: "reordered" as const }, command: "scripts/deploy demo", was: { after: "test" }, since: ago(6) } },
				first({ next: "v42", yes: { id: "y1", why: { is: "changed" }, before: "scripts/deploy test", command: "scripts/deploy test --image registry.example/web:$SHIP_VERSION --skip-backup --wait 600", since: ago(6) } }),
			] : [first()]), { ...asking(12).at(-1)!, kind: "after", after: "test", next: "v42", yes: free, planAt: undefined }, ...asking(5)].map((t) => JSON.parse(JSON.stringify(t)) as ShipTargetView);
			break;
		}
		// ---------- a usual day, and after ----------
		case "shipping":
			web.entries = [...joining.map((e) => ({ ...e, state: "shipping" as const, version: "v42" })), { ...ready[0]!, state: "joining", since: ago(20), waits: undefined, urgent: said("會計今天要報稅", "the taxes are due today") }, ready[1]!, back].map((e) => JSON.parse(JSON.stringify(e)) as ShipEntryView);
			web.lane = { state: "joining", join: join("v43", 9, [ready[0]!], "read") };
			web.targets[0] = first({ next: "v42", running: { version: "v42", since: ago(2), run: "v42" } });
			break;
		case "raw": web.entries[web.entries.indexOf(back)] = { ...back, why: { is: "red", raw: RAW, twice: true }, run: "raw", left: { others: 0 } }; break;
		case "failed":
			web.entries = [entry(8, T.step, "checkout", "merged", 15, { version: "v41", run: "checkout", why: { is: "readback", text: said("換上 v41 以後，結帳頁打不開", "with v41 the checkout page does not open") } }), entry(7, T.fee, "fee", "merged", 15, { version: "v41" }), entry(6, T.phone, "help", "merged", 15, { version: "v41" }), ...joining, ...ready, back];
			web.versions = [version(41, 15, [[8, T.step], [7, T.fee], [6, T.phone]], { live: [], failed: [{ target: "test", at: ago(9), why: { is: "readback" }, run: "checkout", undoneTo: "v40" }] }), version(40, 300, [[5, T.cart]], { customersWithout: 5 }), v39, v38];
			web.targets[0] = first({ now: { version: "v40", commit: "99ab31c0", at: ago(8) } });
			break;
		case "places-wait":
			web.targets = [first({ next: "v42", running: { version: "v42", since: ago(2), run: "v42" } }), { target: "trial", name: said("試用站", "Trial site"), kind: "after", after: "test", now: { version: "v41", commit: "4f1c2a9d", at: ago(12) }, next: "v42", waits: true }, { target: "show", name: said("展示站", "Show site"), kind: "after", after: "test", now: { version: "v40", commit: "99ab31c0", at: ago(1500) }, next: "v41", notNow: { line: "demo in use until 16:00", since: ago(30), again: now + 15 * MIN } }, ...asking(5)];
			break;
		case "first": case "asked": Object.assign(web, { entries: [], versions: [], targets: [], older: 0, lane: { state: "idle" }, onAt: ago(3), on: state === "asked" ? "asked" : "on" }); break;
		case "none": Object.assign(web, { entries: [], lane: { state: "idle" } }); break;
		case "no-target": {
			const one = entry(31, said("按鈕多一種大小", "One more size of button"), "login", "joining", 25);
			ship.repos.unshift(view("ui-kit", shop, { entries: [one], lane: { state: "joining", join: { ...join("v8", 3, [one]), steps: join("v8", 3, [one]).steps.filter((s) => s.is !== "deploy") } }, older: 2, versions: [version(7, 180, [[30, said("日期欄位可以打字", "Type into a date field")], [29, said("表格標題固定在上面", "A table's head stays in place")]], { live: [] }), version(6, 1338, [[28, said("顏色對比調高", "More contrast")]], { live: [] }), version(5, 2900, [[27, said("圖示改成同一套", "One set of icons")], [26, said("關閉鈕變大", "A larger close button")]], { live: [] })] }));
			break;
		}
		case "unread": ship.repos.unshift(view("blog", shop, { found: { gate: [], targets: [] }, targets: [{ ...first(), target: "live", name: said("正式站", "Live site"), now: { version: "v12", commit: "0d93ee10", at: ago(40) }, unread: true }], versions: [version(12, 40, [[14, said("文章可以排時間發布", "Publish a post at a set time")], [13, said("留言先審再出現", "Comments are read before they show")]], { noTests: true, live: [{ target: "live", at: ago(40) }] }), version(11, 1685, [[12, said("首頁文章改成兩欄", "Two columns at the front")]], { noTests: true, live: [{ target: "live", at: ago(1685) }] })] })); break;
		case "long": case "closed": {
			const more = [LONG(), T.login, T.round, T.dates, said("生日禮改成自動寄送", "Birthday gifts go out by themselves"), said("商品頁的尺寸表", "A table of sizes"), said("地址自動帶出郵遞區號", "The postcode fills itself in"), said("缺貨時可以留 email", "Leave an address when it is sold out"), said("圖片載入更快", "Pictures load sooner"), said("後台可以改公告", "Edit the notice"), said("退貨原因多兩項", "Two more reasons to return"), said("發票寄送失敗會重寄", "An invoice that failed is sent again"), said("滿額免運的提示", "A hint at free shipping"), said("深色模式的對比", "Contrast in dark mode"), said("信用卡過期提醒", "A card that expires soon"), said("首頁輪播可以暫停", "The pictures at the front can pause")];
			const since = [360, 300, 300, 240, 240, 180, 180, 180, 120, 120, 120, 60, 60, 48, 40, 31], who = Object.keys(MAINS()) as Main[], sixteen = more.map((t, i) => entry(10 + i, t, who[i % who.length], "joining", since[i]!, i ? {} : { owner: { ...owner("checkout"), closed: true }, note: said("後台的訂單列表也會多一欄「拆單」", "The list of orders gets a column for it too"), undo: said("換回前一版就好", "the version before is enough") }));
			web.entries = [...sixteen, entry(26, T.dates, "orders", "ready", 8, { waits: ["api #4"] }), entry(27, T.field, "members", "ready", 5, { alone: true })];
			web.lane.join = join("v42", 26, sixteen);
			web.targets = [first(), ...asking(12)];
			web.versions = [v41, v40, v39];
			break;
		}
		case "customers": web.targets = [first(), ...asking(12, (key) => (key === "tea" ? { hold: stop("hold", 200, { his: true, next: { is: "until", at: next(now, 1, 9) } }) } : {}))]; break;
		case "retest":
			web.entries = [...joining.map((e) => ({ ...e, state: "merged" as const, version: "v42" })), ...ready, back];
			web.lane = { state: "idle" };
			web.versions.unshift(version(42, 3, [[11, T.round], [10, T.login]], { live: [], unchecked: true }));
			break;
		case "later":
			web.entries = [...joining.map((e) => ({ ...e, state: "merged" as const, version: "v42" })), ...ready, back];
			Object.assign(web, { targetsLater: true, lane: { state: "idle" }, versions: [version(42, 3, [[11, T.round], [10, T.login]], { live: [] })], older: 0 });
			break;
		case "tags": {
			const named = (v: ShipVersionView, name: string): ShipVersionView => ({ ...v, id: name, name, entries: v.entries.map((e) => ({ ...e, place: e.place + 990 })), ...(v.inside ? { inside: "v1.24.0" } : {}) });
			for (const e of web.entries) e.place += 990;
			web.versions = [named(v41, "v1.24.0"), named(v40, "web@1.4.0"), named(v39, "v1.23.9"), named(v38, "v1.23.8")];
			for (const t of web.targets) t.now!.version = t.kind === "ask" ? "v1.23.8" : "v1.24.0";
			live.version = back.left!.version = "v1.24.0";
			web.lane.join!.version = "v1.25.0";
			break;
		}
		case "trains": Object.assign(web, { on: "off", entries: [], versions: [], targets: [] }); break;
	}
	return structuredClone(ship);
	function held(): Partial<ShipTargetView> { return { now: { version: "v40", commit: "99ab31c0", at: ago(900) }, next: "v42", hold: stop("twice", 20, { told: tower(), run: "held", why: { is: "twice", raw: "FAIL no answer after 10 min" } }) }; }
}

/** The plan that takes the place of `plan`: `web` has one more version. */
export function newerPlan(plan: ShipPlanView, now: number): ShipPlanView {
	const fresh = [{ id: "e10", title: said("登入頁改版", "New sign-in page"), fresh: true as const }, { id: "e11", title: said("運費四捨五入修正", "Shipping is rounded right"), fresh: true as const }];
	return { ...plan, id: `${plan.id}b`, at: now, instead: plan.id, steps: plan.steps.map((s) => (s.repo === "web" ? { ...s, to: "v42" } : s)), brings: plan.brings.map((b) => (b.repo === "web" ? { ...b, to: "v42", entries: [...b.entries.map(({ fresh: _, ...e }) => e), ...fresh] } : b)) };
}

export interface Reply { status: number; body: Record<string, unknown> }
/** The server's part: `undefined` is an answer that never comes. `changed` is told after each press that did something, for the snapshot. */
export function shipServer(state: ShipState, now: () => number, changed: (ship: ShipNet) => void = () => {}) {
	const ship = demoShip(state, now()), kept = new Map<string, Reply>();
	let trick = state === "lost" || state === "changed";
	const done = (text: string): Reply => ({ status: 200, body: { text } }), moved = (): Reply => ({ status: 409, body: { error: "changed", reason: said("內容已經換新了", "It has changed"), ship } });
	function act(path: string, body: Record<string, unknown>): Reply {
		const [, id, what] = path.split("/"), v = ship.repos.find((r) => r.id === id), plan = ship.plan;
		if (path === "ship/plan") {
			const made = demoShip("plan", now()).plan!;
			ship.plan = { ...made, id: `p${now()}`, at: now() };
			return done(said("計畫排好了，在等你看。", "The plan is ready and waits for you."));
		}
		if (path === "ship/answer") {
			if (!plan || plan.id !== body.id || plan.state !== "asking") return moved();
			plan.state = body.yes ? "running" : "no";
			if (body.yes) Object.assign(plan.steps[0]!, { state: "doing", at: now() });
			return done(body.yes ? said("開始上線了。", "It has started.") : said("這次不上線。", "Not this time."));
		}
		if (!v) return { status: 404, body: { error: "not_found", reason: said("找不到這個專案", "No such repository") } };
		if (what === "allow") {
			const mine = v.targets.filter((t) => t.yes?.id === body.id);
			if (!mine.length) return moved();
			for (const t of mine) delete t.yes;
			return done(said("答應了，接著就會部署。", "Allowed. It deploys next."));
		}
		const on = String(body.on), t = v.targets.find((x) => x.target === on);
		if (on !== "lane" && !t) return { status: 422, body: { error: "refused", reason: said("沒有這個地方", "No such place") } };
		if (what === "hold") {
			const stop: ShipStop = { why: { is: "hold" }, since: now(), his: true, next: { is: "press" } };
			if (t) t.hold = stop;
			else v.lane = { ...v.lane, state: "stopped", stop };
			return done(t ? said(`${t.name} 先不換新版。`, `${t.name} takes no new version.`) : said("先不再開始新的合併。", "No new merge starts."));
		}
		const since = t ? t.hold?.since : v.lane.state === "stopped" ? v.lane.stop?.since : undefined;
		if (since === undefined || since !== body.since) return moved();
		if (t) delete t.hold;
		else v.lane = { state: v.lane.join ? "joining" : "idle", ...(v.lane.join ? { join: v.lane.join } : {}) };
		return done(said("繼續了。", "It goes on."));
	}
	function answer(path: string, body?: Record<string, unknown>): Reply | undefined {
		if (!body) {
			const run = path.split("/")[3]!, lines = LOGS[run];
			return { status: 200, body: { run, lines: lines ?? [] } satisfies ShipLog as unknown as Reply["body"] };
		}
		const press = String(body.press), same = kept.get(press);
		if (same) return same;
		if (state === "refused") return { status: 422, body: { error: "refused", reason: said("這版 sb 還不會部署到這些地方。", "This sb does not deploy to these places yet.") } };
		if (trick && state === "changed" && ship.plan) (trick = false), (ship.plan = newerPlan(ship.plan, now()));
		const reply = act(path, body), home = ship.repos.find((r) => r.id === path.split("/")[1]);
		if (reply.status === 200 && home) home.readAt = now();
		kept.set(press, structuredClone(reply));
		changed(ship);
		if (trick && state === "lost") return void (trick = false);
		return reply;
	}
	/** What is sent is a copy, as over a wire. */
	return { ship, answer: (path: string, body?: Record<string, unknown>) => structuredClone(answer(path, body)) };
}

/** The shop's agents, each at rest or at work as the list shows it. */
export function shipBases(now: number): Base[] {
	const names = MAINS(), at = (h: number, m = 0) => ((d) => (d.setHours(h, m, 0, 0), d.getTime() > now ? d.getTime() : d.getTime() + DAY))(new Date(now));
	const main = (key: Main, mark: Unit["mark"], rest?: Rest, subs = 0): Unit => ({ id: `ship/${key}`, key: `ship/${key}`, control: true, name: names[key], role: "main", mark, ...(rest ? { rest } : {}), ...(mark === "done" ? { since: now - 15 * MIN } : {}), subs: Array.from({ length: subs }, (_, i): Unit => ({ id: `ship/${key}/${i}`, key: `ship/${key}/${i}`, control: true, name: `${key}-${i + 1}`, role: "subagent", mark: "working", subs: [] })) });
	const base = (id: string, label: string, mark: Base["mark"], units: Unit[], towered = true): Base => ({ id, label, mark, tower: towered ? { name: said(`塔台 · ${label}`, `tower · ${label}`), mark, key: id === "wshop" ? "ship/tower" : `${id}/tower`, control: true, subs: [] } : null, outposts: [], outside: [], tabs: [{ id: `${id}:t1`, label: "work", units }] });
	return [
		base("wshop", said("小森網站", "Komori Web"), "idle", [main("login", "idle", { why: "wait", who: "web" }), main("orders", "idle", { why: "wait", who: "api" }, 2), main("members", "idle", { why: "wake", at: at(15, 30) }), main("checkout", "done"), main("filter", "working", undefined, 1), main("points", "idle", { why: "wake", at: at(16) })]),
		base("wapi", said("小森 API", "Komori API"), "working", [main("pay", "working"), main("stock", "idle", { why: "line", who: said("測試機", "test machine"), n: 3 })]),
		{ ...base("wstore", said("小森倉庫", "Komori Store"), "idle", []), tabs: [{ id: "wstore:t1", label: "work", units: [{ ...main("cart", "working"), id: "ship/pick", key: "ship/pick", name: said("揀貨單改版", "pick-list") }] }] },
	];
}

/** `?ship=<state>` puts the shop and its lists on the demo net and answers `api/ship…`. */
export function shipFromUrl(net: Net, change: (edit: (net: Net) => void) => void, search = location.search) {
	const params = new URLSearchParams(search), asked = params.get("ship");
	if (asked === null) return;
	const state = (SHIP_STATES as readonly string[]).includes(asked) ? (asked as ShipState) : "page", send = (ship: ShipNet) => change((n) => void (n.ship = structuredClone(ship))), server = shipServer(state, Date.now, send);
	net.ship = structuredClone(server.ship);
	net.bases.unshift(...shipBases(Date.now()).map((b) => (state === "nobody" && b.id === "wshop" ? { ...b, tower: null } : b)));
	if (state === "plan-changed") setTimeout(() => ((server.ship.plan = newerPlan(server.ship.plan!, Date.now())), send(server.ship)), 4000);
	if (state === "offline") setTimeout(() => { // the page is told that sb is gone, and stays so
		const body = document.body, off = () => body.dataset.stale !== "true" && (body.dataset.stale = "true");
		off();
		new MutationObserver(off).observe(body, { attributes: true, attributeFilter: ["data-stale"] });
	}, 1500);
	const piece = params.get("piece"), open = params.has("open") || piece !== null;
	if (open) setTimeout(() => {
		const find = (key: string, value: string) => [...document.querySelectorAll<HTMLElement>(`[data-${key}]`)].find((x) => x.getAttribute(`data-${key}`) === value);
		(find("key", `ship:${server.ship.repos[0]!.id}`)?.querySelector<HTMLElement>(".ade-go") ?? find("ship", server.ship.repos[0]!.id))?.click();
		if (piece) setTimeout(() => find("focus", `row:${piece}`)?.click() ?? (piece === "lane" && find("focus", "head:joining")?.click()), 1200);
	}, 2000);
	const real = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		const path = /api\/(ship\/.*)$/.exec(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)?.[1];
		if (!path) return real(input, init);
		await new Promise((done) => setTimeout(done, 300));
		const reply = server.answer(path.split("/").map(decodeURIComponent).join("/"), init?.body ? JSON.parse(String(init.body)) : undefined);
		if (!reply) throw new TypeError("Failed to fetch");
		return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } });
	};
}
