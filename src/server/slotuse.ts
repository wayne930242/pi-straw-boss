import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { capDir } from "../capacity.ts";
import type { Holder, Look } from "../heavyslots.ts";
import { worksOutside } from "../heavy/outside.ts";
import { descendants, identOf, named, type Proc } from "../procs/table.ts";
import type { ProcsDeps } from "./procs.ts";
import { awakeStep, heldDuration } from "./awake.ts";
import type { TellAsleep } from "./heavyasleep.ts";
import { writeJson } from "./record.ts";

// Measured slots (docs/specs/2026-12-09-load-allocation.md §2, M1): what each heavy-slot holder really uses, from the table the procs tick already reads (no process of its own). A holder that runs its
// command in a process of its own (`heavy run`, the train gate) has that pid's descendants for its tree; a bash call's holder is its pi (`tree: "marked"`), whose tree is the processes that carry its
// SB_HEAVY_ID (asked through the registry's marker cache, only below that pi), the call's own shell above them and all below it, never the pi's other children. Per holder: the process count, summed RSS and CPU, their peaks, the
// cores of the last minute, and the awake time it held the slot (each tick adds server/awake.ts `awakeStep` over the procs interval: a tick over it + 60 s late adds nothing unless the monotonic clock
// visibly stopped, as macOS's runs on through a sleep; RV-W2-F001). `_heavy-usage.json` beside the device row once a minute; `heavy-measured` once per hold when it is gone. Nothing here names a process:
// the holder's label is the slot table's.
// A holder that sleeps (§2, "A holder that sleeps"): its whole tree under `ASLEEP_CORES` in every awake minute for `ASLEEP_MS`. Its slot is lent then (heavyslots.ts reads that from the file, written at once when it
// changes), but not a train gate's, and `tell` says so once in a hold while others need a slot. What cannot be judged is awake: no process seen, one look alone, and programs that come and go between two looks, whose
// CPU no table shows: one that came since the last look and runs, or one that wants the machine at two looks in a row, ends the sleep;
// so does a program whose work runs outside the tree (heavy/outside.ts).

export const USAGE_FILE = "_heavy-usage.json", WRITE_EVERY_MS = 60_000, USE_FRESH_MS = 2 * 60_000, CORES_WINDOW_MS = 60_000, ASLEEP_CORES = 0.05, ASLEEP_MS = 10 * 60_000;
/** How long until a session that did not hear of a sleeper is tried again: twice as long each time, up to the last. */
const RETRY_MS = 60_000, RETRY_MAX_MS = 30 * 60_000;
/** The use of one holder, as `_heavy-usage.json` keeps it. */
export interface SlotUse { id: string; k: number; label: string; session: string; class: string; tree: "marked" | "process"; awakeMs: number; wallMs: number; cpuS: number; cores: number; rssMb: number; peakRssMb: number; procs: number; peakProcs: number; /** Only while it sleeps: since when (moved on by the time the computer slept), and whether its slot is lent. */ asleep?: { at: number; lent: boolean }; /** The sessions that heard of its sleep in this hold. */ told?: string[]; longTold?: string[] }
export const usageFileOf = (stateDir: string) => join(capDir(join(stateDir, "board")), USAGE_FILE);
/** `7.1 GB`, `640 MB`. */
export const megabytes = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`);
/** What a holder was measured to use, for the board and `heavy list`: `42 min awake, 6.3 cores, 7.1 GB, 31 procs`, and of one that sleeps `asleep 14 min, slot lent`. */
export const useText = (u: SlotUse, now = Date.now()) => `${Math.floor(u.awakeMs / 60_000)} min awake, ${u.cores.toFixed(1)} cores, ${megabytes(u.rssMb)}, ${u.procs} procs${u.asleep ? `, asleep ${Math.max(0, Math.floor((now - u.asleep.at) / 60_000))} min, slot ${u.asleep.lent ? "lent" : "not lent"}` : ""}`;

/** The holders' use by id from a state folder's file, none when it is missing, unreadable, or over 2 minutes old (its server is gone or stood still). */
export function readSlotUse(stateDir: string, now: number): Map<string, SlotUse> | undefined {
	try {
		const read = JSON.parse(readFileSync(usageFileOf(stateDir), "utf8")) as { at?: unknown; holders?: unknown };
		if (typeof read.at !== "number" || !(Math.abs(now - read.at) <= USE_FRESH_MS) || !Array.isArray(read.holders)) return undefined;
		return new Map((read.holders as SlotUse[]).filter((u) => typeof u?.id === "string" && Number.isFinite(u.awakeMs) && Number.isFinite(u.cores) && Number.isFinite(u.rssMb) && Number.isFinite(u.procs)).map(({ asleep, ...u }) => [u.id, { ...u, ...(Number.isFinite(asleep?.at) && typeof asleep?.lent === "boolean" ? { asleep } : {}) }]));
	} catch {
		return undefined;
	}
}
/** The holders whose slot is lent now, by id; nobody when the measurement is missing, stale or unreadable. */
export const lentIn = (stateDir: string, now: number): ReadonlySet<string> => new Set([...(readSlotUse(stateDir, now)?.values() ?? [])].flatMap((u) => (u.asleep?.lent ? [u.id] : [])));
/** Who heard of which hold's sleep, from the file of any age: a server that restarted tells nobody twice. */
function toldIn(file: string): Map<string, SlotUse> {
	try {
		return new Map(((JSON.parse(readFileSync(file, "utf8")) as { holders: SlotUse[] }).holders).flatMap((u) => (typeof u?.id === "string" ? [[u.id, u]] : [])));
	} catch {
		return new Map();
	}
}

export interface SlotUseDeps {
	/** `_heavy-usage.json` (`usageFileOf`). */
	file: string; now(): number; mono(): number;
	/** The procs tick's longest interval (procs.ts `SLOW_TICK_MS`): a tick over it + 60 s after the last follows a sleep or a stand-still. */
	every: number;
	/** The live holders of the slot table, read only. */
	holders(): Holder[];
	/** Whether a holder the table no longer lists live still holds its slot (its file is there with its id and its pid lives): after a sleep its file is stale until its next beat. */
	still(h: Holder): boolean;
	log(event: string, facts: Record<string, number | string>): void;
	/** The slot table and its count, asked only while a holder sleeps: whether others need a slot. */
	look?(): Look;
	/** Tells the sessions of a sleeper (heavyasleep.ts). */
	tell?: TellAsleep;
}
interface Notice { told: Set<string>; tellAt: number; tries: number }
const notice = (ids?: string[]): Notice => ({ told: new Set(Array.isArray(ids) ? ids : []), tellAt: 0, tries: 0 });
interface Rec { holder: Holder; /** `identOf` its process. */ started: string | undefined; awakeMs: number; peakRssMb: number; peakProcs: number; rssMb: number; procs: number; goneCpu: number; live: Map<string, number>; samples: { awake: number; cpu: number }[]; /** The awake time it has slept, and the wall time that began at. */ quietMs: number; quietAt: number; /** Its processes that wanted the machine at the last look. */ ran: Set<string>; sleep: Notice; long: Notice }
/** Whether others need a slot: somebody waits that no hold stops. */
const needed = (l: Look) => l.waiters.filter((w) => w.hold === undefined || !l.holds?.some((h) => h.id === w.hold)).length;

export function createSlotUse(d: SlotUseDeps) {
	const recs = new Map<string, Rec>(), done = new Set<string>(), before = toldIn(d.file);
	let last: { wall: number; mono: number } | undefined, writtenAt = -Infinity, wroteAny = false, busy = false;
	const cpuOf = (r: Rec) => r.goneCpu + [...r.live.values()].reduce((a, b) => a + b, 0);
	const coresOf = (r: Rec) => { const now = r.samples.at(-1), then = r.samples[0]; return now && then && now.awake > then.awake ? Math.max(0, (now.cpu - then.cpu) / ((now.awake - then.awake) / 1000)) : 0; };
	const useOf = (r: Rec, now: number): SlotUse => ({ id: r.holder.id, k: r.holder.k, label: r.holder.label, session: r.holder.session, class: r.holder.class, tree: r.holder.tree === "marked" ? "marked" : "process", awakeMs: Math.round(r.awakeMs), wallMs: heldDuration(now - Date.parse(r.holder.since), Math.round(r.awakeMs)), cpuS: Math.round(cpuOf(r) * 10) / 10, cores: Math.round(coresOf(r) * 10) / 10, rssMb: r.rssMb, peakRssMb: r.peakRssMb, procs: r.procs, peakProcs: r.peakProcs, ...(sleeps(r) ? { asleep: { at: r.quietAt, lent: lends(r) } } : {}), ...(r.sleep.told.size ? { told: [...r.sleep.told] } : {}), ...(r.long.told.size ? { longTold: [...r.long.told] } : {}) });
	const sleeps = (r: Rec) => r.quietMs >= ASLEEP_MS, lends = (r: Rec) => !r.holder.gate; // a train gate's slot keeps the other heavy gates out (docs/specs/2026-12-05-load-gate.md §4.5)
	/** A holder's processes: below its pid, or (marked) the calls that show one with its id: their shell, which only exports the id, and all below it, since macOS hides the environment of Apple's own programs. */
	const treeOf = (table: readonly Proc[], h: Holder, heavy: ReadonlyMap<number, string>) => {
		if (h.tree !== "marked") return descendants(table, [h.pid]);
		const by = new Map(table.map((p) => [p.pid, p])), calls = new Map<number, Proc>();
		for (const marked of table) if (heavy.get(marked.pid) === h.id) {
			let top: Proc | undefined = marked;
			for (let hops = 0; top && top.ppid !== h.pid && hops < 64; hops++) top = by.get(top.ppid);
			if (top?.ppid === h.pid) calls.set(top.pid, top);
		}
		return [...calls.values(), ...descendants(table, [...calls.keys()])];
	};
	const keyOf = (p: Proc) => `${p.pid}/${identOf(p)}`;
	/** Adds a step to a holder's sleep, or ends it. `had`: its processes at the look before. */
	const rest = (r: Rec, tree: readonly Proc[], had: ReadonlyMap<string, number>, step: number, wall: number) => {
		const running = tree.filter((p) => p.running).map(keyOf), works = running.some((k) => !had.has(k) || r.ran.has(k));
		r.ran = new Set(running);
		r.quietMs = !tree.length || !had.size || works || coresOf(r) >= ASLEEP_CORES || tree.some((p) => worksOutside(named(p))) ? 0 : r.quietMs + step;
		const at = wall - r.quietMs;
		if (Math.abs(at - r.quietAt) > 5_000 || !r.quietMs) r.quietAt = at; // two clocks differ by a few ms: what the page shows stands still
	};
	const write = (now: number) => {
		writtenAt = now;
		wroteAny = recs.size > 0;
		try {
			mkdirSync(dirname(d.file), { recursive: true, mode: 0o700 });
			writeJson(d.file, { v: 1, at: now, holders: [...recs.values()].map((r) => useOf(r, now)) });
		} catch (error) {
			d.log("error", { code: "slotuse", text: `_heavy-usage.json was not written (${(error as NodeJS.ErrnoException).code ?? (error as Error).name})` });
		}
	};
	/** Separate receipts: a long run may later sleep and lend its slot. */
	const say = (r: Rec, tree: readonly Proc[], now: number) => {
		const long = !sleeps(r), n = long ? r.long : r.sleep;
		const to = [...new Set(r.holder.hears ?? [r.holder.session])].filter((id) => !n.told.has(id));
		if (!d.tell || !d.look || !to.length || now < n.tellAt) return;
		const waiting = needed(d.look());
		if (!waiting) return;
		const { id, k, label, session } = r.holder;
		n.tellAt = Infinity;
		const event = long ? "heavy-long" : "heavy-asleep", lent = !long && lends(r);
		void d.tell({ holder: r.holder, tree, asleepMs: r.quietMs, lent, to, ...(long ? { long: { awakeMs: r.awakeMs, waiting } } : {}) }).catch((): string[] => []).then((reached) => {
			n.tellAt = d.now() + Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** n.tries);
			const again = n.tries++ > 0;
			for (const who of reached) n.told.add(who);
			if (reached.length || !again) d.log(reached.length === to.length ? event : `${event}-untold`, { id, slot: k, label, session, ...(long ? { awakeMs: Math.round(r.awakeMs), waiting } : { asleepMs: Math.round(r.quietMs), lent: lent ? 1 : 0 }), told: reached.length, of: to.length });
			if (reached.length && recs.has(id)) write(d.now());
		});
	};
	const end = (r: Rec, now: number) => {
		recs.delete(r.holder.id);
		if (done.has(r.holder.id)) return;
		done.add(r.holder.id);
		if (done.size > 500) done.delete(done.values().next().value!);
		const u = useOf(r, now);
		d.log("heavy-measured", { id: u.id, label: u.label, class: u.class, session: u.session, tree: u.tree, awakeMs: u.awakeMs, wallMs: u.wallMs, cpuS: u.cpuS, peakRssMb: u.peakRssMb, peakProcs: u.peakProcs, ...(r.holder.cap === undefined ? {} : { cap: r.holder.cap }), ...(r.holder.bypass ? { bypass: r.holder.bypass } : {}) });
	};

	return {
		/** One look at a procs tick's table; `heavyIds` reads the SB_HEAVY_ID of the processes it is given. A look while the last one runs is skipped. Never rejects for a file it cannot write. */
		async tick(table: readonly Proc[], heavyIds: (procs: readonly Proc[]) => Promise<Map<number, string>>): Promise<void> {
			if (busy) return;
			busy = true;
			try {
				const at = { wall: d.now(), mono: d.mono() }, step = last ? awakeStep(last, at, d.every) : 0, first = !last;
				const started = new Map(table.map((p) => [p.pid, identOf(p)]));
				const held = new Map(d.holders().map((h) => [h.id, h]));
				for (const [id, r] of recs) if (!held.has(id) && r.started !== undefined && r.started === started.get(r.holder.pid) && d.still(r.holder)) held.set(id, r.holder);
				for (const r of [...recs.values()]) if (!held.has(r.holder.id)) end(r, at.wall);
				const marked = [...held.values()].filter((h) => h.tree === "marked"), below = marked.length ? descendants(table, marked.map((h) => h.pid)).filter((p) => !p.zombie) : [];
				const heavy = below.length ? await heavyIds(below) : new Map<number, string>();
				last = at;
				let turned = false;
				for (const h of held.values()) {
					let r = recs.get(h.id);
					// A holder seen for the first time: its time before this look counts only up to the last step, which the machine was awake for.
					if (!r) recs.set(h.id, (r = { holder: h, started: started.get(h.pid), awakeMs: first ? 0 : Math.min(step, Math.max(0, at.wall - Date.parse(h.since)) || 0), peakRssMb: 0, peakProcs: 0, rssMb: 0, procs: 0, goneCpu: 0, live: new Map(), samples: [], quietMs: 0, quietAt: at.wall, ran: new Set(), sleep: notice(before.get(h.id)?.told), long: notice(before.get(h.id)?.longTold) }));
					else { r.started ??= started.get(h.pid); r.awakeMs += step; }
					const tree = treeOf(table, h, heavy).filter((p) => !p.zombie), now = new Map(tree.map((p) => [keyOf(p), p.cpu])), had = r.live, slept = sleeps(r);
					for (const [key, cpu] of had) if (!now.has(key)) r.goneCpu += cpu; // a process that left takes the CPU it had used with it: the sum keeps it
					r.live = now;
					r.procs = tree.length;
					r.rssMb = Math.round(tree.reduce((sum, p) => sum + (p.rssKb ?? 0), 0) / 1024);
					r.peakRssMb = Math.max(r.peakRssMb, r.rssMb);
					r.peakProcs = Math.max(r.peakProcs, r.procs);
					r.samples.push({ awake: r.awakeMs, cpu: cpuOf(r) });
					while (r.samples.length > 2 && r.awakeMs - r.samples[1]!.awake >= CORES_WINDOW_MS) r.samples.shift();
					rest(r, tree, had, step, at.wall);
					turned ||= sleeps(r) !== slept;
					if (sleeps(r) || (!h.gate && !h.bypass && r.awakeMs >= 20 * 60_000 && !r.quietMs)) try { say(r, tree, at.wall); } catch { /* the table does not read: said at a later tick */ }
				}
				if ((recs.size || wroteAny) && (turned || at.wall < writtenAt || at.wall - writtenAt >= WRITE_EVERY_MS)) write(at.wall);
			} finally {
				busy = false;
			}
		},
		list: (): SlotUse[] => [...recs.values()].map((r) => useOf(r, d.now())),
	};
}

/** Whether the slot file `<dir>/<k>.lock` still names the holder and its pid lives; no spawn. */
export function stillHeld(dir: string, h: Holder): boolean {
	try {
		if ((JSON.parse(readFileSync(join(dir, `${h.k}.lock`), "utf8")) as { id?: unknown }).id !== h.id) return false;
		process.kill(h.pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}
type Watch = NonNullable<ProcsDeps["watch"]>;
/** The procs tick's watch of the primary server: the slot use of the table `dir` (`holders`, read only) beside `also` (the stall watch); `also` alone when `on` is false. */
export function slotUseWatch(o: { stateDir: string; dir: string; holders(): Holder[]; now(): number; every: number; log: SlotUseDeps["log"]; on: boolean; look?: SlotUseDeps["look"]; tell?: TellAsleep | undefined; also?: Watch | undefined }): Watch | undefined {
	if (!o.on) return o.also;
	const use = createSlotUse({ file: usageFileOf(o.stateDir), now: o.now, mono: () => performance.now(), every: o.every, holders: o.holders, still: (h) => stillHeld(o.dir, h), log: o.log, ...(o.look && o.tell ? { look: o.look, tell: o.tell } : {}) });
	return async (table, heavyIds) => void (await Promise.all([o.also?.(table, heavyIds), use.tick(table, heavyIds)]));
}
