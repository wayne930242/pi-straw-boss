import { clock } from "../capacity.ts";
import { askText, type HeavyHold, holdText, overText, readHolds } from "../heavyhold.ts";
import { type HerdrRun, type Session, workspaces } from "../herdr.ts";
import type { LineReading } from "../lineboard.ts";
import { adopted, capText, changed, offerText, withCli } from "../lineops.ts";
import { AWAKE_MS } from "../lineforecast.ts";
import { ANSWER_MS, able, bookedAt, type Entry, type Line, type LineLook, type LineOwners, lineNames, lineOf, type Table } from "../lines.ts";
import { forecast, ranOf, spanText } from "../linetext.ts";
import { lineageHead } from "../pool/lineage.ts";
import { nameOf } from "../reach.ts";
import { wakeParked } from "../roles.ts";
import { pidAlive } from "../slotfiles.ts";
import { standing } from "../waitparking.ts";
import { birthOf } from "../procs/birth.ts";
import { bornOf } from "../procs/proc.ts";
import { sameLater, startedLater } from "../startof.ts";
import type { Told } from "./boardpanel.ts";
import { stallTarget } from "./stallops.ts";
import type { Towers } from "./towertypes.ts";
import { cliCommand } from "./version.ts";

// The sb server's part of the resource lines (docs/specs/2026-12-23-baton.md, stage 2). The baton passes in the files, with or without a server; the server looks at every line on a tick it has anyway (main.ts, every 5 s) and
// - wakes the session whose turn came, and sends the words the table holds for a session (`news`: an entry left the line, a run that carried it is over, the tower asks or suggests something). Each asks for an act or ends a wait; progress wakes nobody.
// - asks a joined holder at its cap, and never takes its turn.
// - wakes the tower in three of its four cases: a holder over its cap that did not answer in 5 minutes, a pause without an end every 30 minutes, an entry that has waited twice its forecast. The fourth, a request to change the order, is a call to
//   the tower (towergate.ts).
// - tells a session whose entries wait for a hold on heavy work when that begins, and when it is over, once each (`tellHolds`).
// - gives the entries of a session that came back in another process, or handed over, to the process that has them now, and finds the session gone whose pi went on to another one or whose pid another process has.
// What was told is written into the table, so a restarted server tells nothing twice. Its reading serves everything that shows the lines (lineboard.ts).

/** A session of the broker: its process, and the workspace whose tower hears of it. */
export interface LiveSession { id: string; pid?: number; name?: string; workspace?: string }
export interface LineWatchDeps {
	wake?(session: string, reason: string): boolean;
	names(): string[]; open(line: string): Line; now(): number; log(event: string, facts: Record<string, string | number | boolean>): void;
	/** The command that runs this package's CLI. */ cli: string; /** The holds on heavy work, the ended ones of the last day too (heavyhold.ts); none without it. */ holds?(): HeavyHold[];
	sessions(): Promise<LiveSession[]>;
	/** Who holds now what `session` entered: itself, or the last of those it handed over to. */ head(session: string): string;
	tell(session: string, text: string): Promise<boolean>;
	/** An event in the queue of the tower of `workspace`, else of the head tower; a key that still waits there is not queued twice. */ tellTower(workspace: string | undefined, text: string, key: string): Promise<boolean>;
	alive?(pid: number): boolean; /** When a process started, undefined when that cannot be told. */ startOf(pid: number): Promise<string | undefined>; /** Its birth (procs/birth.ts). */ birthOf?(pid: number): string | undefined;
}
/** How long until a word that could not be delivered is tried again; how long a pause without an end stands before the tower is asked again; the least first forecast that a late entry is measured by. */
const RETRY_MS = 30_000, PAUSE_MS = 30 * 60_000, LATE_FLOOR_MS = 5 * 60_000;
/** A look this long after the last one: the computer slept, and nobody waited meanwhile. */
const SLEPT_MS = 60_000;

const named = (e: Entry) => `«${e.what}» (${e.id}) of ${e.name ?? e.session} (session ${(e.to ?? e.session).slice(0, 8)})`;
const waitingText = (l: LineLook) => ((list) => (list.length ? `Waiting: ${list.map((w) => named(w.entry)).join(", ")}.` : "Nobody waits."))(l.waiters.filter((w) => !w.kept));

export function createLineWatch(d: LineWatchDeps) {
	const alive = d.alive ?? pidAlive, later = new Map<string, number>(), lines = new Map<string, Line>();
	let reading: LineReading[] | undefined, busy = false, last: number | undefined;
	const opened = (name: string) => { if (!lines.has(name)) lines.set(name, d.open(name)); return lines.get(name)!; }, plain = (line: Line): LineReading => ({ look: line.look(), past: line.past }), /** Lines that `change` changed while a look was at work. */ moved = new Set<string>();
	/** Sends once; what could not be sent is tried again after `RETRY_MS`. Undefined: not yet time. */
	async function send(key: string, work: () => Promise<boolean>): Promise<boolean | undefined> {
		if (d.now() < (later.get(key) ?? 0)) return undefined;
		const ok = await work().catch(() => false);
		if (ok) later.delete(key);
		else { if (!later.has(key)) d.log("line-untold", { key }); later.set(key, d.now() + RETRY_MS); }
		return ok;
	}
	const reachOf = (e: Entry) => d.head(e.to ?? e.session);
	const tell = (e: Entry, text: string) => d.tell(reachOf(e), withCli(`sb: ${text}`, d.cli));

	async function look(line: Line, slept: number, sessions: () => Promise<LiveSession[]>, owners: LineOwners): Promise<LineReading> {
		let s = line.see(owners);
		/** Whether the server tells the session that an entry left the line: a waiting command says it itself. */
		const toTell = (e: Entry) => !(e.kind === "command" && alive(e.pid));
		/** Writes into an entry that is still there. */
		const mark = (id: string, over: (e: Entry) => Entry) => changed(line, (t) => { const at = t.find(id); if (at) t.put(over(at.entry), at.k); });
		const again = async (work: () => Promise<unknown>) => { await work(); s = line.see(); };
		// The hours the computer slept are no time in line, no time of a turn, and no time to answer.
		if (slept) await again(() => changed(line, (t) => {
			const at = d.now(), look = t.look();
			for (const { id } of [...look.holders.flatMap((h) => h.entry ?? []), ...look.waiters.map((w) => w.entry)]) {
				const { entry, k } = t.find(id)!, moved = { ...entry, ...(entry.lateAt === undefined ? {} : { lateAt: bookedAt(entry) === undefined ? entry.lateAt + slept : Math.max(entry.lateAt, at + LATE_FLOOR_MS) }) }; // a booking's time does not move, and one slept over is late from the wake on
				for (const f of ["startedAt", "told", "asked", "left"] as const) if (entry[f] !== undefined) moved[f] = Math.min(at, entry[f] + slept);
				t.put(moved, k);
			}
			for (const e of s.over) if (e.left !== undefined && toTell(e)) t.put({ ...e, left: Math.min(at, e.left + slept) });
		}));
		// A pi that lives and has another session now, or a pid that is another process's: its session is gone.
		const list = () => sessions().catch((): LiveSession[] => []);
		for (const e of [...s.look.holders.flatMap((h) => (h.entry && !h.gone ? [h.entry] : [])), ...s.look.waiters.filter(w => !w.parked).map((w) => w.entry)]) if (e.kind === "join" && e.left === undefined) {
			const there = (await list()).filter((x) => x.pid === e.pid), same = there.length || await sameLater({ pid: e.pid, started: e.started, ...bornOf(e) }, { startedLater: d.startOf, birthOf: d.birthOf });
			if (there.length ? !there.some((x) => x.id === (e.to ?? e.session)) && !there.some((x) => x.id === reachOf(e)) : same === false)
				await again(() => mark(e.id, (x) => ({ ...x, left: d.now() }))), d.log("line-session-gone", { line: line.name, id: e.id, pid: e.pid });
		}
		// The entries whose pi is gone: the session is back in another process, or the one it handed over to has them now.
		const gone = [...s.look.holders.flatMap((h) => (h.gone && h.entry ? [h.entry] : [])), ...s.look.waiters.flatMap((w) => (w.kept ? [w.entry] : []))].filter((e) => e.kind === "join");
		for (const e of gone) {
			const all = await list(), to = reachOf(e), x = all.find((x) => x.id === to && x.pid !== undefined && alive(x.pid)), started = x && await d.startOf(x.pid!), birth = x && d.birthOf?.(x.pid!);
			if (x) await again(() => mark(e.id, (now) => adopted(now, { session: e.to === undefined ? x.id : e.session, pid: x.pid!, ...(started ? { started } : {}), ...(birth ? { birth } : {}), ...(e.to === undefined ? {} : { to: x.id }), ...(x.name ? { name: x.name } : {}) }))), d.log("line-adopted", { line: line.name, id: e.id, session: x.id });
		}
		// Reserve its place in the ordinary order, but offer only to the returning process. A turn often changes hands with no free moment between two looks, so a front one
		// that was passed since it parked is woken too: it then stays awake as the next (queued.ts), and is passed no more. A booking is woken before its time.
		if (d.wake && !s.look.pause && s.look.waiters.some(w => w.parked)) {
			const free = s.look.width - s.look.holders.filter(h => !h.lapsed).length;
			const front = s.look.waiters.filter(able).slice(0, s.look.width), passed = (since = 0) => s.look.holders.some(h => (h.entry?.takenAt ?? 0) > since);
			for (const w of s.look.waiters) {
				const place = front.indexOf(w), at = bookedAt(w.entry);
				if (w.parked && (place >= 0 && (place < free || passed(w.parkedAt)) || at !== undefined && at - d.now() <= AWAKE_MS)) d.wake(reachOf(w.entry), `Your place on ${line.name} comes up. Check the line for «${w.entry.what}» before starting, and stay open until your turn.`);
			}
		}
		if (s.due) await again(() => changed(line, () => {}));

		for (const e of s.over) if (e.news !== undefined && toTell(e)) {
			// A drop or a completed carry can remove the only wake the owner had.
			if (e.kind === 'join' && d.wake?.(reachOf(e), e.news) || await send(`over:${e.id}`, () => tell(e, e.news!)))
				await changed(line, (t) => t.out({ ...e, news: undefined } as Entry));
		}
		const { look: l } = s, now = d.now(), ran = ranOf(now), entries = [...l.holders.flatMap((h) => (h.entry && !h.gone ? [h.entry] : [])), ...l.waiters.flatMap((w) => (w.kept && w.entry.kind === "join" ? [] : [w.entry]))]; // a command's session may live without its process
		const isNew = (e: Entry) => e.kind === "join" && e.state === "offered" && e.told === undefined;
		for (const was of entries) if (isNew(was) || was.news !== undefined) {
			const e = ((now) => [...now.holders, ...now.waiters])(line.look()).find((x) => x.entry?.id === was.id)?.entry, offered = e !== undefined && isNew(e); // as it is now: a turn may have passed while others were told
			if (!e || (!offered && e.news === undefined)) continue;
			const ok = await send(`${offered ? "offer" : "news"}:${e.id}`, () => tell(e, [e.news, offered ? offerText(e) : undefined, offered && l.holds ? `${l.holds.map((h) => holdText(h, d.now())).join("; ")}. What that stops is refused inside this turn too.` : undefined].filter(Boolean).join("\n")));
			if (ok) await mark(e.id, ({ news, unread: _u, ...x }) => ({ ...x, ...(news !== e.news && news !== undefined ? { news } : {}), ...(offered && x.state === "offered" ? { told: d.now() } : {}), ...(x.left !== undefined ? { left: d.now() } : {}) })); // its 15 minutes count from here
			else if (ok === false && offered && !e.unread) await mark(e.id, (x) => (x.state === "offered" ? { ...x, unread: true } : x));
		}

		const workspaceOf = async (e: Entry) => { const to = reachOf(e); return (await list()).find((x) => x.id === to)?.workspace; };
		const tower = (key: string, workspace: () => Promise<string | undefined>, text: string) => send(key, async () => d.tellTower(await workspace(), text, key));
		for (const e of l.holders.flatMap((h) => (h.entry?.kind === "join" && h.entry.state === "held" && !h.gone ? [h.entry] : []))) {
			const ms = ran(e) ?? 0;
			if (ms < e.cap) continue;
			if (e.asked === undefined && (await send(`cap:${e.id}`, () => tell(e, capText(e, ms))))) { await mark(e.id, (x) => ({ ...x, asked: now })); continue; }
			if (e.raised === undefined && now - (e.asked ?? now - (ms - e.cap)) >= ANSWER_MS && (await tower(`line-cap:${line.name}:${e.id}:${e.asked ?? "unreached"}`, () => workspaceOf(e),
				`Resource line ${line.name}: ${named(e)} has had its turn for ${spanText(ms)}, ${spanText(ms - e.cap)} over its cap, and ${e.asked === undefined ? "sb cannot reach its session" : `did not answer sb's question ${spanText(now - e.asked)} ago`}. ${waitingText(l)} sb never takes a turn from a session that lives: ask it, raise its cap, or drop it once you know that it stopped (tower_line).`))) await mark(e.id, (x) => ({ ...x, raised: now }));
		}

		const p = l.pause;
		if (p && p.until === undefined && !p.boss) { // his own pause is his to end
			const since = p.told ?? p.at, told = () => changed(line, (t) => { const at = t.look().pause; if (at && at.until === undefined) t.configure({ pause: { ...at, told: now } }); });
			if (now - since >= PAUSE_MS && (await tower(`line-pause:${line.name}:${since}`, async () => p.by, `Resource line ${line.name} is paused without an end for ${spanText(now - p.at)}: ${p.why || "no reason given"}. ${waitingText(l)} Resume it, or pause it again with an until (tower_line).`))) await told();
		}

		// An entry's first forecast says when it has waited twice as long; a booking is late 5 minutes after its time. One that waits for a booking counts too: one after the other could hold it for good, unheard. A pause does not count: the entry is measured by a new forecast after it.
		const times = forecast(l, now, ran), fresh = l.waiters.filter((w) => (p || w.held !== undefined ? w.entry.lateAt !== undefined : !w.kept && !w.carried && w.entry.lateAt === undefined && (bookedAt(w.entry) !== undefined || times.has(w.entry.id))));
		if (fresh.length) await changed(line, (t) => {
			for (const w of fresh) { const at = t.find(w.entry.id); if (at) t.put({ ...at.entry, lateAt: p || w.held !== undefined ? undefined : ((booked) => (booked !== undefined ? Math.max(booked, now) + LATE_FLOOR_MS : now + 2 * Math.max(LATE_FLOOR_MS, times.get(w.entry.id)!.high)))(bookedAt(w.entry)) }, at.k); }
		});
		const late = l.waiters.filter((w) => (w.barred !== undefined || (able(w) && !w.entry.misses)) && w.entry.late === undefined && now > (w.entry.lateAt ?? Infinity)), long = late.filter((w) => bookedAt(w.entry) === undefined), bookings = l.waiters.filter((b) => late.some((w) => w.barred === b.entry.id));
		const said = [long.length && `${long.map((w) => `${named(w.entry)} has waited ${spanText(now - w.entry.queuedAt)}`).join(", ")}, over twice the forecast`, ...late.filter((w) => !long.includes(w)).map((w) => `${named(w.entry)} has booked ${clock(bookedAt(w.entry)!, now)} and still waits`)].filter(Boolean).join("; ");
		if (late.length && (await tower(`line-late:${line.name}:${late.map((w) => w.entry.id).join(",")}`, () => workspaceOf(late[0]!.entry), `Resource line ${line.name}: ${said}. Now: ${l.holders.map((h) => (h.entry ? named(h.entry) : "a turn this sb cannot read")).join(", ") || "nobody"}.${bookings.length ? ` Kept back for a booking: ${bookings.map((b) => `${named(b.entry)} at ${clock(bookedAt(b.entry)!, now)}`).join(", ")}.` : ""} The order, the width and the caps are yours (tower_line, board_read {only:"lines"}); nothing is wrong when the line is just long.`)))
			await changed(line, (t) => { for (const { entry: e } of late) { const at = t.find(e.id); if (at) t.put({ ...at.entry, late: now }, at.k); } });
		return { look: line.look(owners), past: line.past };
	}
	/** Tells each session once that a hold on heavy work stops its entries, whatever lines they are in, and once that it is over. One that entered during the hold heard of it from its own `turn run`, and hears only of the end. */
	async function tellHolds(rows: readonly LineReading[]) {
		const now = d.now(), groups = new Map<string, { hold: string; over: boolean; say: boolean; at: { line: string; e: Entry }[] }>();
		for (const { look: l } of rows) for (const { e, held, kept } of [...l.waiters.map((w) => ({ e: w.entry, held: w.held, kept: w.kept })), ...l.holders.flatMap((h) => (h.entry ? [{ e: h.entry, held: undefined, kept: undefined }] : []))]) {
			const over = held === undefined, hold = over ? e.toldHold : held;
			if (hold === undefined || (over ? e.hold !== undefined : e.toldHold === hold) || kept) continue; // its process has yet to look, or nobody waits there
			const key = `${over ? "hold-over" : "hold"}:${hold}:${reachOf(e)}`, g = groups.get(key) ?? { hold, over, say: false, at: [] }, from = l.holds?.find((h) => h.id === hold)?.from;
			g.say ||= over || (from !== undefined && e.queuedAt < from);
			g.at.push({ line: l.line, e });
			groups.set(key, g);
		}
		if (!groups.size) return;
		const holds = d.holds?.() ?? [];
		for (const [key, g] of groups) {
			const h = holds.find((x) => x.id === g.hold), mine = g.at.map(({ line, e }) => `«${e.what}» on ${line}`).join(", "), many = g.at.length > 1;
			const text = g.over ? `${overText(h, now)}, so ${mine} ${many ? "wait" : "waits"} only for ${many ? "their turns" : "its turn"} now. Nothing to do.` : `${h ? holdText(h, now) : "heavy work is held"}. ${mine} ${many ? "keep their places and start" : "keeps its place and starts"} after that. Nothing to do.${h ? ` If it cannot wait, ${askText(h, [g.at[0]!.e.session], d.cli)}.` : ""}`;
			if (g.say && !(await send(key, () => tell(g.at[0]!.e, text)))) continue;
			for (const { line, e } of g.at) await changed(opened(line), (t) => { const at = t.find(e.id); if (at) t.put({ ...at.entry, toldHold: g.over ? undefined : g.hold }, at.k); });
		}
	}
	return {
		/** One look at every line. A look that is still at work makes this one nothing. */
		async tick(): Promise<void> {
			if (busy) return;
			busy = true;
			try {
				const at = d.now(), slept = last !== undefined && at - last > SLEPT_MS ? at - last : 0, next: LineReading[] = [];
				last = at;
				let live: Promise<LiveSession[]> | undefined;
				const owners: LineOwners = {};
				for (const name of d.names()) {
					const line = opened(name);
					try { next.push(await look(line, slept, () => (live ??= d.sessions()), owners)); } catch (error) { d.log("line-error", { line: name, text: (error as Error).message.slice(0, 200) }); }
				}
				await tellHolds(next).catch((error: Error) => d.log("line-error", { line: "holds", text: error.message.slice(0, 200) }));
				reading = next.map((r) => (moved.has(r.look.line) ? plain(opened(r.look.line)) : r));
				moved.clear();
			} finally { busy = false; }
		},
		/** The names of the lines there are. */
		names: d.names,
		/** One change of a line, which the reading has at once. */
		async change<T>(name: string, work: (t: Table) => T): Promise<T> {
			const line = opened(name), done = await changed(line, work);
			if (busy) moved.add(name);
			reading = reading?.map((r) => (r.look.line === name ? plain(line) : r));
			return done;
		},
		/** The last look's reading; undefined before the first. */
		reading: () => reading,
	};
}

export interface StartLines { stateDir: string; env: NodeJS.ProcessEnv; now(): number; log: LineWatchDeps["log"]; run: HerdrRun; sessions(): Promise<Session[]>; towers(): Pick<Towers, "status" | "head" | "runs"> | undefined; tell(session: string, text: string): Promise<Told> }
/** The watch of this server, on the lines, sessions and towers of its computer. */
/** A session of the broker's list. */
export const liveOf = (s: Session): LiveSession => {
	const { pid } = s as { pid?: unknown }; // pi-intercom's list has each session's pid; herdr.ts names only the fields the net reads
	return { id: s.id, name: nameOf(s), ...(typeof pid === "number" && Number.isSafeInteger(pid) && pid > 1 ? { pid } : {}), ...(s.herdrLocation?.workspace?.id ? { workspace: s.herdrLocation.workspace.id } : {}) };
};
export const startLines = (o: StartLines) => createLineWatch({
	wake: (session, reason) => (p => !!p && (p.wake === reason || standing(p)))(wakeParked(o.stateDir, session, reason)), // under the boss's pause it is noted, and told when he continues
	names: () => lineNames(o.stateDir), open: (line) => lineOf(o.stateDir, line, o.env, o.now), now: o.now, log: o.log, cli: cliCommand(), holds: () => readHolds(o.stateDir), startOf: (pid) => startedLater(pid, { hold: false }), birthOf, head: (session) => lineageHead(o.stateDir, session),
	sessions: async () => (await o.sessions()).map(liveOf),
	tell: async (session, text) => (await o.tell(session, text)) !== false,
	tellTower: async (workspace, text, key) => {
		const t = o.towers(), to = t && stallTarget(workspace, await workspaces(o.run).catch(() => []), t.status().map((r) => r.workspace), t.head.status()?.workspace);
		return to !== undefined && t!.runs.notice(to, text, key);
	},
});
