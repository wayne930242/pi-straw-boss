import type { MachineGroup, MachineView, MachinesView, SentRecordView, SentRow, Sender, WorkRow } from "../../src/contracts/machines.ts";

// Made-up answers of `GET api/machines` (src/contracts/machines.ts), one for each thing the page must show. Every name, title and machine is invented.
// `work`: both machines, all groups, a mixed piece, one put away, one away, one that broke off, hidden and more, sent things with and without a record, and one that ended while the Mac was away. `lost`: the first machine is 連不上. `partly`: online, and one team's rows are old.
// `old`: the second machine's straw-boss is too old. `no-grant`: the second machine shows this Mac nothing. `silent`: nothing has come from the second machine yet. `empty`: no work, and nothing was sent.

export const MACHINE_STATES = ["work", "lost", "partly", "old", "no-grant", "silent", "empty"] as const;
export type MachineState = (typeof MACHINE_STATES)[number];
/** Picks the words of the page's language; a test takes the Chinese ones. */
type Say = (zh: string, en: string) => string;

const MIN = 60_000, HOUR = 60 * MIN;
const ONE = "harborone22222222222222222", TWO = "harbortwo22222222222222222", LIN = "linlaptop22222222222222222";

const MAC: MachineGroup = { key: "mac", kind: "mac", ticked: true }, SELF: MachineGroup = { key: "self", kind: "self", ticked: true }, HAND: MachineGroup = { key: "hand", kind: "hand", ticked: false }, UNKNOWN: MachineGroup = { key: "unknown", kind: "unknown", ticked: false };

export function machinesFixture(state: MachineState, now: number, say: Say = (zh) => zh): MachinesView {
	const tab = (zh: string, en: string): Sender => ({ is: "tab", tab: say(zh, en) });
	const flow = tab("交辦流程", "handoff-main"), queue = tab("測試排隊", "queue-main"), tabs = tab("分頁管理", "tabs-main"), web = tab("前端測試", "web-tests");
	const lin: Sender = { is: "device", device: LIN, label: say("小林的電腦", "Lin’s laptop") }, two: Sender = { is: "device", device: TWO, label: "harbor-02" };
	const linGroup: MachineGroup = { key: `device:${LIN}`, kind: "device", label: say("小林的電腦", "Lin’s laptop"), ticked: false }, twoGroup: MachineGroup = { key: `device:${TWO}`, kind: "device", label: "harbor-02", ticked: false };
	const row = (id: string, title: string, by: Sender, group: string, ago: number, over: Partial<WorkRow> = {}): WorkRow => ({ id: `w_${id}`, title, by, parts: [{ title, by }], group, project: "harbor-api", since: now - ago, state: { is: "working" }, helpers: [], commands: [], ...over });

	const hand = say("交辦內容一字不漏送到對方機器", "Handed work arrives whole"), wait = say("排隊等測試時不卡住分頁", "Waiting for a test never blocks a tab"), idle = say("閒置分頁自動掛起", "Idle tabs are put away"), scroll = say("清單更新後捲動位置會跑掉", "The list loses its place after an update");
	const rows: WorkRow[] = [
		row("handoff222", hand, flow, "mac", 42 * MIN, {
			helpers: [{ name: say("核對長度", "check-lengths"), state: "working" }, { name: say("補測試", "add-tests"), state: "working" }], commands: [{ name: "npm test -- handoff", since: now - 4 * MIN }],
			stays: { folder: "~/work/harbor-api-handoff", branch: "feat/handoff", head: "3f2a91c", unpushed: 1, dirty: 2 },
		}),
		row("queuewait2", wait, queue, "mac", 88 * MIN, { state: { is: "monitoring" }, helpers: [{ name: say("看紀錄", "read-logs"), state: "idle" }], commands: [{ name: "npm run watch", since: now - 80 * MIN }], stays: { folder: "~/work/harbor-api", branch: "main", head: "91bc0de", unpushed: 0, dirty: 0 } }),
		row("typedhere2", say("看一下磁碟還剩多少", "How much disk is left"), { is: "view" }, "mac", 9 * MIN, { state: { is: "idle" }, project: undefined }),
		row("ticketown2", scroll, { is: "ticket", ticket: "HBR-41" }, "self", 28 * MIN, { helpers: [{ name: say("重現問題", "reproduce"), state: "working" }] }),
		row("queuedown2", say("通知靜音時還會響", "Muted notices still ring"), { is: "ticket", ticket: "HBR-38" }, "self", 160 * MIN, { state: { is: "queued", place: 2 } }),
		row("nightlook2", say("每晚檢查一次相依套件", "The nightly look at the packages"), { is: "self" }, "self", 5 * HOUR, { state: { is: "parked" } }),
		row("linimport2", say("匯入失敗的訊息改成白話", "Plain words for a failed import"), lin, linGroup.key, 73 * MIN, { project: "reports", state: { is: "asking" }, helpers: [{ name: say("找訊息", "find-texts"), state: "working" }] }),
		row("mixedpart2", idle, tabs, linGroup.key, 7 * HOUR, {
			parts: [{ title: idle, by: tabs }, { title: say("掛起時保留捲動位置", "Keep the place of a tab put away"), by: lin }, { title: say("喚醒後補上漏掉的通知", "Bring back missed notices"), by: { is: "unknown" } }], partsMore: 4, mixed: true, also: ["mac", "unknown"],
		}),
		row("othermach2", say("首頁圖片重新壓縮", "Compress the front page’s pictures again"), two, twoGroup.key, 51 * MIN, { project: "web-shop" }),
		row("bythehand2", say("直接在機器上開的查詢", "A question typed at the machine"), { is: "hand" }, "hand", 12 * MIN),
		row("awaygone22", say("整理舊的測試資料", "Tidy the old test data"), { is: "unknown" }, "unknown", 3 * HOUR, { state: { is: "away" }, commands: [{ name: "node tidy.mjs", since: now - 3 * HOUR }] }),
	];
	const say1: SentRow = { id: "m_settings", kind: "message", title: say("設定頁的說明改短", "Shorter help on the settings page"), tab: say("交辦流程", "handoff-main"), at: now - 4 * MIN, state: "waiting" };
	const sent: SentRow[] = [
		say1,
		{ id: "p_notstarted", kind: "item", title: say("登入頁的錯字", "A typo on the sign-in page"), tab: say("交辦流程", "handoff-main"), at: now - 20 * MIN, state: "received" },
		{ id: "p_handoff222", kind: "item", title: hand, tab: say("交辦流程", "handoff-main"), at: now - 43 * MIN, state: "running", piece: "w_handoff222" },
		{ id: "job_queue", kind: "job", title: "npm test -- queue", tab: say("測試排隊", "queue-main"), at: now - 89 * MIN, state: "running", piece: "w_queuewait2" },
		{ id: "p_refused222", kind: "item", title: say("報表加上月份", "Months in the report"), tab: say("分頁管理", "tabs-main"), at: now - 5 * HOUR, state: "back", refused: true },
		{ id: "p_broke22222", kind: "item", title: say("換掉舊的圖示", "Replace the old icons"), tab: say("分頁管理", "tabs-main"), at: now - 6 * HOUR, state: "lost" },
		{ id: "p_minutes222", kind: "item", title: say("清單的時間改成幾分鐘前", "Minutes ago in the list"), tab: say("分頁管理", "tabs-main"), at: now - 9 * HOUR, state: "done" },
		{ id: "p_before2222", kind: "item", title: say("更新前交出去的工作", "Work handed over before the update"), at: now - 30 * HOUR, state: "running", before: true },
		{ id: "m_overnight2", kind: "message", title: say("查一下上週的備份有沒有跑完", "Did last week’s backups finish"), tab: say("測試排隊", "queue-main"), at: now - 55 * HOUR, state: "ended" },
	];
	const one: MachineView = {
		device: ONE, label: "harbor-01", reach: "online", list: "full", at: now - 20_000, sb: "0.210.0", can: [], running: rows.length + 3 + 2,
		groups: [MAC, SELF, linGroup, twoGroup, HAND, UNKNOWN], rows,
		ended: [
			{ id: "w_brokeoff22", title: say("換掉舊的圖示", "Replace the old icons"), by: tabs, project: "harbor-api", since: now - 6 * HOUR, at: now - 2 * HOUR, how: "lost" },
			{ id: "w_minutes222", title: say("清單的時間改成幾分鐘前", "Minutes ago in the list"), by: tabs, project: "harbor-api", since: now - 9 * HOUR, at: now - 8 * HOUR, how: "done" },
		],
		more: 3, hidden: 2, sent, sentMore: 12,
		events: [
			{ at: now - 4 * MIN, what: "sent", title: say1.title, by: flow }, { at: now - 9 * MIN, what: "visit", by: { is: "view" } }, { at: now - 28 * MIN, what: "started", title: scroll, by: { is: "ticket" } }, { at: now - 42 * MIN, what: "started", title: hand, by: flow },
			{ at: now - 2 * HOUR, what: "broke", title: say("換掉舊的圖示", "Replace the old icons"), by: tabs }, { at: now - 5 * HOUR, what: "back", title: say("報表加上月份", "Months in the report"), by: tabs }, { at: now - 8 * HOUR, what: "ended", title: say("清單的時間改成幾分鐘前", "Minutes ago in the list"), by: tabs },
			{ at: now - 10 * HOUR, what: "reached" }, { at: now - 11 * HOUR, what: "gone" },
		],
	};
	const batch = say("前端測試批次", "The front-end test batch");
	const second: MachineView = {
		device: TWO, label: "harbor-02", reach: "online", list: "full", at: now - 45_000, sb: "0.210.0", can: [], running: 2, groups: [MAC, UNKNOWN],
		rows: [row("webbatch22", batch, web, "mac", 35 * MIN, { project: "web-shop", commands: ["chrome", "firefox", "safari"].map((b) => ({ name: `npm run e2e:${b}`, since: now - 12 * MIN })) }), row("olddata222", say("整理舊的測試資料", "Tidy the old test data"), { is: "unknown" }, "unknown", 170 * MIN, { project: "web-shop" })],
		ended: [], more: 0, hidden: 0,
		sent: [{ id: "p_webbatch22", kind: "item", title: batch, tab: say("前端測試", "web-tests"), at: now - 36 * MIN, state: "running", piece: "w_webbatch22" }, { id: "p_shots22222", kind: "item", title: say("首頁截圖比對", "Compare the front page’s pictures"), tab: say("前端測試", "web-tests"), at: now - 8 * HOUR, state: "back" }],
		events: [{ at: now - 35 * MIN, what: "started", title: batch, by: web }, { at: now - 7 * HOUR, what: "back", title: say("首頁截圖比對", "Compare the front page’s pictures"), by: web }],
	};
	const bare = (m: MachineView, over: Partial<MachineView>): MachineView => ({ ...m, running: 0, groups: [], rows: [], ended: [], more: 0, hidden: 0, ...over });
	const { at: _at, sb: _sb, ...unheard } = second;
	const machines: Record<MachineState, () => MachineView[]> = {
		work: () => [one, second],
		// The list as it was 48 minutes ago: nothing in it began after it.
		lost: () => {
			const then = machinesFixture("work", now - 48 * MIN, say).machines[0]!;
			return [{ ...then, reach: "lost", at: now - 48 * MIN, events: [{ at: now - 47 * MIN, what: "gone" }, ...then.events] }, second];
		},
		partly: () => [{ ...one, rows: rows.map((r) => (r.project === "reports" ? { ...r, asOf: now - 26 * MIN } : r)) }, second],
		old: () => [one, bare(second, {
			list: "old", sb: "0.209.0", running: 2, groups: [linGroup, UNKNOWN],
			rows: [row("", batch, { is: "unknown" }, "unknown", 0, { id: "5f0c2a9be1d47780", project: undefined, since: undefined, state: { is: "working" } }), row("", say("匯入檢查", "import-check"), lin, linGroup.key, 0, { id: "77a01c3e9b20d4f5", project: undefined, since: undefined, state: { is: "unknown" } })],
		})],
		"no-grant": () => [one, bare(second, { list: "no-grant" })],
		silent: () => [one, bare(unheard as MachineView, { list: "none", reach: "lost", sent: second.sent.slice(0, 1).map(({ piece: _p, ...s }) => ({ ...s, state: "waiting" as const })), events: [] })],
		empty: () => [bare(one, { sent: [], sentMore: undefined, events: [] }), bare(second, { sent: [], events: [] })],
	};
	return { rev: 7, at: now, machines: machines[state]() };
}

/** `GET machines/<device>/sent/<id>` for the piece at work. */
export const sentFixture = (now: number, say: Say = (zh) => zh): SentRecordView => ({
	id: "p_handoff222", kind: "item", title: say("交辦內容一字不漏送到對方機器", "Handed work arrives whole"), tab: say("交辦流程", "handoff-main"), at: now - 43 * MIN,
	states: [{ state: "waiting", at: now - 43 * MIN }, { state: "received", at: now - 42.5 * MIN }, { state: "running", at: now - 42 * MIN }],
});
