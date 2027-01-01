import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs";

// The main's own last move as the stale reminder counts it (docs/specs/2026-11-28-stale-snooze.md, review r2-F003): the time of the newest entry of its session file that is not its taking of a stale
// or recovery notice. Taking one is the notice's own entry (the server's intercom message: its sender, `kind=capacity_notice`, `capacity stale` or `capacity recovered`), pi-intercom's wake prompt, and what the main writes in that turn
// before it does something (`ACTS`) or another input comes: a text answer, a look around, the extensions' entries. An act in the turn is work, and so is everything after it or after another input. No time window: a write
// is discounted by what it is, never by when. Since the reminder comes 15 minutes after the last move (boss 2027-01-01), a turn that only looked around would else begin a new stretch, and bring the next one, for ever.
// On an unattended device (boss 2026-12-25, `loops` below) the same goes for a turn that pi-loop-monitor or any capacity notice began, and an act counts once its result is in: an hourly loop that reads and answers "nothing new" renewed the last
// move for ever, and so did a reminder answered with `todo list`.

/** How much of a session file's end is read: a stale notice and its answer are a few kilobytes. */
const TAIL = 256 * 1024, CACHED = 256, WAKE = "New intercom message above.", LOOP = "pi-loop-monitor";
/** What was written since the last look is read whole up to this size on an unattended device: whose turn it was is told by how it began. */
const GROWN = 8 * 1024 * 1024;
type Json = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- session entries are untrusted JSON, read defensively
const parse = (line: string): Json | undefined => { try { const v = JSON.parse(line) as unknown; return typeof v === "object" && v !== null ? (v as Json) : undefined; } catch { return undefined; } };
const bodyOf = (d: Json | undefined) => (typeof d?.message?.content?.text === "string" ? (d.message.content.text as string) : typeof d?.bodyText === "string" ? (d.bodyText as string) : "");
const NOTICE = /^\[straw net [^\n]*?\bkind=capacity_notice\b[^\n]*?\] capacity (?:stale|recovered|waits|under) · /;
/** On an unattended device every capacity notice is a reminder: the turn it began counts as one a loop began. */
const ANY_NOTICE = /^\[straw net [^\n]*?\bkind=capacity_notice\b[^\n]*?\] capacity [a-z0-9][a-z0-9 -]* · /;

/** Ignore only these dispatch reminders from the server's own intercom identity. */
const dispatchReminder = (e: Json, from: string, kinds = NOTICE): boolean => e.type === "custom_message" && e.customType === "intercom_message" && e.details?.from?.id === from && kinds.test(bodyOf(e.details));
const userText = (m: Json) => (typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.filter((b: Json) => b?.type === "text").map((b: Json) => String(b.text)).join("\n") : "");

/** What a turn that a reminder, a loop or a monitor began has to do to be a move: change the todo list, launch, edit or write, claim, send a car, or write to somebody. With `true` any call of the tool; else those of its `action` that change something. */
export const ACTS: Readonly<Record<string, true | ReadonlySet<string>>> = {
	todo: new Set(["create", "update", "delete", "clear", "import", "move"]), flow: true, edit: true, write: true, apply_patch: true,
	subagent: true, subagent_resume: true, subagent_steer: true, subagent_send: true, boss_open_main: true, boss_revive_main: true, boss_fork: true, boss_pair: true, boss_handover: true, boss_rotate: true, boss_wrap: true, workspace_open: true,
	pool: new Set(["post", "claim", "wait", "answer", "done", "return", "drop", "promote", "decline"]), team_work: new Set(["start", "handoff", "declare", "close"]), train_car: true,
	call_tower: true, call_peer: true, intercom: new Set(["send", "ask", "reply", "handover"]), boss_broadcast: true, tower_send: true, thread_post: true, link_job: new Set(["run", "evidence", "cancel", "approve", "decline"]), ask_user_question: true,
};
/** What a scan carries from one read of a file to the next: whether it ended in a notice's turn or in one a loop or a monitor began, whether a turn was under way, and the calls of `ACTS` with no result yet. */
interface Turn { notice: boolean; loop?: boolean; open?: boolean; calls?: Set<string> }
const calls = (m: Json | undefined): Json[] => (m?.role === "assistant" && Array.isArray(m.content) ? m.content.filter((b: Json) => b?.type === "toolCall") : []);
const isAct = (call: Json) => { const act = Object.hasOwn(ACTS, call.name) ? ACTS[call.name] : undefined; return act !== undefined && (act === true || act.has(String(call.arguments?.action))) && call.arguments?.dryRun !== true && !(call.name === "flow" && !call.arguments?.name) && !(call.name === 'call_tower' && call.arguments?.why === 'help'); };

/**
 * The time of the newest entry of `lines` (a session file's, oldest first) that is the main's own move. `cut`: the lines begin inside the file. A cut tail with no move answers `null` (a move before
 * the tail, of unknown time) only when it proves what follows that move: it holds a notice and, after it, nothing that is a move (r3-F002). Else it answers `undefined`, and the file's time
 * counts: a real input too large for the tail is a move (r4-F002). Never the time of a notice or of its answer.
 */
export function workedOf(lines: readonly string[], from: string, cut = false): number | null | undefined {
	const r = scan(lines, from, { notice: false });
	return r.worked ?? (cut && r.seen ? null : undefined);
}
/** `workedOf`'s pass from `start`, the turn the lines begin in; it answers with the one they end in. `loops`: on an unattended device, where a turn that a loop, a monitor or a capacity notice began counts by `ACTS` alone and an extension's own state is no move. */
function scan(lines: readonly string[], from: string, start: Turn, loops = false): { worked?: number; seen: boolean; turn: Turn } {
	let { notice, loop = false, open = false } = start, seen = false, worked: number | undefined;
	const waiting = new Set(start.calls);
	for (const line of lines) {
		const e = parse(line), at = Date.parse(e?.timestamp);
		if (!e || !Number.isFinite(at)) continue;
		if (!loops && dispatchReminder(e, from)) { notice = seen = true; loop = false; continue; }
		const m = e.type === "message" ? (e.message as Json | undefined) : undefined;
		if (loops) {
			seen = true;
			// A wake that comes while a turn is under way began none.
			if ((e.type === "custom_message" && e.customType === LOOP) || dispatchReminder(e, from, ANY_NOTICE)) { if (!open) loop = true; continue; }
			// So did a note for the next turn (pi-intercom's `noWake`), and nobody has read it yet.
			if (e.type === "custom" || (e.type === "custom_message" && e.details?.message?.noWake === true)) continue;
			const made = calls(m), input = (m?.role === "user" && userText(m).trim() !== WAKE) || m?.role === "bashExecution" || (e.type === "custom_message" && e.customType === "intercom_message");
			if (m?.role === "assistant") open = made.length > 0 && m.stopReason !== "aborted" && m.stopReason !== "error";
			else if ((input && m?.role !== "bashExecution") || m?.role === "user" || m?.role === "toolResult") open = true; // a command typed at the prompt is a move, but starts no turn
			if (loop) {
				for (const c of made) if (isAct(c)) waiting.add(String(c.id));
				const did = m?.role === "toolResult" && waiting.delete(String(m.toolCallId)) && m.isError !== true;
				if (!did && !input) continue;
				loop = false; waiting.clear();
			}
		}
		// In the notice's turn, only an act or real input is a move: a user message (not the wake prompt) or an intercom message that is not the server's notice. A loop or a monitor that fires begins a turn of its own. Extensions' context
		// (`claude-hook-context` and other custom messages) is no input (r3-F003).
		if (notice && !(calls(m).some(isAct) || (m?.role === "user" && userText(m).trim() !== WAKE) || (e.type === "custom_message" && (e.customType === "intercom_message" || e.customType === LOOP)))) continue;
		notice = false;
		worked = at;
	}
	return { ...(worked !== undefined ? { worked } : {}), seen, turn: { notice, ...(loops && { loop, open, calls: waiting }) } };
}

/** A session file's end: from `since` (a line's start this reader read up to) when the append fits in `most`, else its last 256 KiB. `end`: just past its last whole line. */
function tail(file: string, since = -1, most = TAIL): { lines: string[]; cut: boolean; end: number } {
	const fd = openSync(file, "r");
	try {
		const size = fstatSync(fd).size, fits = since >= 0 && since <= size && size - since <= most, from = fits ? since : Math.max(0, size - TAIL), buf = Buffer.alloc(size - from);
		readSync(fd, buf, 0, buf.length, from);
		const nl = buf.lastIndexOf(10), lines = buf.subarray(0, nl + 1).toString("utf8").split("\n");
		if (from > 0 && !fits) lines.shift(); // a line cut at the start
		return { lines, cut: from > 0 && !fits, end: from + nl + 1 };
	} finally {
		closeSync(fd);
	}
}

/** A full re-read at least this often, whatever the file's stat says (r4-F001). */
export const REVALIDATE_MS = 10 * 60_000;
const statOf = (file: string) => {
	try { const s = statSync(file, { bigint: true }); return { id: `${s.dev}:${s.ino}`, key: `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`, size: Number(s.size) }; } catch { return undefined; }
};
type Seen = { id: string; key: string; end: number; turn: Turn; checked: number; loops: boolean; at: number | null | undefined };

/**
 * The reader the capacity watch asks each minute: a file is read again only when its stat moved (its identity, size, and times to the nanosecond, r4-F001) or ten minutes passed since its last full
 * read; none when it cannot be read (the caller keeps the file's time). An append that fits in the tail is read alone, carrying whether the file ended in a notice's turn: with no move in it, the
 * move this reader knew stands, the append being proven to hold none. A larger one, or a new reader, is judged by the tail (`workedOf`): `null` (unknown: the watch takes the episode's,
 * capwatch.ts `knownMoves`) only when the tail proves it, else `undefined` (the file's time counts, r4-F002).
 * On an unattended device (`loops`) a tail that begins inside the file begins in a turn nobody can tell: it is the turn this reader knew there, else counts as one a loop began, and with no move in it the answer is `null` (the watch keeps the last one it knew, boxnotice.ts).
 */
export function createWorked(from: string, now: () => number = Date.now, read: typeof tail = tail, loops: () => boolean = () => false): (file: string, mtime: number) => number | null | undefined {
	const seen = new Map<string, Seen>();
	return (file) => {
		// A stat, and at most 256 KiB of its end, never the whole file (Performance in the stale-snooze spec).
		const box = loops(), last = seen.get(file), had = last?.loops === box ? last : undefined, st = statOf(file), t0 = now(), fresh = had !== undefined && t0 - had.checked < REVALIDATE_MS;
		if (fresh && st && had.key === st.key) return had.at;
		const grown = fresh && st !== undefined && had.id === st.id && st.size > had.end ? had : undefined;
		let next: Seen | undefined;
		try {
			const t = read(file, grown ? grown.end : -1, box ? GROWN : TAIL);
			if (grown && !t.cut) {
				const r = scan(t.lines, from, grown.turn, box);
				next = { ...grown, end: t.end, turn: r.turn, at: r.worked ?? grown.at };
			} else {
				const r = scan(t.lines, from, { notice: false, loop: box && t.cut && (last?.id === st?.id ? last?.turn.loop ?? true : true) }, box);
				next = { id: st?.id ?? "", key: "", end: t.end, turn: r.turn, checked: t0, loops: box, at: r.worked ?? ((t.cut || box) && r.seen ? null : undefined) };
			}
		} catch { next = undefined; }
		if (seen.size >= CACHED) seen.clear();
		if (st && next) seen.set(file, { ...next, key: st.key });
		else seen.delete(file);
		return next?.at;
	};
}
