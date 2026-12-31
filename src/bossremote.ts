import type { MachinesView, MachineView, Sender, SentState, WorkRow, WorkState } from "./contracts/machines.ts";
import type { Locale } from "./locale.ts";
import { line } from "./safetext.ts";

// `/boss remote [<machine>]` (docs/specs/2026-12-31-remote-machines.md, section 7): the list of the page 「遠端機器」 (contracts/machines.ts) as text, view only. A machine named adds what its rows hold, what ended and what happened.
// Whatever a machine sent goes through `line`: nothing it wrote repaints the screen.

const en = {
	none: "No team has an unattended machine.", self: "This computer is an unattended machine; run this on an attended one to see them.", oldOnly: "Only mains opened for someone are listed here; other work cannot be seen.", noMatch: (q: string, names: string) => `No one machine is named “${q}”. There are: ${names}`,
	online: "connected", lost: "can’t reach it", lastList: (t: string) => `, last list ${t}`, running: (n: number) => `${n} running`, was: (n: number) => `${n} were running`, noWork: "no work running",
	mayRun: "Work on the machine may still be running.", old: "This machine’s straw-boss is too old to: stop taking new work, confirm a stop", noGrant: "This machine does not let this Mac see its work", noList: "No list has come from this machine yet",
	mac: "Sent by this Mac", other: "Not sent by this Mac", more: (n: number) => `${n} more not listed`, hidden: (n: number) => `${n} this Mac may not see`, ended: "Ended in the last 24 hours", endedMore: (n: number) => `${n} more that ended are not listed`,
	sent: "Sent from this Mac", sentMore: (n: number) => `${n} older ones not listed`, events: "Lately", named: "/boss remote <machine> also shows helpers, commands, what ended and what happened.",
	by: { tab: (t: string) => `sent by “${t}”`, mac: "sent by this Mac", view: "opened by you from the terminal view", theirView: (n: string) => `opened by ${n} from the terminal view`, device: (n: string) => `sent by ${n}`, ticket: "a ticket the machine picked up", self: "the machine itself", hand: "opened right on that machine", unknown: "source not known" },
	work: { working: "working", monitoring: "watching", asking: "waiting for an answer", idle: "idle", parked: "put away", away: "its session is gone, for no known reason; the programs it started may still be running", unknown: "state not known" }, queued: (n: number) => `number ${n} in line`,
	since: (t: string) => `since ${t}`, asOf: (t: string) => `from the list of ${t}`, parts: (n: number) => `and ${n} more joined to it`, mixed: "from different senders", helpers: "helpers", commands: "running", busy: "working", quiet: "idle", minutes: (n: number) => `${n} min`,
	folder: "folder", branch: "branch", head: "at", unpushed: (n: number) => `${n} not on origin`, dirty: (n: number) => `${n} files not committed`, lostRow: "broke off, and will not go on by itself", done: "done",
	state: { waiting: "waiting to be received", received: "received, not started", running: "under way", done: "done", stopped: "stopped", back: "taken back", lost: "broke off", ended: "ended" } satisfies Record<SentState, string>,
	refused: "the machine sent it back", before: "sent before the update; this is all there is", sentAt: (t: string) => `sent ${t}`,
	ev: { sent: "sent", started: "started", ended: "ended", broke: "broke off", back: "came back", gone: "Could not reach this machine", reached: "Reached it again", visit: "Looked at its terminal view" },
};
/** A name as it stands before Chinese words: one that ends in a Latin letter or a figure is parted from them. */
const apart = (name: string) => (/[A-Za-z0-9]$/.test(name) ? `${name} ` : name);
const zh: typeof en = {
	none: "沒有團隊有無人值守的機器。", self: "這台電腦是無人值守的機器；要看清單，請在有人值守的電腦上跑。", oldOnly: "這裡只列出替人開的主分頁，其他工作看不到。", noMatch: (q, names) => `沒有一台機器叫「${q}」。現有：${names}`,
	online: "連線中", lost: "連不上", lastList: (t) => `，最後一份清單 ${t}`, running: (n) => `在跑 ${n} 件`, was: (n) => `當時在跑 ${n} 件`, noWork: "沒有工作在跑",
	mayRun: "機器上的工作可能還在跑。", old: "這台機器的 straw-boss 太舊，還不能：關掉接新工作、確認停下", noGrant: "這台機器沒有讓這台 Mac 看它的工作", noList: "還沒收到這台機器的清單",
	mac: "這台 Mac 送的", other: "不是這台 Mac 送的", more: (n) => `還有 ${n} 件沒列出來`, hidden: (n) => `有 ${n} 件這台 Mac 不能看`, ended: "最近 24 小時結束的", endedMore: (n) => `還有 ${n} 件結束的沒列出來`,
	sent: "從這台 Mac 送過去的", sentMore: (n) => `還有 ${n} 件較早的沒列出來`, events: "最近發生的事", named: "/boss remote <機器> 另外列出幫手、指令、結束的工作和最近發生的事。",
	by: { tab: (t) => `「${t}」送的`, mac: "這台 Mac 送的", view: "你從終端機畫面開的", theirView: (n) => `${apart(n)}從終端機畫面開的`, device: (n) => `${apart(n)}送的`, ticket: "機器自己接的票", self: "機器自己", hand: "直接在那台機器上開的", unknown: "來源不明" },
	work: { working: "工作中", monitoring: "監看中", asking: "等回答", idle: "閒著", parked: "掛起", away: "它的分頁已經不在了，原因不明；它開的程式可能還在跑", unknown: "狀態不明" }, queued: (n) => `排隊第 ${n}`,
	since: (t) => `${t} 起`, asOf: (t) => `${t} 的清單`, parts: (n) => `另外 ${n} 項工作併在一起`, mixed: "不只一個人送的", helpers: "幫手", commands: "在跑", busy: "工作中", quiet: "閒著", minutes: (n) => `${n} 分鐘`,
	folder: "資料夾", branch: "分支", head: "版本", unpushed: (n) => `${n} 個版本還沒推上 origin`, dirty: (n) => `${n} 個檔案還沒提交`, lostRow: "中斷了，不會自己接著做", done: "做完",
	state: { waiting: "等對方收下", received: "對方收下了，還沒開始", running: "進行中", done: "做完", stopped: "已停下", back: "已收回", lost: "中斷了", ended: "已結束" },
	refused: "機器退回來了", before: "更新前送的，只查得到這些", sentAt: (t) => `${t} 送出`,
	ev: { sent: "送出", started: "開始", ended: "結束", broke: "中斷", back: "回到這台 Mac", gone: "連不上這台機器", reached: "又連上了", visit: "看過它的終端機畫面" },
};

const two = (n: number) => String(n).padStart(2, "0");
/** 05:52 today, else with its date. */
const when = (at: number, now: number) => ((d) => `${d.toDateString() === new Date(now).toDateString() ? "" : `${d.getMonth() + 1}/${d.getDate()} `}${two(d.getHours())}:${two(d.getMinutes())}`)(new Date(at));
const dot = (...words: (string | undefined | false)[]) => words.filter(Boolean).join(" · ");

function sender(t: typeof en, by: Sender): string {
	switch (by.is) {
		case "tab": return t.by.tab(line(by.tab));
		case "view": return by.label === undefined ? t.by.view : t.by.theirView(line(by.label));
		case "device": return t.by.device(line(by.label));
		default: return t.by[by.is] ?? t.by.unknown;
	}
}
const state = (t: typeof en, s: WorkState) => (s.is === "queued" ? t.queued(s.place) : (t.work[s.is] ?? t.work.unknown));

function rowLines(t: typeof en, r: WorkRow, full: boolean, now: number): string[] {
	const parts = r.parts.length - 1 + (r.partsMore ?? 0);
	const out = [`    ${line(r.title)}`, `      ${dot(state(t, r.state), r.since !== undefined && t.since(when(r.since, now)), sender(t, r.by), r.project !== undefined && line(r.project), parts > 0 && t.parts(parts), Boolean(r.also?.length) && t.mixed, r.asOf !== undefined && t.asOf(when(r.asOf, now)))}`];
	if (!full) return out;
	const rest = (n: number | undefined) => (n ? ` +${n}` : "");
	if (r.helpers.length) out.push(`      ${t.helpers}: ${r.helpers.map((h) => `${line(h.name)} (${h.state === "working" ? t.busy : t.quiet})`).join(", ")}${rest(r.helpersMore)}`);
	if (r.commands.length) out.push(`      ${t.commands}: ${r.commands.map((c) => `${line(c.name)} (${t.minutes(Math.max(0, Math.floor((now - c.since) / 60_000)))})`).join(", ")}${rest(r.commandsMore)}`);
	const s = r.stays;
	if (s) out.push(`      ${dot(s.folder !== undefined && `${t.folder} ${line(s.folder)}`, s.branch !== undefined && `${t.branch} ${line(s.branch)}`, s.head !== undefined && `${t.head} ${line(s.head)}`, s.unpushed !== undefined && t.unpushed(s.unpushed), s.dirty !== undefined && t.dirty(s.dirty))}`);
	return out;
}

function machine(t: typeof en, x: MachineView, full: boolean, now: number): string[] {
	const lost = x.reach === "lost", known = x.list === "full" || x.list === "old";
	// An old machine lists only the mains opened for someone: none listed says nothing of its other work. Nothing heard yet is not a connection.
	const counted = known && (x.list === "full" || x.running > 0);
	const out = [dot(line(x.label), lost ? `${t.lost}${x.at === undefined ? "" : t.lastList(when(x.at, now))}` : x.at !== undefined && t.online, counted && (lost ? t.was(x.running) : x.running ? t.running(x.running) : t.noWork))];
	if (lost && x.list !== "none") out.push(`  ${t.mayRun}`);
	if (x.list === "old") out.push(`  ${t.old}${x.sb ? ` (straw-boss ${line(x.sb)})` : ""}`, `  ${t.oldOnly}`);
	if (x.list === "no-grant") out.push(`  ${t.noGrant}`);
	if (x.list === "none") out.push(`  ${t.noList}`);
	for (const [name, mine] of [[t.mac, true], [t.other, false]] as const) {
		const rows = x.rows.filter((r) => (r.group === "mac") === mine);
		if (rows.length) out.push(`  ${name} (${rows.length})`, ...rows.flatMap((r) => rowLines(t, r, full, now)));
	}
	if (x.more) out.push(`  ${t.more(x.more)}`);
	if (x.hidden) out.push(`  ${t.hidden(x.hidden)}`);
	if (full && (x.ended.length || x.endedMore)) out.push(`  ${t.ended}`, ...x.ended.map((r) => `    ${dot(line(r.title), r.how === "lost" ? t.lostRow : t.done, when(r.at, now), sender(t, r.by), r.project !== undefined && line(r.project))}`), ...(x.endedMore ? [`    ${t.endedMore(x.endedMore)}`] : []));
	if (x.sent.length) out.push(`  ${t.sent}`, ...x.sent.map((s) => `    ${dot(line(s.title), t.state[s.state] ?? t.work.unknown, s.tab !== undefined && line(s.tab), t.sentAt(when(s.at, now)), Boolean(s.refused) && t.refused, Boolean(s.before) && t.before)}`), ...(x.sentMore ? [`    ${t.sentMore(x.sentMore)}`] : []));
	if (full && x.events.length) out.push(`  ${t.events}`, ...x.events.map((e) => `    ${when(e.at, now)} ${dot(`${t.ev[e.what] ?? line(e.what)}${e.title === undefined ? "" : ` “${line(e.title)}”`}`, e.by !== undefined && sender(t, e.by))}`));
	return out;
}

/** The text of the command: every machine, or the one `query` names (its label, or the start of it). `ok`: false when it names none or several. `unattended`: this computer is one of those machines, which lists none. */
export function remoteText(view: MachinesView, query: string, lang: Locale, now: number, unattended = false): { ok: boolean; text: string } {
	const t = lang === "zh-TW" ? zh : en, all = view.machines, low = query.trim().toLowerCase();
	if (!all.length) return { ok: true, text: unattended ? t.self : t.none };
	const exact = all.filter((x) => x.label.toLowerCase() === low || x.device === query.trim()), hit = !low ? all : exact.length ? exact : all.filter((x) => x.label.toLowerCase().startsWith(low));
	if (low && hit.length !== 1) return { ok: false, text: t.noMatch(line(query.trim()), all.map((x) => line(x.label)).join(", ")) };
	return { ok: true, text: [...hit.map((x) => machine(t, x, Boolean(low), now).join("\n")), ...(low ? [] : [t.named])].join("\n\n") };
}
