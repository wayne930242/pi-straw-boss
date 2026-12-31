import { queueMainFacts, queueMark } from "./capheavy.ts";
import { SNOOZE_END, snoozeId } from "../snooze.ts";
import type { CapAdjust } from "../capadjust.ts";
import { createQueueWatch, queueDir, queueSummary } from "../capqueue.ts";
import { capLine, clock, DEVICE_FRESH_MS, type DeviceCap, IDLE_WAKE_MS, type Pressure, inDialog, joinCaps, LOAD_SHARE, type MainCap, type MainFacts, type MainRow, pauseText, purgeCaps, readCaps, type SnoozeEnds, readDevice, readSent, roomFor, SILENT_MS, STALE_DEFAULTS, type StaleMs, stuckWorking, THROTTLE_MS, UNDER_HOLD_MS, underFor, writeDevice, writeSent } from "../capacity.ts";
import { endOf, type HeldBy, holderName, holdOf, readHold, readIgnored, shortOf, writeHold } from "../hold.ts";
import type { LineLook } from "../lines.ts";
import type { EndedHold, Hold } from "../link/holds.ts";
import type { Item, Links } from "../pool/rule.ts";
import type { PoolRound } from "../pool/round.ts";
type PoolReading = { items: Item[]; link: Links; round?: PoolRound } | undefined;
import { freshPressure } from "./loadstate.ts";
import { addSlept, asleepStep, awakeBetween, LATE_MS, readSlept, type Slept, SLEPT_MIN_MS, writeSlept } from "./awake.ts";
import type { LoadSample } from "./loadsampler.ts";
import { recovered, recovering, recoveryEvents, recoveryMark, RED_SEEN } from "./caprecovery.ts";
import { type BoxDeps, openBox } from "./boxnotice.ts";
import { heldRoomText, heldText, holdEndedText, holdEndedThereText, HOLDER_CAP_HINT } from "../moments.ts";

// The capacity watch (docs/specs/2026-11-24-capacity.md): once a minute the sb server, with no model, joins the mains' capacity files with what runs, writes the device row, and raises the flags. A flag
// that is entered is one event to the tower of the main's workspace and to this device's standing main (`under` and `stale` to the main itself too, unless its Herdr pane is working); the same flag of the same main (or ally device) at
// most once per 30 minutes, and nothing when it clears except a quota that resumed. A main still under 30 minutes after its own notice, and an ally still silent 2 hours after its first, is escalated
// once. The reads of the machine and the sending are capops.ts's. The stale reminder (docs/specs/2026-11-28-stale-snooze.md) wakes an idle main 15 minutes after its last move (boss 2027-01-01). While the todos it could do now stay the same, whatever it did in
// between, the time to its next wake doubles up to the interval, and the second one goes to its tower and the standing main too (AN-F001); a snooze that ended wakes it at once, once (r2-F002). On an unattended device each main's notice goes on to the controller's side too (boxnotice.ts).

const MIN = 60_000;
/** An ally device as the link holder last heard of it: how old its last board is, whether it is online now, and whether that board had open work. */
/** `timed`: its board carries a capacity row, so it comes at least every 10 minutes and its age counts; an older build's board comes once an hour unchanged, and only its going offline counts. */
/** `mains` and `paused`: the board's entries by id with their main's name, and the paused ones of its capacity row (field 2026-11-25: box 2's mains ran out of Claude quota for 3 hours and this device's standing main heard nothing). */
/** `team`, `device`, `claim`, `echo`, `cap` (docs/specs/2026-11-26-device-hold.md): its team and full id; its board's hold of this device with the facts the box judges it by (the board's `ts`, the roster's attended flag, this device's trust
 *  of it); its echo of the hold this device has on it; its capacity row's numbers. */
export interface AllySeen {
	key: string; label: string; short: string; online: boolean; boardAgeMs: number; timed: boolean; open: boolean; mains?: { id: string; name: string }[]; paused?: { id: string; until?: number }[];
	team?: string; device?: string; claim?: HoldClaim; echo?: { by: string; since: number }; cap?: { points: number; budget?: number; load1: number; cores: number };
	/** Since when this device's relay stream for the ally's team has been open; null while it is down (nothing reaches this device, so no silence is judged); absent: not known, taken as up (B3). */
	linkUp?: number | null;
}
export interface HoldClaim { by: string; since: number; until?: number; ts: number; attended: boolean; level: string }
export type CapKind = "heavy-wait" | "recovered" | "under" | "under-30m" | "stale" | "quota" | "resumed" | "silent" | "silent-2h" | "waits" | "model" | "held" | "hold-ended" | "held-room";
/** A device still silent this long after its first notice is escalated once, for the boss (`silent-2h`): the 2 hours are sb's, not a tower's or a standing main's own timer. */
export const SILENT_ESCALATE_MS = 2 * 3600_000;
/**
 * B3 (boss 2026-12-06): a silence is judged only over the time this device watched. The watch is broken when the wall clock moved this much more than the monotonic one between two looks (the computer slept: Linux stops
 * the monotonic clock then; on macOS Node's runs on through a sleep, so there only the next arm catches one, RV-W2-F001), or when two looks are `LOOK_GAP_MS` apart (slept, or the server stood still); an offline teammate counts
 * once this device has watched `OFFLINE_WATCH_MS`, an old board once it has watched `SILENT_MS`.
 */
export const AWAY_MS = 3 * MIN, LOOK_GAP_MS = 10 * MIN, OFFLINE_WATCH_MS = 5 * MIN;
/** The watch's own marks in `_sent.json`: the time of its last look and since when it has watched without a break, so a restart within `LOOK_GAP_MS` goes on watching. */
const LOOK_AT = "look:at", WATCHED = "look:watched";
/** The marks of a silence in `_sent.json`, kept while it lasts (not by the 30-minute throttle): when its first notice was told, and when its escalation was. */
const FIRST = "first:", ESCALATED = "escalated:";
/** A main still under capacity this long after its own `under` notice is escalated once per episode (`under-30m`), to its tower and the standing main; its marks are kept as a silence's are. */
export const UNDER_ESCALATE_MS = 30 * MIN;
const UFIRST = "under-first:", UESCALATED = "under-escalated:";
/** The stale reminder's marks in `_sent.json` (docs/specs/2026-11-28-stale-snooze.md): a snooze's first end and its told wake, by `snoozeId`; a main's last notice, its move then, the todos it could do then (`todosKey`), how many notices it had of just these, and when others were told of them, kept while it is live or for a day. */
const WAKE = "wake:", NOTICE = "notice:", NOTICE_MOVED = "notice-moved:", NOTICE_TODOS = "notice-todos:", NOTICE_ALL = "notice-all:", NOTICE_N = "notice-n:";
/** The most mains one look wakes, by a reminder or for the end of a red: after a red, a long sleep or an upgrade many are due at once (AN-F005). */
const WAKES_A_LOOK = 3;
/** One event: `subject` is the main's session (none for an ally device), `workspace` its workspace, `standing` this device's standing main other than the subject, when there is one. */
/** `tag` is part of the flag's identity: a quota's resume time, so a new pause to another time is a new flag, told inside the 30 minutes. */
/** `main`: the subject main's own session, told too for `under` and `stale` (field, box 2 2026-11-24: notices to the standing main and the tower alone started nothing for hours). */
/** Device hold (docs/specs/2026-11-26-device-hold.md): `also`, the coordinator mains told too (a box's `held` and `hold-ended`); `mainOnly`, told to `main` alone (the holder's `held-room` and `hold-ended`); `mainText`, the main's copy
 *  when it overrides the usual hint (`subjectStanding` rules out a local question); `held`, a `stale` of a held box, whose copies end with the held hints. */
/** `every`: the flag's own throttle in place of the 30 minutes (a stale reminder's interval). */
export interface CapEvent { kind: CapKind; key: string; text: string; subject?: string; subjectStanding?: true; workspace?: string; standing?: string; main?: string; tag?: string; also?: string[]; mainOnly?: true; mainText?: string; held?: true; every?: number }
export interface CapDeps extends Pick<BoxDeps, "reportOn" | "toDelegate" | "delegateHears" | "cars" | "leftOpen"> {
	/** The capacity folder (`<state dir>/capacity`). */
	dir: string;
	/** The heavy queue lives in the machine's state folder, not the capacity folder. */
	stateDir?: string;
	/** The sb server's own look at the resource lines (linewatch.ts); without it the files are read. */
	lines?(): readonly LineLook[] | undefined;
	now(): number;
	log(event: string, facts: Record<string, string | number | boolean>): void;
	/** `capacity.budget` of config.json; none when unset. */
	budget(): number | undefined;
	/** A standing main's move of the budget in force (capadjust.ts), which the device row names beside it. */
	adjust?(): Omit<CapAdjust, "v"> | undefined;
	/** `capacity.staleMinutes` and `capacity.staleUnattendedMinutes` of config.json; today's 120 and 30 without it. */
	stale?(): StaleMs;
	/** The machine's load, and its pressure level and memory readings when the load monitor has a fresh sample (`loadOf`), given the spans this watch saw asleep. */
	load(slept: readonly Slept[]): { load1: number; cores: number; pressure?: Pressure; redTrialStart?: number; busyPct?: number; memPct?: number; swapGrowPct?: number; psiFull60?: number };
	unattended(): boolean;
	/** The live mains and trains; undefined when the net cannot be read (nothing is written then). */
	mains(): Promise<MainFacts[] | undefined>;
	allies(): AllySeen[];
	/** True when anyone took it; `onMain` only if the subject main took its own copy. */
	tell(e: CapEvent, onMain?: () => void): Promise<boolean>;
	/** This device's own holds of teammates' boxes and the ones that ended within the hour (link/holds.json); none without Straw Link. */
	holds?(): { holds: Hold[]; ended: EndedHold[] };
	/** The work pool's look (poolwatch.ts, docs/specs/2026-12-02-todo-pool.md §4) over the same facts, after the device row is written. */
	wrapLists?(facts: MainFacts[], caps: MainCap[], now: number): Promise<void>;
	pool?(facts: MainFacts[], caps: MainCap[], dev: DeviceCap, items?: Item[], round?: PoolRound): Promise<void>;
	poolReady?(woke:boolean):boolean;
	/** Every pool item of the device, ready work and claimed points of the row (§7). */
	poolItems?(): PoolReading | Promise<PoolReading>;
	/** Tells a main of the launch queue (capqueue.ts, docs/specs/2026-12-05-load-gate.md §2.3): its grant (`kind=capacity_grant`), or why its ticket went; true when it took it. */
	grant?(session: string, text: string, kind: "grant" | "drop"): Promise<boolean>;
	/** Every session the broker listed at this look's reading, of any Herdr slot: a queued launch's main is gone only when it is not among them; none: the live mains and trains. */
	alive?(): ReadonlySet<string> | undefined;
	/** The monotonic clock (`performance.now`; it stops in a Linux suspend and runs on through a Mac's sleep), which with the look interval tells this device's own gaps (B3, server/awake.ts); none: the
	 *  watch never breaks and notes no sleep (a test's world). */
	mono?(): number;
	/** The interval between looks (60 s): a look over it + 60 s after the last, in this process or (from `_sent.json`) the one before a restart, follows a sleep or a stand-still. */
	every?: number;
}
/** The mark in `_sent.json` of a box's hold its mains were told of, kept until they are told it ended (so a restart repeats neither). */
const HOLD_MARK = "hold:", HOLD_MAIN = "holdmain:";
const holdMark = (h: Pick<HeldBy, "device" | "since">) => `${HOLD_MARK}${h.device}@${h.since}`;
const markHold = (k: string) => ((at) => ({ device: k.slice(HOLD_MARK.length, at), since: Number(k.slice(at + 1)) }))(k.lastIndexOf("@"));

import {draining} from '../boxstart.ts';
const q = (name: string) => JSON.stringify(name);
/** A teammate device's main is named with its device. */
const on = (ally?: AllySeen) => (ally ? ` · device ${q(ally.label)} (${ally.short})` : "");
/** The event texts: terse, the main or device named, the flag, the numbers. */
/** The subject main supplies its pane state (do not question a working pane) and the clock the attended stale verdict used. */
export function capText(kind: CapKind, d: DeviceCap, now: number, row?: MainRow, ally?: AllySeen, since?: number, main?: MainFacts): string {
	switch (kind) {
		case "under": return `capacity under · main ${q(row!.name)} · ${row!.ready} ready (smallest ${row!.minReady} pt) · ${capLine(d, now)} · held ${Math.floor((underFor(d, now) ?? 0) / MIN)} min`;
		case "under-30m": return `capacity under-30m · main ${q(row!.name)} · still under 30 min after its notice at ${clock(since ?? now, now)} · ${row!.ready} ready (smallest ${row!.minReady} pt) · ${capLine(d, now)} · ${main?.paneStatus === "working" ? "its pane is working now: ask it nothing" : inDialog(main) ? "its pane has an open dialog: ask it nothing" : "ask it to dispatch or say why"}`;
		case "stale": return `capacity stale · main ${q(row!.name)} · ${row!.woke ? `its snooze ended at ${clock(row!.woke.at, now)} (${q(row!.woke.why)}) · ` : ""}${row!.line ? besideText(row!) : todosText(row!)} · ${main?.queueLeft !== undefined && row!.basis === main.queueLeft ? "time since it left its queue:" : "no recorded session or board activity for"} ${Math.floor((now - (row!.basis ?? 0)) / MIN)} min${main && d.unattended && stuckWorking(main, now) ? ` · its pane has said working for ${Math.floor((now - main.fileMtime!) / (60 * MIN))} h with no new entry: ask it nothing, look at it` : ""} · state of the device: ${capLine(d, now)}`;
		case "quota": return `capacity quota · main ${q(row!.name)}${on(ally)} · ${pauseText(row!.paused ?? {}, now)}${row!.paused?.detail ? ` · ${row!.paused.detail}` : ""}`;
		case "resumed": return `capacity quota resumed · main ${q(row!.name)}${on(ally)}`;
		case "silent": return `capacity device-silent · device ${q(ally!.label)} (${ally!.short}) · last board ${Math.floor(ally!.boardAgeMs / MIN)} min ago · ${ally!.online ? "online" : "offline"} · its last board had open work`;
		case "silent-2h": return `capacity device-silent-2h · device ${q(ally!.label)} (${ally!.short}) · still silent 2 h after the first notice at ${clock(since ?? now, now)} · last board ${Math.floor(ally!.boardAgeMs / MIN)} min ago · ${ally!.online ? "online" : "offline"} · needs the boss`;
		default: return kind; // the hold's events carry their own words (moments.ts)
	}
}

/** A stale main's unanswered todos, three by id and subject (docs/specs/2026-11-28-stale-snooze.md); a main of an older build lists none, and its count says it. */
function todosText(r: MainRow): string {
	const t = r.todos, n = r.unanswered ?? t?.length ?? 0;
	if (!t) return `${r.open} open todos`;
	return `${n} open todo${n === 1 ? "" : "s"} unanswered: ${t.slice(0, 3).map((x) => `#${x.id} ${q(x.subject.slice(0, 60))}`).join(", ")}${n > 3 ? `, +${n - 3} more` : ""}`;
}

/** A main that waits in a queue and has a todo no place of it was taken for (boss 2026-12-25): `waits 2nd in line mac; #7 "Fix the filter" does not need it`. */
function besideText(r: MainRow): string {
	const n = r.unanswered ?? r.todos?.length ?? 0;
	return `it ${/^\d/.test(r.line!) || r.line!.startsWith("in ") ? "waits " : ""}${r.line!}; ${(r.todos ?? []).slice(0, 3).map((x) => `#${x.id} ${q(x.subject.slice(0, 60))}`).join(", ")}${n > 3 ? `, +${n - 3} more` : ""} do${n === 1 ? "es" : ""} not need it`;
}

/** A main whose last move is unknown (it lies before the session file's readable tail) keeps the move its last reminder was told with, persisted in `sent` across a restart; a recognised reminder never stands in for one (r3-F002). */
export function knownMoves<F extends Pick<MainFacts, "session" | "worked" | "movedUnknown">>(facts: F[], sent: Readonly<Record<string, number>>): F[] {
	return facts.map((m) => (m.movedUnknown && m.worked === undefined && (sent[NOTICE_MOVED + m.session] ?? 0) > 0 ? { ...m, worked: sent[NOTICE_MOVED + m.session]! } : m));
}

/** The watch's load from the load monitor's latest sample (server/loadsampler.ts) while it is under 5 minutes old (a restored level alone: the sampler's 10-minute restart window); else `fallback` (the server's own loadavg), with no level. Windows' sample has no load1: 0, as its loadavg says; elsewhere an unknown load1 is the live loadavg, never 0 (review F001).
 * Its age is awake time: the wall time less the spans the watch saw asleep (`slept`), and no more than the monotonic clock's gap (`mono` now and at the sample), so the first look after the server's own sleep keeps
 * the level of before it, rather than a row with none, which reads green and ends the slot table's wake (docs/specs/2026-12-09-load-allocation.md W2). */
export function loadOf(latest: { at: number; restored?: true; mono?: number; sample: Pick<LoadSample, "load1" | "cores" | "level" | "redTrialStart" | "busyPct" | "memPct" | "swapGrowPct" | "psiFull60"> } | undefined, now: number, fallback: () => { load1: number; cores: number }, platform: NodeJS.Platform = process.platform, mono?: number, slept: readonly Slept[] = []): ReturnType<CapDeps["load"]> {
	const age = !latest ? Infinity : Math.min(awakeBetween(slept, latest.at, now), latest.mono !== undefined && mono !== undefined ? mono - latest.mono : Infinity);
	if (!latest || (latest.restored ? !freshPressure(latest.at, now) : age > DEVICE_FRESH_MS)) return fallback();
	const s = latest.sample;
	return { ...(s.cores !== undefined ? { load1: s.load1 ?? (platform === "win32" ? 0 : fallback().load1), cores: s.cores } : fallback()), pressure: s.level, ...(s.redTrialStart !== undefined && { redTrialStart: s.redTrialStart }), ...(s.busyPct !== undefined && { busyPct: s.busyPct }), ...(s.memPct !== undefined ? { memPct: s.memPct } : {}), ...(s.swapGrowPct !== undefined ? { swapGrowPct: s.swapGrowPct } : {}), ...(s.psiFull60 !== undefined && { psiFull60: s.psiFull60 }) };
}

export function createCapWatch(d: CapDeps, initialPressure?: Pressure | null) {
	// `untold`: the flags whose last try nobody took, logged once per entry while they are tried again each minute.
	// The hold is read back from a fresh device row, so a restart neither restarts the 10 minutes nor ends an `under-30m` episode.
	let prior = readDevice(d.dir, d.now()), underSince: number | undefined = prior?.under, active = new Set<string>(), untold = new Set<string>(), last: Map<string, MainRow> = new Map(), sent = readSent(d.dir);
	// A cold sampler starts a new pressure history: its first green is not a drop from an old red mark.
	if (initialPressure === null) delete sent[RED_SEEN];
	else if (initialPressure === "red" || prior?.pressure === "red") sent[RED_SEEN] ??= prior?.at ?? d.now();
	let box: ReturnType<typeof openBox> | undefined; // what an unattended device keeps of its mains
	const woken = new Set<string>(); // this look's successful main dispatch hints and grants: neither needs a second wake on a red drop
	const holds = new Map<string, string>(); // why each main with open todos is not stale, last logged (field 2026-12-05: a silent box main had to be explained from its log)
	const queue = createQueueWatch(queueDir(d.dir), d.stateDir); // the red gate's launch queue (capqueue.ts): its grants and drops each look
	let slept = readSlept(d.dir); // the spans this server saw the computer asleep (awake.ts): the queue's maximum wait, the red notice and the sample's age count awake time
	const lookEvery = d.every ?? MIN;
	/** Since when each box this device holds has had room (`held-room`), by `<team>:<device>`; when each teammate device was last among the allies, and when this watch started (R-F001). */
	const roomSince = new Map<string, number>(), seenAt = new Map<string, number>(), started = d.now();
	/** Since when this device has watched without a break (B3): kept from the file across a restart within `LOOK_GAP_MS`, else from now; with no monotonic clock, always. */
	let watchedSince = !d.mono ? -Infinity : sent[LOOK_AT] !== undefined && started - sent[LOOK_AT] <= LOOK_GAP_MS ? Math.min(sent[WATCHED] ?? started, started) : started, lastLook: { wall: number; mono: number } | undefined;
	/** What this device can say of a teammate (B3): `silent` it was watched long enough to be so, `unsure` it looks silent over a time this device did not watch (or its stream is down), `heard` otherwise. */
	const judge = (a: AllySeen, now: number): { verdict: "silent" | "unsure" | "heard"; from: number } => {
		const from = Math.max(watchedSince, a.linkUp ?? -Infinity), watched = now - from;
		if (!a.open) return { verdict: "heard", from };
		if (a.linkUp === null) return { verdict: (!a.online || (a.timed && a.boardAgeMs > SILENT_MS)) ? "unsure" : "heard", from };
		if (!a.online) return { verdict: watched >= OFFLINE_WATCH_MS ? "silent" : "unsure", from };
		return { verdict: a.timed && a.boardAgeMs > SILENT_MS ? (watched > SILENT_MS ? "silent" : "unsure") : "heard", from };
	};
	/** Told, or held by the throttle: true. False when nobody took it, so the next look tries again. */
	const quotaSession = (mark: string) => mark.slice("quota:".length, mark.lastIndexOf("@"));
	const markOf = (e: CapEvent) => `${e.kind}:${e.key}${e.tag !== undefined ? `@${e.tag}` : ""}`;
	// A quota with a known resume time is the same notice until that time, even if an ally's board arrives late after restart.
	const heldUntil = (mark: string, at: number, every: number) => Math.max(at + every, mark.startsWith("quota:") ? Math.min(Number(mark.slice(mark.lastIndexOf("@") + 1)) || 0, at + 7 * 24 * 3600_000) : 0);
	const send = async (e: CapEvent, now: number): Promise<boolean> => {
		if(d.stateDir&&draining(d.stateDir,d.now()))return false;
		const mark = markOf(e);
		if (sent[mark] !== undefined && now < heldUntil(mark, sent[mark], e.every ?? THROTTLE_MS)) return d.log("capacity-held", { kind: e.kind, key: e.key }), true;
		// A grant or a reminder already woke the owner. Still send under to its observers.
		const { main, ...observers } = e, covered = e.kind === "under" && main !== undefined && woken.has(main);
		const told = await d.tell(covered ? observers : e, () => { if (main && (e.kind === "stale" || e.kind === "under" || e.kind === "recovered")) woken.add(main); }).catch(() => false) || covered;
		if (told || !untold.has(mark)) d.log(told ? "capacity-told" : "capacity-untold", { kind: e.kind, key: e.key });
		if (told) {
			sent[mark] = now;
			untold.delete(mark);
			if (e.kind === "resumed") for (const k of Object.keys(sent)) if (k.startsWith("quota:") && quotaSession(k) === e.key) delete sent[k];
		}
		else untold.add(mark);
		return told;
	};
	const watch = {
		/** The spans this watch saw asleep, in memory: the red notice counts them even when their file did not write (RV-W2-F003). */
		slept: (): readonly Slept[] => slept,
		/** One look, without its timing (`tick`): the device row written and returned, and the events of the flags entered since the last look. */
		async look(): Promise<DeviceCap | undefined> {
			const now = d.now(), monoAt = d.mono?.(), mains = await d.mains().catch(() => undefined); // both clocks read together, before the awaits
			if (!mains) return undefined;
			const own = d.unattended() ? (box ??= openBox(d)) : undefined, facts = await queueMainFacts(d, own ? own.moves(mains) : knownMoves(mains, sent), sent, now);
			let woke=false;
			// B3: a wake (the wall clock past the monotonic one) or a long stand-still breaks the watch; no spawn, two clock reads.
			if (d.mono) {
				const mono = monoAt ?? d.mono(), wall = now - (lastLook?.wall ?? now), still = mono - (lastLook?.mono ?? mono);
				if (lastLook && (wall - still > AWAY_MS || wall > LOOK_GAP_MS)) (watchedSince = now, d.log("capacity-observer-away", { minutes: Math.round(wall / MIN) }));
				// Asleep since the last look; at a restart's first, the gap since the last look on disk over the interval + 60 s (no monotonic clock to compare; RV-W2-F004).
				const asleep = lastLook ? asleepStep(lastLook, { wall: now, mono }, lookEvery) : sent[LOOK_AT] !== undefined && now - sent[LOOK_AT] > lookEvery + LATE_MS ? now - sent[LOOK_AT] : 0;
				woke=asleep>=SLEPT_MIN_MS;
				if (woke) try { (slept = addSlept(slept, [now - asleep, now], now)), writeSlept(d.dir, slept); } catch (error) { d.log("capacity-error", { text: (error as Error).message.slice(0, 200) }); }
				lastLook = { wall: now, mono };
				Object.assign(sent, { [LOOK_AT]: now, [WATCHED]: watchedSince });
			}
			woken.clear();
			purgeCaps(d.dir, new Set(facts.map((m) => m.session)), now);
			const items = await d.poolItems?.(); // before the caps: the launch queue below judges a ticket by its main's todos, so they are read with no wait in between
			// The first end seen of each snooze, by its identity (review F001; docs/specs/2026-11-28-stale-snooze.md).
			const caps = readCaps(d.dir, now, true), ends: SnoozeEnds = Object.fromEntries(Object.entries(sent).flatMap(([k, at]) => (k.startsWith(SNOOZE_END) ? [[k.slice(SNOOZE_END.length), at]] : [])));
			const { load1, cores, pressure, redTrialStart, busyPct, memPct, swapGrowPct, psiFull60 } = d.load(slept), spans = d.stale?.() ?? STALE_DEFAULTS, dev = joinCaps({ mains: facts, caps, budget: d.budget(), adjust: d.adjust?.(), load1, cores, pressure, unattended: d.unattended(), now, stale: spans, ends, ...(items && { pool: items }) });
			for (const [id, at] of Object.entries(ends)) sent[SNOOZE_END + id] = at;
			const every = dev.unattended ? spans.unattendedMs : spans.attendedMs; // the stale reminder's interval, its repeat, and its throttle
			underSince = roomFor(dev) ? (underSince ?? now) : undefined;
			if (underSince !== undefined) dev.under = underSince;
			// The launch queue (docs/specs/2026-12-05-load-gate.md §2.3, §2.5): drops and grants at this look's level, then the queue and the readings a refusal names on the row; amber or red holds since the look that first read it.
			const drain=d.stateDir&&draining(d.stateDir,now);
			const q = ((): ReturnType<typeof queue.tick> => { if(drain)return {notices:[],tickets:[]}; try { return queue.tick({ now, slept, level: pressure, live: d.alive?.() ?? new Set(facts.map((m) => m.session)), caps, log: d.log }); } catch (error) { return (d.log("admit-error", { text: (error as Error).message.slice(0, 200) }), { notices: [], tickets: [] }); } })(), sum = queueSummary(q.tickets); // a queue that fails leaves the row and the flags alone
			const levelSince = pressure && pressure !== "green" ? (prior?.pressure === pressure ? (prior.levelSince ?? now) : now) : undefined;
			Object.assign(dev, { ...(redTrialStart !== undefined && { redTrialStart }), ...(levelSince !== undefined ? { levelSince } : {}), ...(busyPct !== undefined && { busyPct }), ...(memPct !== undefined ? { memPct } : {}), ...(swapGrowPct !== undefined ? { swapGrowPct } : {}), ...(psiFull60 !== undefined && { psiFull60 }), ...(q.tickets.length ? { queued: sum.tiers } : {}) });
			for (const r of dev.mains) if (sum.names.has(r.session)) r.queued = sum.names.get(r.session)!;
			writeDevice(d.dir, (prior = dev));
			// Observability only: on an unattended device, each main with open todos that is not stale has its reason logged once, and again only when it changes; the rule itself is staleFacts'.
			if (dev.unattended) for (const r of dev.mains) ((why) => why !== holds.get(r.session) && (why ? (holds.set(r.session, why), d.log("capacity-not-stale", { main: r.name, session: r.session, why, ...(r.line ? { line: r.line } : {}), open: r.open })) : holds.delete(r.session)))(r.open > 0 && !r.stale ? r.hold : undefined);
			for (const k of holds.keys()) if (!dev.mains.some((r) => r.session === k)) holds.delete(k);
			for (const n of q.notices) { if (n.kind === "grant" && !queue.active(n.id)) continue; const ok = Boolean(await d.grant?.(n.session, n.text, n.kind).catch(() => false)); if (ok && n.kind === "grant") woken.add(n.session); if (!ok) d.log("admit-untold", { kind: n.kind, session: n.session }); if (n.kind === "grant") try { queue.told(n.id, ok); } catch { /* sent again next look, or counted unused */ } }
			if(!drain)await d.wrapLists?.(facts, caps, now).catch(error => d.log("wrap-list-error", { text: String(error).slice(0, 200) }));
			if(d.poolReady?.(woke)!==false)await d.pool?.(facts, caps, dev, items?.items, items?.round).catch((error: Error & { detail?: unknown }) => d.log("pool-error", { text: error.message.slice(0, 200), ...(typeof error.detail === "string" ? { detail: error.detail.slice(0, 300) } : {}) })); // a busy item's lock path stays in this log (RV2-F006)
			// A main whose Herdr pane is working is not asked (boss 2026-11-26): its own copy of `under` is not sent, and `under-30m` tells its tower and the standing main to ask it nothing.
			const bySession = new Map(facts.map(m => [m.session, m]));
			const standing = (subject?: string) => dev.mains.find((r) => r.standing && r.session !== subject)?.session;
			const allies = d.allies(), judged = new Map(allies.map((a) => [a.key, judge(a, now)])), silent = allies.filter((a) => judged.get(a.key)!.verdict === "silent"), silentKeys = new Set(silent.map((a) => a.key));
			const unsureKeys = new Set(allies.filter((a) => judged.get(a.key)!.verdict === "unsure").map((a) => a.key)); // an episode it cannot judge now is kept as it stands
			// Device hold (docs/specs/2026-11-26-device-hold.md): this box's judge and its file first, so a session's next look reads it; the holds this device has, for the ally notices' holding main.
			const marks = Object.keys(sent).filter((k) => k.startsWith(HOLD_MARK)), prev = readHold(d.dir, now, true), ignored = readIgnored(d.dir, now), mine = d.holds?.() ?? { holds: [], ended: [] };
			const was = marks[0] ? markHold(marks[0]) : undefined, verdict = holdOf(allies, { unattended: d.unattended(), now, ignored, ...(was ? { was } : {}) });
			// After a restart the link holder gets its boards back from the relay only later: a holder absent from the allies keeps its hold for 5 minutes since it was last seen, so no false end is told (R-F001).
			for (const a of allies) if (a.device) seenAt.set(a.device, now);
			const unknown = !verdict.held && was !== undefined && prev?.device === was.device && prev.since === was.since && d.unattended() && !allies.some((a) => a.device === was.device) && now - (seenAt.get(was.device) ?? started) < DEVICE_FRESH_MS;
			const held = verdict.held ?? (unknown ? prev : undefined);
			const holding = mine.holds.map((h) => ((a) => ({ device: h.device, label: a?.label ?? shortOf(h.device), short: shortOf(h.device), main: facts.find((m) => m.session === h.session)?.name ?? h.session.slice(0, 8), since: h.since, ...(h.until !== undefined ? { until: h.until } : {}), honoured: a?.echo?.since === h.since, ...(a ? { boxBoardSecondsAgo: Math.round(a.boardAgeMs / 1000) } : {}) }))(allies.find((x) => x.device === h.device && x.team === h.team)));
			writeHold(d.dir, { v: 1, at: now, ...(held ? { held } : {}), ...(holding.length ? { holds: holding } : {}) });
			const holderOf = (a: AllySeen) => mine.holds.find((h) => h.device === a.device && h.team === a.team)?.session;
			const ally = (kind: CapKind, a: AllySeen, since?: number): CapEvent => ((text, main) => ({ kind, key: a.key, text, ...(standing() ? { standing: standing()! } : {}), ...(main && kind === "silent" ? { main, mainText: `${text}${HOLDER_CAP_HINT}` } : {}) }))(capText(kind, dev, now, undefined, a, since), holderOf(a));
			const of = (kind: CapKind, row: MainRow, since?: number): CapEvent => ({
				kind, key: row.session, text: capText(kind, dev, now, row, undefined, since, bySession.get(row.session)), subject: row.session, workspace: row.workspace, ...(standing(row.session) ? { standing: standing(row.session)! } : {}),
				...((kind === "under" || kind === "stale" || kind === "waits") && bySession.get(row.session)?.paneStatus !== "working" && !inDialog(bySession.get(row.session)) ? { main: row.session, ...(row.standing && { subjectStanding: true as const }) } : {}),
			});
			// A teammate device's paused main (its board's capacity row) is told to this device's standing main and its holding main, and to the head tower only when neither took it (capops.ts `tellCap`), as a local one is, its key the device's and the entry id: not the team's, so a box in two
			// teams is told of once (T4 review F003; `key` is `<team>:<device>`, and an entry id is the device's own).
			const allyRow = (a: AllySeen, id: string, until?: number) => ({ session: `${a.key.slice(a.key.indexOf(":") + 1)}:${id}`, name: a.mains?.find((m) => m.id === id)?.name ?? id, workspace: "", points: 0, ready: 0, open: 0, paused: until !== undefined ? { until } : {} }) as MainRow;
			const allyOf = (kind: CapKind, a: AllySeen, row: MainRow): CapEvent => ((text, main) => ({ kind, key: row.session, text, ...(standing() ? { standing: standing()! } : {}), ...(main && kind === "quota" ? { main, mainText: `${text}${HOLDER_CAP_HINT}` } : {}) }))(capText(kind, dev, now, row, a), holderOf(a));
			const allyPaused = [...new Map(allies.flatMap((a) => (a.paused ?? []).map((p) => ({ a, row: allyRow(a, p.id, p.until) }))).map((x) => [x.row.session, x])).values()];
			// A held box raises no `under` for its own mains: its free room is the holder's, told there as `held-room` (D5).
			const under = !held && underFor(dev, now) !== undefined ? dev.mains.filter((r) => !r.line && r.minReady !== undefined && dev.points + r.minReady <= dev.budget!) : [], underKeys = new Set(under.map((r) => r.session));
			const flagged: CapEvent[] = [
				...dev.mains.filter((r) => r.wake).sort((a, b) => (a.basis ?? 0) - (b.basis ?? 0)).map((r): CapEvent => ({ ...of("stale", r), ...(held ? { held: true as const } : {}) })),
				...under.map((r) => of("under", r)),
				...dev.mains.filter((r) => r.paused).map((r) => ({ ...of("quota", r), tag: String(r.paused!.until ?? "") })),
				...silent.map((a) => ally("silent", a)),
				...allyPaused.map(({ a, row }) => ({ ...allyOf("quota", a, row), tag: String(row.paused!.until ?? "") })),
				...heldRoom(mine.holds, allies, now, roomSince),
				// The box's boss ended a hold of this device's there: its main is told once (an ended entry lives an hour; the throttle covers half of it, and `active` the rest of one server's life).
				...mine.ended.filter((e) => e.reason === "ended-there" && now - e.at < THROTTLE_MS).map((e): CapEvent => ((a) => ({ kind: "hold-ended", key: `${e.team}:${e.device}@${e.since}`, text: holdEndedThereText(a?.label ?? shortOf(e.device), a?.short ?? shortOf(e.device)), main: e.session, mainOnly: true }))(allies.find((x) => x.device === e.device))),
			];
			const next = new Set<string>();
			// While a red lasts no main is woken for the first time: its end wakes those with ready work itself (caprecovery.ts), from the look that still holds the mark until none is left to tell.
			let wakes = 0;
			const red = pressure === "red" || (pressure !== undefined && sent[RED_SEEN] !== undefined);
			/** The notices a main had while the todos it could do now were just these. */
			const toldOf = (r: MainRow) => (sent[NOTICE + r.session] !== undefined && sent[NOTICE_TODOS + r.session] === (r.todosKey ?? 0) ? (sent[NOTICE_N + r.session] ?? 1) : 0);
			/** A main told: when, its move then, and of which todos. `all`: the others heard of it too. */
			const noted = (r: MainRow, all = false) => {
				const n = toldOf(r);
				if (all) sent[NOTICE_ALL + r.session] = now;
				else if (!n) delete sent[NOTICE_ALL + r.session];
				Object.assign(sent, { [NOTICE + r.session]: now, [NOTICE_MOVED + r.session]: r.basis ?? 0, [NOTICE_TODOS + r.session]: r.todosKey ?? 0, [NOTICE_N + r.session]: n + 1 });
			};
			for (const e of flagged) {
				const mark = markOf(e);
				if (e.kind !== "stale") {
					const unknown = e.kind === "quota" && !e.tag ? `quota-open:${e.key}` : undefined;
					// One notice per silent device per episode (B3): a silence already told is not told again, a wake or a restart in it included.
					if (active.has(mark) || (unknown && sent[unknown] !== undefined) || (e.kind === "silent" && sent[FIRST + e.key] !== undefined) || (await send(e, now))) {
						next.add(mark);
						if (unknown) sent[unknown] = now;
					}
					continue;
				}
				// An idle main with work: the first wake for the todos it could do now is its own, and nobody else's. While these stay, the next comes after 15 minutes doubled for each it had, at most the interval, whatever it did or a look in
				// between saw: a small act after each wake would else bring one every 15 minutes, all night (AN-F001). The second goes to all, as every flag does: nothing came of the first. So does one that cannot reach the main (its pane says
				// working), once per move. A snooze's end not told yet wakes it at once, with its own tag (the throttle does not hold it back); once told, it routes nothing.
				const r = dev.mains.find((x) => x.session === e.key)!, s = r.session, last = sent[NOTICE + s], wake = r.woke && sent[WAKE + r.woke.id] === undefined ? WAKE + r.woke.id : undefined;
				const n = toldOf(r), rested = n > 0 && sent[NOTICE_MOVED + s] === (r.basis ?? 0), gap = Math.min(IDLE_WAKE_MS * 2 ** n, every), heard = n > 0 && sent[NOTICE_ALL + s] !== undefined, all = e.main === undefined || (n > 0 && !wake && !heard);
				next.add(mark);
				if (!wake && ((last !== undefined && now - last < gap) || (rested && (r.line !== undefined || (e.main === undefined && heard))))) continue; // one that waits in a queue hears once per move
				if (e.main !== undefined && (wakes >= WAKES_A_LOOK || (!n && !wake && (red || (pressure !== undefined && recovering(sent, s)))))) continue;
				// The delegate hears once of these todos; what it never got, because the main moved first, is news again at the next wake.
				if (e.main === undefined || (n > 0 && !wake)) own?.raise("stale", r, `${r.todosKey}${e.main === undefined ? `:${r.basis}` : ""}`, e.text, bySession.get(s)?.openedFor);
				if (await send({ ...e, every: gap, ...(wake ? { tag: wake } : {}), ...(all ? {} : { mainOnly: true as const }) }, now)) (noted(r, all), e.main !== undefined && wakes++, wake && (sent[wake] = now));
			}
			// A silence is escalated once, 2 hours after its first notice was told (2 hours this device watched, B3), and routed as that notice; it ends when the device is heard again.
			for (const a of silent) {
				if (next.has(`silent:${a.key}`)) sent[FIRST + a.key] ??= now;
				const first = sent[FIRST + a.key];
				if (first !== undefined && sent[ESCALATED + a.key] === undefined && now - Math.max(first, judged.get(a.key)!.from) >= SILENT_ESCALATE_MS && (await send(ally("silent-2h", a, first), now))) sent[ESCALATED + a.key] = now;
			}
			// A main still under 30 minutes after its own notice is escalated once, to its tower and the standing main; the episode ends when the main is no longer under.
			for (const r of under) {
				if (next.has(`under:${r.session}`)) sent[UFIRST + r.session] ??= now;
				const first = sent[UFIRST + r.session];
				if (first === undefined || sent[UESCALATED + r.session] !== undefined || now - first < UNDER_ESCALATE_MS) continue;
				const e = of("under-30m", r, first);
				own?.raise("under-30m", r, String(first), e.text, bySession.get(r.session)?.openedFor);
				if (await send(e, now)) sent[UESCALATED + r.session] = now;
			}
			// An unattended device's mains: waits nobody was asked about for a day, and a model a main could not get; then all that is new goes to the controller's side.
			for (const f of own?.look(dev.mains, bySession, caps, underKeys, !held && (dev.budget ? dev.points * 2 < dev.budget : dev.points === 0)) ?? []) {
				own!.raise(f.kind, f.row, f.episode, f.text, bySession.get(f.row.session)?.openedFor);
				if (await send({ ...of(f.kind, f.row), text: f.text, ...(f.kind === "waits" ? { mainText: f.text } : {}) }, now)) own!.told(f);
			}
			await own?.flush();
			// A box's hold is told once to its head tower, standing main, and coordinators, and its end once, with the reason; the marks say what they were told, so a restart repeats neither.
			// Ends first, so a new holder's notice follows the old one's end (R-F003); an end clears the marks and throttles of its own hold only, so a hold that comes back is told again (R-F001).
			const readers = { ...(standing() ? { standing: standing()! } : {}), also: facts.filter((m) => m.role === "main" && (m.duty === undefined || m.duty === "coordinator")).map((m) => m.session) };
			const tag = (h: Pick<HeldBy, "device" | "since">) => `${h.device}@${h.since}`, ofHold = (h: Pick<HeldBy, "device" | "since">) => [holdMark(h), `${HOLD_MAIN}${tag(h)}:`, `held:${tag(h)}`];
			for (const k of marks) {
				const h = markHold(k), gone = prev?.device === h.device && prev.since === h.since ? prev : allies.find((a) => a.device === h.device);
				if (held && holdMark(held) === k) continue;
				const who = gone ? holderName({ byName: "byName" in gone ? gone.byName : "its main", label: gone.label, short: gone.short }) : `device ${shortOf(h.device)}`;
				if (await send({ kind: "hold-ended", key: tag(h), text: holdEndedText(who, endOf(allies, h, now, ignored)), ...readers }, now)) for (const m of Object.keys(sent)) if (ofHold(h).some((p) => m.startsWith(p))) delete sent[m];
			}
			const told = () => { for (const m of Object.keys(sent)) if (m.startsWith(`hold-ended:${tag(held!)}`)) delete sent[m]; return true; };
			if (held && sent[holdMark(held)] === undefined && (await send({ kind: "held", key: tag(held), text: heldText(holderName(held), clock(held.since, now)), ...readers }, now)) && told()) for (const m of [holdMark(held), ...readers.also.map((x) => `${HOLD_MAIN}${tag(held)}:${x}`)]) sent[m] = now;
			// A coordinator that starts on the held box (opened here later, or one that missed it) is told once too.
			if (held && sent[holdMark(held)] !== undefined) for (const x of readers.also) if (sent[`${HOLD_MAIN}${tag(held)}:${x}`] === undefined && (await send({ kind: "held", key: `${tag(held)}:${x}`, text: heldText(holderName(held), clock(held.since, now)), main: x, mainText: heldText(holderName(held), clock(held.since, now)), mainOnly: true }, now))) sent[`${HOLD_MAIN}${tag(held)}:${x}`] = now;
			// A quota that cleared while its main still runs is told once: the main is back at work.
			const rows = new Map(dev.mains.map((r) => [r.session, r]));
			// An ally's main is back when its board still has it and its pause is gone.
			const allyMains = new Map<string, { a: AllySeen; row: MainRow }>(allies.flatMap((a) => (a.mains ?? []).map((m) => ((row) => [row.session, { a, row }] as const)(allyRow(a, m.id)))));
			for (const mark of active) {
				const kind = mark.slice(0, mark.indexOf(":")), session = quotaSession(mark), row = rows.get(session), theirs = allyMains.get(session);
				if (kind !== "quota" || flagged.some((e) => e.kind === "quota" && e.key === session)) continue;
				if (row && last.has(session)) await send(of("resumed", row), now);
				else if (theirs) await send(allyOf("resumed", theirs.a, theirs.row), now);
			}
			// An undated pause has no expiry of its own. Forget it on confirmed clearance or after a day without its main.
			for (const [k, seen] of Object.entries(sent)) if (k.startsWith("quota-open:")) {
				const id = k.slice("quota-open:".length);
				if (!next.has(`quota:${id}@`) && (rows.has(id) || allyMains.has(id) || now - seen >= 24 * 3600_000)) delete sent[k];
			}
			const recoveries = recoveryEvents(dev, bySession, Boolean(held), sent, woken);
			for (const e of recoveries) if (wakes < WAKES_A_LOOK && (await send(e, now))) (recovered(sent, e.key), wakes++);
			// Whatever woke a resting main in this look is the wake of its stretch.
			for (const r of dev.mains) if (woken.has(r.session) && r.basis !== undefined && sent[NOTICE + r.session] !== now) noted(r);
			active = next;
			untold = new Set([...flagged, ...recoveries].map(markOf).filter((m) => untold.has(m)));
			last = rows;
			const spell = (k: string) => [FIRST, ESCALATED].find((p) => k.startsWith(p)), episode = (k: string) => [UFIRST, UESCALATED].find((p) => k.startsWith(p));
			// A snooze's marks last while a main's file still holds it; a main's notice while the main is live, or a day.
			const live = new Set(facts.map((m) => m.session)), snoozed = new Set(caps.flatMap((c) => (c.snoozes ?? []).map((s) => snoozeId(c.session, s)))), ofSnooze = (k: string) => [SNOOZE_END, WAKE].find((p) => k.startsWith(p)), notice = (k: string) => [NOTICE_MOVED, NOTICE_TODOS, NOTICE_ALL, NOTICE_N, NOTICE].find((p) => k.startsWith(p));
			sent = Object.fromEntries(Object.entries(sent).filter(([k, at]) => (queueMark(k) || recoveryMark(k) || k === LOOK_AT || k === WATCHED || k.startsWith(HOLD_MARK) || k.startsWith(HOLD_MAIN) || k.startsWith("quota-open:") ? true : ofSnooze(k) ? snoozed.has(k.slice(ofSnooze(k)!.length)) : notice(k) ? ((m) => live.has(m) || now - (sent[NOTICE + m] ?? 0) < 24 * 3600_000)(k.slice(notice(k)!.length)) : k.startsWith("episode:stale:") ? false : episode(k) ? underKeys.has(k.slice(episode(k)!.length)) : spell(k) ? ((key) => silentKeys.has(key) || unsureKeys.has(key))(k.slice(spell(k)!.length)) : now < heldUntil(k, at, k.startsWith("stale:") ? Math.max(every, THROTTLE_MS) : THROTTLE_MS))));
			try { writeSent(d.dir, sent); } catch (error) { d.log("capacity-error", { text: (error as Error).message.slice(0, 200) }); }
			return dev;
		},
		/** One look, and `capacity-look-slow` when it ran over its interval (review RV3-F002): the next step is then late and counts asleep, so the field shows whether that happens. */
		async tick(): Promise<DeviceCap | undefined> {
			const t0 = d.now(), m0 = d.mono?.();
			try { return await watch.look(); } finally {
				const ms = Math.min(d.now() - t0, m0 !== undefined ? d.mono!() - m0 : Infinity);
				if (ms > lookEvery) d.log("capacity-look-slow", { ms: Math.round(ms), everyMs: lookEvery });
			}
		},
	};
	return watch;
}

/** `held-room` (the controller's side): a box this device holds, whose echo says the hold is honoured, with a point of room and load under 0.7 per core for 10 minutes, is told to the holding main alone. */
function heldRoom(holds: readonly Hold[], allies: readonly AllySeen[], now: number, since: Map<string, number>): CapEvent[] {
	const out: CapEvent[] = [], keys = new Set<string>();
	for (const h of holds) {
		const key = `${h.team}:${h.device}`, a = allies.find((x) => x.key === key), c = a?.cap;
		keys.add(key);
		if (!a?.online || a.echo?.since !== h.since || !c || c.budget === undefined || c.budget - c.points < 1 || c.load1 >= LOAD_SHARE * c.cores) { since.delete(key); continue; }
		since.set(key, since.get(key) ?? now);
		if (now - since.get(key)! >= UNDER_HOLD_MS) ((text) => out.push({ kind: "held-room", key, text, main: h.session, mainText: text, mainOnly: true }))(heldRoomText(a.label, a.short, c.points, c.budget, c.load1, c.cores));
	}
	for (const k of [...since.keys()]) if (!keys.has(k)) since.delete(k);
	return out;
}
