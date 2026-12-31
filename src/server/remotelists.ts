import type { MachineEvent, Sender } from "../contracts/machines.ts";
import { readWork, type WireOrigin, type WireThing, type WorkList, writeWork } from "../link/workwire.ts";
import { addEvents, filesIn, getJson, machinesKept, putJson, remoteFile } from "./remotefiles.ts";
import { rmSync } from "node:fs";

// The last list of work of each machine and team, kept on the disk so that 「最後一份清單」 outlives a restart (docs/specs/2026-12-31-remote-machines.md, "The report"). A list is dated by this computer's clock: the machine's own clock may
// be off, and the relay hands its last list again to a computer that comes back, however old it is.

/** `at` and every time in `list` are this computer's. `skew`: what the machine's clock is behind by. Of the last list, `last`: how late it came by the machine's clock; `own`: when it was written by that clock. */
export interface KeptList { v: 1; at: number; skew: number; last: number; own: number; list: WorkList }
/** `JITTER_MS`: a difference that is the way of a list and not its clock. Followed, it would move every time in the list, and each list would look new. */
const LATE_MS = 2 * 60_000, SAME_MS = 30_000, JITTER_MS = 1000;

/**
 * How far behind the machine's clock is, from a list written at `own` by that clock that came `late` by it. None comes before it was written, so an earlier one than was thought possible sets the clock right. A later one is old, unless a list before it,
 * and another one, was just as late: then the clock is. The first one of all is taken for a slow clock while it is less than 2 minutes late, for the machine was there 2 minutes ago in either case.
 */
export function skewOf(late: number, own: number, prev?: Pick<KeptList, "skew" | "last" | "own">): number {
	if (!prev) return late <= LATE_MS ? late : 0;
	const next = late <= prev.skew ? late : own > prev.own && Math.abs(late - prev.last) <= SAME_MS ? Math.min(late, prev.last) : prev.skew;
	return Math.abs(next - prev.skew) < JITTER_MS ? prev.skew : next;
}
/** The list with its times moved to this computer's clock; none is later than its arrival. */
function moved(w: WorkList, skew: number, now: number): WorkList {
	const t = (at: number) => Math.max(0, Math.min(now, at + skew));
	return { ...w, at: t(w.at), rows: w.rows.map((r) => ({ ...r, since: t(r.since), commands: r.commands.map((c) => ({ ...c, since: t(c.since) })) })), ended: w.ended.map((r) => ({ ...r, since: t(r.since), at: t(r.at) })), things: w.things.map((x) => ({ ...x, at: t(x.at) })) };
}

export interface ListDeps { stateDir: string; now(): number; /** `things`: by them, work that serves several of them has its tab. */ sender(device: string, o: WireOrigin, piece: string, things: readonly WireThing[]): Sender; changed(): void; log(event: string, facts: Record<string, string | number | boolean>): void }
const TEAM = /^[A-Za-z0-9_-]{1,80}$/;

export function createRemoteLists(d: ListDeps) {
	const kept = new Map<string, Map<string, KeptList>>(), told = new Map<string, number>(), bare = new Map<string, number>();
	const file = (device: string, team: string) => remoteFile(d.stateDir, device, `list-${team}.json`);
	const of = (device: string): Map<string, KeptList> => {
		let mine = kept.get(device);
		if (!mine) kept.set(device, (mine = new Map(filesIn(remoteFile(d.stateDir, device)).flatMap((n): [string, KeptList][] => {
			const team = /^list-(.+)\.json$/.exec(n)?.[1], raw = team && TEAM.test(team) ? (getJson(file(device, team)) as Partial<KeptList> | undefined) : undefined;
			const list = raw?.v === 1 && raw.list ? readWork(writeWork(raw.list)) : undefined; // read as it came: the file holds what a machine wrote
			return team && list && [raw!.at, raw!.skew, raw!.last, raw!.own].every((x) => typeof x === "number" && Number.isFinite(x)) ? [[team, { v: 1, at: raw!.at!, skew: raw!.skew!, last: raw!.last!, own: raw!.own!, list }]] : [];
		}))));
		return mine;
	};
	/** What began and what ended since the last list. The first list of a team tells of nothing: what is on it may be days old. */
	function events(device: string, before: KeptList | undefined, next: KeptList): MachineEvent[] {
		if (!before) return [];
		const from = before.at - 60_000, known = new Set([...of(device).values()].flatMap((k) => [...k.list.rows, ...k.list.ended]).map((r) => r.id)), over = new Set([...of(device).values()].flatMap((k) => k.list.ended.map((r) => r.id)));
		return [
			...next.list.rows.filter((r) => !known.has(r.id) && r.since >= from).map((r): MachineEvent => ({ at: r.since, what: "started", title: r.parts[0]!.title, by: d.sender(device, r.parts[0]!.by, r.id, next.list.things) })),
			...next.list.ended.filter((r) => !over.has(r.id) && r.at >= from).map((r): MachineEvent => ({ at: r.at, what: r.how === "lost" ? "broke" : "ended", title: r.title, by: d.sender(device, r.by, r.id, next.list.things) })),
		].sort((a, b) => a.at - b.at);
	}
	return {
		of,
		/** When a machine last said anything of itself on `team`, with a list or without: in memory only. */
		toldAt: (device: string, team: string): number | undefined => told.get(`${device}\n${team}`),
		/** Since when it speaks on `team` without a list. */
		bareSince: (device: string, team: string): number | undefined => bare.get(`${device}\n${team}`),
		heard(m: { team: string; device: string; at: number; work?: WorkList }): void {
			const key = `${m.device}\n${m.team}`;
			told.set(key, m.at);
			if (m.work) bare.delete(key); else if (!bare.has(key)) bare.set(key, m.at);
		},
		take(m: { team: string; device: string; at: number; work: WorkList }): void {
			if (!TEAM.test(m.team)) return;
			const mine = of(m.device), before = mine.get(m.team), own = m.work.at, late = m.at - own, skew = skewOf(late, own, before), list = moved(m.work, skew, m.at);
			if (before && list.at < before.at) return void mine.set(m.team, { ...before, last: late, own }); // an older list that came again, or the first after the machine's clock was set back: the next one tells
			const next: KeptList = { v: 1, at: list.at, skew, last: late, own, list };
			const news = events(m.device, before, next), same = before && JSON.stringify({ ...before.list, at: 0 }) === JSON.stringify({ ...list, at: 0 });
			mine.set(m.team, next);
			try { putJson(file(m.device, m.team), next); addEvents(d.stateDir, m.device, news, d.now()); } catch (error) { d.log("remote-list-unsaved", { error: (error as Error).message.slice(0, 160) }); }
			if (!same || news.length || m.at - before.at > LATE_MS) d.changed();
		},
		drop(device: string, team: string): void {
			if (!of(device).delete(team)) return;
			rmSync(file(device, team), { force: true });
			d.changed();
		},
		/** Every machine and team a list is kept of. */
		all: (): { device: string; team: string }[] => machinesKept(d.stateDir).flatMap((device) => [...of(device).keys()].map((team) => ({ device, team }))),
	};
}
export type RemoteLists = ReturnType<typeof createRemoteLists>;
