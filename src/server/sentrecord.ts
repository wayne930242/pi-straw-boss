import { rmSync } from "node:fs";
import type { SentRecordView, SentRow, SentState } from "../contracts/machines.ts";
import { cutLine } from "../work/piece.ts";
import { filesIn, getJson, putJson, remoteFile } from "./remotefiles.ts";

// What this computer sent to an unattended machine, one small record each (docs/specs/2026-12-31-remote-machines.md, section 4): its id, the tab that sent it, its title, and its states with their times. The text of what was sent is not in
// it yet. It is written before the thing leaves, and a write that fails stops the send. The machine names the id as its work's sender, so the record is what gives a row there its tab. The sb server is its one writer.

export interface SentRecord {
	v: 1; id: string; kind: SentRow["kind"]; title: string; tab?: string; team: string; at: number; states: SentStep[];
	/** A message that went again as a plain `tower` has a second id. */ also?: string[];
	/** The id of the wait it opened there, by which the machine names it. */ wait?: string;
	/** An answer, a notice or a wait: nobody there says that it came, so it is listed only once a piece of work names it. */ quiet?: true;
}
/** `told`: by the machine, in an answer or in a list, which may name the `piece` too; without it, this computer's own word. */
export interface SentStep { state: SentState; at: number; refused?: true; told?: true; piece?: string }
export interface Sending { id: string; kind: SentRow["kind"]; title: string; tab?: string; team: string; device: string; at: number; quiet?: true; wait?: string }
export const SENT_MS = 90 * 24 * 3600_000;
/** The states a record keeps: how it was sent, and the last ones. What a machine says of a thing can change without end, so what its lists said (`told`) goes first, and this computer's own steps only when no other is left. */
export const STEPS = 20;
const OVER: readonly SentState[] = ["done", "stopped", "back"];
const STATES: readonly SentState[] = ["waiting", "received", "running", "lost", "ended", ...OVER];
export const stateOf = (r: SentRecord) => r.states.at(-1)!;
/** Every id the machine can name it by. */
export const idsOf = (r: SentRecord) => [r.id, ...(r.also ?? []), ...(r.wait ? [r.wait] : [])];
/** Nothing that a list says changes it any more. What a list called done may be taken up again by another piece, and an answer that came counts until a list says otherwise. A step that names a piece is a list's, also one written before `told`. */
export const over = (r: SentRecord) => OVER.includes(stateOf(r).state) && !stateOf(r).told && stateOf(r).piece === undefined;
function shortened(steps: SentStep[]): SentStep[] {
	const out = [...steps];
	while (out.length > STEPS) { const i = out.findIndex((s, at) => at > 0 && at < out.length - 1 && s.told); out.splice(i < 0 ? 1 : i, 1); }
	return out;
}
/** Whether the record can go once it is old. An item's state is the pool's to tell, and a piece that a list named may run on. For the rest nobody will ever say more: a message that no piece of work names stays as it was sent. */
const spent = (r: SentRecord) => over(r) || stateOf(r).state === "ended" || (r.kind !== "item" && stateOf(r).state !== "running");

function recordOf(v: unknown): SentRecord | undefined {
	const r = v as SentRecord | undefined;
	return r?.v === 1 && typeof r.id === "string" && ["item", "message", "job"].includes(r.kind) && typeof r.title === "string" && Number.isFinite(r.at) && typeof r.team === "string" && (r.tab === undefined || typeof r.tab === "string")
		&& Array.isArray(r.states) && r.states.length > 0 && r.states.every((s) => STATES.includes(s?.state) && Number.isFinite(s.at)) && (r.also === undefined || Array.isArray(r.also)) && (r.wait === undefined || typeof r.wait === "string") ? r : undefined;
}

export function createSentRecord(d: { stateDir: string; now(): number; changed(): void }) {
	const kept = new Map<string, Map<string, SentRecord>>(), names = new Map<string, string>();
	const file = (device: string, id: string) => remoteFile(d.stateDir, device, "sent", `${id}.json`);
	const learn = (device: string, r: SentRecord) => { for (const id of idsOf(r)) names.set(`${device}\n${id}`, r.id); };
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
			save(s.device, { v: 1, id: s.id, kind: s.kind, title, ...(s.tab ? { tab: cutLine(s.tab, 100) } : {}), team: s.team, at: s.at, ...(s.wait ? { wait: s.wait } : {}), ...(s.quiet ? { quiet: true as const } : {}), states: shortened([...(before?.states ?? []), { state: "waiting", at: s.at }]) });
			return () => { if (before) save(s.device, before); else { rmSync(file(s.device, s.id), { force: true }); of(s.device).delete(s.id); d.changed(); } };
		},
		/** The same message under a second id. */
		again(device: string, first: string, id: string): void { const r = find(device, first); if (r) save(device, { ...r, also: [...(r.also ?? []), id] }); },
		/** Its state now, with `at` when that is known; one it has already changes nothing. */
		mark(device: string, id: string, state: SentState, at = d.now(), more: { refused?: boolean | undefined; piece?: string | undefined; told?: boolean | undefined } = {}): boolean {
			const r = find(device, id);
			if (!r || stateOf(r).state === state) return false;
			save(device, { ...r, states: shortened([...r.states, { state, at: Math.max(at, r.at), ...(more.refused ? { refused: true as const } : {}), ...(more.told ? { told: true as const } : {}), ...(more.piece ? { piece: more.piece } : {}) }]) });
			return true;
		},
		/** The machine and record of an envelope, whatever machine it went to. */
		holder(id: string): { device: string; record: SentRecord } | undefined {
			for (const device of devices()) { const record = find(device, id); if (record) return { device, record }; }
			return undefined;
		},
		drop(device: string, id: string): void { const r = find(device, id); if (!r) return; rmSync(file(device, r.id), { force: true }); of(device).delete(r.id); d.changed(); },
		/** After 90 days: what has ended, and what nobody will ever say more of. */
		prune(): void { for (const device of devices()) for (const r of of(device).values()) if (spent(r) && d.now() - stateOf(r).at > SENT_MS) { rmSync(file(device, r.id), { force: true }); of(device).delete(r.id); } },
		view(device: string, id: string): SentRecordView | undefined {
			const r = find(device, id);
			return r && { id: r.id, kind: r.kind, title: r.title, ...(r.tab ? { tab: r.tab } : {}), at: r.at, states: r.states.map(({ state, at }) => ({ state, at })) };
		},
	};
}
export type SentRecords = ReturnType<typeof createSentRecord>;
