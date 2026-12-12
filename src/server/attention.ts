import { onAttentionChange } from "../attention/change.ts";
import type { Hub } from "../dialogs.ts";
import type { Session } from "../herdr.ts";
import type { LinkService } from "../link/service.ts";
import { readTowerRuns } from "./towerruns.ts";
import { openCards, rowsFromMemory } from "./waitlist.ts";
import { type Attention, SOURCES, sweepAttention, writeAttention } from "./attentionfile.ts";
import { headId, type Slot, towerId } from "./record.ts";
import { loadMemoryLater, sweep } from "./towermemory.ts";
import type { Towers } from "./towertypes.ts";

// Only a witnessed open decision is positive. A negative needs every source, including the membership
// of the hub in this broker epoch. No page, event replay, Herdr CLI, or net-wide GUI rebuild is needed.
type Missing = readonly (typeof SOURCES[number])[];
type Reason = "not-ready" | "missing" | "failed" | "stale";
type Unknown = (sources: Missing, why: Reason) => void;
type Reading = boolean | undefined;
const combine = (read: Reading[]): Reading => read.includes(true) ? true : read.every(r => r === false) ? false : undefined;
const safe = async (read: () => Reading | Promise<Reading>): Promise<Reading> => { try { return await read(); } catch { return undefined; } };
interface Sources {
	slot: Slot; now(): number;
	towers(): ReturnType<Towers["waitWorkspaces"]> | undefined; hub(): Pick<Hub, "attention"> | undefined; sessions(): Promise<Session[]>;
	runDialog(): boolean | undefined; linkDialog(): boolean | undefined;
}
export async function attentionOf(d: Sources, unknown?: Unknown): Promise<Attention> {
	const towers = d.towers(), workspaces = towers?.keys ?? [], at = d.now();
	const read = await Promise.all([
		safe(async () => {
			const waits = await Promise.all(workspaces.map(ws => safe(async () => {
				const { memory, problem } = await loadMemoryLater(d.slot, ws);
				if (problem) return undefined;
				sweep(memory, at);
				memory.entries = memory.entries.filter(e => !e.returned);
				return openCards(rowsFromMemory(memory, at)) > 0;
			})));
			return combine([...waits, towers?.complete ? false : undefined]);
		}),
		safe(async () => {
			const hub = d.hub();
			if (!hub) return undefined;
			// The server's tower identities may have panes but run no pi bridge of their own.
			const ids = new Set([headId(d.slot), ...workspaces.map(ws => towerId(d.slot, ws))]);
			return hub.attention((await d.sessions()).filter(s => !ids.has(s.id)));
		}),
		safe(d.runDialog), safe(d.linkDialog),
	]);
	const any = combine(read);
	if (any === undefined) unknown?.(SOURCES.filter((_, i) => read[i] === undefined), "missing");
	return any === true ? "active" : any === false ? "clear" : "unknown";
}

export function serverAttention(d: Pick<Sources, "slot" | "now" | "sessions" | "hub"> & {
	ready(): boolean; towers(): Towers | undefined; link(): LinkService | undefined; failed(): void; unknown: Unknown;
}) {
	return startAttention(d.slot.stateDir, d.now, missing => {
		if (!d.ready()) { missing(SOURCES, "not-ready"); return Promise.resolve("unknown"); }
		const towers = d.towers();
		return attentionOf({ ...d, towers: () => towers?.waitWorkspaces(),
			linkDialog: () => {
				const link = d.link();
				if (!link) return undefined;
				if (link.policyMode() === "refused") return false;
				if (readTowerRuns(d.slot.stateDir).problem) return undefined;
				return link.inUse() ? link.holder?.attention() : false;
			},
			runDialog: () => Boolean(towers?.runs.kids()?.dialogs().length),
		}, missing);
	}, d.failed, d.unknown);
}

/** A single writer. Source reads can finish after stop but cannot overwrite its unknown. A stalled
 * read cannot extend the lifetime of an earlier verdict: each heartbeat then publishes unknown. */
export function startAttention(dir: string, now: () => number, read: (missing: Unknown) => Promise<Attention>, failed: () => void, unknown?: Unknown) {
	let warnedAt: number | undefined, lastMissing = "";
	const warn = () => { const at = now(); if (warnedAt === undefined || at < warnedAt || at - warnedAt >= 60_000) { warnedAt = at; failed(); } };
	let stopped = false, pending: Promise<void> | undefined, writes = sweepAttention(dir).catch(warn), last: { state: Attention; at: number } | undefined;
	const publish = (state: Attention, at: number, force = false, missing: Missing = SOURCES, why: Reason = "stale") => {
		writes = writes.then(async () => {
			if (!force && stopped) return;
			const key = !force && state === "unknown" ? `${why}:${missing.join(",")}` : "";
			if (key && key !== lastMissing) unknown?.(missing, why);
			lastMissing = key;
			if (!force && last?.state === state && at >= last.at && at - last.at < 30_000) return;
			await writeAttention(dir, state, at);
			last = { state, at }; warnedAt = undefined;
		}).catch(warn);
		return writes;
	};
	const tick = () => {
		if (stopped) return;
		if (pending) { if (!last || now() - last.at >= 30_000) void publish("unknown", now()); return pending; }
		const at = now();
		let missing: Missing = SOURCES, why: Reason = "missing";
		pending = Promise.resolve().then(() => read((s, reason) => { missing = s; why = reason; })).catch(() => { why = "failed"; missing = SOURCES; return "unknown" as const; }).then(state => {
			const fresh = now() - at < 30_000 && now() >= at;
			if (!stopped) return publish(fresh ? state : "unknown", at, false, fresh ? missing : SOURCES, fresh ? why : "stale");
		}).finally(() => { pending = undefined; });
		return pending;
	};
	let soon: ReturnType<typeof setTimeout> | undefined;
	const changed = () => {
		if (!soon && !stopped) soon = setTimeout(() => { soon = undefined; if (pending) void pending.then(changed); else void tick(); }, 250).unref();
	};
	const initial = publish("unknown", now(), true), timer = setInterval(tick, 5_000).unref(), off = onAttentionChange(dir, changed);
	return { initial, tick, changed, stop: () => { stopped = true; clearTimeout(soon); clearInterval(timer); off(); return publish("unknown", now(), true); } };
}
