import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type CapTodo, type MainCap, type MainFacts, type MainRow, writeJson } from "../capacity.ts";
import { TEXT_SHOWN } from "./linkwaits.ts";
import { cut } from "./phrase.ts";

// What the capacity watch keeps of the mains of an unattended device (boss 2026-12-25, docs/specs/2026-11-24-capacity.md "A box main is heard on the controller's side"), in `capacity/_box.json`: each main's last move and the
// last change of its todo list as the looks saw them, and what still has to reach the standing main of the delegate device. `raise` is the one way there: every notice of a box main goes through it, so whom it reaches is decided in
// one place. What one look finds goes as one message, or as several when one would be longer than its reader keeps; what cannot go now stays in the file, is checked again at each look, and goes at the next one that can send.

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** A main's todos wait this long with no change of the list before it is asked whether they still do, and then once a day. */
export const WAITS_MS = DAY;
/** A main with nothing open rests this long before it is named as one that can be closed. */
export const FINISHED_MS = 2 * HOUR;
/** A main whose todos all wait, on a device with room, is named after this long without work, and then again each `IDLE_AGAIN_MS`: a wait nobody can end otherwise leaves the device standing still in silence (boss 2026-12-27). */
export const IDLE_MS = 30 * MIN;
const IDLE_AGAIN_MS = 4 * HOUR;
/** A notice that could not go for this long is dropped, with a line in the log. */
export const BOX_KEEP_MS = 7 * DAY;
/** `waitsOn` alone, without a date: `todoDeadlines` gives it the last instant there is. */
const NEVER = 8.64e15;
const NAMED = 3;

export type BoxKind = "stale" | "under-30m" | "waits" | "model" | "finished" | "idle";
export interface BoxNotice { kind: BoxKind; session: string; name: string; workspace: string; text: string; at: number }
/** What the looks know of one main: when it was last on the net, its last move, its todo list and since when it is that list, when it was last asked about its waits, the model miss that was told, and the last episode raised of each kind. */
interface Known { seen: number; acted?: number; list?: number; listAt?: number; asked?: number; model?: string; raised?: Partial<Record<BoxKind, string>>; leftOut?: true }
interface File { v: 1; mains: Record<string, Known>; /** Children that no longer count, by run id, since when the log said so. */ dead?: Record<string, number>; pending: BoxNotice[] }

export interface BoxDeps {
	reportOn?():boolean;
	dir: string;
	now(): number;
	log(event: string, facts: Record<string, string | number | boolean>): void;
	/** Sends one message to the standing main of the delegate device as a tower identity of this device, one of `workspaces` first; answers why it did not go. None without Straw Link. */
	toDelegate?(text: string, what: string, workspaces: readonly string[]): Promise<string | undefined>;
	/** Whether the delegate may read of this main (`openedFor`: the device its pane says it was opened for): a main another device opened answers to that device alone (allywait.ts). Undefined when the policy names no delegate now. */
	delegateHears?(session: string, openedFor?: string): boolean | undefined;
	/** The sessions a car of which waits or rides; undefined when nobody can tell now. */
	cars?(): ReadonlySet<string> | undefined;
	/** Whether the boss said to leave a main open (`/boss wrap hold`). */
	leftOpen?(session: string): boolean;
}

/** A todo list as one number: any change of an open todo, of what is in progress or ready, or of what was closed changes it. */
const hashes = new WeakMap<MainCap, number>();
function listKey(c: MainCap): number {
	const had = hashes.get(c);
	if (had !== undefined) return had;
	let h = 2166136261;
	for (const ch of JSON.stringify([c.open, c.todos, c.rest, c.doing, c.ready, c.closed])) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
	hashes.set(c, h >>> 0);
	return h >>> 0;
}

/** The open todos that wait in words, with nothing sb can follow and no date, when every open todo waits; undefined when one does not, or the file cannot say. One its main keeps behind something (`pool answer`) waits too, and is not named: sb asks about it again itself (claims.ts). */
export function wordWaits(c: MainCap, now: number): Pick<CapTodo, "id" | "subject" | "on">[] | undefined {
	if (!c.open || !c.todos || (c.open > c.todos.length && !((c.rest ?? 0) > now))) return undefined;
	const linked = new Set((c.waits ?? []).flatMap((w) => (w.links.length ? [w.id] : []))), snoozed = new Set((c.snoozes ?? []).flatMap((s) => (s.todo !== undefined && s.until > now ? [s.todo] : [])));
	const kept = new Set((c.claims ?? []).flatMap((r) => (r.state === "queued" ? [r.id] : [])));
	const out: Pick<CapTodo, "id" | "subject" | "on">[] = [];
	for (const { id, subject, until, on, blocked } of c.todos) {
		if (kept.has(id) || snoozed.has(id) || blocked) continue; // one behind another todo waits as that one does (AN-F003)
		if (until === undefined || until <= now) return undefined;
		// A session of an older sb wrote no words (`runs` came with them): its wait is named without them.
		if (until === NEVER && !linked.has(id) && (on !== undefined || c.runs === undefined)) out.push({ id, subject, ...(on !== undefined ? { on } : {}) });
	}
	return out;
}

const q = (s: string) => JSON.stringify(s);
const span = (ms: number) => (ms >= 2 * DAY ? `${Math.floor(ms / DAY)} d` : ms >= 2 * HOUR ? `${Math.floor(ms / HOUR)} h` : `${Math.max(1, Math.floor(ms / MIN))} min`);
export const waitsText = (name: string, waits: ReturnType<typeof wordWaits> & object, since: number) => `capacity waits · main ${q(name)} · every open todo waits, and its list has not changed for ${span(since)} · ${waits.slice(0, NAMED).map((t) => `#${t.id} ${q(t.subject.slice(0, 60))} waits for ${t.on !== undefined ? q(t.on) : "something in words"}`).join(", ")}${waits.length > NAMED ? `, +${waits.length - NAMED} more` : ""} · is it still so? Finish it, date it (until), link it (waitsOn todo:, ticket:, car:), or ask the one it names`;

const idleText = (name: string, c: MainCap, since: number) => {
	const links = new Map((c.waits ?? []).map((w) => [w.id, w.links.join(" ")])), todos = c.todos ?? [];
	const named = todos.slice(0, NAMED).map((t) => `#${t.id} waits on ${cut(t.on ?? (links.get(t.id) || "a date or another todo"), 80)}`).join("; ");
	return `capacity idle · main ${q(name)} · no work for ${span(since)}, the device has room · ${c.open} open, all waiting${named ? `: ${named}` : ""}${todos.length > NAMED ? "; …" : ""}`;
};

/** One flag of a look, beside the ones the watch raises itself: `episode` is what makes it the same notice at the next look. */
export interface BoxFlag { kind: "waits" | "model"; row: MainRow; text: string; episode: string }

export function readReportMarks(dir:string){
	try{return JSON.parse(readFileSync(join(dir,'_box.json'),'utf8')).reports??{};}catch{return {};}
}
export function saveReportMarks(dir:string,fields:Record<string,unknown>){
	let file;try{file=JSON.parse(readFileSync(join(dir,'_box.json'),'utf8'));}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;file={v:1,mains:{},pending:[]};}
	const reports={...file.reports,...fields};
	if(JSON.stringify(file.reports)!==JSON.stringify(reports))writeJson(dir,'_box.json',{...file,reports});
}
export function openBox(d: BoxDeps) {
	const read = (): File => {
		const none: File = { v: 1, mains: {}, pending: [] };
		let raw: Partial<File>;
		try { raw = JSON.parse(readFileSync(join(d.dir, "_box.json"), "utf8")) as Partial<File>; } catch { return none; } // none yet, or not JSON: every clock starts now, and nothing is told early
		const rec = (v: unknown) => typeof v === "object" && v !== null && !Array.isArray(v);
		if (raw?.v !== 1 || !rec(raw.mains)) return none;
		return { v: 1, mains: Object.fromEntries(Object.entries(raw.mains!).filter(([, m]) => rec(m) && typeof m.seen === "number")), ...(rec(raw.dead) ? { dead: raw.dead } : {}), pending: (Array.isArray(raw.pending) ? raw.pending : []).filter((p) => rec(p) && [p.kind, p.session, p.name, p.workspace, p.text].every((x) => typeof x === "string") && typeof p.at === "number") };
	};
	const file = read();
	let wrote = "", unsent: string | undefined;
	const known = (session: string): Known => (file.mains[session] ??= { seen: d.now() });
	/** The last move of a main, as a notice of it is judged by: its own, its todo list's, or its leaving a queue. */
	const lastMove = (m: MainFacts, r: Known) => Math.max(r.acted ?? 0, m.entryUpdated ?? 0, m.queueLeft ?? 0);
	/** Whether a main can be closed now; undefined when nobody can tell which mains wait for a car. */
	const closable = (row: MainRow, c: MainCap, m: MainFacts, r: Known, cars: () => ReadonlySet<string> | undefined): boolean | undefined => {
		if (c.open !== 0 || c.chat || row.hold !== undefined || m.workers.length || m.commanding || !(m.duty === undefined || m.duty === "coordinator" || m.duty === "worker") || d.now() - (lastMove(m, r) || d.now()) < FINISHED_MS || d.leftOpen?.(row.session)) return false;
		const waiting = cars();
		return waiting && !waiting.has(row.session);
	};
	/** Whether every open todo of a main waits while nothing of its own runs: no other notice speaks of it then. */
	const resting = (row: MainRow, c: MainCap, m: MainFacts) => c.open > 0 && !row.stale && row.hold === "deferred" && !row.line && !row.standing && !m.workers.length && !m.commanding && m.paneStatus !== "working";
	/** What a look read, for the notices that wait: `under`, the mains there is room for now. */
	let last: { rows: ReadonlyMap<string, MainRow>; facts: ReadonlyMap<string, MainFacts>; files: ReadonlyMap<string, MainCap>; under: ReadonlySet<string>; cars: () => ReadonlySet<string> | undefined } | undefined;
	/** A notice as things stand now: it goes, it is over (with the reason), or it waits for a look that can tell. */
	const stands = (p: BoxNotice): "goes" | "waits" | { over: string } => {
		const row = last?.rows.get(p.session), m = last?.facts.get(p.session), c = last?.files.get(p.session), r = file.mains[p.session];
		if (!r) return { over: "the main is gone" };
		if (d.delegateHears?.(p.session, m?.openedFor) === false) return { over: "another device opened the main" };
		if (!row || !m || !c) return "waits";
		if (p.kind === "model") return c.model && `${c.model.wanted}>${c.model.runs}` === r.raised?.model ? "goes" : { over: "the main runs on another model now" };
		// A main can keep working without using the spare capacity. Only the end of that spell cancels the escalation.
		if (p.kind === "under-30m") return last!.under.has(p.session) ? "goes" : { over: "there is no room for it now" };
		if (lastMove(m, r) > p.at) return { over: "the main moved" };
		if (p.kind === 'idle' && d.reportOn?.()) return {over:'reported to duty'};
		if (p.kind === "idle") return (r.listAt ?? 0) <= p.at && resting(row, c, m) ? "goes" : { over: "its todos changed, or it has free work or runs" };
		if (p.kind === "waits") return (r.listAt ?? 0) <= p.at && wordWaits(c, d.now())?.length ? "goes" : { over: "its todos changed" };
		if (p.kind === "finished") return c.open ? { over: "it has work" } : closable(row, c, m, r, last!.cars) ? "goes" : "waits";
		if (!c.open) return { over: "its todos are done" };
		return !row.stale && !row.wake ? "waits" : `${r.raised?.stale}:`.startsWith(`${row.todosKey}:`) ? "goes" : { over: "its todos changed" };
	};
	const box = {
		/** The mains with their last move as the looks know it: one whose session file does not say (its readable end holds only turns a loop began, or its pane names no file) keeps the last one known, else its board line's age, else the first look that saw it. Children known dead are logged once. */
		moves(facts: readonly MainFacts[]): MainFacts[] {
			const now = d.now();
			return facts.map((m) => {
				if (m.role !== "main") return m;
				for (const k of m.dead ?? []) if (file.dead?.[k.id] === undefined) ((file.dead ??= {})[k.id] = now), d.log("worker-not-counted", { main: m.name, session: m.session, worker: k.name, run: k.id, why: "its pane stands, but no host, no work and no open run holds it for 24 h" });
				const r = known(m.session), at = m.worked ?? (m.movedUnknown ? undefined : m.fileMtime ?? (m.paneStatus === "working" ? now : undefined));
				r.seen = now;
				r.acted = Math.max(r.acted ?? 0, at ?? 0) || (m.entryUpdated ?? now);
				const { movedUnknown: _unknown, ...rest } = m;
				return { ...rest, worked: r.acted };
			});
		},
		/** What this look finds beyond the watch's own flags: the waits nobody was asked about for a day, a model a main could not get, and, raised here, the mains that can be closed. */
		look(rows: readonly MainRow[], facts: ReadonlyMap<string, MainFacts>, caps: readonly MainCap[], under: ReadonlySet<string>, room = false): BoxFlag[] {
			const now = d.now(), files = new Map(caps.map((c) => [c.session, c])), flags: BoxFlag[] = [];
			let read = false, found: ReadonlySet<string> | undefined;
			const cars = () => { if (!read) [read, found] = [true, d.cars ? d.cars() : new Set<string>()]; return found; }; // asked for only when a main could be named
			last = { rows: new Map(rows.map((r) => [r.session, r])), facts, files, under, cars };
			for (const row of rows) {
				const c = files.get(row.session), m = facts.get(row.session), r = known(row.session);
				if (!c || !m) continue;
				const key = listKey(c);
				if (r.list !== key) [r.list, r.listAt] = [key, now];
				const since = now - r.listAt!, quiet = row.hold === undefined || row.hold === "deferred" || row.hold === "background" || row.hold === "watch" || row.hold === "dialog";
				if (quiet && since >= WAITS_MS && !m.workers.length && (r.asked === undefined || now - r.asked >= WAITS_MS)) {
					const waits = wordWaits(c, now);
					if (waits?.length) flags.push({ kind: "waits", row, text: waitsText(row.name, waits, since), episode: `${r.listAt}:${Math.floor(since / WAITS_MS)}` });
				}
				const miss = c.model && `${c.model.wanted}>${c.model.runs}`;
				if (miss && r.model !== miss) flags.push({ kind: "model", row, text: `capacity model · main ${q(row.name)} · runs on ${c.model!.runs}, not on ${c.model!.wanted}${c.model!.why ? `: ${c.model!.why}` : ""}`, episode: miss });
				else if (!miss) delete r.model;
				const still = now - (lastMove(m, r) || now);
				if (!d.reportOn?.() && room && still >= IDLE_MS && resting(row, c, m)) box.raise("idle", row, `${lastMove(m, r)}:${Math.floor((still - IDLE_MS) / IDLE_AGAIN_MS)}`, idleText(row.name, c, still), m.openedFor);
				if (closable(row, c, m, r, cars)) box.raise("finished", row, String(lastMove(m, r)), "", m.openedFor);
			}
			return flags;
		},
		/** The main took its question about its waits, or the notice about its model reached somebody here. */
		told(f: BoxFlag) { const r = known(f.row.session); if (f.kind === "waits") r.asked = d.now(); else r.model = f.episode; },
		/** The one way of a box main's notice to the standing main of the delegate device: once per main, kind and episode; a newer one of the same main and kind takes the place of one that has not gone. A main another device opened (`openedFor`) is left out. */
		raise(kind: BoxKind, row: Pick<MainRow, "session" | "name" | "workspace">, episode: string, text: string, openedFor?: string): void {
			const r = known(row.session);
			if (r.raised?.[kind] === episode) return;
			if (d.delegateHears?.(row.session, openedFor) === false) {
				if (!r.leftOut) d.log("box-notice-left-out", { session: row.session, why: "another device opened the main" });
				r.leftOut = true;
				return;
			}
			r.raised = { ...r.raised, [kind]: episode };
			file.pending = [...file.pending.filter((p) => p.session !== row.session || p.kind !== kind), { kind, session: row.session, name: row.name, workspace: row.workspace, text, at: d.now() }];
		},
		/** The end of a look: the file is written, and what waits and still stands goes, as many messages as it takes; a main is told of only once its own message went. */
		async flush(): Promise<void> {
			const now = d.now(), out = new Set<BoxNotice>();
			for (const [k, m] of Object.entries(file.mains)) if (now - m.seen > DAY) delete file.mains[k];
			for (const [k, at] of Object.entries(file.dead ?? {})) if (now - at > 30 * DAY) delete file.dead![k];
			let ready: BoxNotice[] = [];
			for (const p of file.pending) {
				const how = now - p.at >= BOX_KEEP_MS ? undefined : stands(p);
				if (how === "goes") { ready.push(p); continue; }
				if (how === "waits") continue;
				out.add(p);
				if (how === undefined) { d.log("box-notice-dropped", { kind: p.kind, main: p.name, session: p.session, why: unsent ?? "no way to send" }); continue; }
				d.log("box-notice-over", { kind: p.kind, main: p.name, session: p.session, why: how.over });
				const raised = file.mains[p.session]?.raised;
				if (raised) delete raised[p.kind]; // nobody was told: the same again is news
			}
			file.pending = file.pending.filter((p) => !out.has(p));
			save(); // first: a server that stops while it sends tells it twice rather than never
			while (ready.length) {
				const { text, what, sent } = message(ready, now);
				const why = d.toDelegate ? await d.toDelegate(text, what, [...new Set(sent.map((p) => p.workspace))]).catch((error: Error) => error.message.slice(0, 200)) : "Straw Link does not run here";
				if (why !== undefined) { if (why !== unsent) d.log("box-untold", { notices: ready.length, why }); unsent = why; return; }
				unsent = undefined;
				d.log("box-told", { notices: sent.length, what });
				[ready, file.pending] = [ready, file.pending].map((list) => list.filter((p) => !sent.includes(p))) as [BoxNotice[], BoxNotice[]];
				save();
			}
		},
	};
	function save() {
		const next = JSON.stringify(file);
		if (next === wrote) return;
		try { writeJson(d.dir, "_box.json", {...file,reports:readReportMarks(d.dir)}); wrote = next; } catch (error) { d.log("capacity-error", { text: (error as Error).message.slice(0, 200) }); }
	}
	return box;
}

/** How the reader counts a message (linkwaits.ts keeps and shows `cut(text, TEXT_SHOWN)`): by code point. */
const sizeOf = (text: string) => Array.from(text).length;
/** The first of what waits, as one message no longer than its reader keeps (`TEXT_SHOWN`, first and last line included): a line per notice, oldest first, each with how long ago it was found, and the finished mains on one line at the end. The next message takes the rest (`sent` says which are in this one). A single notice longer than a message is shortened here, with an ellipsis. */
export function message(pending: readonly BoxNotice[], now: number): { text: string; what: string; sent: BoxNotice[] } {
	const ago = (p: BoxNotice) => (now - p.at >= 2 * MIN ? ` (found ${span(now - p.at)} ago)` : "");
	const made = (sent: BoxNotice[], textOf = (p: BoxNotice) => p.text) => {
		const count = (["stale", "under-30m", "waits", "model", "finished", "idle"] as const).flatMap((k) => ((n) => (n ? [`${n} ${k}`] : []))(sent.filter((p) => p.kind === k).length)).join(", "), mains = new Set(sent.map((p) => p.session)).size;
		const what = `${mains} main${mains === 1 ? "" : "s"} of this unattended device: ${count}`, done = sent.filter((p) => p.kind === "finished").map((p) => `${q(p.name)} (session ${p.session})${ago(p)}`);
		return { what, sent, text: [`sb: ${what}.`, ...sent.filter((p) => p.kind !== "finished").map((p) => `- ${textOf(p)}${ago(p)}`), ...(done.length ? [`- finished, can be closed: at rest for 2 h with no open todo, child or car: ${done.join(", ")}`] : []), "Each main was told what it can do itself. Yours is the rest: answer what a todo waits for on your side, give a main work, or have a finished one closed."].join("\n") };
	};
	let best = made(pending.slice(0, 1));
	const over = sizeOf(best.text) - TEXT_SHOWN;
	if (over > 0) return made(best.sent, (p) => cut(p.text, sizeOf(p.text) - over));
	for (let n = 2; n <= pending.length; n++) {
		const next = made(pending.slice(0, n));
		if (sizeOf(next.text) > TEXT_SHOWN) break;
		best = next;
	}
	return best;
}
