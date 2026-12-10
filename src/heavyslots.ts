import { randomBytes } from "node:crypto";
import { linkSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import { join } from "node:path";
import { capDir, DEVICE_FRESH_MS, type Pressure, readDevice } from "./capacity.ts";
import { type HeavyClass, type HeavyRules, heavySlots } from "./heavy.ts";
import { levelCap } from "./heavycaps.ts";
import { compareRank, isTier, orderKey, type Tier } from "./priority.ts";
import { createLog, type Fact } from "./server/log.ts";
import { awakeStep, heldDuration } from "./server/awake.ts";
import { FILES, fileOf, readOwnedText, slotOf } from "./server/record.ts";
import { readSlotUse, type SlotUse, useText } from "./server/slotuse.ts";
import { lockDirOf } from "./server/trainlock.ts";

// Heavy-job slots (docs/specs/2026-12-05-load-gate.md §4.2 to §4.4): one table for the machine, `<state dir>/locks/heavy/`, beside the train gate's named locks. A held slot is `<k>.lock`, made by the hard
// link of a finished file (so it is never seen half written, and one process wins a number), whose body names its holder. Waiters write `wait/<id>.json` and take a free slot only when they are among
// the first `free` in `orderKey` order (a 10-minute aging step; urgent first, no bypass). A boss-turn or tower request takes a slot at once, past the line, and counts as a holder. Liveness spawns
// nothing: a holder refreshes its file's mtime every 30 s, and it is dead once `process.kill(pid, 0)` fails or its file is over 3 minutes old; a waiter refreshes its own file at each 2 s look.
// The slots in force shrink with the device's pressure level (green all, amber one fewer, red one) and take nothing back. Everything here is synchronous file work but `take`'s sleep.
// Wake safety (docs/specs/2026-12-09-load-allocation.md §4): a waiter's look over 60 s late, a holder's beat over 90 s late, or a first look that finds the device row 5 minutes to 6 hours old
// means the machine slept or stood still. It marks the wake in the table's folder (`wake`, its mtime), and for 60 s after the mark every process's look evicts nothing (a holder or waiter counts while its
// pid lives), reads a row up to 6 h old as the level it carries, and takes no slot; past the minute, while the server lives and has written no row since the mark, up to 5 minutes.
// `heavy-taken` and `heavy-released` carry the awake time of the wait and the hold (`awakeMs`, server/awake.ts `awakeStep` summed over the looks and beats: a late one adds nothing unless the monotonic clock
// visibly stopped, as macOS's runs on through a sleep) beside the wall time.

export const HEARTBEAT_MS = 30_000, STALE_MS = 3 * 60_000, POLL_MS = 2_000, JITTER_MS = 500, SLOT_STEP_MIN = 10;
/** A look over `WAKE_MS` past its interval (`POLL_MS + JITTER_MS`) is a wake, which lasts `WAKE_MS`, or up to `WAKE_MAX_MS` until the server writes a row; in it a device row up to `WAKE_ROW_MS` old gives its level, an older one green (fail open). */
export const WAKE_MS = 60_000, WAKE_MAX_MS = 5 * 60_000, WAKE_ROW_MS = 6 * 3600_000;
const WAKE = "wake", LOCK = /^([1-9]\d{0,3})\.lock$/, WAIT = /^[0-9a-f]{16}\.json$/, CLASSES: readonly string[] = ["test", "build", "browser"];

/** The table's folder in the folder of the named locks (`lockDirOf` in server/trainlock.ts). */
export const heavyDirOf = (lockDir: string) => join(lockDir, "heavy");

/** The slots in force at a level: all at green (or no reading), one fewer at amber, one at red; none when the slots are off. */
export const slotsInForce = (total: number, level: Pressure | undefined) => (total <= 0 ? 0 : level === "red" ? 1 : level === "amber" ? Math.max(1, total - 1) : total);

export interface HeavyConfig { slots: number; rules: HeavyRules }
export const hardware = () => ({ cores: availableParallelism(), memGiB: totalmem() / 2 ** 30 });
/** `capacity.heavySlots` and `capacity.heavy` of `<state dir>/config.json`, read at each call; a config that does not read is the hardware's figure and no rules. */
export function readHeavyConfig(stateDir: string, hw = hardware()): HeavyConfig {
	let cap: Record<string, unknown> = {};
	try {
		const read: unknown = JSON.parse(readFileSync(join(stateDir, "config.json"), "utf8").replace(/^\uFEFF/, ""))?.capacity;
		if (read && typeof read === "object") cap = read as Record<string, unknown>;
	} catch { /* the hardware's figure */ }
	const heavy = (cap.heavy ?? {}) as Record<string, unknown>, strings = (v: unknown) => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : undefined);
	const add = strings(heavy.add), skip = strings(heavy.skip);
	return { slots: heavySlots(cap, hw.cores, hw.memGiB), rules: { ...(add ? { add } : {}), ...(skip ? { skip } : {}) } };
}

export interface SlotCount { total: number; inForce: number; level: Pressure; /** When the device row the level came from was written; none without one. */ rowAt?: number }
/** The slots now: the config's (or the hardware's) total and the level of the device row the sb server writes each minute; a row that is missing or older than `rowMs` (5 minutes; `WAKE_ROW_MS` in a wake) is green. */
export function slotCountOf(stateDir: string, now: number, rowMs = DEVICE_FRESH_MS, hw = hardware()): SlotCount {
	const total = readHeavyConfig(stateDir, hw).slots, row = readDevice(capDir(join(stateDir, "board")), now, rowMs), level = row?.pressure ?? "green";
	return { total, inForce: slotsInForce(total, level), level, ...(row ? { rowAt: row.at } : {}) };
}
/** Whether the primary sb server, which writes the device row each minute, has a record whose pid lives; no spawn. */
export function serverLives(stateDir: string): boolean {
	try {
		const pid = (JSON.parse(readOwnedText(join(stateDir, FILES.record)) ?? "null") as { pid?: unknown } | null)?.pid;
		return Number.isSafeInteger(pid) && (pid as number) > 0 && pidAlive(pid as number);
	} catch {
		return false;
	}
}
/** A table's readings of a state folder: the slot count (its level from a device row up to `rowMs` old) and whether the server that writes the row lives. */
export const stateReadings = (stateDir: string, now: () => number) => ({ slots: (rowMs: number) => slotCountOf(stateDir, now(), rowMs), writer: () => serverLives(stateDir) });

export type HeavyLog = (event: string, facts: Record<string, Fact>) => void;
/** Lines in the slot's server.log, made on the first event; a log that cannot be written loses the line. */
export function heavyLog(stateDir: string, env: NodeJS.ProcessEnv): HeavyLog {
	let log: ReturnType<typeof createLog> | undefined;
	return (event, facts) => { try { (log ??= createLog(fileOf(slotOf(stateDir, env), "log"))).line(event, facts); } catch { /* no log */ } };
}

export interface HeavyRequest { matched?: string; unit?: string; threads?(): number; session: string; name: string; /** The project and program, for the board: `web vitest`, `train web #4`. */ label: string; class: HeavyClass; tier: Tier; /** The command's first 80 characters. */ head: string; pid?: number; bypass?: "boss" | "tower"; /** A bash call's slot, held by its pi: its processes are the ones that carry its SB_HEAVY_ID (server/slotuse.ts); without it, the holder pid's descendants. */ tree?: "marked" }
interface Body { cap?: number; v: 1; id: string; pid: number; session: string; name: string; label: string; class: HeavyClass; tier: Tier; head: string; since: string; bypass?: "boss" | "tower"; tree?: "marked" }
export interface Holder extends Body { k: number }
export interface Waiter { matched?: string; unit?: string; v: 1; id: string; pid: number; session: string; name: string; label: string; class: HeavyClass; tier: Tier; head: string; queuedAt: number }
export interface Held { threads?: number; id: string; k: number; waitedMs: number; /** The level the take read (heavycaps.ts caps by it); none for a bypass. */ level?: Pressure | undefined; /** Refreshes the file's mtime, or finds it taken over (`heavy-lost`). The holder's timer runs it every 30 s. */ beat(): void; release(): void }
export interface Waiting { held?: undefined; off?: undefined; place: number; waiting: number; free: number; count: SlotCount; holders: Holder[]; /** The holders and the waiters ahead, by name. */ ahead: string[] }
/** The slots were turned off (`capacity.heavySlots: 0`) while the request waited: it runs with no slot (review F003). */
export interface Off { held?: undefined; off: true }
export type Attempt = { held: Held; off?: undefined } | Off | Waiting;
export interface Ticket { id: string; queuedAt: number; /** One look: the waiter's file written or refreshed, the dead freed, a free slot taken when this request's turn has come; with the slots off, none and no waiter. */ try(): Attempt; leave(): void }
export interface Look { holders: Holder[]; waiters: Waiter[]; count: SlotCount }
export interface TableDeps { dir: string; /** The slot count, its level from a device row no older than `rowMs`. */ slots(rowMs: number): SlotCount; now?(): number; /** `performance.now()`: a gap is the larger of the two clocks', so a stall the wall clock hides (it was set back) still counts. */ mono?(): number; alive?(pid: number): boolean; log?: HeavyLog; heartbeatMs?: number; /** Whether the server that writes the device row lives; unknown ends a wake at its minute. */ writer?(): boolean }
/** A pass over the table: `evict` frees the dead, `read` frees nothing, `wake` frees nothing and counts every entry whose pid lives, whatever its file's age. */
type Pass = "evict" | "read" | "wake";
type Stamp = { wall: number; mono: number };
export type Table = ReturnType<typeof openTable>;

const text = (v: unknown, max = 200) => typeof v === "string" && v.length <= max;
const common = (b: Record<string, unknown>) => b.v === 1 && text(b.id, 64) && Number.isSafeInteger(b.pid) && (b.pid as number) > 0 && text(b.session) && text(b.name) && text(b.label) && CLASSES.includes(b.class as string) && isTier(b.tier) && text(b.head);
const isBody = (b: unknown): b is Body => typeof b === "object" && b !== null && common(b as Record<string, unknown>) && ((b as Body).cap === undefined || (Number.isSafeInteger((b as Body).cap) && (b as Body).cap! > 0)) && text((b as Body).since, 40) && [undefined, "boss", "tower"].includes((b as Body).bypass) && [undefined, "marked"].includes((b as Body).tree);
const isWaiter = (b: unknown): b is Waiter => typeof b === "object" && b !== null && common(b as Record<string, unknown>) && Number.isFinite((b as Waiter).queuedAt);
const pidAlive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
};
const nameOf = (h: { name: string; label: string }) => h.name || h.label;
/** `1st`, `2nd`, `11th`: a waiter's place. */
export const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
const hex = (bytes: number) => randomBytes(bytes).toString("hex");

export function openTable(d: TableDeps) {
	const now = d.now ?? Date.now, mono = d.mono ?? (() => performance.now()), alive = d.alive ?? pidAlive, log = d.log ?? (() => {}), dir = d.dir, waitDir = join(dir, "wait");
	const read = (file: string) => { try { return readFileSync(file, "utf8"); } catch { return undefined; } };
	const parse = (raw: string | undefined): unknown => { try { return raw === undefined ? undefined : JSON.parse(raw); } catch { return undefined; } };
	const mtimeOf = (file: string) => { try { return statSync(file).mtimeMs; } catch { return undefined; } };
	const list = (folder: string) => { try { return readdirSync(folder); } catch { return []; } };
	const touch = (file: string) => { const t = now() / 1000; utimesSync(file, t, t); };
	const live = (pid: number, file: string, pass: Pass) => { const at = mtimeOf(file); return at !== undefined && (pass === "wake" || now() - at <= STALE_MS) && alive(pid); };
	const stamp = (): Stamp => ({ wall: now(), mono: mono() }), gapOf = (from: Stamp, to: Stamp) => Math.max(to.wall - from.wall, to.mono - from.mono);
	/** The wake's mark as a look at `wall` reads it: one up to `WAKE_MS` ahead is the wake's start (a clock stepped back after it, review F004); one further ahead is none. */
	const markFile = join(dir, WAKE), markAt = (wall: number) => { const m = mtimeOf(markFile); return m !== undefined && m - wall > WAKE_MS ? undefined : m; };
	/** Marks the machine's wake at `wall` (a mark moves back only from over `WAKE_MS` ahead); a mark that cannot be written leaves the looks as outside a wake. */
	const markWake = (wall: number, facts: Record<string, Fact>) => {
		log("heavy-wake", facts);
		try { if (!((markAt(wall) ?? -Infinity) >= wall)) (writeFileSync(markFile, "", { mode: 0o600 }), utimesSync(markFile, wall / 1000, wall / 1000)); } catch { /* unmarked */ }
	};

	/** The live holders by slot; with `evict`, a dead one's file is moved aside, checked to be the body judged dead, and removed (a live one moved by a race is linked back). */
	function holders(pass: Pass): Holder[] {
		const out: Holder[] = [], evict = pass === "evict";
		for (const name of list(dir)) {
			const m = LOCK.exec(name);
			if (!m) {
				if (evict && /\.(?:tmp|gone)$/.test(name) && now() - (mtimeOf(join(dir, name)) ?? now()) > STALE_MS) try { unlinkSync(join(dir, name)); } catch { /* gone */ } // a crashed writer's leftover
				continue;
			}
			const file = join(dir, name), raw = read(file), body = parse(raw);
			if (raw === undefined) continue;
			if (isBody(body) && live(body.pid, file, pass)) out.push({ ...body, k: Number(m[1]) });
			else if (evict) free(file, raw, isBody(body) ? body : undefined, Number(m[1]));
		}
		return out.sort((a, b) => a.k - b.k);
	}
	function free(file: string, raw: string, body: Body | undefined, k: number) {
		const aside = `${file}.${hex(6)}.gone`;
		try { renameSync(file, aside); } catch { return; }
		try { touch(aside); } catch { /* a leftover's age then is the old file's */ } // fresh, so another look does not sweep it as a crashed writer's
		const moved = read(aside);
		if (moved !== raw) try { linkSync(aside, file); } catch { /* taken meanwhile: that holder finds itself lost at its next beat */ }
		try { unlinkSync(aside); } catch { /* gone */ }
		if (moved === raw) log("heavy-lost", { id: body?.id, slot: k, pid: body?.pid, why: !body ? "unreadable" : alive(body.pid) ? "stale" : "gone" });
	}
	/** The live waiters in their order; with `evict`, a dead one's file is removed. */
	function waiters(pass: Pass): Waiter[] {
		const out: Waiter[] = [], evict = pass === "evict";
		for (const name of list(waitDir)) {
			const file = join(waitDir, name);
			if (!WAIT.test(name)) {
				if (evict && name.endsWith(".tmp") && now() - (mtimeOf(file) ?? now()) > STALE_MS) try { unlinkSync(file); } catch { /* gone */ }
				continue;
			}
			const body = parse(read(file));
			if (isWaiter(body) && `${body.id}.json` === name && live(body.pid, file, pass)) out.push(body);
			else if (evict) try { unlinkSync(file); } catch { /* gone */ }
		}
		const ranks = orderKey(out.map((w) => ({ id: w.id, queuedAt: w.queuedAt, tier: w.tier })), [], SLOT_STEP_MIN).ranks, byId = new Map(out.map((w) => [w.id, w]));
		return [...ranks.values()].sort(compareRank).map((r) => byId.get(r.id)!);
	}
	/** Takes the lowest free slot number for `body`; the link fails for all but one process per number. */
	function claim(body: Body, queuedAt: number, count: SlotCount | undefined, awakeMs = 0): Held | undefined {
		const raw = JSON.stringify(body), temp = join(dir, `.${body.id}.${hex(4)}.tmp`);
		writeFileSync(temp, raw, { mode: 0o600 });
		touch(temp);
		try {
			const taken = new Set(list(dir).flatMap((n) => { const m = LOCK.exec(n); return m ? [Number(m[1])] : []; }));
			for (let k = 1; k <= 9999; k++) if (!taken.has(k) && link(temp, k)) return hold(k, raw, body, queuedAt, count, awakeMs);
			return undefined;
		} finally {
			try { unlinkSync(temp); } catch { /* linked into place, or never made */ }
		}
	}
	/** `<k>.lock` made from the finished file `temp`; false when another process holds that number. */
	function link(temp: string, k: number): boolean {
		try {
			linkSync(temp, join(dir, `${k}.lock`));
			return true;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
			throw error;
		}
	}
	/** Writes `raw` whole under another name and links it into `<k>.lock`: a lost holder taking its slot back. */
	function relink(k: number, raw: string, id: string): boolean {
		const temp = join(dir, `.${id}.${hex(4)}.tmp`);
		try {
			writeFileSync(temp, raw, { mode: 0o600 });
			touch(temp);
			return link(temp, k);
		} catch {
			return false; // the next beat tries again
		} finally {
			try { unlinkSync(temp); } catch { /* linked into place, or never made */ }
		}
	}
	function hold(k: number, raw: string, body: Body, queuedAt: number, count: SlotCount | undefined, waitedAwake: number): Held {
		const file = join(dir, `${k}.lock`), took = now();
		let released = false, lost = false, beatAt = stamp(), heldAwake = 0;
		// A holder whose file was taken over or swept while it stalled keeps running, and takes its slot back at a beat that finds the slot free, so it counts again (review F009).
		const beat = () => {
			if (released) return;
			const at = stamp(), gap = gapOf(beatAt, at);
			heldAwake += awakeStep(beatAt, at, d.heartbeatMs ?? HEARTBEAT_MS);
			if ((beatAt = at), gap > (d.heartbeatMs ?? HEARTBEAT_MS) + WAKE_MS) markWake(at.wall, { id: body.id, slot: k, gapMs: Math.round(gap), why: "beat" });
			if (!lost && read(file) !== raw) (lost = true), log("heavy-lost", { id: body.id, slot: k, why: "taken" });
			if (lost) return void (relink(k, raw, body.id) && ((lost = false), log("heavy-retaken", { id: body.id, slot: k })));
			try { touch(file); } catch { /* the next beat tries again */ }
		};
		const timer = setInterval(beat, d.heartbeatMs ?? HEARTBEAT_MS);
		timer.unref?.();
		log(body.bypass ? "heavy-bypass" : "heavy-taken", body.bypass ? { id: body.id, slot: k, class: body.class, why: body.bypass } : { id: body.id, slot: k, class: body.class, tier: body.tier, waitedMs: took - queuedAt, awakeMs: Math.round(waitedAwake), level: count?.level });
		return {
			id: body.id, k, waitedMs: took - queuedAt, level: count?.level, beat,
			release() {
				if (released) return;
				released = true;
				clearInterval(timer);
				if (!lost && read(file) === raw) try { unlinkSync(file); } catch { /* gone */ }
				const at = stamp(), awakeMs = heldAwake + awakeStep(beatAt, at, d.heartbeatMs ?? HEARTBEAT_MS);
				log("heavy-released", { id: body.id, slot: k, heldMs: Math.round(heldDuration(at.wall - took, awakeMs)), awakeMs: Math.round(awakeMs) });
			},
		};
	}

	function ticket(req: HeavyRequest): Ticket {
		const id = hex(8), queuedAt = now(), pid = req.pid ?? process.pid, waitFile = join(waitDir, `${id}.json`);
		const who = { v: 1 as const, id, pid, session: req.session, ...(req.matched && { matched: req.matched, unit: req.unit ?? req.session }), name: req.name, label: req.label, class: req.class, tier: req.tier, head: req.head, ...(req.tree ? { tree: req.tree } : {}) };
		const leave = () => { try { unlinkSync(waitFile); } catch { /* not waiting */ } };
		let last: Stamp | undefined, awake = 0; // this ticket's previous look, and the awake time of its wait
		/** Whether a look at `at` falls in the machine's wake, once it marked its own gap since `last` or, as a first look, a device row (`read`, up to 6 h) over 5 minutes old. */
		const waking = (at: Stamp, read: SlotCount) => {
			const first = !last, gap = last ? gapOf(last, at) : 0;
			if (last) awake += awakeStep(last, at, POLL_MS + JITTER_MS);
			if ((last = at), gap > POLL_MS + JITTER_MS + WAKE_MS) markWake(at.wall, { id, gapMs: Math.round(gap), why: "look" });
			let mark = markAt(at.wall);
			// With or without a holder that missed its beats; a missing row marks nothing, and nothing marks again over a mark newer than the row, so a server that is gone gives one quiet minute.
			const rowAge = read.rowAt === undefined ? undefined : at.wall - read.rowAt;
			if (first && rowAge !== undefined && rowAge > DEVICE_FRESH_MS && rowAge <= WAKE_ROW_MS && !(mark !== undefined && mark > read.rowAt!)) (markWake(at.wall, { id, rowAgeMs: rowAge, why: "row" }), (mark = markAt(at.wall)));
			const age = mark === undefined ? Infinity : Math.max(0, at.wall - mark);
			return age < WAKE_MS || (age < WAKE_MAX_MS && !(read.rowAt !== undefined && read.rowAt > mark!) && (d.writer?.() ?? false));
		};
		/** The waiter's file, written whole under another name and renamed into place, or refreshed. */
		const enter = () => {
			try { return touch(waitFile); } catch { /* not there yet, or removed as dead: written again */ }
			const temp = join(waitDir, `.${id}.${hex(4)}.tmp`);
			writeFileSync(temp, JSON.stringify({ ...who, queuedAt } satisfies Waiter), { mode: 0o600 });
			touch(temp);
			renameSync(temp, waitFile);
		};
		return {
			id, queuedAt, leave,
			try(): Attempt {
				const at = stamp(), read = d.slots(WAKE_ROW_MS);
				if (read.total <= 0) return (leave(), { off: true });
				mkdirSync(waitDir, { recursive: true, mode: 0o700 });
				// Outside a wake a row over 5 minutes old reads green; a count with no row time is taken as it is.
				const wake = waking(at, read), count = wake || read.rowAt === undefined || at.wall - read.rowAt <= DEVICE_FRESH_MS ? read : { ...read, inForce: slotsInForce(read.total, "green"), level: "green" as const };
				const body: Body = { ...who, since: new Date(now()).toISOString(), ...(req.bypass ? { bypass: req.bypass } : {}) };
				if (req.bypass) {
					const held = claim(body, queuedAt, undefined, awake);
					if (held) return { held };
				}
				enter();
				// The waiters before the holders: a waiter that took a slot made its file before it removed its waiter's, so no look counts it in neither.
				const pass: Pass = wake ? "wake" : "evict", ws = waiters(pass), hs = holders(pass);
				const place = ws.findIndex((w) => w.id === id) + 1 || ws.length + 1, free = Math.max(0, count.inForce - hs.length);
				if (!wake && place <= free) {
					const threads = req.threads?.();
					if (threads && Number.isSafeInteger(threads) && threads > 0) body.cap = levelCap(threads, count.level);
					const held = claim(body, queuedAt, count, awake);
					if (held && threads !== undefined) held.threads = threads;
					if (held) return (leave(), { held });
				}
				return { place, waiting: Math.max(ws.length, place), free, count, holders: hs, ahead: [...hs.map(nameOf), ...ws.slice(0, place - 1).map(nameOf)] };
			},
		};
	}

	return {
		count: () => d.slots(DEVICE_FRESH_MS),
		ticket, waiters: () => waiters("read"),
		/** What the table holds now, read only: the live holders by slot and the live waiters in their order. */
		look: (): Look => ({ holders: holders("read"), waiters: waiters("read"), count: d.slots(DEVICE_FRESH_MS) }),
		/** Waits for a slot: a look every 2 s and up to 0.5 s more, `onWait` after each that did not take one; nothing when `signal` ends the wait or the slots are turned off, its waiter then gone. */
		async take(req: HeavyRequest, o: { sleep(ms: number): Promise<void>; signal?: AbortSignal | undefined; onWait?(a: Waiting): void; random?(): number }): Promise<Held | undefined> {
			const t = ticket(req), signal = o.signal;
			let wake = () => {};
			const stopped = new Promise<void>((done) => (wake = done));
			signal?.addEventListener("abort", wake, { once: true });
			try {
				while (!signal?.aborted) {
					const a = t.try();
					if (a.held || a.off) return a.held;
					o.onWait?.(a);
					await Promise.race([o.sleep(POLL_MS + Math.floor((o.random ?? Math.random)() * JITTER_MS)), stopped]);
				}
				return undefined;
			} finally {
				signal?.removeEventListener("abort", wake);
				t.leave();
			}
		},
	};
}

/** The board's line: `heavy 3/3: web vitest (web-test, 4 min) · train web #4 (2 min) · 2 waiting`, a measured holder with its use (`web vitest (web-test, 42 min awake, 6.3 cores, 7.1 GB, 31 procs)`); nothing while nothing is held or waits. */
export function heavyLines(l: Look, now: number, use?: ReadonlyMap<string, SlotUse>): string[] {
	if (!l.holders.length && !l.waiters.length) return [];
	const min = (since: string) => Math.floor(heldDuration(now - Date.parse(since)) / 60_000);
	const parts = l.holders.map((h) => ((u) => `${h.label} (${h.name ? `${h.name}, ` : ""}${u ? useText(u) : `${min(h.since)} min`})`)(use?.get(h.id)));
	return [`heavy ${l.holders.length}/${l.count.inForce}: ${[...parts, ...(l.waiters.length ? [`${l.waiters.length} waiting`] : [])].join(" · ")}`];
}
/** The heavy line of a state folder's table, read only (`/boss board`). */
export const boardHeavy = (stateDir: string, now: number) => heavyLines(openTable({ dir: heavyDirOf(lockDirOf(stateDir)), now: () => now, slots: () => slotCountOf(stateDir, now) }).look(), now, readSlotUse(stateDir, now));
