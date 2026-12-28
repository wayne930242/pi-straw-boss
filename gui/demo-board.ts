import type { Plan } from "../src/boardplan.ts";
import type { BoardViewRow } from "../src/boardview.ts";
import type { Todo } from "../src/items.ts";
import type { Net, Unit } from "../src/contracts/snapshot.ts";
import { getLocale } from "./paraglide/runtime.js";

const MIN = 60_000, said = (zh: string, en: string) => (getLocale() === "en" ? en : zh);
const unit = (key: string, name: string, role: Unit["role"], mark: Unit["mark"]): Unit => ({ id: key, key, control: true, name, role, mark, note: undefined, subs: [] });

/** The plan of api-fix's auto line (`?board`, gui/plangraph.ts): a fix in progress, three checks that fan out from it to workers, their merge, the boss's sign-off it waits on until 14:00, and the changelog after it; beside them a question that waits on finance. */
export function demoPlan(now: number): Plan {
	const at = (days: number, hour: number) => { const d = new Date(now); d.setDate(d.getDate() + days); d.setHours(hour, 0, 0, 0); return d.toISOString(); };
	return { graph: "fan-out/fan-in", nodes: [
		{ id: 3, t: said("稅前進位修正", "Fix the rounding before tax"), status: "in_progress", owner: "api-fix" },
		{ id: 4, t: said("退款情境測試", "Credit-note regression test"), status: "pending", owner: "worker-api", agent: "bd-kid-api", after: [3] },
		{ id: 5, t: said("發票 PDF 金額核對", "Check the invoice PDF totals"), status: "pending", owner: "worker-web", agent: "bd-kid-web", after: [3] },
		{ id: 6, t: said("帳本匯出核對", "Check the ledger export"), status: "pending", owner: "worker-db", agent: "bd-kid-db", after: [3] },
		{ id: 7, t: said("合併三項檢查", "Merge the three checks"), status: "pending", after: [4, 5, 6] },
		{ id: 8, t: said("老闆簽核上線", "Boss signs off the release"), status: "pending", after: [7], wait: { on: said("老闆", "boss"), until: at(0, 14) } },
		{ id: 9, t: said("更新 changelog", "Update the changelog"), status: "pending", after: [8] },
		{ id: 10, t: said("問財務新的進位規則", "Ask finance about the new rounding rule"), status: "pending", wait: { on: said("財務", "finance"), until: at(1, 10) } },
	] };
}
/** `?plan`: a session page's todo list carries the same plan (owners, blockers, defers), so its todo box draws the graph with the checklist folded under it; the finished todos keep their points, anchor, and last run there. */
export function demoTodos(): Todo[] | undefined {
	if (!new URLSearchParams(location.search).has("plan")) return undefined;
	const run = (command: string, sha: string): Todo["evidence"] => ({ command, result: "pass", sha, at: new Date(Date.now() - 40 * 60_000).toISOString() }), done: Todo[] = [{ id: 1, subject: said("找出進位的位置", "Find where the rounding happens"), status: "completed", points: 1, anchor: said("找到進位的函式", "the rounding call is found"), evidence: run("rg -n round src/ledger", "3f1c2aa") }, { id: 2, subject: said("重現錯誤", "Reproduce the error"), status: "completed", points: 2, anchor: said("紅燈測試重現 0.01 誤差", "a red test shows the 0.01 drift"), evidence: run("npm test -- ledger", "8d04e1b") }];
	return [...done, ...demoPlan(Date.now()).nodes.map((n): Todo => ({ id: n.id, subject: n.t, status: n.status, ...(n.owner ? { owner: n.owner } : {}), ...(n.agent ? { agent: n.agent } : {}), ...(n.after ? { blockedBy: n.after } : {}), ...(n.wait?.on ? { waitsOn: n.wait.on } : {}), ...(n.wait?.until ? { until: n.wait.until } : {}), graph: "fan-out/fan-in" }))];
}

export function boardRows(now: number): BoardViewRow[] {
	const row = (session: string, workspace: string, tab: string, main: string, state: string, over: Partial<BoardViewRow> = {}): BoardViewRow => ({ session, workspace, tab, main, state, items: [], ...over });
	return [
		row("bd-work", "Board Alpha", "api", "api-fix", "working", { now: said("api-fix：修正稅前進位", "api-fix: Fixing the rounding before tax"), src: "todo", count: { done: 2, total: 10 }, plan: demoPlan(now), updated: now - 3 * MIN, items: [{ t: said("找出進位的位置", "Find where the rounding happens"), done: true }, { t: said("稅前進位修正", "Fix the rounding before tax"), done: true }, { t: said("退款情境測試", "Credit-note regression test"), done: false }, { t: said("更新 changelog", "Update the changelog"), done: false }] }),
		row("bd-long", "Board Alpha", "api", "docs-pass", "working", { now: said("正在逐頁檢查整份文件：", "Going through the whole manual page by page: ") + said("安裝、設定、疑難排解、發佈流程、每個指令的範例與輸出、各平台的差異、升級指引、已知問題與對應的暫行辦法，然後再回頭核對每個章節的連結與目錄是否一致，最後把改動整理成一份給審稿人看的摘要。", "install, setup, troubleshooting, the release flow, an example and the output for every command, the differences between platforms, upgrade notes, the known problems and their workarounds, then back to check that every section's links and the table of contents agree, and last a summary of the changes for the reviewer to read."), src: "set", updated: now - 9 * MIN }),
		row("bd-idle", "Board Alpha", "web", "web-polish", "idle", { now: said("等圖檔改完再接著做首頁", "Waiting for the images before the home page"), src: "set", updated: now - 5 * 60 * MIN, stale: true }),
		row("bd-bare", "Board Alpha", "web", "web-new", "idle"),
		row("bd-markup", "Board Beta", "mobile", "mobile-spike", "working", { now: "<img src=x onerror=alert(1)> **not bold** [not a link](https://example.com)", src: "set", updated: now - 40_000 }),
		{ ...row("bd-train", "Board Beta", "trains", "train 1109a", "working", { now: said("第二輪：unit 測試跑到一半", "Round 2: the unit tests are half way"), src: "set", updated: now - 2 * MIN }), role: "train" },
		row("bd-ended", "", "", "old-main", "ended", { now: said("上線檢查做完了", "The launch check is done"), src: "todo", updated: now - 26 * 60 * MIN, count: { done: 5, total: 5 } }),
		row("bd-open", "", "", "web-helper", "ended", { now: said("改當聊天者，不再是 main", "Became a chatter, no longer a main"), src: "set", updated: now - 7 * 60 * MIN, open: true }),
	];
}

/** `?board` puts the board and the units of its live rows on the demo net, and answers the page's act (Ask progress) through `fetch` without a server. `update` is the fixture's seam for a change of the net (unused since Clear went). */
export function boardFromUrl(net: Net, now: number, _update: (change: (n: Net) => void) => void): void {
	const mode = new URLSearchParams(location.search).get("board");
	if (mode === null) return;
	const rows = boardRows(now), mark = (r: BoardViewRow) => (r.state === "working" ? "working" : "idle") as Unit["mark"];
	const base = (id: string, label: string, tab: string, keys: string[]) => ({ id, label, mark: "working" as const, tower: null, tabs: [{ id: `${id}:${tab}`, label: tab, units: keys.map((k) => { const r = rows.find((x) => x.session === k)!; return unit(k, r.main, r.role ?? "main", mark(r)); }) }], outposts: [], outside: [] });
	net.bases.push(base("bw-alpha", "Board Alpha", "api", ["bd-work", "bd-long", "bd-idle", "bd-bare"]), base("bw-beta", "Board Beta", "mobile", ["bd-markup", "bd-train"]));
	// api-fix's plan names three workers: two run (their names open their sessions, Focus brings their panes forward), worker-db has left the net, so its node reads gone.
	net.bases[net.bases.length - 2]!.tabs[0]!.units[0]!.subs.push(unit("bd-kid-api", "worker-api", "subagent", "working"), unit("bd-kid-web", "worker-web", "subagent", "idle"));
	const zero = { points: 0, ready: 0, units: [] };
	Object.assign(rows[0]!, { points: 6, ready: 5, units: ["api-build", "web-test", "db-check"].map((name) => ({ name, points: 2 })) });
	Object.assign(rows[1]!, zero, { paused: "quota", pausedUntil: now + 40 * MIN });
	for (const r of [rows[2]!, rows[3]!, rows[4]!]) Object.assign(r, zero);
	rows[3]!.snoozes = [{ at: now - 5 * MIN, why: said("等列車把 API 合進去", "waits for the API to land"), until: now + 6 * 60 * MIN, watch: "train 1109a" }, { at: now - 5 * MIN, why: said("圖檔還沒到", "the images are not in"), until: now + 25 * MIN, todo: 4 }]; // its stale reminder snoozed (docs/specs/2026-11-28-stale-snooze.md)
	rows[1]!.claims = { todos: 3, since: now - 6.4 * 24 * 60 * MIN, unknown: 1 }; rows[2]!.claims = { todos: 1, since: now - 2.2 * 24 * 60 * MIN }; rows[4]!.claims = { older: true }; // claimed work that stands still (docs/specs/2026-12-24-claims.md)
	if (mode === "pool") net.pool = [
		{ id: "p_k3f7qa2bcd", project: "Harbor API", state: "open", kind: "once", subject: said("複核跨月結帳的進位差額", "Check month-end rounding"), points: 3, until: now + 19 * 60 * MIN, after: 3 },
		{ id: "p_yeabcd3z4x", project: "Lighthouse Web", state: "open", kind: "once", subject: said("補齊退款測試案例", "Add refund test cases"), points: 1, after: 2 },
		{ id: "p_nwy4r56zuq", project: "Orchard Data", state: "claimed", kind: "standing", subject: said("核對每日匯入的訂單筆數", "Check daily order counts"), points: 2, holder: "01c9a2b3", due: now + 27 * 60 * MIN },
	];
	const HOUR = 60 * MIN, asleep = (n: number, name: string, project: string, why: string, status: "waiting" | "red" = "waiting") => ({ kind: "parked" as const, state: "waits" as const, session: `bd-away-${n}`, name, project, workspace: "wA", since: now - 5 * HOUR, why, until: now + n * HOUR, status });
	if (mode === "away") net.away = { needs: [], room: 1, next: now + 2 * HOUR, rows: [asleep(1, "refund-tests", "Harbor API", said("等 CI 跑完", "CI to finish"), "red"), asleep(2, "month-end", "Harbor API", said("等週一的匯出檔", "Monday's export")), asleep(30, "order-import", "Orchard Data", said("等資料商補件", "the supplier's file"))],
		closed: [{ kind: "closed", session: "bd-away-9", name: "login-copy", project: "Lighthouse Web", workspace: "wA", why: "", at: now - 20 * HOUR }] };
	net.capacity = { points: 6, ...(mode === "unset" ? {} : { budget: 20, underMinutes: 12 }), load1: 0.24, cores: 8, ready: 5, paused: 1 };
	net.link?.allies.push({ id: "t/box01", team: "t", teamName: "Harbor", device: "box01", short: "b01", label: "Box 01", online: false, workspace: null, tower: "unknown", tabs: [] });
	net.board = rows;
	const real = globalThis.fetch, json = (body: object) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
	globalThis.fetch = async (input, init) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		if (/api\/sessions\/bd-[^/]+\/input$/.test(url)) return json({ accepted: true, woke: true });
		if (/api\/board\/(look|wake)$/.test(url)) return json({ accepted: true, look: { kind: "parked", session: "bd-away-2", name: "month-end", project: "Harbor API", workspace: "wA", why: "", since: now, file: "~/.pi/agent/sessions/demo.jsonl", waits: ["ticket:HB-12"], todos: [{ id: 1, subject: said("比對上月總額", "Compare last month's totals"), status: "completed" }, { id: 2, subject: said("核對新的匯出檔", "Check the new export"), status: "pending" }], answer: said("上月總額已對完，差額是 0。剩下的要等週一的匯出檔。", "Last month's totals match. The rest needs Monday's export.") } });
		return real(input, init);
	};
}
