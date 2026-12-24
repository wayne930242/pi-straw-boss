import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { secretShaped } from "./waitcard.ts";
import { sampleSleep, type SleepClock, sleepOf } from "./autosleep.ts";
import { type WatchReport, type WatchState, watchOf } from "./autowatch.ts";
import { type BoxAsk, buildReport, endEvent, type ParkedRow, type Report, reportText } from "./autotower.ts";
import { carry, type NightList } from "./nightlist.ts";
import { REPORT_FILE, AUTO_FILE, type AutoState, type By, byOf, isOwn, matchBoss, OWN_FILE, type Own, type Pending, parseAuto, readAuto, readOwn, seal, sealedText as phrase } from "../autostate.ts";

// The server's auto mode (docs/specs/2026-11-09-auto-mode.md, §1 and §2). The server alone writes `auto.json` (what every session reads) and `auto-own.json` (what it wrote last, a pending `on`, and the words it has used), the
// own record first. A write that is not its own is put back as a new rev. Over the control socket every `on` request stages a pending record that the boss confirms (D9); the GUI's two taps and the head's `boss_auto` on the boss's own
// words switch at once (docs/specs/2026-11-21-auto-return.md, AR-D1).

/** How long a staged `on` waits for the boss's confirm (D9). */
export const PENDING_MS = 10 * 60_000;
const USED_MAX = 500;
export const STALE = "This request expired or was replaced: ask again";
export const UNREADABLE = "Auto mode was not changed: its new state would not read back, so the last good one stays";
export const NOT_THE_BOSS = "Auto mode changes only on the boss's own words in this turn (for example 我要睡了 or 我起床了), or /boss auto in pi, or the GUI switch.";

export interface AutoDeps {
	/** The state root: `auto.json` and `auto-own.json` live here, so every Herdr slot's sessions read the same file. */
	dir: string;
	now(): number;
	/** Milliseconds of CPU ticks per core, including idle time. */
	sleepTicks?(): number | undefined;
	log(event: string, facts: Record<string, string | number | boolean | undefined>): void;
	/** A pending id; a test fixes it. */
	id?(): string;
	/** One event to the head tower (a staged request that expired; the end of auto mode). */
	tellHead?(text: string): void;
	/** The end of the period for the towers and the head (towers.ts `showParked`, boss 2026-12-06, A1): every parked card that still waits is open for the boss again; its rows go on the return list. */
	showParked?(): ParkedRow[] | undefined;
	/** An off while auto mode is off already: it ends a round of questions that still collects (autoround.ts). */
	offAgain?(): void;
	/** The asks of the boxes this computer controls that were left waiting (D6). */
	boxes?(): BoxAsk[];
	/** The need cards and the plans of the period that ends, for the return list (autoround.ts `morning`). */
	night?(since: string, until: string, /** When the last list ended that no terminal has printed. */ unread?: string): NightList | undefined;
	/** The watch's section of the return list (autowatch.ts `watchSection`), from the period that ends. */
	watch?(period: Period, until: string): WatchReport | undefined;
}
/** What the boss's own words in a head turn came from: the event that started it (never a press), or the typed line the head pane's extension reported. */
export interface Words { event?: { id: string; text: string; press?: true }; typed?: { text: string; run: string; seq: number } }
export type Outcome = { ok: true; [key: string]: unknown } | { ok: false; error: string };
export interface Change { from: AutoState; to: AutoState }
export interface View { on: boolean; since?: string; rev: number; hash: string; by: By; pending?: { id: string; said: string; from: By; at: number; expires: number }; foreign: number }

/** A requester as flat facts for the log. */
const whoFacts = (by: By) => ({ via: by.via, name: by.name, session: by.requester?.session, pane: by.requester?.pane, pid: by.requester?.pid });
/** One thing auto mode did to a session, for the return list: a refusal, a cancel, a dialog answered as Escape, a trust question, or a wait the backstop could not end. Never the content of an answer. */
export const NOTE_KINDS = ["refused", "cancelled", "escaped", "trust", "still-waiting", "re-asked", "backstop"] as const;
export interface Note { session: string; tool: string; kind: (typeof NOTE_KINDS)[number]; gist: string; at: string }
/** What one period of auto mode collected, from the switch on to the switch off (§8). */
export interface Period { since: string; sleep?: SleepClock; notes: Note[]; foreign: { at: string; why: string }[]; decided: Decided[]; /** The head tower's watch (autowatch.ts): its count and last wake, so a restart goes on from them. */ watch?: WatchState }
/** A `tower_reply` or `tower_send` a run made to a session whose `blocked` call it took, while auto mode was on (§6; AM2-F004). */
export interface Decided { at: string; run: string; to: string; gist: string; basis: string }
export const PERIOD_FILE = "auto-period.json", NOTES_MAX = 500;
/** A gist of the return list: at most 120 characters, and `(withheld)` when it looks like a secret (§5). */
const gistOf = (v: unknown) => { const g = phrase(String(v ?? ""), 120); return g && secretShaped(g) ? "(withheld)" : g; };

/** The return list of the last period (`auto-report.json`), when it parses. */
export function readReportFile(dir: string): Report | undefined {
	try {
		const j = JSON.parse(readFileSync(join(dir, REPORT_FILE), "utf8")) as Partial<Report>;
		return j.v === 1 && typeof j.since === "string" && Array.isArray(j.parked) && Array.isArray(j.lines) ? (j as Report) : undefined;
	} catch {
		return undefined;
	}
}

export function createAutoMode(d: AutoDeps) {
	const iso = () => new Date(d.now()).toISOString();
	const boot: By = { via: "pi", name: "server" };
	let own: Own = { v: 1, rev: 0, hash: "", state: seal({ v: 1, rev: 0, on: false, by: boot }), used: { events: [], typed: [] } };
	own.hash = own.state.hash;
	let foreign = 0, period: Period | undefined, last: Report | undefined;
	const listeners = new Set<(change: Change) => void>();

	const readPeriod = (): Period | undefined => {
		try {
			const j = JSON.parse(readFileSync(join(d.dir, PERIOD_FILE), "utf8")) as Partial<Period>;
			return typeof j.since === "string" && Array.isArray(j.notes) ? { since: j.since, ...(sleepOf(j.sleep) ? { sleep: j.sleep } : {}), notes: j.notes.slice(-NOTES_MAX), foreign: Array.isArray(j.foreign) ? j.foreign : [], decided: Array.isArray(j.decided) ? j.decided : [], ...((w) => (w ? { watch: w } : {}))(watchOf(j.watch)) } : undefined;
		} catch {
			return undefined;
		}
	};
	const readReport = (): Report | undefined => readReportFile(d.dir);
	const savePeriod = () => { if (period) write(PERIOD_FILE, period); };
	/** Keep the checkpoint with ordinary period writes and on a sleep, not on every timer tick. */
	function sleeping(): boolean {
		if (!period || !d.sleepTicks) return false;
		const previous = period.sleep;
		period.sleep = sampleSleep(previous, d.now(), d.sleepTicks);
		if (period.sleep.sleptMs > (previous?.sleptMs ?? 0) && own.state.on) {
			try { savePeriod(); } catch { d.log("watch-error", { text: "could not save the sleep checkpoint" }); }
		}
		return period.sleep.resumeAt !== undefined;
	}
	const write = (name: string, value: unknown) => {
		const file = join(d.dir, name), tmp = `${file}.${process.pid}.tmp`;
		mkdirSync(d.dir, { recursive: true });
		writeFileSync(tmp, `${JSON.stringify(value)}\n`, { mode: 0o600 });
		renameSync(tmp, file);
	};
	/** The own record first, then the state by rename (AM2-F008). */
	const commit = (next: Own, publish: boolean) => {
		own = next;
		write(OWN_FILE, own);
		if (publish) write(AUTO_FILE, own.state);
	};
	const state = () => own.state;
	/** A new state: the next rev, the own record written, then the file. Whoever asked is written as the reader reads it, whatever the door; a state that would not read back is not written, and the good one stays. */
	const move = (s: Omit<AutoState, "hash" | "rev" | "v">, extra: Partial<Own> = {}, floor = 0): Change | undefined => {
		const from = own.state, to = seal({ v: 1, rev: Math.max(own.rev, from.rev, floor) + 1, ...s, by: byOf(s.by) ?? s.by });
		if (!parseAuto(JSON.stringify(to))) return void d.log("auto-unreadable", { on: s.on, via: String(s.by.via).slice(0, 20) });
		commit({ ...own, rev: to.rev, hash: to.hash, state: to, prev: { rev: from.rev, hash: from.hash }, ...extra }, true);
		return { from, to };
	};
	const tell = (change: Change) => listeners.forEach((l) => { try { l(change); } catch (error) { d.log("auto-listener", { text: (error as Error).message }); } });

	/** A write that is not the server's own: put back as a new rev, logged without its content, and counted for the return list. */
	const putBack = (why: string, floor = 0) => {
		foreign++;
		d.log("auto-foreign", { why });
		if (period) (period.foreign.push({ at: iso(), why }), savePeriod());
		const change = move({ on: own.state.on, ...(own.state.since ? { since: own.state.since } : {}), by: own.state.by }, {}, floor);
		if (change) tell(change);
	};

	/** Reads both files at the start: the own record settles which writes are the server's. */
	function start() {
		const record = readOwn(d.dir);
		if (record) own = record;
		// A lost or broken own record with a readable `auto.json`: the file is the last good state, adopted as the server's own (AMC-F004). Putting back the default would turn auto mode off and tell every session the boss is back.
		const seen = record ? undefined : readAuto(d.dir);
		const adopted = seen?.kind === "ok" ? seen.state : undefined;
		if (adopted) {
			own = { v: 1, rev: adopted.rev, hash: adopted.hash, state: adopted, used: { events: [], typed: [] } };
			commit(own, false);
			foreign++;
			d.log("auto-foreign", { why: "own-missing" });
		}
		period = own.state.on ? readPeriod() : undefined;
		if (adopted && period) (period.foreign.push({ at: iso(), why: "own-missing" }), savePeriod());
		last = readReport();
		reconcile();
	}
	function reconcile() {
		const seen = readAuto(d.dir);
		if (seen.kind === "missing") {
			// No file is off. An own record that says on and a missing file is a removed file.
			if (own.state.on) return putBack("missing");
			return;
		}
		if (seen.kind === "unreadable") return putBack("unreadable");
		if (!isOwn(seen.state, own)) return putBack("foreign", seen.state.rev);
		// The file is the write before the own record: a crash between the two writes; the own record is finished.
		if (seen.state.rev !== own.rev || seen.state.hash !== own.hash) commit(own, true);
	}
	/** The 2 s poll: a foreign write is put back, and a staged `on` that was not confirmed in time is dropped and told to the head. */
	function tick() {
		reconcile();
		if (own.pending && d.now() >= own.pending.expires) {
			const gone = own.pending;
			commit({ ...own, pending: undefined }, false);
			d.log("auto-pending-expired", { id: gone.id });
			d.tellHead?.("Auto mode was not started: the boss did not confirm within 10 minutes");
		}
	}

	const view = (): View => ({
		on: own.state.on, ...(own.state.since ? { since: own.state.since } : {}), rev: own.rev, hash: own.hash, by: own.state.by,
		...(own.pending && d.now() < own.pending.expires ? { pending: { ...own.pending } } : {}), foreign,
	});

	const refuse = (via: By["via"], why: "unattended" | "already-on" | "no-source" | "reused" | "no-match" | "stale" | "off" | "unknown-kind" | "unreadable", error: string) => {
		d.log("auto-refused", { via, why });
		return { ok: false as const, error };
	};
	function stage(said: string, from: By): Outcome {
		if (own.state.on) return refuse(from.via, "already-on", "Auto mode is on already.");
		const at = d.now(), pending: Pending = { id: d.id?.() ?? randomBytes(6).toString("hex"), said: phrase(said, 200), from: { ...from, name: phrase(from.name, 80) }, at, expires: at + PENDING_MS };
		commit({ ...own, pending }, false);
		d.log("auto-staged", { id: pending.id, ...whoFacts(from) });
		return { ok: true, pending: { id: pending.id, said: pending.said, expires: pending.expires } };
	}
	function switchOn(by: By): Outcome {
		if (own.state.on) return { ok: true, changed: false };
		const change = move({ on: true, since: iso(), by }, { pending: undefined });
		if (!change) return refuse(by.via, "unreadable", UNREADABLE);
		period = { since: change.to.since!, notes: [], foreign: [], decided: [] };
		sleeping();
		savePeriod();
		d.log("auto-on", whoFacts(by));
		tell(change);
		return { ok: true, changed: true };
	}
	function switchOff(by: By): Outcome {
		if (!own.state.on) {
			if (own.pending) commit({ ...own, pending: undefined }, false);
			d.offAgain?.();
			return { ok: true, changed: false };
		}
		const change = move({ on: false, by }, { pending: undefined });
		if (!change) return refuse(by.via, "unreadable", UNREADABLE);
		d.log("auto-off", whoFacts(by));
		// The return list of the period just ended (§8): written before anyone is told, so every door reads the same one.
		let text: string | undefined;
		try {
			sleeping();
			const p = period ?? { since: change.from.since ?? iso(), notes: [], foreign: [], decided: [] };
			const until = iso();
			// The watch's section is the watch's alone: one that cannot be built costs that section, never the list or the cards' return.
			let watch: WatchReport | undefined;
			try { watch = d.watch?.(p, until); } catch (error) { d.log("auto-watch-report", { text: (error as Error).message }); }
			// So is the part of the round and its cards (autoround.ts): a broken one costs its section, never the off.
			let night: NightList | undefined;
			const left = last?.printed ? undefined : last;
			try { night = d.night?.(p.since, until, left?.until); } catch (error) { d.log("auto-night-report", { text: (error as Error).message }); }
			try { night = carry(night, left?.night); } catch (error) { d.log("auto-night-report", { text: (error as Error).message }); }
			// The parked cards are shown again first (A1), so the list names every card that waits for the boss, open.
			let rows: ParkedRow[] | undefined;
			try { rows = d.showParked?.(); } catch (error) { d.log("auto-return", { text: (error as Error).message }); }
			const report: Report = { ...buildReport(p, change.from.by, by, until, rows ?? [], d.boxes?.() ?? [], watch, night), ...(left ? { unread: left.until } : {}) };
			last = report;
			write(REPORT_FILE, report);
			text = reportText(report);
			d.tellHead?.(endEvent(report));
		} catch (error) {
			d.log("auto-report", { text: (error as Error).message });
		}
		tell(change);
		return { ok: true, changed: true, ...(text ? { report: text, until: last?.until } : {}) };
	}
	/** The confirm of a staged `on`. A stale, replaced, or cleared id is refused. */
	function confirm(id: unknown, by: By): Outcome {
		const p = own.pending;
		if (!p || typeof id !== "string" || p.id !== id || d.now() >= p.expires) return refuse(by.via, "stale", STALE);
		return switchOn({ via: by.via, name: phrase(`${by.name} (asked by ${p.from.via})`, 80), said: p.said, ...(by.requester ? { requester: by.requester } : {}) });
	}
	/**
	 * The head's `boss_auto` (AM-F001): it acts on the boss's own words in the turn the run's extension reports, never a press, read here against the fixed lists; each event or typed line works once (AM2-F007). Both directions
	 * switch at once (AR-D1, boss 2026-11-21: 「on/off 都直接切」): the check of the words is the guard, and a request another door staged is cleared by the switch.
	 */
	function bossAuto(on: boolean, words: Words, requester: By["requester"]): Outcome {
		const source = words.event && !words.event.press ? { key: `event:${words.event.id}`, text: words.event.text, set: "events" as const } : words.typed ? { key: `typed:${words.typed.run}:${words.typed.seq}`, text: words.typed.text, set: "typed" as const } : undefined;
		if (!source) return refuse("head", "no-source", NOT_THE_BOSS);
		if (own.used[source.set].includes(source.key)) return refuse("head", "reused", `${NOT_THE_BOSS} (these words were used already)`);
		const said = matchBoss(source.text, on ? "on" : "off");
		if (said === undefined) return refuse("head", "no-match", NOT_THE_BOSS);
		const used = { ...own.used, [source.set]: [...own.used[source.set], source.key].slice(-USED_MAX) };
		commit({ ...own, used }, false);
		const by: By = { via: "head", name: "head tower", said, ...(requester ? { requester } : {}) };
		const done = on ? switchOn(by) : switchOff(by);
		return done.ok ? { ...done, said } : done;
	}
	/** Whether a session's reading is the server's own write; with it the session acts once per rev (§1). */
	const check = (rev: unknown, hash: unknown) => rev === own.rev && hash === own.hash;
	/** A session's note of what auto mode did to it (`auto-note`): kept only while on, cut to the fields the list shows, at most 500 a period. */
	function note(raw: Record<string, unknown>): Outcome {
		if (!own.state.on || !period) return refuse("pi", "off", "auto mode is off");
		const kind = NOTE_KINDS.find((k) => k === raw.kind);
		if (!kind) return refuse("pi", "unknown-kind", "unknown kind");
		period.notes.push({ session: phrase(String(raw.session ?? ""), 80), tool: phrase(String(raw.tool ?? ""), 60), kind, gist: gistOf(raw.gist), at: typeof raw.at === "string" && Date.parse(raw.at) <= d.now() ? raw.at : iso() });
		if (period.notes.length > NOTES_MAX) period.notes.splice(0, period.notes.length - NOTES_MAX);
		savePeriod();
		return { ok: true };
	}
	/** A reply of a run that decided a blocked call itself (§6). */
	function decided(entry: Omit<Decided, "at">): void {
		if (!own.state.on || !period) return;
		period.decided.push({ at: iso(), ...entry, gist: gistOf(entry.gist) });
		if (period.decided.length > NOTES_MAX) period.decided.splice(0, period.decided.length - NOTES_MAX);
		savePeriod();
	}
	/** The need cards of the last period, when its list was made before the round was read (a server that had just started). */
	function addNight(until: string, night: NightList | undefined): void {
		if (!night || !last || last.until !== until || (last.night && !last.night.carried)) return;
		const { printed: _printed, ...rest } = last;
		last = { ...rest, night: carry(night, last.night)! };
		write(REPORT_FILE, last);
	}
	/** A terminal of his has printed the list of the period that ended then, so nothing of it is carried on. */
	function printed(until: unknown): void {
		if (!last || last.until !== until || last.printed) return;
		last = { ...last, printed: true };
		write(REPORT_FILE, last);
	}
	/** The watch's state of the period that runs; it is written with the period, and dropped when auto mode is off or the period's file is lost. */
	const setWatch = (state: WatchState): void => { if (own.state.on && period) (period.watch = state, savePeriod()); };
	return { refuse, sleeping, addNight, printed, watch: () => (own.state.on ? period?.watch : undefined), setWatch, note, decided, report: () => last, period: () => period, start, tick, view, state, stage, confirm, switchOn, switchOff, bossAuto, check, onSwitch: (l: (change: Change) => void) => (listeners.add(l), () => void listeners.delete(l)), foreignCount: () => foreign };
}
export type AutoMode = ReturnType<typeof createAutoMode>;
