import { linkSync, mkdirSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import { join } from "node:path";
import { capDir, DEVICE_FRESH_MS, type Pressure, readDevice } from "./capacity.ts";
import { type HeavyClass, type HeavyRules, heavySlots } from "./heavy.ts";
import { levelCap } from "./heavycaps.ts";
import { type HeavyHold, holdReader, type HoldReader, holdText } from "./heavyhold.ts";
import { compareRank, isTier, orderKey, type Tier } from "./priority.ts";
import { createLog } from "./server/log.ts";
import { heldDuration, type Stamp } from "./server/awake.ts";
import { FILES, fileOf, readOwnedText, slotOf } from "./server/record.ts";
import { lentIn, readSlotUse, type SlotUse, useText } from "./server/slotuse.ts";
import { lockDirOf } from "./server/trainlock.ts";
import { TOP_SESSION } from "./turnmark.ts";
import { beatWatch, HEARTBEAT_MS, hex, JITTER_MS, lookWatch, type Pass, pidAlive, POLL_MS, type SlotLog, slotFiles, WAKE_ROW_MS } from "./slotfiles.ts";
export { HEARTBEAT_MS, JITTER_MS, lookInWake, ordinal, pidAlive, POLL_MS, STALE_MS, WAKE_MAX_MS, WAKE_MS, WAKE_ROW_MS } from "./slotfiles.ts";

// Heavy-job slots (docs/specs/2026-12-05-load-gate.md §4.2 to §4.4): one table for the machine, `<state dir>/locks/heavy/`, beside the train gate's named locks. A held slot is `<k>.lock`, made by the hard
// link of a finished file (so it is never seen half written, and one process wins a number), whose body names its holder. Waiters write `wait/<id>.json` and take a free slot only when they are among
// the first `free` in `orderKey` order (a 10-minute aging step; urgent first, no bypass). A boss-turn or tower request takes a slot at once, past the line, and counts as a holder. Liveness spawns
// nothing: a holder refreshes its file's mtime every 30 s, and it is dead once `process.kill(pid, 0)` fails or its file is over 3 minutes old; a waiter refreshes its own file at each 2 s look.
// The slots in force shrink with the device's pressure level (green all, amber one fewer, red one) and take nothing back. Everything here is synchronous file work but `take`'s sleep. The file steps, the
// heartbeats and the wake rule are slotfiles.ts's, which the resource lines (lines.ts) use too.
// Wake safety (docs/specs/2026-12-09-load-allocation.md §4): a waiter's look over 60 s late, a holder's beat over 90 s late, or a first look that finds the device row 5 minutes to 6 hours old
// means the machine slept or stood still. It marks the wake in the table's folder (`wake`, its mtime), and for 60 s after the mark every process's look evicts nothing (a holder or waiter counts while its
// pid lives), reads a row up to 6 h old as the level it carries, and takes no slot; past the minute, while the server lives and has written no row since the mark, up to 5 minutes.
// A holder that sleeps (server/slotuse.ts measures it: 10 awake minutes with no CPU; the load-allocation spec's §2) lends its slot: it counts as none while it sleeps, so one more is let in, and as one again once it
// works, so nobody is until the count is back in bounds. A turn's program that runs on the slot of a command waiting for its line (server/turncli.ts) is that slot's borrower too, noted in `lent/<holder>.json`.
// `heavy-taken` and `heavy-released` carry the awake time of the wait and the hold (`awakeMs`, server/awake.ts `awakeStep` summed over the looks and beats: a late one adds nothing unless the monotonic clock
// visibly stopped, as macOS's runs on through a sleep) beside the wall time.

export const SLOT_STEP_MIN = 10;
const LOCK = /^([1-9]\d{0,3})\.lock$/, WAIT = /^[0-9a-f]{16}\.json$/, CLASSES: readonly string[] = ["test", "build", "browser"];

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
/** A table's readings of a state folder: the slot count (its level from a device row up to `rowMs` old), whether the server that writes the row lives, and the holds on heavy work. */
export const stateReadings = (stateDir: string, now: () => number, log?: SlotLog) => ({ slots: (rowMs: number) => slotCountOf(stateDir, now(), rowMs), writer: () => serverLives(stateDir), holds: holdReader(stateDir, now, log), asleep: () => lentIn(stateDir, now()) });

export type HeavyLog = SlotLog;
/** Lines in the slot's server.log, made on the first event; a log that cannot be written loses the line. */
export function heavyLog(stateDir: string, env: NodeJS.ProcessEnv): HeavyLog {
	let log: ReturnType<typeof createLog> | undefined;
	return (event, facts) => { try { (log ??= createLog(fileOf(slotOf(stateDir, env), "log"))).line(event, facts); } catch { /* no log */ } };
}

export interface HeavyRequest { matched?: string; unit?: string; threads?(): number; session: string; name: string; /** The project and program, for the board: `web vitest`, `train web #4`. */ label: string; class: HeavyClass; tier: Tier; /** The command's first 80 characters. */ head: string; pid?: number; bypass?: "boss" | "tower"; /** A bash call's slot, held by its pi: its processes are the ones that carry its SB_HEAVY_ID (server/slotuse.ts); without it, the holder pid's descendants. */ tree?: "marked"; /** For a hold's exceptions (heavyhold.ts), kept in no file: the whole command, as it was typed too, and every id of its session. */ command?: string; typed?: string; ids?: readonly string[]; /** Since when it waits, for one that left and is back. */ queuedAt?: number; /** A train gate's: its slot is never lent. */ gate?: true; /** The sessions that hear of its hold, by intercom id: its own and its main (`hearersOf`); without it, `session`. */ hears?: readonly string[] }
/** The sessions that hear of a hold: `session`, and the main at the top of its line of launches. */
export const hearersOf = (session: string | undefined, env: NodeJS.ProcessEnv): string[] => [...new Set([session, env[TOP_SESSION]])].filter((x): x is string => Boolean(x) && x!.length <= 200);
interface Body { /** The entry of the heavy table (heavy.ts `matched`). */ matched?: string; gate?: true; hears?: readonly string[]; cap?: number; unit?: string; v: 1; id: string; pid: number; session: string; name: string; label: string; class: HeavyClass; tier: Tier; head: string; since: string; bypass?: "boss" | "tower"; tree?: "marked" }
export interface Holder extends Body { k: number }
export interface Waiter { matched?: string; unit?: string; v: 1; id: string; pid: number; session: string; name: string; label: string; class: HeavyClass; tier: Tier; head: string; queuedAt: number; /** The hold it waits for: while that stands the others pass it. */ hold?: string }
/** A sleeper's slot in the hands of one turn's program. */
export interface Loan { k: number; id: string; release(): void }
export interface Held { threads?: number; id: string; k: number; waitedMs: number; /** The level the take read (heavycaps.ts caps by it); none for a bypass. */ level?: Pressure | undefined; /** Refreshes the file's mtime, or finds it taken over (`heavy-lost`). The holder's timer runs it every 30 s. */ beat(): void; release(): void }
export interface Waiting { held?: undefined; off?: undefined; place: number; waiting: number; free: number; count: SlotCount; holders: Holder[]; /** The holders whose slot is lent, by id. */ lent: ReadonlySet<string>; /** The holders and the waiters ahead, by name. */ ahead: string[]; /** The holds that stop it (heavyhold.ts): it takes no slot before they are over, however many are free. */ holds?: HeavyHold[] }
/** The slots were turned off (`capacity.heavySlots: 0`) while the request waited: it runs with no slot (review F003). */
export interface Off { held?: undefined; off: true }
export type Attempt = { held: Held; off?: undefined } | Off | Waiting;
export interface Ticket { id: string; queuedAt: number; /** One look: the waiter's file written or refreshed, the dead freed, a free slot taken when this request's turn has come; with the slots off, none and no waiter. */ try(): Attempt; leave(): void }
export interface Look { holders: Holder[]; waiters: Waiter[]; count: SlotCount; /** How many holders sleep and count as none. */ lent?: number; /** The holds that stand now. */ holds?: HeavyHold[] }
export interface TableDeps { dir: string; /** The slot count, its level from a device row no older than `rowMs`. */ slots(rowMs: number): SlotCount; now?(): number; /** `performance.now()`: a gap is the larger of the two clocks', so a stall the wall clock hides (it was set back) still counts. */ mono?(): number; alive?(pid: number): boolean; log?: HeavyLog; heartbeatMs?: number; /** Whether the server that writes the device row lives; unknown ends a wake at its minute. */ writer?(): boolean; /** The holds on heavy work; none without it. */ holds?: HoldReader; /** The holders measured asleep whose slot may be lent, by id; none without it. */ asleep?(): ReadonlySet<string> }
export type Table = ReturnType<typeof openTable>;
/** What a hold is asked about: who wants what. */
export type SlotWho = Pick<HeavyRequest, "class" | "session" | "unit" | "bypass" | "command" | "typed" | "ids">;
/** Whether a request would have to wait in this table now, for a slot or for a hold's end. One that does not read keeps nobody waiting. */
export function full(table: () => Table, who?: SlotWho): boolean {
	try { const { count, holders, waiters, lent = 0 } = table().look(); return count.total > 0 && (holders.length - lent + waiters.length >= count.inForce || Boolean(who && table().heldBy(who).length)); } catch { return false; }
}

const text = (v: unknown, max = 200) => typeof v === "string" && v.length <= max;
const common = (b: Record<string, unknown>) => b.v === 1 && text(b.id, 64) && Number.isSafeInteger(b.pid) && (b.pid as number) > 0 && text(b.session) && text(b.name) && text(b.label) && CLASSES.includes(b.class as string) && isTier(b.tier) && text(b.head);
const isBody = (b: unknown): b is Body => typeof b === "object" && b !== null && common(b as Record<string, unknown>) && ((b as Body).cap === undefined || (Number.isSafeInteger((b as Body).cap) && (b as Body).cap! > 0)) && text((b as Body).since, 40) && [undefined, "boss", "tower"].includes((b as Body).bypass) && [undefined, "marked"].includes((b as Body).tree) && [undefined, true].includes((b as Body).gate) && ((b as Body).hears === undefined || (Array.isArray((b as Body).hears) && (b as Body).hears!.every((x) => text(x)))) && ((b as Body).matched === undefined || text((b as Body).matched));
const isWaiter = (b: unknown): b is Waiter => typeof b === "object" && b !== null && common(b as Record<string, unknown>) && Number.isFinite((b as Waiter).queuedAt);
const nameOf = (h: { name: string; label: string }) => h.name || h.label;

export function openTable(d: TableDeps) {
	const now = d.now ?? Date.now, mono = d.mono ?? (() => performance.now()), alive = d.alive ?? pidAlive, log = d.log ?? (() => {}), dir = d.dir, waitDir = join(dir, "wait"), lentDir = join(dir, "lent");
	const { read, parse, list, touch, live, sweep, link, finished } = slotFiles(dir, now, alive), stamp = (): Stamp => ({ wall: now(), mono: mono() });

	/** The holds that stop a request. The boss's own turn is never held; a tower's work is, since a tower can let itself through. */
	const heldBy = (who: SlotWho): HeavyHold[] => d.holds?.over({ class: who.class, ids: who.ids ?? [who.session, ...(who.unit ? [who.unit] : [])], ...(who.command !== undefined ? { command: who.command } : {}), ...(who.typed !== undefined ? { typed: who.typed } : {}), boss: who.bypass === "boss" }) ?? [];
	/** The live holders by slot; with `evict`, a dead one's file is moved aside, checked to be the body judged dead, and removed (a live one moved by a race is linked back). */
	function holders(pass: Pass): Holder[] {
		const out: Holder[] = [], evict = pass === "evict";
		for (const name of list(dir)) {
			const m = LOCK.exec(name);
			if (!m) {
				if (evict && /\.(?:tmp|gone)$/.test(name)) sweep(join(dir, name));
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
	const loanFile = (id: string) => join(lentDir, `${id}.json`), borrower = (id: string) => { const pid = (parse(read(loanFile(id))) as { pid?: unknown } | null | undefined)?.pid; return Number.isSafeInteger(pid) && (pid as number) > 0 && alive(pid as number); };
	/** Of these holders, those that count as none (they sleep, and no turn's program runs on their slot), and all whose slot is lent. */
	function lending(hs: readonly Holder[]): { spare: number; lent: ReadonlySet<string> } {
		const asleep = d.asleep?.(), on = new Set(list(lentDir).length ? hs.filter((h) => borrower(h.id)).map((h) => h.id) : []), spare = hs.filter((h) => asleep?.has(h.id) && !on.has(h.id));
		return { spare: spare.length, lent: new Set([...on, ...spare.map((h) => h.id)]) };
	}
	/** The slot of a holder that is idle until the caller's program ended, for that program alone; nothing when it is lent already. */
	function borrow(h: Holder): Loan | undefined {
		if (lending([h]).lent.has(h.id)) return undefined;
		const file = loanFile(h.id), raw = JSON.stringify({ pid: process.pid, at: now() });
		mkdirSync(lentDir, { recursive: true, mode: 0o700 });
		for (const name of list(lentDir)) if (name.endsWith(".json") && !borrower(name.slice(0, -5))) try { unlinkSync(join(lentDir, name)); } catch { /* gone */ } // a killed one's
		try { finished(lentDir, h.id, raw, (temp) => linkSync(temp, file)); } catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") return undefined; throw error; }
		return { k: h.k, id: h.id, release() { if (read(file) === raw) try { unlinkSync(file); } catch { /* gone */ } } };
	}
	/** The live waiters in their order; with `evict`, a dead one's file is removed. */
	function waiters(pass: Pass): Waiter[] {
		const out: Waiter[] = [], evict = pass === "evict";
		for (const name of list(waitDir)) {
			const file = join(waitDir, name);
			if (!WAIT.test(name)) {
				if (evict && name.endsWith(".tmp")) sweep(file);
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
		const raw = JSON.stringify(body);
		return finished(dir, body.id, raw, (temp) => {
			const taken = new Set(list(dir).flatMap((n) => { const m = LOCK.exec(n); return m ? [Number(m[1])] : []; }));
			for (let k = 1; k <= 9999; k++) if (!taken.has(k) && link(temp, k)) return hold(k, raw, body, queuedAt, count, awakeMs);
			return undefined;
		});
	}
	/** Links a new file of `raw` into `<k>.lock`: a lost holder taking its slot back. */
	function relink(k: number, raw: string, id: string): boolean {
		try { return finished(dir, id, raw, (temp) => link(temp, k)); } catch { return false; } // the next beat tries again
	}
	function hold(k: number, raw: string, body: Body, queuedAt: number, count: SlotCount | undefined, waitedAwake: number): Held {
		const file = join(dir, `${k}.lock`), took = now(), every = d.heartbeatMs ?? HEARTBEAT_MS, beats = beatWatch(d, every, stamp(), { id: body.id, slot: k });
		let released = false, lost = false;
		// A holder whose file was taken over or swept while it stalled keeps running, and takes its slot back at a beat that finds the slot free, so it counts again (review F009).
		const beat = () => {
			if (released) return;
			beats.beat(stamp());
			if (!lost && read(file) !== raw) (lost = true), log("heavy-lost", { id: body.id, slot: k, why: "taken" });
			if (lost) return void (relink(k, raw, body.id) && ((lost = false), log("heavy-retaken", { id: body.id, slot: k })));
			try { touch(file); } catch { /* the next beat tries again */ }
		};
		const timer = setInterval(beat, every);
		timer.unref?.();
		log(body.bypass ? "heavy-bypass" : "heavy-taken", body.bypass ? { id: body.id, slot: k, class: body.class, why: body.bypass } : { id: body.id, slot: k, class: body.class, tier: body.tier, waitedMs: took - queuedAt, awakeMs: Math.round(waitedAwake), level: count?.level });
		return {
			id: body.id, k, waitedMs: took - queuedAt, level: count?.level, beat,
			release() {
				if (released) return;
				released = true;
				clearInterval(timer);
				if (!lost && read(file) === raw) try { unlinkSync(file); } catch { /* gone */ }
				const at = stamp(), awakeMs = beats.awake(at);
				log("heavy-released", { id: body.id, slot: k, heldMs: Math.round(heldDuration(at.wall - took, awakeMs)), awakeMs: Math.round(awakeMs) });
			},
		};
	}

	function ticket(req: HeavyRequest): Ticket {
		const id = hex(8), queuedAt = req.queuedAt ?? now(), pid = req.pid ?? process.pid, waitFile = join(waitDir, `${id}.json`);
		const who = { v: 1 as const, id, pid, session: req.session, ...(req.matched && { matched: req.matched, unit: req.unit ?? req.session }), name: req.name, label: req.label, class: req.class, tier: req.tier, head: req.head, ...(req.tree ? { tree: req.tree } : {}) };
		const leave = () => { try { unlinkSync(waitFile); } catch { /* not waiting */ } };
		const looks = lookWatch(d, id);
		let marked: string | undefined;
		/** The waiter's file, written whole under another name and renamed into place, or refreshed. `hold`: what it waits for besides a slot. */
		const enter = (hold: string | undefined) => {
			if (hold === marked) try { return touch(waitFile); } catch { /* not there yet, or removed as dead: written again */ }
			finished(waitDir, id, JSON.stringify({ ...who, queuedAt, ...(hold !== undefined ? { hold } : {}) } satisfies Waiter), (temp) => renameSync(temp, waitFile));
			marked = hold;
		};
		return {
			id, queuedAt, leave,
			try(): Attempt {
				const at = stamp(), read = d.slots(WAKE_ROW_MS);
				if (read.total <= 0) return (leave(), { off: true });
				mkdirSync(waitDir, { recursive: true, mode: 0o700 });
				// Outside a wake a row over 5 minutes old reads green; a count with no row time is taken as it is.
				const wake = looks.waking(at, read.rowAt), count = wake || read.rowAt === undefined || at.wall - read.rowAt <= DEVICE_FRESH_MS ? read : { ...read, inForce: slotsInForce(read.total, "green"), level: "green" as const };
				const body: Body = { ...who, since: new Date(now()).toISOString(), ...(req.bypass ? { bypass: req.bypass } : {}), ...(req.gate ? { gate: req.gate } : {}), ...(req.hears?.length ? { hears: req.hears } : {}) };
				const holds = heldBy(req);
				if (req.bypass && !holds.length) {
					const held = claim(body, queuedAt, undefined, looks.awake());
					if (held) return { held };
				}
				enter(holds[0]?.id);
				// The waiters before the holders: a waiter that took a slot made its file before it removed its waiter's, so no look counts it in neither.
				const pass: Pass = wake ? "wake" : "evict", all = waiters(pass), hs = holders(pass), standing = all.some((w) => w.hold !== undefined) ? new Set(d.holds?.standing().map((h) => h.id)) : undefined;
				const ws = standing ? all.filter((w) => w.id === id || w.hold === undefined || !standing.has(w.hold)) : all; // one that a hold stops keeps its place and lets the others pass
				const { spare, lent } = lending(hs), place = ws.findIndex((w) => w.id === id) + 1 || ws.length + 1, free = Math.max(0, count.inForce - hs.length + spare);
				if (!wake && !holds.length && place <= free) {
					const threads = req.threads?.();
					if (threads && Number.isSafeInteger(threads) && threads > 0) body.cap = levelCap(threads, count.level);
					const held = claim(body, queuedAt, count, looks.awake());
					if (held && threads !== undefined) held.threads = threads;
					if (held) return (leave(), { held });
				}
				return { place, waiting: Math.max(ws.length, place), free, count, holders: hs, lent, ahead: [...hs.map(nameOf), ...ws.slice(0, place - 1).map(nameOf)], ...(holds.length ? { holds } : {}) };
			},
		};
	}

	return {
		count: () => d.slots(DEVICE_FRESH_MS),
		ticket, heldBy, borrow, waiters: () => waiters("read"),
		/** What the table holds now, read only: the live holders by slot and the live waiters in their order. */
		look: (): Look => ((hs) => ({ holders: hs, waiters: waiters("read"), count: d.slots(DEVICE_FRESH_MS), ...((lent) => (lent ? { lent } : {}))(lending(hs).spare), ...((holds) => (holds.length ? { holds } : {}))(d.holds?.standing() ?? []) }))(holders("read")),
		/** Waits for a slot: a look every 2 s and up to 0.5 s more, `onWait` after each that did not take one; nothing when `signal` ends the wait or the slots are turned off, its waiter then gone. `onHold`: a hold ends the wait too, for a caller that nobody may leave waiting so long. */
		async take(req: HeavyRequest, o: { sleep(ms: number): Promise<void>; signal?: AbortSignal | undefined; onWait?(a: Waiting): void; onHold?(holds: readonly HeavyHold[]): void; random?(): number }): Promise<Held | undefined> {
			const t = ticket(req), signal = o.signal;
			let wake = () => {};
			const stopped = new Promise<void>((done) => (wake = done));
			signal?.addEventListener("abort", wake, { once: true });
			try {
				while (!signal?.aborted) {
					const a = t.try();
					if (a.held || a.off) return a.held;
					if (a.holds && o.onHold) return void o.onHold(a.holds);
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
	const held = (l.holds ?? []).map((h) => holdText(h, now));
	if (!l.holders.length && !l.waiters.length) return held;
	const min = (since: string) => Math.floor(heldDuration(now - Date.parse(since)) / 60_000);
	const parts = l.holders.map((h) => ((u) => `${h.label} (${h.name ? `${h.name}, ` : ""}${u ? useText(u, now) : `${min(h.since)} min`})`)(use?.get(h.id)));
	return [...held, `heavy ${l.holders.length}/${l.count.inForce}: ${[...parts, ...(l.waiters.length ? [`${l.waiters.length} waiting`] : [])].join(" · ")}`];
}
/** A look at a state folder's table, read only. */
export const heavyLook = (stateDir: string, now: number): Look => openTable({ dir: heavyDirOf(lockDirOf(stateDir)), now: () => now, slots: () => slotCountOf(stateDir, now), holds: holdReader(stateDir, () => now) }).look();
/** The heavy line of that table (`/boss board`). */
export const boardHeavy = (stateDir: string, now: number) => heavyLines(heavyLook(stateDir, now), now, readSlotUse(stateDir, now));
