import type { Net } from "../src/contracts/snapshot.ts";
import type { EntryView, LineView, LinesView } from "../src/lineview.ts";
import { getLocale } from "./paraglide/runtime.js";

// The resource lines of the demo (`?lines=<state>`, `&roster` opens the roster): invented work on invented machines, in each state the roster shows, and an answer to the boss's acts without a server.

const MIN = 60_000, said = (zh: string, en: string) => (getLocale() === "zh-TW" ? zh : en);
export const LINE_STATES = ["empty", "one", "busy", "paused", "over", "long"] as const;
export type LineState = (typeof LINE_STATES)[number];
const UNITS = [["a1", "billing-main"], ["a3", "ops-main"], ["b1", "checkout-main"], ["c1", "etl-main"], ["d1", "quarry-scout"]] as const;
let n = 0;
const entry = (now: number, unit: number, what: string, low: number, high: number, over: Partial<EntryView> = {}): EntryView => {
	const [session, name] = UNITS[unit % UNITS.length]!;
	return { id: (0xd3300000 + n++).toString(16), what, session, name, kind: "command", state: "waiting", tier: "normal", est: { low: low * MIN, high: high * MIN }, cap: high * 1.5 * MIN, queuedAt: now - 5 * MIN, ...over };
};
const line = (name: string, over: Partial<LineView> = {}): LineView => ({ line: name, width: 1, holders: [], waiters: [], related: [], past: [], ...over });
const held = (e: EntryView, now: number, ago: number): LineView["holders"][number] => ({ k: 1, entry: { ...e, state: "held", startedAt: now - ago * MIN } });

export function demoLines(state: LineState, now: number): LinesView {
	n = 0;
	const uat = entry(now, 0, said("帳務結算完整驗收", "Billing close, full acceptance"), 20, 35, { title: said("月結進位差額要對得起來", "Month-end rounding must add up") }), smoke = entry(now, 2, said("結帳頁冒煙測試", "Checkout smoke test"), 5, 8, { urgent: said("客戶付不了款", "customers cannot pay"), tier: "urgent" });
	const load = entry(now, 3, said("匯入十一月訂單", "Load the November orders"), 30, 45, { kind: "join" }), check = entry(now, 1, said("升級前備份檢查", "Backup check before the upgrade"), 10, 15);
	const last: LineView["past"] = [{ id: "e1", what: said("發票匯出比對", "Invoice export compare"), est: { low: 10 * MIN, high: 15 * MIN }, end: "done", ms: 13 * MIN, at: now - 13 * MIN }, { id: "e2", what: said("退款流程測試", "Refund flow test"), est: { low: 10 * MIN, high: 20 * MIN }, end: "failed", ms: 26 * MIN, at: now - 40 * MIN }, { id: "e3", what: said("夜間壓力測試", "Nightly stress run"), est: { low: 30 * MIN, high: 40 * MIN }, end: "cap", ms: 60 * MIN, at: now - 110 * MIN }];
	const heavy = { inForce: 3, holders: [{ id: "h1", session: "b1", name: "checkout-main", label: "web vitest", since: now - 3 * MIN }, { id: "h2", session: "a1", name: "billing-main", label: "api dotnet build", since: now - 7 * MIN }], waiters: [{ id: "h3", session: "c1", name: "etl-main", label: "etl pytest", since: now - 2 * MIN }] };
	if (state === "empty") return { lines: [], heavy: { inForce: 4, holders: [], waiters: [] } };
	const box2 = line("box2", { holders: [held(uat, now, 12)], waiters: [{ entry: smoke }, { entry: load }, { entry: check }], past: last });
	if (state === "one") return { lines: [box2] };
	if (state === "paused") return { lines: [
		{ ...box2, pause: { why: said("磁碟更換中", "the disk is being swapped"), until: now + 42 * MIN, at: now - 8 * MIN, boss: true } },
		line("test-db", { pause: { why: said("等備份還原確認", "until the restored backup is checked"), at: now - 55 * MIN }, waiters: [{ entry: entry(now, 2, said("訂單結構變更演練", "Order schema rehearsal"), 10, 20) }] }),
	], heavy };
	if (state === "over") return { lines: [
		line("test-db", { holders: [held({ ...load, cap: 60 * MIN, asked: now - 9 * MIN }, now, 71)], waiters: [{ entry: check }, { entry: smoke }], past: last }),
		line("box2", { holders: [held(uat, now, 41)], waiters: [{ entry: entry(now, 4, said("採石場資料盤點", "Quarry data count"), 10, 15) }] }),
	], heavy };
	const busy: LineView[] = [
		line("box2", { holders: [held({ ...uat, carries: ["d33000aa"] }, now, 12)], past: last, waiters: [
			{ entry: smoke }, { entry: { ...check, pin: { at: now, before: load.id, by: "boss" } } }, { entry: load },
			{ entry: { ...entry(now, 0, said("帳務報表快照", "Billing report snapshots"), 4, 6), id: "d33000aa", with: uat.id }, carried: true }, { entry: entry(now, 4, said("採石場資料盤點", "Quarry data count"), 10, 15, { after: { at: now + 5 * 60 * MIN } }), unmet: true },
		] }),
		line("test-db", { width: 2, holders: [held(entry(now, 1, said("連線設定演練", "Connection settings rehearsal"), 10, 15, { kind: "join" }), now, 17)], waiters: [], past: [] }), line("ci-runner"),
	];
	busy[0]!.related = [{ a: load.id, b: check.id, names: ["orders-2026-11"] }];
	if (state === "busy") return { lines: busy, heavy };
	const jobs = [said("產線報工畫面在平板直向與橫向的完整驗收，含離線後重新連線與重複送出的處理", "Full acceptance of shop-floor reporting on a tablet, portrait and landscape, with reconnecting after an outage and repeated submits"), said("月結", "Month-end"), said("把所有舊版匯出檔重新產生並逐欄比對", "Regenerate every legacy export and compare it column by column")];
	const many = Array.from({ length: 12 }, (_, i) => ({ entry: entry(now, i, `${jobs[i % 3]!} ${i + 1}`, 5 + i, 10 + 2 * i, i === 1 ? { title: jobs[0]! } : {}) }));
	return { lines: [line("staging-windows-build-server-02", { holders: [held(entry(now, 0, jobs[0]!, 30, 50, { title: jobs[2]! }), now, 38)], waiters: many }), ...busy], heavy };
}

/** `?lines=<state>` (a missing or unknown state is `busy`) puts the lines on the demo net and answers `api/line/*`; `&roster` opens the roster a moment after the page starts. */
export function linesFromUrl(net: Net, now: number, update: (change: (n: Net) => void) => void): void {
	const params = new URLSearchParams(location.search), asked = params.get("lines");
	if (asked === null) return;
	net.lines = demoLines((LINE_STATES as readonly string[]).includes(asked) ? (asked as LineState) : "busy", now);
	const real = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		const op = /api\/line\/(\w+)$/.exec(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)?.[1];
		if (!op) return real(input, init);
		const body = JSON.parse(String(init?.body)) as { line: string; entry?: string; before?: string; first?: true; why?: string; minutes?: number };
		update((x) => acted(x.lines!.lines.find((l) => l.line === body.line)!, op, body, Date.now()));
		return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
	};
	if (params.has("roster")) setTimeout(() => document.getElementById("roster-open")?.click(), 1200);
}
function acted(l: LineView, op: string, b: { entry?: string; before?: string; first?: true; why?: string; minutes?: number }, now: number) {
	if (op === "pause") l.pause = { why: b.why ?? "", at: now, boss: true, ...(b.minutes ? { until: now + b.minutes * MIN } : {}) };
	if (op === "resume") delete l.pause;
	if (op === "stop") l.holders = l.holders.filter((x) => x.entry?.id !== b.entry);
	const at = l.waiters.findIndex((w) => w.entry.id === b.entry);
	if (at < 0 || (op !== "move" && op !== "drop")) return;
	const [w] = l.waiters.splice(at, 1);
	if (op === "move") l.waiters.splice(b.first ? 0 : l.waiters.findIndex((x) => x.entry.id === b.before), 0, w!);
}
