import { statSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { PoolFacts } from "./pool/cap.ts";
import { createPoolReader } from "./pool/reader.ts";
import { type PoolRow, poolRows } from "./pool/view.ts";
import { type BoardItem, clean, type Count, type Entry, joinLocal, type LiveMain, type ParkLine, type Src } from "./board.ts";
import { cachedWaits } from "./heavy/waits.ts";
import { queueActivities } from "./queued.ts";
import type { LineReading } from "./lineboard.ts";
import { launchOrder, QUEUE, queueDir, readTickets } from "./capqueue.ts";
import type { Place } from "./lineforecast.ts";
import { type Background, backgroundText } from "./background.ts";
import { lineEntries } from "./boardline.ts";
import type { Plan } from "./boardplan.ts";
import { type ClaimSum, claimsText } from "./claims.ts";
import { capDir, capLine, type DeviceCap, readDevice, rowCap, snoozeLine, underFor } from "./capacity.ts";
import { showParked } from './parkboard.ts';
import { type Away, awayRef } from './away.ts';
import { isCoordinatorDuty } from "./duty.ts";
import { displayJson, stamp } from "./displayfiles.ts";
import { readHold, readHolding } from "./hold.ts";
import type { Net } from "./net.ts";
import type { Snooze } from "./snooze.ts";
import { holdsTopic, readTopic, topicsDir } from "./topic.ts";
import type { MainPick } from "./host/main-launch.ts";

/** The put-away list as a page draws it (away.ts); the work board shows its `needs` as ordinary rows. */
export type AwayView = Away;
type Keyed = { key: string; subs: Keyed[] };

// The work board on the boss's own page and in `/boss board` (docs/specs/2026-11-09-board-view.md): the rows of THIS computer's board, built with the code a tower's `board_read` uses (`lineEntries` and `joinLocal`), unscrubbed (the boss's own
// view keeps raw text, as `board_read` does outside a remote turn) and cut to the board's caps by the reader. An ended entry stays while its file exists. Allies' boards are never an input here: the rows come from the files of this computer and its live mains.

/**
 * One row. `updated` (epoch ms) is when the line was written, not how long ago: the snapshot carries it so a page is sent only when the board moved, and the page counts the age itself. `stale`: a live main that is idle, whose line is over 2 hours old
 * (as `board_read`); `open`: see below. A live main with no line is a row with its name and tab only.
 */
export interface BoardViewRow {
	parked?: ParkLine;
	pick?: Pick<MainPick, "by" | "key" | "model" | "thinking">;
	activity?: string; background?: Background;
	steers?: LiveMain["steers"];
	session: string;
	workspace: string;
	tab: string;
	/** The main's name; an ended row has the name an auto line kept (`who`), else none. */
	main: string;
	role?: "train";
	/** The net mark of a live main (`working`, `waiting`, `idle`, `commanding`, `done`, `error`, `unknown`), or `ended`. */
	state: string;
	now?: string;
	items: BoardItem[];
	/** An auto line's plan (boardplan.ts): its open todos as a graph; the page draws it in place of the checklist. An older main's line has none. */
	plan?: Plan;
	src?: Src;
	count?: Count;
	updated?: number;
	stale?: true;
	/** An ended row whose session is still open: it is not a main now (a takeover made it a member, or Herdr missed its pane for a reading). Clear tells it (B5: unless the agent is closed). */
	open?: true;
	/** Capacity (docs/specs/2026-11-24-capacity.md): the main's points in use and ready todos, and its pause (`quota · resumes 16:02`), from the sb server's device row; `stale` is then the server's mark. */
	points?: number; ready?: number; paused?: string; pausedUntil?: number; /** Its launches in the red gate's queue (docs/specs/2026-12-05-load-gate.md §2.5): this computer only. */ queued?: string[];
	/** The snoozes of its stale reminder that hold (docs/specs/2026-11-28-stale-snooze.md), from the device row; this computer's page and `/boss board` only. */
	snoozes?: Snooze[];
	/** Its claimed todos nobody works on, and since when the oldest (claims.ts, docs/specs/2026-12-24-claims.md): the page counts the days itself. */
	claims?: ClaimSum;
	/** The main's deployed units by name and points (docs/specs/2026-11-24-capacity-supply/spec.md), from the device row's local `units`: this computer's page only (the board reaches no link, remote turn, or operate slice). */
	units?: { name: string; points: number }[];
}
/** The device row as the page shows it: numbers only. */
/** `held` and `holds` (docs/specs/2026-11-26-device-hold.md): who holds this box, and the boxes this device holds with whether each honours it (hold.ts, the capacity watch's `_hold.json`). */
export interface CapView { /** The work pool's facts (docs/specs/2026-12-02-todo-pool.md §7). */ pool?: PoolFacts; points: number; budget?: number; load1: number; cores: number; ready: number; underMinutes?: number; paused: number; held?: { label: string; short: string; main: string }; holds?: { label: string; short: string; main: string; honoured: boolean }[] }
export const capView = (d: DeviceCap, now: number): CapView => ({ points: d.points, ...(d.budget !== undefined ? { budget: d.budget } : {}), load1: d.load1, cores: d.cores, ready: d.ready, ...(underFor(d, now) !== undefined ? { underMinutes: Math.floor(underFor(d, now)! / 60_000) } : {}), paused: d.mains.filter((r) => r.paused).length, ...(d.pool ? { pool: (({ units: _u, claims: _c, ...f }) => f)(d.pool) } : {}) });

/** A device row's units as the page draws them: a name and finite points each, at most 32 (the file is the server's, read as it is). */
const unitsOf = (v: unknown) => (Array.isArray(v) ? v.slice(0, 32).flatMap((u: { name?: unknown; points?: unknown } | null) => (typeof u?.name === "string" && u.name && typeof u.points === "number" && Number.isFinite(u.points) && u.points >= 0 ? [{ name: u.name.slice(0, 40), points: u.points }] : [])) : undefined);

/** The ended rows shown are the newest this many (a folder that kept a hundred dead lines shows the latest); live mains are all shown. */
export const MAX_ENDED = 100;

/** The live mains of the net snapshot the server already built (units of this computer's own bases; a box this computer operates is another computer's board). */
export function mainsOfNet(net: Pick<Net, "bases">): LiveMain[] {
	return net.bases.filter((b) => !b.box).flatMap((b) => b.tabs.flatMap((t) => t.units.filter((u) => u.role === "main" || u.role === "train").map((u): LiveMain => ({
		session: u.key, ...((u.mark === "commanding" || u.background?.kind === "heavy" || (u.background?.kind === "line" && u.background.state !== "running")) && u.background ? { background: u.background } : {}), steers: u.subs.flatMap(s => s.steeredAt ? [{ name: s.name, at: s.steeredAt }] : []), ...(u.role === "train" ? { role: "train" as const } : {}), name: clean(u.name, 40), workspaceId: b.id, workspace: clean(b.label, 40), tab: clean(t.label, 40), state: u.mark, commanding: u.mark === "commanding", ...(u.role === "main" && isCoordinatorDuty(u.duty) ? { duty: u.duty } : {}),
	}))));
}

/** The session ids of every unit of this computer's own bases (any role, subagents too): the sessions that are open. */
export function openSessions(net: Pick<Net, "bases">): Set<string> {
	const keys = new Set<string>(), add = (u: Keyed): void => (keys.add(u.key), u.subs.forEach(add));
	for (const b of net.bases.filter((x) => !x.box)) (b.tower && add(b.tower), b.tabs.forEach((t) => t.units.forEach(add)), b.outside.forEach(add));
	return keys;
}

/** The rows: every live main in net order (the entry it wrote, if any), then the ended entries, newest first. `open`: the sessions that are open; an ended row among them is marked `open`. `dev`: the device row, whose numbers and stale mark the live rows take (Clear keeps the board's own rule). */
export function boardRows(entries: Entry[], mains: LiveMain[], now: number, open: ReadonlySet<string> = new Set(), dev?: DeviceCap): BoardViewRow[] {
	const liveFacts = new Map(mains.map(m => [m.session, m]));
	const written = new Map(entries.map((e) => [e.session, e.updated])), plans = new Map(entries.flatMap((e) => (e.plan ? [[e.session, e.plan] as const] : []))), all = joinLocal(entries, mains, now, { keepEnded: true });
	const live = all.filter((r) => r.state !== "ended"), ended = all.filter((r) => r.state === "ended").sort((a, b) => (written.get(b.session) ?? 0) - (written.get(a.session) ?? 0)).slice(0, MAX_ENDED);
	return [...live, ...ended].map((r): BoardViewRow => {
		const { background: bg, steers } = liveFacts.get(r.session) ?? {}, updated = r.now === undefined ? undefined : written.get(r.session), plan = r.now === undefined ? undefined : plans.get(r.session), { stale, ...cap } = rowCap(dev, r.session, now), mr = dev?.mains.find((x) => x.session === r.session), until = mr?.paused?.until, units = unitsOf(mr?.units);
		return {
			session: r.session, ...(r.activity && { activity: r.activity }), ...(bg && { background: bg }), ...(steers?.length && { steers }), workspace: r.workspace, tab: r.tab, main: r.main || r.who || "", ...(r.role ? { role: r.role } : {}), state: r.state, ...(r.now !== undefined ? { now: r.now } : {}), items: r.items, ...(plan ? { plan } : {}),
			...(r.src ? { src: r.src } : {}), ...(r.count ? { count: r.count } : {}), ...(r.claims ? { claims: r.claims } : {}), ...(updated !== undefined ? { updated } : {}), ...(!bg && !r.activity && (stale ?? r.stale) ? { stale: true as const } : {}), ...(r.state === "ended" && open.has(r.session) ? { open: true as const } : {}), ...cap, ...(until !== undefined ? { pausedUntil: until } : {}), ...(units ? { units } : {}),
		};
	});
}

/**
 * The board lines of the capacity folder (boardline.ts), parsed again only when the folder changed: the listing with each file's name, size, modified time and inode (a writer replaces a file by rename, so a rewrite is a new inode even at the same size and millisecond). The signature costs a
 * `stat` per file, not a parse, and the net reads the board at every poll. A file that cannot be statted leaves nothing cached.
 */
export function cachedEntries(read: (dir: string) => Entry[] = lineEntries) {
	let last: { dir: string; sig: string; entries: Entry[] } | undefined;
	return (dir: string): Entry[] => {
		let sig: string | undefined;
		try {
			const caps = capDir(dir);
			sig = readdirSync(caps).filter((n) => n.endsWith(".json") && !n.startsWith("_")).sort().map((n) => { return `${n}:${stamp(statSync(join(caps, n), { bigint: true }))}`; }).join("|");
		} catch { /* no folder yet, or a file went away between the listing and the stat: read it plainly */ }
		if (sig !== undefined && last?.dir === dir && last.sig === sig) return last.entries;
		const entries = read(dir);
		last = sig === undefined ? undefined : { dir, sig, entries };
		return entries;
	};
}

/** What the net reads the board through (`netSource`'s `board`): nothing when there is no row, so an empty computer's snapshot has no `board`. A failed read leaves the board out and the net up. `entries`: how the folder is parsed (a test counts it). */
export function boardSeam(o: { dir: string; now(): number; entries?: (dir: string) => Entry[]; /** The sb server's reading of the resource lines; without it the files are read. */ lines?(): readonly LineReading[] | undefined }) {
	const entries = cachedEntries(o.entries), waits = cachedWaits(dirname(o.dir), (dir, now) => queueActivities(dir, now, o.lines?.()?.map((r) => r.look))), begin = displayJson(), pool = createPoolReader(dirname(o.dir));
	// Non-mains have no capacity row. Launch files are replaced by rename: one directory stamp per reading.
	const queue = queueDir(capDir(o.dir));
	let away: AwayView | undefined, sign: string | undefined, launches = new Map<string, Place>(), expires = Infinity;
	return { begin, waits: () => waits(o.now()),
		launches(): ReadonlyMap<string, Place> | null {
			try {
				const stat = statSync(queue, { bigint: true, throwIfNoEntry: false }), next = stat && stamp(stat), now = o.now();
				if (next !== sign || now >= expires) {
					const list = stat ? launchOrder(readTickets(queue, now), now) : [];
					launches = new Map();
					expires = Infinity;
					for (const [i, { ticket: t }] of list.entries()) {
						if (!launches.has(t.session)) launches.set(t.session, { line: t.name, at: "waiting", place: i + 1 });
						if (t.granted && t.granted.at + QUEUE.grantMs > now) expires = Math.min(expires, t.granted.at + QUEUE.grantMs);
					}
					sign = next;
				}
				return launches;
			} catch { return null; }
		},
		/** `live`: the session ids the broker lists now; a session it lists is open even when Herdr's reading has no pane for it (BV2-F002, the rule `/boss board` uses). */
		rows(net: Pick<Net, "bases">, live: readonly string[] = [], read = begin()): BoardViewRow[] | undefined {
			away = undefined;
			try {
				const open = openSessions(net);
				for (const id of live) open.add(id);
				const mains = mainsOfNet(net), dir = topicsDir(dirname(o.dir));
				const rows = boardRows(entries(o.dir), mains, o.now(), open, readDevice(capDir(o.dir), o.now(), undefined, read));
				const put = showParked(dirname(o.dir), rows, open, o.now());
				if (put.rows.length || put.needs.length || put.closed.length) away = put;
				const owners = new Set(mains.filter(m => holdsTopic({ role: m.role ?? "main", duty: m.duty })).map(m => m.session));
				for (const row of rows) {
					const p = owners.has(row.session) && readTopic(dir, row.session, undefined, read)?.pick;
					if (p) row.pick = { by: p.by, key: p.key, model: p.model, thinking: p.thinking ?? (p.thinkingBias ? "auto" : undefined) };
				}
				return rows.length ? rows : undefined;
			} catch {
				return undefined;
			}
		},
		/** The mains the last reading of the rows found put away, behind the board's one folded line. */
		away: () => away,
		/** A put-away session's file, by its id. */
		asleep: (key: string) => { try { return awayRef(dirname(o.dir), key, o.now()); } catch { return undefined; } },
		/** The work pool's open and claimed items (pool/view.ts) for the head page's Pool fold; none when it is empty. */
		pool: (): PoolRow[] | undefined => { try { return ((r) => (r.length ? r : undefined))(poolRows(dirname(o.dir), pool)); } catch { return undefined; } },
		/** The device row (capacity.ts) for the board's fold; none without a fresh one. */
		capacity(read = begin()): CapView | undefined {
			const dir = capDir(o.dir), d = readDevice(dir, o.now(), undefined, read), h = readHold(dir, o.now(), false, read), mine = readHolding(dir, o.now(), read);
			return d && { ...capView(d, o.now()), ...(h ? { held: { label: h.label, short: h.short, main: h.byName } } : {}), ...(mine.length ? { holds: mine.map((x) => ({ label: x.label, short: x.short, main: x.main, honoured: x.honoured })) } : {}) };
		},
	};
}
export type BoardSeam = Omit<ReturnType<typeof boardSeam>, "launches" | "away" | "asleep"> & Partial<Pick<ReturnType<typeof boardSeam>, "launches" | "away" | "asleep">>;

const MIN = 60_000;
/** `12 min ago`, `3 h ago`, `2 d ago`. */
export function agoText(ms: number): string {
	const n = Math.max(0, ms);
	return n < MIN ? "under 1 min ago" : n < 60 * MIN ? `${Math.floor(n / MIN)} min ago` : n < 24 * 60 * MIN ? `${Math.floor(n / (60 * MIN))} h ago` : `${Math.floor(n / (24 * 60 * MIN))} d ago`;
}
/** The done count of a row: an auto line's own count, else its items. None when there is nothing to count. */
export function doneCount(r: Pick<BoardViewRow, "items" | "count">): { done: number; total: number } | undefined {
	if (r.count) return r.count;
	return r.items.length ? { done: r.items.filter((i) => i.done).length, total: r.items.length } : undefined;
}

/** `/boss board`: the rows as text, one line each: `workspace › tab · main · state · now · n/m · age`, with `stale` marked (an ended row says so as its state). */
export function boardText(rows: BoardViewRow[], now: number, dev?: DeviceCap, holds: readonly string[] = []): string {
	if (!rows.length) return ["The work board is empty: no main has joined and no line is left.", ...holds].join("\n");
	const stale = rows.filter((r) => r.stale).length, ended = rows.filter((r) => r.state === "ended").length, bare = rows.filter((r) => r.now === undefined && r.state !== "ended").length, parked = rows.filter((r) => r.state === "parked").length;
	const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`, notes = [stale && `${stale} idle over 2 h`, ended && `${ended} ended`, bare && `${plural(bare, "main")} wrote none`, parked && `${parked} put away and in need of somebody: /boss board show <name or id>`].filter(Boolean);
	const head = `Work board: ${plural(rows.length - bare, "line")}${notes.length ? ` (${notes.join(", ")})` : ""}`;
	const lines = rows.map((r) => {
		const count = doneCount(r);
		return [[r.workspace, r.tab].filter(Boolean).join(" › "), r.main || r.session.slice(0, 8), ...(r.role ? ["train"] : []), r.open ? "not a main" : r.state, r.activity ?? (r.background && backgroundText(r.background, now)), r.now ?? "no line", ...(r.steers ?? []).map(s => `${s.name} steered ${s.at}`), ...(count ? [`${count.done}/${count.total}`] : []), ...(r.updated !== undefined ? [agoText(now - r.updated)] : []), ...(r.points !== undefined ? [`${r.points} pts`] : []), ...(r.ready ? [`${r.ready} ready`] : []), ...(r.paused ? [r.paused] : []), ...(r.queued?.length ? [`queued ${r.queued.join(", ")}`] : []), ...(r.snoozes ?? []).map((s) => snoozeLine(s, now)), ...(r.claims ? [claimsText(r.claims, now)] : []), ...(r.stale ? ["stale"] : [])].filter(Boolean).join(" · ");
	});
	return [head, ...(dev ? [capLine(dev, now)] : []), ...holds, ...lines].join("\n"); // `holds`: a device hold's lines (hold.ts `holdLines`)
}
