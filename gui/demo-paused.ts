import type { Away, AwayLook, AwayRow } from "../src/contracts/pause.ts";
import type { Net } from "../src/contracts/snapshot.ts";
import { pauseAway, pauseLook } from "../tests/pause-samples.ts";
import { getLocale } from "./paraglide/runtime.js";

// Paused work in the demo (`?ade&paused=<state>`): the made-up rows of tests/pause-samples.ts and a server's answers to its presses and looks (src/contracts/pause.ts). `&pane` opens the pane, `&piece=<session>` one of them in it.

export const PAUSE_STATES = ["all", "none", "one", "long", "failed", "stopping", "waking", "room", "refused", "lost", "offline", "many"] as const;
export type PauseState = (typeof PAUSE_STATES)[number];
const HOUR = 3_600_000, DAY = 24 * HOUR;
const say = (zh: string, en: string) => (getLocale() === "zh-TW" ? zh : en);
/** The samples' words in the page's language. */
function words(text: string): string {
	const zh: Record<string, string> = {
		"Tab manager": "分頁管理", "Scroll position": "清單更新後捲動位置會跑掉", "Slow save files": "存檔讀取變慢", "Home page screenshots": "首頁截圖比對", "Convert old save files": "舊存檔轉成新格式", "Nightly dependency check": "每晚檢查一次相依套件",
		"Front end tests": "前端測試", "Search index": "搜尋索引", "Price table": "價目表", "Logo colours": "標誌顏色", "Login text": "登入頁文字",
		"Move the tab list": "搬分頁清單", "Keep the scroll position": "保留捲動位置", "Wait for save format 2": "等存檔格式第二版", "Compare the screenshots": "比對截圖", "Save format 2 (+1)": "存檔格式第二版（另有 1 件）", "Save format 2": "存檔格式第二版",
		"The nightly check — fixed date; no preceding work linked.": "每晚的檢查，日期固定", "The test window": "測試的時段", "Build the index": "建索引", "Check the price table": "核對價目表", "The colour of the logo": "標誌的顏色",
		"W7 · Which blue?": "W7 · 要哪一種藍？", "not before the demo": "展示前不要動", "Workspace wA is not open any more": "工作區 wA 已經不在了", "Update the packer": "壓縮套件更新", "The old files load. The new format is next.": "舊存檔讀得進來了，接下來是新格式。",
		"Measure the load": "量讀取時間", "Convert to format 2": "轉成第二版格式",
	};
	return getLocale() === "zh-TW" ? (zh[text] ?? text) : text;
}
const local = (row: AwayRow): AwayRow => ({ ...row, workspace: "w1", name: words(row.name), why: words(row.why), ...(row.need ? { need: words(row.need) } : {}), ...(row.error ? { error: words(row.error) } : {}),
	...(row.condition?.on ? { condition: { ...row.condition, on: row.condition.on.map(words) } } : {}), ...(row.hold?.why ? { hold: { ...row.hold, why: words(row.hold.why) } } : {}) });
const ONE: Partial<Record<PauseState, string>> = { one: "sample-link", long: "sample-long", failed: "sample-failed", stopping: "sample-stopping", waking: "sample-waking", room: "sample-room" };

/** Thirty of them, with long names. */
function many(rows: AwayRow[], now: number): AwayRow[] {
	const long = say("把舊版的匯出工具搬到新的工作流程，順便整理一路上發現的相依問題", "Move the old export tool to the new pipeline, and sort out the dependency problems found on the way");
	return Array.from({ length: 30 }, (_, i) => {
		const of = rows[i % rows.length]!;
		return { ...of, session: i < rows.length ? of.session : `${of.session}-${i}`, name: i % 3 === 0 ? `${long} ${i + 1}` : of.name, since: of.since - Math.floor(i / rows.length) * DAY, state: i < rows.length ? of.state : "waits", ...(of.condition?.by === "work" ? { condition: { ...of.condition, on: [long] } } : {}) };
	});
}
export function demoAway(state: PauseState, now: number): Away {
	const all = pauseAway(now), needs = all.needs.map(local), rows = all.rows.map(local), closed = all.closed.map((c) => ({ ...c, workspace: "w1", name: words(c.name) }));
	if (state === "none") return { needs: [], rows: [], closed: [], room: 0 };
	if (state === "many") return { needs, rows: many([...rows, ...needs], now).filter((r) => !needs.some((n) => n.session === r.session)), closed, room: 1 };
	const only = ONE[state], pick = (list: AwayRow[]) => (only ? list.filter((r) => r.session === only) : list);
	return { needs: pick(needs), rows: pick(rows), closed, room: all.room, next: all.next! };
}

type Reply = { status: number; body: Record<string, unknown> };
/** A server of the demo's: `away` changes as the presses are taken. No reply: the answer never comes. */
export function pauseServer(state: PauseState, now: () => number) {
	const away = demoAway(state, now());
	const find = (session: unknown) => [...away.needs, ...away.rows].find((r) => r.session === session);
	const refused = (why: string): Reply => ({ status: 409, body: { error: "refused", reason: "sb refused it", why } });
	function look(row: AwayRow): AwayLook {
		const of = pauseLook(now()), long = row.session.startsWith("sample-long");
		if (!long) return { ...row, file: of.file, waits: [], todos: [], answer: words("The old files load. The new format is next.") };
		return { ...of, ...row, hold: { ...row.hold!, met: of.hold!.met!.map((x) => ({ ...x, ...(x.name ? { name: words(x.name) } : {}) })) }, file: of.file, waits: of.waits, waitsFor: of.waitsFor!.map((w) => ({ ...w, name: words(w.name!) })), answer: words(of.answer!), todos: of.todos.map((t) => ({ ...t, subject: words(t.subject) })), mail: 1 };
	}
	function answer(path: string, body: Record<string, unknown> = {}): Reply | undefined {
		const row = find(body.session);
		if (path === "board/look") return row ? { status: 200, body: { look: look(row) } } : refused("gone");
		if (state === "lost") return undefined;
		if (state === "refused") return refused("busy");
		if (!row) return refused("gone");
		if (path === "board/wake") {
			row.status = "wake";
			return { status: 200, body: { accepted: true, status: "asked" } };
		}
		if (path === "board/keep") {
			row.state = "waits";
			if (away.needs.includes(row)) (away.needs.splice(away.needs.indexOf(row), 1), away.rows.unshift(row));
			return { status: 200, body: { accepted: true } };
		}
		if (path !== "board/pause") return { status: 404, body: { error: "not_found" } };
		const at = now(), until = typeof body.until === "number" ? body.until : undefined, hold = { at, due: row.hold?.due ?? row.until, ...(until === undefined ? {} : { until }) };
		Object.assign(row, { hold, by: "boss", since: at, until: until ?? at + 30 * DAY });
		if (until === undefined) delete row.condition;
		else row.condition = { by: "time", until };
		return { status: 200, body: { accepted: true, hold } };
	}
	return { away, answer };
}

export function pausedFromUrl(net: Net, change: (edit: (net: Net) => void) => void, drop: () => void, search = location.search) {
	const query = new URLSearchParams(search), asked = query.get("paused");
	if (asked === null) return;
	const state = (PAUSE_STATES as readonly string[]).includes(asked) ? (asked as PauseState) : "all", server = pauseServer(state, Date.now);
	net.away = structuredClone(server.away);
	const real = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		const path = /api\/(board\/(?:wake|keep|pause|look))$/.exec(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)?.[1];
		if (!path) return real(input, init);
		await new Promise((done) => setTimeout(done, 500));
		const reply = server.answer(path, JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
		if (!reply) throw new TypeError("no answer");
		if (reply.status < 400 && path !== "board/look") setTimeout(() => change((n) => void (n.away = structuredClone(server.away))), 700);
		return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } });
	};
	if (state === "offline") setTimeout(drop, 2500);
	// The door is pressed, and the asked row, as soon as they stand.
	const piece = query.get("piece");
	if (!query.has("pane") && !piece) return;
	let opened = false;
	const wait = setInterval(() => {
		const door = document.querySelector<HTMLElement>(".pz-door");
		if (!door) return;
		if (!opened) (opened = true, door.getAttribute("aria-pressed") === "true" || door.click());
		if (!piece) return clearInterval(wait);
		const name = document.querySelector<HTMLElement>(`.pz-row[data-session="${CSS.escape(piece)}"] .pz-name`);
		if (name) (name.click(), clearInterval(wait));
	}, 200);
}
