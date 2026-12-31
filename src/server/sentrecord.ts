import { rmSync } from "node:fs";
import type { SentRecordView, SentRow, SentState } from "../contracts/machines.ts";
import { cutLine } from "../work/piece.ts";
import { filesIn, getJson, putJson, remoteFile } from "./remotefiles.ts";

// What this computer sent to an unattended machine, one small record each (docs/specs/2026-12-31-remote-machines.md, section 4): its id, the tab that sent it, its title, and its states with their times. The text of what was sent is not in
// it yet. It is written before the thing leaves, and a write that fails stops the send. The machine names the id as its work's sender, so the record is what gives a row there its tab. The sb server is its one writer.

export interface SentRecord {
	v: 1; id: string; kind: SentRow["kind"]; title: string; tab?: string; team: string; at: number; states: { state: SentState; at: number; refused?: true }[];
	/** A message that went again as a plain `tower` has a second id. */ also?: string[];
	/** An answer, a notice or an approval: nobody there says that it came, so it is listed only once a piece of work names it. */ quiet?: true;
}
export interface Sending { id: string; kind: SentRow["kind"]; title: string; tab?: string; team: string; device: string; at: number; quiet?: true }
export const SENT_MS = 90 * 24 * 3600_000;
const OVER: readonly SentState[] = ["done", "stopped", "back"];
const STATES: readonly SentState[] = ["waiting", "received", "running", "lost", ...OVER];
export const stateOf = (r: SentRecord) => r.states.at(-1)!;
export const over = (r: SentRecord) => OVER.includes(stateOf(r).state);

function recordOf(v: unknown): SentRecord | undefined {
	const r = v as SentRecord | undefined;
	return r?.v === 1 && typeof r.id === "string" && ["item", "message", "job"].includes(r.kind) && typeof r.title === "string" && Number.isFinite(r.at) && typeof r.team === "string" && (r.tab === undefined || typeof r.tab === "string")
		&& Array.isArray(r.states) && r.states.length > 0 && r.states.every((s) => STATES.includes(s?.state) && Number.isFinite(s.at)) && (r.also === undefined || Array.isArray(r.also)) ? r : undefined;
}

export function createSentRecord(d: { stateDir: string; now(): number; changed(): void }) {
	const kept = new Map<string, Map<string, SentRecord>>(), names = new Map<string, string>();
	const file = (device: string, id: string) => remoteFile(d.stateDir, device, "sent", `${id}.json`);
	const learn = (device: string, r: SentRecord) => { for (const id of [r.id, ...(r.also ?? [])]) names.set(`${device}\n${id}`, r.id); };
	const of = (device: string): Map<string, SentRecord> => {
		let mine = kept.get(device);
		if (!mine) {
			kept.set(device, (mine = new Map(filesIn(remoteFile(d.stateDir, device, "sent")).filter((n) => n.endsWith(".json")).flatMap((n): [string, SentRecord][] => { const r = recordOf(getJson(remoteFile(d.stateDir, device, "sent", n))); return r && `${r.id}.json` === n ? [[r.id, r]] : []; }))));
			for (const r of mine.values()) learn(device, r);
		}
		return mine;
	};
	const save = (device: string, r: SentRecord) => { putJson(file(device, r.id), r); of(device).set(r.id, r); learn(device, r); d.changed(); };
	const devices = () => filesIn(`${d.stateDir}/remote`).filter((n) => { try { remoteFile(d.stateDir, n); return true; } catch { return false; } });
	const find = (device: string, id: string) => { const mine = of(device); return mine.get(names.get(`${device}\n${id}`) ?? id); };
	return {
		list: (device: string) => [...of(device).values()],
		/** The record an origin's `ref` names. */
		find,
		/** Before it leaves: throws when it cannot be written. The answer takes it back, for a send that then failed; what was sent under that id before stands again. */
		note(s: Sending): () => void {
			const before = of(s.device).get(s.id), title = cutLine(s.title);
			save(s.device, { v: 1, id: s.id, kind: s.kind, title, ...(s.tab ? { tab: cutLine(s.tab, 100) } : {}), team: s.team, at: s.at, ...(s.quiet ? { quiet: true as const } : {}), states: [...(before?.states ?? []).slice(-20), { state: "waiting", at: s.at }] });
			return () => { if (before) save(s.device, before); else { rmSync(file(s.device, s.id), { force: true }); of(s.device).delete(s.id); d.changed(); } };
		},
		/** The same message under a second id. */
		again(device: string, first: string, id: string): void { const r = find(device, first); if (r) save(device, { ...r, also: [...(r.also ?? []), id] }); },
		/** Its state now, with `at` when that is known; one it has already changes nothing. */
		mark(device: string, id: string, state: SentState, at = d.now(), refused = false): boolean {
			const r = find(device, id);
			if (!r || stateOf(r).state === state) return false;
			save(device, { ...r, states: [...r.states, { state, at: Math.max(at, r.at), ...(refused ? { refused: true as const } : {}) }] });
			return true;
		},
		/** The machine and record of an envelope, whatever machine it went to. */
		holder(id: string): { device: string; record: SentRecord } | undefined {
			for (const device of devices()) { const record = find(device, id); if (record) return { device, record }; }
			return undefined;
		},
		drop(device: string, id: string): void { const r = find(device, id); if (!r) return; rmSync(file(device, r.id), { force: true }); of(device).delete(r.id); d.changed(); },
		/** Ended ones go after 90 days; one that has not ended stays, unless nobody will ever say so. */
		prune(): void { for (const device of devices()) for (const r of of(device).values()) if ((over(r) || r.quiet) && d.now() - stateOf(r).at > SENT_MS) { rmSync(file(device, r.id), { force: true }); of(device).delete(r.id); } },
		view(device: string, id: string): SentRecordView | undefined {
			const r = find(device, id);
			return r && { id: r.id, kind: r.kind, title: r.title, ...(r.tab ? { tab: r.tab } : {}), at: r.at, states: r.states.map(({ state, at }) => ({ state, at })) };
		},
	};
}
export type SentRecords = ReturnType<typeof createSentRecord>;
