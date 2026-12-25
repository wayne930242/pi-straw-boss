import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { capDir } from "../capacity.ts";
import type { Holder } from "../heavyslots.ts";
import { descendants, identOf, type Proc } from "../procs/proc.ts";
import type { ProcsDeps } from "./procs.ts";
import { awakeStep, heldDuration } from "./awake.ts";
import { writeJson } from "./record.ts";

// Measured slots (docs/specs/2026-12-09-load-allocation.md §2, M1): what each heavy-slot holder really uses, from the table the procs tick already reads (no process of its own). A holder that runs its
// command in a process of its own (`heavy run`, the train gate) has that pid's descendants for its tree; a bash call's holder is its pi (`tree: "marked"`), whose tree is the processes that carry its
// SB_HEAVY_ID (asked through the registry's marker cache, only below that pi) and their descendants, never the pi's other children. Per holder: the process count, summed RSS and CPU, their peaks, the
// cores of the last minute, and the awake time it held the slot (each tick adds server/awake.ts `awakeStep` over the procs interval: a tick over it + 60 s late adds nothing unless the monotonic clock
// visibly stopped, as macOS's runs on through a sleep; RV-W2-F001). `_heavy-usage.json` beside the device row once a minute; `heavy-measured` once per hold when it is gone. Nothing here names a process:
// the holder's label is the slot table's.

export const USAGE_FILE = "_heavy-usage.json", WRITE_EVERY_MS = 60_000, USE_FRESH_MS = 2 * 60_000, CORES_WINDOW_MS = 60_000;
/** The use of one holder, as `_heavy-usage.json` keeps it. */
export interface SlotUse { id: string; k: number; label: string; session: string; class: string; tree: "marked" | "process"; awakeMs: number; wallMs: number; cpuS: number; cores: number; rssMb: number; peakRssMb: number; procs: number; peakProcs: number }
export const usageFileOf = (stateDir: string) => join(capDir(join(stateDir, "board")), USAGE_FILE);
/** `7.1 GB`, `640 MB`. */
export const megabytes = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`);
/** What a holder was measured to use, for the board and `heavy list`: `42 min awake, 6.3 cores, 7.1 GB, 31 procs`. */
export const useText = (u: SlotUse) => `${Math.floor(u.awakeMs / 60_000)} min awake, ${u.cores.toFixed(1)} cores, ${megabytes(u.rssMb)}, ${u.procs} procs`;

/** The holders' use by id from a state folder's file, none when it is missing, unreadable, or over 2 minutes old (its server is gone or stood still). */
export function readSlotUse(stateDir: string, now: number): Map<string, SlotUse> | undefined {
	try {
		const read = JSON.parse(readFileSync(usageFileOf(stateDir), "utf8")) as { at?: unknown; holders?: unknown };
		if (typeof read.at !== "number" || !(now - read.at <= USE_FRESH_MS) || !Array.isArray(read.holders)) return undefined;
		return new Map((read.holders as SlotUse[]).filter((u) => typeof u?.id === "string" && Number.isFinite(u.awakeMs) && Number.isFinite(u.cores) && Number.isFinite(u.rssMb) && Number.isFinite(u.procs)).map((u) => [u.id, u]));
	} catch {
		return undefined;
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
}
interface Rec { holder: Holder; /** `identOf` its process. */ started: string | undefined; awakeMs: number; peakRssMb: number; peakProcs: number; rssMb: number; procs: number; goneCpu: number; live: Map<string, number>; samples: { awake: number; cpu: number }[] }

export function createSlotUse(d: SlotUseDeps) {
	const recs = new Map<string, Rec>(), done = new Set<string>();
	let last: { wall: number; mono: number } | undefined, writtenAt = -Infinity, wroteAny = false, busy = false;
	const cpuOf = (r: Rec) => r.goneCpu + [...r.live.values()].reduce((a, b) => a + b, 0);
	const coresOf = (r: Rec) => { const now = r.samples.at(-1), then = r.samples[0]; return now && then && now.awake > then.awake ? Math.max(0, (now.cpu - then.cpu) / ((now.awake - then.awake) / 1000)) : 0; };
	const useOf = (r: Rec, now: number): SlotUse => ({ id: r.holder.id, k: r.holder.k, label: r.holder.label, session: r.holder.session, class: r.holder.class, tree: r.holder.tree === "marked" ? "marked" : "process", awakeMs: Math.round(r.awakeMs), wallMs: heldDuration(now - Date.parse(r.holder.since), Math.round(r.awakeMs)), cpuS: Math.round(cpuOf(r) * 10) / 10, cores: Math.round(coresOf(r) * 10) / 10, rssMb: r.rssMb, peakRssMb: r.peakRssMb, procs: r.procs, peakProcs: r.peakProcs });
	/** A holder's processes: below its pid, or (marked) the processes with its id and what they started. */
	const treeOf = (table: readonly Proc[], h: Holder, heavy: ReadonlyMap<number, string>) => {
		if (h.tree !== "marked") return descendants(table, [h.pid]);
		const roots = table.filter((p) => heavy.get(p.pid) === h.id), ids = new Set(roots.map((p) => p.pid));
		return [...roots, ...descendants(table, [...ids]).filter((p) => !ids.has(p.pid))];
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
				for (const h of held.values()) {
					let r = recs.get(h.id);
					// A holder seen for the first time: its time before this look counts only up to the last step, which the machine was awake for.
					if (!r) recs.set(h.id, (r = { holder: h, started: started.get(h.pid), awakeMs: first ? 0 : Math.min(step, Math.max(0, at.wall - Date.parse(h.since)) || 0), peakRssMb: 0, peakProcs: 0, rssMb: 0, procs: 0, goneCpu: 0, live: new Map(), samples: [] }));
					else { r.started ??= started.get(h.pid); r.awakeMs += step; }
					const tree = treeOf(table, h, heavy).filter((p) => !p.zombie), now = new Map(tree.map((p) => [`${p.pid}/${identOf(p)}`, p.cpu]));
					for (const [key, cpu] of r.live) if (!now.has(key)) r.goneCpu += cpu; // a process that left takes the CPU it had used with it: the sum keeps it
					r.live = now;
					r.procs = tree.length;
					r.rssMb = Math.round(tree.reduce((sum, p) => sum + (p.rssKb ?? 0), 0) / 1024);
					r.peakRssMb = Math.max(r.peakRssMb, r.rssMb);
					r.peakProcs = Math.max(r.peakProcs, r.procs);
					r.samples.push({ awake: r.awakeMs, cpu: cpuOf(r) });
					while (r.samples.length > 2 && r.awakeMs - r.samples[1]!.awake >= CORES_WINDOW_MS) r.samples.shift();
				}
				if ((recs.size || wroteAny) && (at.wall < writtenAt || at.wall - writtenAt >= WRITE_EVERY_MS)) {
					writtenAt = at.wall;
					wroteAny = recs.size > 0;
					try {
						mkdirSync(dirname(d.file), { recursive: true, mode: 0o700 });
						writeJson(d.file, { v: 1, at: at.wall, holders: [...recs.values()].map((r) => useOf(r, at.wall)) });
					} catch (error) {
						d.log("error", { code: "slotuse", text: `_heavy-usage.json was not written (${(error as NodeJS.ErrnoException).code ?? (error as Error).name})` });
					}
				}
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
export function slotUseWatch(o: { stateDir: string; dir: string; holders(): Holder[]; now(): number; every: number; log: SlotUseDeps["log"]; on: boolean; also?: Watch | undefined }): Watch | undefined {
	if (!o.on) return o.also;
	const use = createSlotUse({ file: usageFileOf(o.stateDir), now: o.now, mono: () => performance.now(), every: o.every, holders: o.holders, still: (h) => stillHeld(o.dir, h), log: o.log });
	return async (table, heavyIds) => void (await Promise.all([o.also?.(table, heavyIds), use.tick(table, heavyIds)]));
}
