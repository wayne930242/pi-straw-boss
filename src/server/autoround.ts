import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { clock } from "../autostate.ts";
import { clean } from "../boardtext.ts";
import type { Found, Net } from "../net.ts";
import { digestOf } from "../owners.ts";
import { successorOf } from "../peertargets.ts";
import type { NeedCardView, NeedCount, NeedRound, NeedView } from "../contracts/need.ts";
import type { Reply as Http } from "../towerroute.ts";
import { createAnswers } from "./autoanswer.ts";
import type { CardLine, Standing } from "./autocli.ts";
import type { AutoMode } from "./automode.ts";
import { UNATTENDED } from "./autoops.ts";
import type { AskOps } from "./askops.ts";
import { type AskRecord, GONE_MS } from "./askstore.ts";
import { settleNeed } from "./needsettle.ts";
import { CARD_SHAPE, CARD_TEXT, checkNeed, type NeedCard, needDigest, type Place, PLACES, refusalLines, sansUndo } from "./needcard.ts";
import { type NightList, nightList, type SettledRow } from "./nightlist.ts";
import { akin, goText, nightRule, sameQuestion, UNDO_WAITS, waitText } from "./nightrule.ts";
import { fold } from "./nightwords.ts";
import { alertText, amendText, targetText, wakeText } from "./roundtext.ts";
import { AFTER, type Reply, type Request } from "./socket.ts";
import { AT_ONCE, messageId, PACE_MS, RETRY_MS, type Took } from "./tellonce.ts";
import { ensureDir, writeDurable } from "./towerstore.ts";
import { secretShaped } from "./waitcard.ts";

// The round of questions before the boss rests (docs/specs/2026-12-25-auto-alert.md, Stage one): `/boss auto alert` opens it in the session that collects it, this server tells the mains and keeps who took the message, each main
// answers with one command (its plan, and its needs as need cards of the Ask store), and the collector is woken once. The primary server's, as auto mode is. The record is `auto-round.json` beside `auto.json`, a file of its own: a
// session of an older build checks the hash of the fields it knows in `auto.json`. Everything here goes on after a restart: a send still open is made again under the same message id, which its receiver takes once.
//
//   auto-alert {words, session, name, subagent?, remote?}   opens a round, or amends the one that collects; answers whom it tells, before the first send
//   auto-round {}                                           the round with its counts and its cards, for the list and the status line
//   auto-report {session, report}                           a main's plan and needs (`cli.mjs auto report`)
//   auto-ask {session, need}                                one more card, in the round or while auto mode is on
//   auto-withdraw {session, q}                              its asker takes an open card back
//   auto-show {q}                                           one card as stored, and how long its answer holds
//   auto-until {session, until}                             the target, from the collector alone
//   auto-answer {session, answers}                          his answers to the cards he marked, from his own pane (autoanswer.ts)
//   auto-settle {session, q, quote, where}                  its asker ends an open card with words he said somewhere else (needsettle.ts)
//
// No run token asks any of them (rungate.ts), and only `auto-answer` answers a card in his name: the sheet he fills in sends it, and neither the CLI nor a tool does. `auto-settle` is `boss_wait_ask` with his words, and the record names who wrote them down. His page and his paired phone have a door of their own (`need` below, control.ts
// `need`): how many cards wait, the cards, and his answers. An operate session never comes this far, and an unattended computer has no boss at it.

export const ROUND_FILE = "auto-round.json";
/** The collector is woken this long after the last main was first told, when a card waits. */
export const WAKE_MS = 3 * 60_000;
/** How often a main is told before the round gives it up as untold. */
export const TRIES = 4;
/** How long an answer that covers an act holds when auto mode never starts. */
export const HOLD_MS = 24 * 3600_000;
/** A round collects until its target has passed, or this long after his last words: an alert of the next evening is a round of its own. */
export const COLLECT_MS = 12 * 3600_000;
/** Nobody may have the page open, so the round reads the net itself this often while it stands. */
const READ_MS = 60_000;
/** How long the answer to a session's check waits to learn whom the session was opened for. */
const FOREIGN_MS = 1500;
const WORDS = 1000, LINES = 20, LINE = 160, NEEDS = 12, OPEN = 20, WAKE = "wake", TARGET = "target";
const COMMANDS = new Set(["auto-alert", "auto-round", "auto-report", "auto-ask", "auto-withdraw", "auto-show", "auto-until", "auto-answer", "auto-settle"]);
export const ROUND_ELSEWHERE = "the round is held by the primary server of this computer; a session of another Herdr server takes no part in it: park what needs the boss with call_tower (why: blocked)";

/** `waiting`: not told yet (a send may be in the air); `failed`: given up; `gone`: closed with no rotation. */
export type AskedState = "waiting" | "delivered" | "failed" | "gone";
/** `got`: how many of the round's `words` its messages have carried, 0 when none arrived; `tries`: the sends of the present one; `fails`: those it surely did not take, each of which ends a message id; `next`: not before (epoch ms). */
export interface AskedMain { session: string; name: string; workspace: string; told: AskedState; got: number; tries: number; fails?: number; next?: number }
export interface Plan { tonight: string[]; until?: string; safeStop?: string; reached?: string[]; at: string; name: string }
export interface Round {
	v: 1; id: string; state: "collecting" | "night" | "ended";
	collector: { session: string; name: string };
	/** The last one counts, all are kept. */
	words: { text: string; at: string }[];
	/** The target, ISO. */
	until?: string;
	asked: AskedMain[];
	skipped: { name: string; why: string }[];
	plans: Record<string, Plan>;
	/** When the last main was first told. */
	sent?: string;
	/** What the mains are told of the last words, as it was first made: a retry is the same message, wherever the round is collected by then. */
	texts?: { version: number; alert: string; amend: string };
	/** The collector's wake in the words it was first sent in, so a retry is the same message; `done` once it was taken. */
	wake?: { to: string; text: string; fails?: number; done?: string };
	/** The one message at the target `at`, as `wake` is kept; another target is another message. */
	target?: { at: string; to: string; text: string; fails?: number; done?: string };
	ended?: string;
}
/**
 * What the notice of auto mode says of the night (`auto-check`, auto.ts); a session of an older build does not read it. Empty when the server could not learn in time whom the session's pane was opened for: the
 * session hears that he rests and how to post a card, and asks again for the rest. `none`: it is a main of a teammate's device, told nothing of the night, so it has nothing to ask for. `collects`: it collects the round. `retarget`: it does, and his words with `/boss auto on`, which came after its target was last set, name another time (`otherTime`).
 */
export interface Night { until?: string; words?: string; collector?: string; collects?: true; retarget?: true; none?: true }
/** What he sees before he confirms auto mode (bossauto.ts). `mark` names this state, so a confirm of another one is told apart. */
export interface Before { mark?: string; until?: string; proposed?: string; asked: number; reported: number; open: number; /** How many of the open cards change something in each place. */ where?: Partial<Record<Place, number>>; silent: string[]; untold: string[] }

export interface RoundDeps {
	/** The state root, where `auto.json` is. */
	dir: string;
	now(): number;
	log(event: string, facts: Record<string, string | number | boolean>): void;
	auto: Pick<AutoMode, "view" | "report" | "onSwitch" | "addNight">;
	asks(): Pick<AskOps, "store" | "seen"> | undefined;
	/** A reading of the net made now, which the Asks see too, and a unit of the last one. */
	read(): Promise<Net>;
	lookup(session: string): Pick<Found, "name" | "role" | "live"> | undefined;
	/** The sessions whose pane was opened for a teammate's device. */
	foreign(): Promise<(session: string) => boolean>;
	/** Whether the session has an active loop (armedloop.ts). */
	loops(session: string): boolean;
	/** Each session that rotated, and the one it rotated to. */
	rotations(): Map<string, string>;
	/** The wait cards that stand ended with his words (waitsettle.ts). */
	settled?(): SettledRow[];
	/** One message from the server to a live session (tellonce.ts); the same `id` twice arrives once. */
	tell(to: string, text: string, id: string): Promise<Took>;
	/** One event to the head tower, once per `key`; false when no head tower is open. */
	tellHead(text: string, key: string): boolean;
	/** The command that runs this server's own CLI (version.ts `cliCommand`). */
	cli: string;
	unattended(): boolean;
}

const text = (v: unknown, max: number) => clean(v, max), iso = (ms: number) => new Date(ms).toISOString();
const no = (error: string): Reply => ({ ok: false, error });

/** The next time a clock shows `11:00`, or a date and time (`2026-12-26T06:00`) of the coming two days. */
export function targetAt(value: string, now: number): number | undefined {
	const t = value.trim(), hm = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(t);
	if (hm) {
		const d = new Date(now);
		d.setHours(Number(hm[1]), Number(hm[2]), 0, 0);
		if (d.getTime() <= now) d.setDate(d.getDate() + 1);
		return d.getTime();
	}
	const at = /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(t) ? Date.parse(t) : Number.NaN;
	return at > now && at - now <= 2 * HOLD_MS ? at : undefined;
}
/** A number of the clock in digits or in Chinese, up to 59. */
function numberOf(s: string): number {
	if (/^\d+$/.test(s)) return Number(s);
	const digit = (c: string) => "零一二三四五六七八九".indexOf(c.replace("兩", "二")), [tens, ones] = s.split("十");
	return ones === undefined ? digit(s) : (tens ? digit(tens) : 1) * 10 + (ones ? digit(ones) : 0);
}
const N = "(?:\\d{1,2}|[一二兩三四五六七八九十]{1,3})", HALF = "(?:(?<am>上午|早上|早晨|清晨|凌晨|明早|半夜|午夜)|(?<pm>中午|下午|傍晚|晚上|今晚|明晚))?\\s*(?:大概|大約|約|差不多)?\\s*";
const CLOCK = `(?<h>\\d{1,2})[:：](?<m>\\d{2})(?!\\d)|(?<zh>${N})\\s*[點点](?:\\s*(?:(?<part>半|一刻|三刻)|(?<min>${N})\\s*分|(?<bare>\\d{1,2})(?!\\d)))?|(?<en>\\d{1,2})(?=\\s*(?:[ap]\\.?m\\b|o'?clock))|(?<=\\b(?:until|till)\\s+)(?<till>\\d{1,2})\\b(?![:：])`;
const TIME = new RegExp(`${HALF}(?:${CLOCK})(?:\\s*(?:(?<a>a\\.?m\\b)|(?<p>p\\.?m\\b)|o'?clock))?|(?<noon>中午|正午|\\bnoon\\b)|(?<midnight>午夜|半夜|\\bmidnight\\b)`, "giu");
const SPAN = new RegExp(`${N}\\s*個?\\s*(?:小時|鐘頭|hours?\\b|hrs?\\b)`, "iu"), NOON = 12 * 60;
/** Whether a time he named is the minute `target` of the day; one that says no half of the day may be either. */
function isTarget(g: Record<string, string | undefined>, target: number): boolean {
	if (g.noon || g.midnight) return target === (g.noon ? NOON : 0);
	const h = numberOf((g.h ?? g.zh ?? g.en ?? g.till)!), minute = g.part ? { 半: 30, 一刻: 15, 三刻: 45 }[g.part]! : numberOf(g.m ?? g.min ?? g.bare ?? "0"), am = g.am ?? g.a, pm = g.pm ?? g.p;
	if (!am && !pm && h > 0 && h <= 12) return (h * 60 + minute) % NOON === target % NOON;
	const night = h === 12 && /晚/.test(pm ?? ""); // 「晚上十二點」 is midnight
	return ((h % 12 + ((h > 12 || pm) && !night && h < 24 ? 12 : 0)) * 60 + minute) === target;
}
/** Whether his words name a time other than the target's. No code sets a target from words: this only decides whether the session that collects is asked to read them for one, so in doubt it is (a length such as 「八小時」, 「早一點」, or a digit
 * that belongs to no time read here, as in 「0830」). */
export function otherTime(words: string, until: string | undefined): boolean {
	const target = until === undefined ? -1 : ((d) => d.getHours() * 60 + d.getMinutes())(new Date(until));
	return SPAN.test(words) || /[\d０-９點点]/u.test(words.replace(TIME, " ")) || [...words.matchAll(TIME)].some(({ groups }) => !isTarget(groups!, target));
}

export interface Report { tonight?: string[]; until?: string; safeStop?: string; reached?: string[]; needs: NeedCard[] }
const REPORT_FIELDS = new Set(["tonight", "until", "safeStop", "reached", "needs"]);
/** What a main posts with `auto report`, checked: every field that fails is a line, a card's under its place in `needs`. */
export function checkReport(raw: unknown, now: number): { report?: Report; lines: string[] } {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { lines: ["- report: an object with tonight, until, safeStop, reached and needs"] };
	const r = raw as Record<string, unknown>, lines: string[] = [], fail = (field: string, what: string) => void lines.push(`- ${field}: ${what}`);
	const one = (field: string, v: unknown): string => {
		const value = text(v, 1_000_000);
		if (!value) fail(field, "a line of text");
		else if (secretShaped(value)) fail(field, "looks like a secret or a key; a report never carries one");
		else if (value.length > LINE) fail(field, `too long: ${value.length} characters, at most ${LINE}`);
		return value;
	};
	const list = (name: "tonight" | "reached"): string[] | undefined => {
		const v = r[name];
		if (v === undefined) return undefined;
		if (!Array.isArray(v) || v.length > LINES) return (fail(name, `a list of at most ${LINES} lines`), undefined);
		return v.map((x, i) => one(`${name}[${i}]`, x));
	};
	const tonight = list("tonight"), reached = list("reached"), safeStop = r.safeStop === undefined || r.safeStop === "" ? undefined : one("safeStop", r.safeStop);
	if (r.tonight === undefined && r.reached === undefined) fail("tonight", "missing. What you will do tonight, a list; [] when there is nothing");
	const none = r.until === undefined || r.until === "", until = typeof r.until === "string" && !none ? targetAt(r.until, now) : undefined;
	if (!none && until === undefined) fail("until", 'the time you expect to work until, such as "05:30"');
	const needs = r.needs ?? [], cards: NeedCard[] = [];
	if (!Array.isArray(needs) || needs.length > NEEDS) fail("needs", `a list of at most ${NEEDS} cards`);
	else needs.forEach((x, i) => { const c = checkNeed(x); if (c.card) cards.push(c.card); else lines.push(...c.lines.map((l) => l.replace(/^- /, `- needs[${i}].`))); });
	for (const name of Object.keys(r).filter((k) => !REPORT_FIELDS.has(k))) fail(secretShaped(name) ? "(withheld)" : text(name, 40) || "?", "no such field in a report");
	return lines.length ? { lines } : { report: { ...(tonight ? { tonight } : {}), ...(until ? { until: iso(until) } : {}), ...(safeStop ? { safeStop } : {}), ...(reached ? { reached } : {}), needs: cards }, lines };
}

/** The round on disk; none for a file that does not read as one, which `broken` hears of. */
export function readRound(dir: string, broken: () => void = () => {}): Round | undefined {
	try {
		const r = JSON.parse(readFileSync(join(dir, ROUND_FILE), "utf8")) as Partial<Round>, all = (list: unknown, ok: (x: Record<string, unknown>) => boolean) => Array.isArray(list) && list.every((x) => typeof x === "object" && x !== null && ok(x as Record<string, unknown>));
		if (r.v === 1 && typeof r.id === "string" && ["collecting", "night", "ended"].includes(r.state as string) && typeof r.collector?.session === "string" && all(r.words, (x) => typeof x.text === "string" && typeof x.at === "string") && r.words!.length > 0 && all(r.asked, (x) => typeof x.session === "string" && typeof x.name === "string")
			&& Array.isArray(r.skipped) && typeof r.plans === "object" && r.plans !== null && all(Object.values(r.plans), (x) => Array.isArray(x.tonight) && typeof x.name === "string" && typeof x.at === "string")) return r as Round;
		broken();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") broken();
	}
	return undefined;
}
/** One entry a session: a main that rotated into one that was asked itself is one main, and what the messages have carried stays. */
const once = (asked: AskedMain[]): AskedMain[] => {
	const by = new Map<string, AskedMain>();
	for (const a of asked) if (!by.has(a.session) || by.get(a.session)!.got < a.got) by.set(a.session, a);
	return [...by.values()];
};

export function createRound(d: RoundDeps) {
	let round = readRound(d.dir, () => d.log("auto-round-unreadable", {})), batchAt = -Infinity, readAt = -Infinity, wakeAt = -Infinity, targetAtLast = -Infinity;
	/** The sessions a message is on its way to, and all work still open (tests wait for it). */
	const flying = new Set<string>(), open = new Set<Promise<unknown>>();
	/** One reading of whom the panes were opened for, which the sessions that check at once share. */
	let whose: ReturnType<RoundDeps["foreign"]> | undefined;
	/** When a session of the round was first missing from the net. */
	const missed = new Map<string, number>();
	const save = (next: Round): Round => {
		ensureDir(d.dir);
		writeDurable(join(d.dir, ROUND_FILE), next);
		return (round = next);
	};
	const track = (work: Promise<unknown>) => { open.add(work); void work.finally(() => open.delete(work)); };
	const live = () => (round && round.state !== "ended" ? round : undefined);
	function end(why: string): void {
		if (!round || round.state === "ended") return;
		save({ ...round, state: "ended", ended: iso(d.now()) });
		d.log("auto-round", { id: round.id, state: "ended", why });
	}
	/** The round follows auto mode, also a switch this server did not see; one that collects is over once its target or `COLLECT_MS` has passed. */
	function settle(): void {
		if (!round || round.state === "ended") return;
		const { on, since, by } = d.auto.view();
		if (round.state === "night") { if (!on) end("auto-off"); return; }
		const at = on ? Date.parse(since ?? "") : d.now();
		if ((round.until !== undefined && Date.parse(round.until) <= at) || at - Date.parse(round.words.at(-1)!.at) > COLLECT_MS) return end("expired");
		if (!on) return;
		// Words he typed with `/boss auto on` are his last for this night.
		const said = /^\/boss auto on (.+)$/.exec(by.said ?? "")?.[1];
		save({ ...round, state: "night", ...(said ? { words: [...round.words, { text: said, at: since! }] } : {}) });
		d.log("auto-round", { id: round.id, state: "night", why: "auto-on" });
	}
	/** The session a session's work is in now, after its rotations; the role records are read once per use, or once per reading of the net for the looks every two seconds (`at`: when it was made). */
	let moves: { at: number; map: Map<string, string> } | undefined;
	const mover = (at?: number) => {
		let map = at !== undefined && moves?.at === at ? moves.map : undefined;
		return (id: string) => successorOf(id, (map ??= ((read) => (at !== undefined && (moves = { at, map: read }), read))(d.rotations())), "");
	};
	const cards = () => d.asks()?.store.list().filter((r): r is AskRecord & { need: NonNullable<AskRecord["need"]> } => r.need !== undefined) ?? [];
	const openCards = () => cards().filter((r) => r.state === "open");

	// ---- who speaks

	const unit = async (session: string) => {
		const seen = d.lookup(session);
		if (seen?.live) return seen;
		await d.read(); // a net that cannot be read is told as that, never as a session that is not on it
		const now = d.lookup(session);
		return now?.live ? now : undefined;
	};
	/** A main of this computer, by the session its shell names; or why it may not speak. */
	async function main(value: unknown): Promise<{ session: string; name: string } | string> {
		const session = typeof value === "string" ? value.trim() : "";
		if (!session || session.length > 128) return "this needs the session it speaks for";
		const u = await unit(session);
		if (!u) return "this session is not on this computer's net";
		if (u.role !== "main") return `only a main posts a plan or a card, and this session is a ${u.role}: go through your main, or call_tower`;
		if ((await d.foreign())(session)) return "this main was opened for a teammate's device: its questions go to that device";
		return { session, name: u.name };
	}
	/** The boss's own door: a local pane he types in. Never a subagent, a tower, a teammate's turn, or a main opened for a teammate's device. */
	async function bossDoor(request: Record<string, unknown>): Promise<{ session: string; name: string } | string> {
		if (d.unattended()) return UNATTENDED;
		if (request.remote) return "A teammate's turn cannot do this: it is the boss's own.";
		const session = typeof request.session === "string" ? request.session.trim() : "", u = session && session.length <= 128 && !request.subagent ? await unit(session) : undefined;
		if (!u || !["main", "member", "train", "outside"].includes(u.role) || (await d.foreign())(session)) return "This is the boss's own, in a pane of this computer: no subagent, tower or main of a teammate's device may do it.";
		return { session, name: text(request.name, 80) || u.name };
	}

	const answers = createAnswers({ now: d.now, log: d.log, asks: d.asks, mover, holds: (r) => !standing(r).over, tell: d.tell, cli: d.cli, track });

	// ---- the alert

	type Who = Pick<AskedMain, "session" | "name" | "workspace">;
	/** The mains that have something open, and the others with why they are not asked. Towers, trains, members and subagents go through their main. */
	async function pick(net: Net, collector: string): Promise<{ busy: Who[]; skipped: Round["skipped"] }> {
		const foreign = await d.foreign(), asking = new Set(d.asks()?.store.list({ open: true }).map((r) => r.asker.session)), busy: Who[] = [], skipped: Round["skipped"] = [];
		for (const base of net.bases) for (const u of base.box ? [] : base.tabs.flatMap((t) => t.units)) {
			if (u.role !== "main" || u.key === collector) continue;
			const has = (u.todo !== undefined && u.todo.done < u.todo.total) || !["idle", "done"].includes(u.mark) || Boolean(u.background) || Boolean(u.monitors?.length) || u.subs.some((s) => !s.ended) || asking.has(u.key) || d.loops(u.key);
			if (foreign(u.key)) skipped.push({ name: u.name, why: "opened for a teammate's device" });
			else if (!has) skipped.push({ name: u.name, why: "nothing open" });
			else busy.push({ session: u.key, name: u.name, workspace: base.label });
		}
		return { busy, skipped };
	}
	async function alert(request: Record<string, unknown>): Promise<Reply> {
		const by = await bossDoor(request);
		if (typeof by === "string") return no(by);
		// Verbatim, but for control characters a terminal would act on.
		const words = typeof request.words === "string" ? request.words.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "").trim() : "";
		if (words.length > WORDS) return no(`The words are ${words.length} characters long; at most ${WORDS}.`);
		if (d.auto.view().on) return no("Auto mode is on, so no round can start: /boss auto off first. A new question of a main still goes to `auto ask`.");
		let net: Net;
		try { net = await d.read(); } catch (error) { return no(`the net could not be read: ${(error as Error).message}`); }
		const { busy, skipped } = await pick(net, by.session), at = iso(d.now());
		if (d.auto.view().on) return no("Auto mode was just started, so no round can start.");
		settle();
		follow(); // a main that rotated since the last look is known by its new session before the busy ones join
		const fresh = (m: Who): AskedMain => ({ ...m, told: "waiting", got: 0, tries: 0 }), old = round?.state === "collecting" ? round : undefined;
		if (!old) {
			save({ v: 1, id: randomBytes(6).toString("hex"), state: "collecting", collector: by, words: [{ text: words, at }], asked: busy.map(fresh), skipped, plans: {} });
		} else {
			// New words go to everybody asked; plans, cards and answers stay. A main that has work open by now joins, and one that was given up is tried again.
			const { wake: woken, ...kept } = old, known = new Set(old.asked.map((a) => a.session)), back = new Set(busy.map((b) => b.session)), said = words ? [...old.words, { text: words, at }] : old.words;
			const again = (a: AskedMain): AskedMain => ({ session: a.session, name: a.name, workspace: a.workspace, told: "waiting", got: a.got, tries: 0, ...(words ? {} : { fails: a.fails ?? 0 }) });
			const asked = old.asked.filter((a) => a.session !== by.session).map((a) => (a.got < said.length && (a.told !== "gone" || back.has(a.session)) ? again(a) : a));
			save({ ...kept, ...(woken && old.collector.session === by.session ? { wake: woken } : {}), collector: by, words: said, asked: [...asked, ...busy.filter((b) => !known.has(b.session)).map(fresh)], skipped });
		}
		const r = round!, telling = r.asked.filter((a) => a.told === "waiting").map((a) => a.name);
		d.log("auto-alert", { id: r.id, amended: Boolean(old), telling: telling.length, skipped: skipped.length, by: by.session.slice(0, 8) });
		return { ok: true, round: r, amended: Boolean(old), telling, skipped, cli: d.cli, [AFTER]: tick };
	}

	// ---- the sends

	/** Runs one message, and what became of it. */
	const carry = (key: string, to: string, body: string, id: string, then: (took: Took) => void) => {
		flying.add(key);
		track(d.tell(to, body, id).catch((): Took => "unknown").then((took) => { flying.delete(key); then(took); }).catch((error: Error) => d.log("error", { code: "auto-round", text: error.message.slice(0, 200) })));
	};
	const change = (session: string, to: (a: AskedMain) => AskedMain) => {
		if (!round) return;
		const moved = mover(), hit = round.asked.find((a) => a.session === session) ?? round.asked.find((a) => a.session === moved(session));
		if (hit) save({ ...round, asked: round.asked.map((a) => (a === hit ? to(a) : a)) });
	};
	function send(r: Round): void {
		const t = d.now(), due = t - batchAt < PACE_MS ? [] : r.asked.filter((a) => a.told === "waiting" && !flying.has(a.session) && (a.next ?? 0) <= t).slice(0, AT_ONCE);
		if (!due.length) return;
		batchAt = t;
		const going = new Set(due.map((a) => a.session));
		// Counted before it goes: a restart in the middle finds a try whose end it does not know, and makes it again under the same id.
		const version = r.words.length, words = r.words.at(-1)!.text, texts = r.texts?.version === version ? r.texts : { version, alert: alertText({ words, collector: r.collector.name, cli: d.cli }), amend: amendText({ words, cli: d.cli }) };
		save({ ...r, texts, ...(due.some((a) => a.tries === 0) ? { sent: iso(t) } : {}), asked: r.asked.map((a) => (going.has(a.session) ? { ...a, tries: a.tries + 1 } : a)) });
		for (const { session, got, fails } of due) {
			const body = got ? texts.amend : texts.alert;
			carry(session, session, body, messageId(r.id, session, version, fails ?? 0, body), (took) => {
				if (round?.id !== r.id || round.state === "ended") return;
				change(session, (a) => {
					const { next: _next, ...rest } = a, newer = version < round!.words.length;
					if (took === "delivered") return a.got >= version ? a : { ...rest, got: version, ...(newer ? { told: "waiting" as const, tries: 0, fails: 0 } : { told: "delivered" as const }) };
					if (a.told !== "waiting" || newer) return a;
					if (took === "offline") return { ...rest, tries: Math.max(0, a.tries - 1), next: d.now() + RETRY_MS };
					return { ...rest, ...(took === "failed" ? { fails: (a.fails ?? 0) + 1 } : {}), ...(a.tries >= TRIES ? { told: "failed" as const } : { next: d.now() + RETRY_MS }) };
				});
				if (took !== "delivered") d.log("auto-alert-untold", { session: session.slice(0, 8), took });
			});
		}
	}

	// ---- the round as it stands

	function counts(r: Round) {
		const asked = r.asked.filter((a) => a.told !== "gone" || r.plans[a.session]), latest = Object.values(r.plans).flatMap((p) => p.until ?? []).sort().at(-1), quiet = asked.filter((a) => !r.plans[a.session]);
		return {
			asked: asked.length, reported: asked.length - quiet.length, open: openCards().length,
			/** Told, and no report yet. */ silent: quiet.filter((a) => a.told === "delivered" || a.got > 0).map((a) => a.name),
			/** The message has not reached them. */ untold: quiet.filter((a) => a.told !== "delivered" && !a.got).map((a) => a.name),
			/** The latest hour a plan names, for a collector whose boss named none. */ ...(latest ? { proposed: latest } : {}),
		};
	}
	/** The collector's one wake: every asked main has reported, or three minutes have passed since the last of them was first told and a card waits. */
	function wake(): void {
		const r = round!, t = d.now();
		if (r.wake?.done || flying.has(WAKE) || t - wakeAt < RETRY_MS) return;
		if (r.wake?.to !== r.collector.session) {
			const c = counts(r), all = c.asked > 0 && c.reported === c.asked, told = Date.parse(r.sent ?? r.words[0]!.at);
			if (!all && !(c.open > 0 && !r.asked.some((a) => a.told === "waiting" && a.tries === 0) && t - told >= WAKE_MS)) return;
			save({ ...r, wake: { to: r.collector.session, text: wakeText({ ...c, ...(r.until ? { until: r.until } : {}), cli: d.cli }) } });
			d.log("auto-round-wake", { id: r.id, reported: c.reported, asked: c.asked, open: c.open });
		}
		wakeAt = t;
		const { to, text: body, fails } = round!.wake!;
		carry(WAKE, to, body, messageId(r.id, to, WAKE, fails ?? 0, body), (took) => {
			const w = round?.id === r.id ? round.wake : undefined;
			if (w?.to !== to || (took !== "delivered" && took !== "failed")) return;
			save({ ...round!, wake: took === "delivered" ? { ...w, done: iso(d.now()) } : { ...w, fails: (w.fails ?? 0) + 1 } });
		});
	}
	/** At the target of the night the collector is told once; when it has been off the net for a minute with no rotation, the head tower is. */
	function target(): void {
		const r = round!, t = d.now(), at = r.until, seen = d.asks()?.seen();
		if (!at || t < Date.parse(at) || !seen || (r.target?.at === at && r.target.done) || flying.has(TARGET) || t - targetAtLast < RETRY_MS) return;
		const to = r.collector.session, first = missed.get(to), head = !seen.live.has(to);
		if (head && !(first !== undefined && seen.at - first >= GONE_MS)) return;
		targetAtLast = t;
		if (r.target?.at !== at || r.target.to !== to) save({ ...r, target: { at, to, text: targetText({ until: at, words: r.words.at(-1)!.text, stops: Object.entries(r.plans).flatMap(([s, p]) => (s === to || !p.tonight.length ? [] : [{ name: p.name, ...(p.safeStop ? { at: p.safeStop } : {}) }])) }) } });
		const { text: body, fails } = round!.target!, done = () => { save({ ...round!, target: { ...round!.target!, done: iso(d.now()) } }); d.log("auto-round-target", { id: r.id, to: head ? "head" : to.slice(0, 8) }); };
		if (head) { if (d.tellHead(body, `auto-target:${r.id}:${at}`)) done(); return; }
		carry(TARGET, to, body, messageId(r.id, to, TARGET, at, fails ?? 0, body), (took) => {
			const w = round?.id === r.id ? round.target : undefined;
			if (w?.at !== at || w.to !== to) return;
			if (took === "delivered") done();
			else if (took === "failed") save({ ...round!, target: { ...w, fails: (w.fails ?? 0) + 1 } });
		});
	}
	/** Auto mode was started from a pane of his: the round is collected there from now on, if that pane may open one. */
	function moveTo(session: string | undefined): void {
		const id = round?.id;
		if (!session || round?.state !== "night" || session === round.collector.session) return;
		track(bossDoor({ session }).then((by) => {
			if (typeof by === "string" || round?.id !== id || round?.state !== "night") return;
			save({ ...round, collector: by });
			d.log("auto-round", { id: round.id, state: "night", why: "collector", to: by.session.slice(0, 8) });
		}).catch((error: Error) => d.log("error", { code: "auto-round", text: error.message.slice(0, 200) })));
	}
	/** A main or a collector that rotated goes on under its new session; a main that is off the net for a minute with no rotation is gone, and nobody waits for its report. */
	function follow(): void {
		const seen = d.asks()?.seen(), r = live();
		if (!r || !seen) return;
		const away = [r.collector.session, ...r.asked.filter((a) => a.told !== "gone").map((a) => a.session)].filter((s) => (seen.live.has(s) ? (missed.delete(s), false) : true));
		if (!away.length) return;
		const moved = mover(seen.at), to = (s: string) => (seen.live.has(s) ? s : moved(s)), gone = new Set<string>();
		for (const s of away) {
			if (to(s) !== s) { missed.delete(s); continue; }
			const first = missed.get(s) ?? seen.at;
			missed.set(s, first);
			if (s !== r.collector.session && seen.at - first >= GONE_MS && !r.plans[s]) gone.add(s);
		}
		// A successor that never got the message is told it afresh.
		const next = (a: AskedMain): AskedMain => {
			if (gone.has(a.session)) return { ...a, told: "gone" };
			const session = to(a.session);
			return session === a.session ? a : { session, name: a.name, workspace: a.workspace, got: a.got, ...(a.got ? { told: a.told, tries: a.tries } : { told: "waiting", tries: 0 }) };
		};
		// Of two plans that are one main's now, the later stands.
		const asked = once(r.asked.map(next)), plans = Object.fromEntries(Object.entries(r.plans).sort(([, a], [, b]) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)).map(([s, p]) => [to(s), p])), collector = { ...r.collector, session: to(r.collector.session) };
		if (JSON.stringify([asked, plans, collector]) !== JSON.stringify([r.asked, r.plans, r.collector])) save({ ...r, asked, plans, collector });
	}
	/** The server's look every two seconds, and right after an alert has been answered. */
	function tick(): void {
		settle();
		expire();
		answers.tick();
		if (!live() && !answers.waiting()) return;
		if (d.now() - readAt >= READ_MS) (readAt = d.now(), track(d.read().catch(() => undefined)));
		if (!live()) return;
		follow();
		if (round!.state !== "collecting") return target();
		send(round!);
		wake();
	}

	// ---- a main's cards

	/** How long the boss's answer to a card holds: an answer to a card that touches one of his five exceptions covers this night's act, and any other is a decision that stays. */
	function standing(r: AskRecord): Standing {
		if (!r.answer || !r.need?.touches.length) return {};
		return endedAt(r) !== undefined ? { over: true } : d.auto.view().on ? { auto: true } : { until: r.answer.at + HOLD_MS };
	}
	/** When his answer that covers an act ended; undefined while it holds. */
	function endedAt(r: AskRecord): number | undefined {
		if (r.over !== undefined || !r.answer) return r.over;
		const auto = d.auto.view(), ended = Date.parse(d.auto.report()?.until ?? ""), last = r.answer.at + HOLD_MS;
		return ended >= r.answer.at ? ended : (auto.on ? Date.parse(auto.since ?? "") : d.now()) > last ? last : undefined;
	}
	/** Writes the end of each answer that covers an act on its card, so neither a later night nor a lost return list brings it back. `night`: auto mode ends now, and every one of them with it. */
	function expire(night?: number): void {
		for (const r of cards()) {
			if (!r.answer || r.over !== undefined || !r.need.touches.length) continue;
			const at = night ?? endedAt(r);
			if (at !== undefined) d.asks()!.store.over(r.id, at);
		}
	}
	/** Stores the cards that are new; one the session has already (open, let go tonight, or answered with an answer that holds) is named again instead. `again`: a condition of his was not met, so the same question may be put anew. */
	function post(by: { session: string; name: string }, list: NeedCard[], again: boolean): CardLine[] | string {
		const asks = d.asks();
		if (!asks) return "the questions are not kept yet; try again in a moment";
		const moved = mover(), own = (r: AskRecord) => r.asker.session === by.session || moved(r.asker.session) === by.session, since = Date.parse(d.auto.view().since ?? "");
		const stands = (r: AskRecord) => r.state === "open" || (r.answer ? !standing(r).over && !(again && r.answer.replies?.some((x) => x.note || x.text)) : r.ruled !== undefined && r.ruled.at >= since);
		const known = (digest: string) => cards().filter((r) => own(r) && r.digest === digest && stands(r)).at(-1);
		const waiting = openCards().filter(own).length, fresh = list.filter((c) => !known(needDigest(c))).length;
		if (fresh && waiting + fresh > OPEN) return `you have ${waiting} open cards, and at most ${OPEN} may wait: take back what no longer matters (auto withdraw)`;
		return list.map((card): CardLine => {
			const had = known(needDigest(card));
			if (had) return { q: `Q${had.n}`, state: had.state, question: card.question };
			const twin = openCards().find((r) => own(r) && r.questions![0]!.question === card.question);
			const r = asks.store.openNeed({ asker: { ...by, ...asks.seen()?.place(by.session) }, card, ...(live() ? { round: round!.id } : {}) });
			d.log("auto-card", { n: r.n, touches: r.need.touches.join(",") || "none", where: r.need.where.join(","), undo: r.need.undo !== false, by: by.session.slice(0, 8) });
			return { q: `Q${r.n}`, state: r.state, question: card.question, fresh: true, ...(twin ? { twin: `Q${twin.n}` } : {}) };
		});
	}
	const NONE = "no round is open and auto mode is off: the boss is here, so ask him yourself (ask_user_question)";
	async function report(request: Record<string, unknown>): Promise<Reply> {
		const by = await main(request.session);
		if (typeof by === "string") return no(by);
		settle();
		if (!live()) return no(d.auto.view().on ? "no round is open, so there is no plan to keep: post a question with `auto ask`" : NONE);
		const { report: given, lines } = checkReport(request.report, d.now());
		if (!given) return no(`Nothing was kept. Fix these and report again:\n${refusalLines(lines)}`);
		if (given.needs.length && d.auto.view().on) return no("Nothing was kept: he rests now, so post each question with `auto ask`, which answers at once; a report of the night carries the plan and `reached` alone");
		const posted = post(by, given.needs, false);
		if (typeof posted === "string") return no(posted);
		const r = round!, had = r.plans[by.session], reached = given.reached ?? had?.reached, at = iso(d.now());
		// `reached` alone is the word of the morning: the plan it answers stays.
		const base: Omit<Plan, "at" | "name" | "reached"> = given.tonight ? { tonight: given.tonight, ...(given.until ? { until: given.until } : {}), ...(given.safeStop ? { safeStop: given.safeStop } : {}) } : had ?? { tonight: [] };
		const plan: Plan = { ...base, ...(reached ? { reached } : {}), at, name: by.name };
		save({ ...r, plans: { ...r.plans, [by.session]: plan } });
		d.log("auto-report", { id: r.id, by: by.session.slice(0, 8), tonight: plan.tonight.length, cards: posted.filter((c) => c.fresh).length });
		if (r.state === "collecting") wake();
		const words = `Plan kept: ${plan.tonight.length ? `${plan.tonight.length} for tonight` : "nothing for tonight"}${plan.until ? `, until ${clock(plan.until)}` : ""}${plan.reached ? `, ${plan.reached.length} reached` : ""}.`;
		return { ok: true, plan, cards: posted, say: posted.some((c) => c.state === "open") ? `${words} The boss answers the cards, and the server sends you what he said; go on with other work meanwhile.` : words };
	}
	async function ask(request: Record<string, unknown>): Promise<Reply> {
		const by = await main(request.session);
		if (typeof by === "string") return no(by);
		settle();
		const night = d.auto.view().on;
		if (!live() && !night) return no(NONE);
		const { card, lines } = checkNeed(request.need);
		if (!card) return no(`Nothing was kept. Fix these and post it again:\n${lines.join("\n")}\nCARD: ${CARD_SHAPE}\n${CARD_TEXT}`);
		const before = night ? putBefore(by.session, card) : undefined, posted = post(by, [card], true);
		if (typeof posted === "string") return no(posted);
		const c = posted[0]!;
		if (!night) return { ok: true, card: c, say: c.state === "open" ? "The boss answers it before he rests, and the server sends you what he said; go on with other work meanwhile." : `See what became of it: auto show ${c.q}.` };
		// One posted already keeps its first result; a new one is judged now, and what the rule let go is on the disk before its asker hears of it.
		const ruling = c.fresh ? nightRule(card, before?.spoken) : undefined, r = ruling?.go ? d.asks()!.store.rule(cardOf(c.q)!.id)! : cardOf(c.q)!;
		if (ruling && !ruling.go && ruling.undo) d.asks()!.store.hold(r.id);
		if (ruling) d.log("auto-rule", { n: r.n, go: ruling.go });
		// The card it was posted again for has its answer in this one: left open it would stand on the morning list as undecided.
		if (ruling) for (const old of before?.again ?? []) if (old.state === "open") (d.asks()!.store.close(old.id, "withdrawn"), d.log("auto-withdraw", { n: old.n, by: by.session.slice(0, 8) }), c.twin === `Q${old.n}` && delete c.twin);
		if (r.ruled) return { ok: true, card: { ...c, state: r.state }, go: true, say: goText(r) };
		if (r.state !== "open") return { ok: true, card: c, say: `${r.answer?.cancel ? "The boss declined it: he does not want it done." : "The boss has answered it."} See auto show ${c.q}.` };
		return { ok: true, card: c, say: waitText(ruling && !ruling.go ? ruling.why : r.held && r.since >= Date.parse(d.auto.view().since ?? "") ? UNDO_WAITS : "it is open already") };
	}
	/** The beginning of this evening: the round's when one leads into this night, else auto mode's own. */
	const evening = (since: number) => (round?.state === "night" ? Math.min(since, Date.parse(round.words[0]!.at)) : since);
	/**
	 * Why a question is no new one for the night rule, or nothing. The same question: the session has put it before (one the rule let go on an earlier night aside), or another main has and the rule did not let it go: it waits there,
	 * was taken back, closed with its asker, or has the boss's word. Other words: the session has a card that still waits, or one of this evening that was taken back, and this one names it or is most likely the same (`akin`).
	 * One that waited for the form of its undo alone stops nothing when the session posts it again tonight with another undo and nothing else changed (`again`), nor once such a card has gone.
	 */
	function putBefore(session: string, card: NeedCard): { spoken?: string; again: AskRecord[] } {
		const moved = mover(), since = Date.parse(d.auto.view().since ?? ""), from = evening(since), own = (r: AskRecord) => r.asker.session === session || moved(r.asker.session) === session;
		const same = sansUndo(card), bare = (r: ReturnType<typeof cards>[number]) => sansUndo({ ...r.questions![0]!, need: r.need });
		const kept = cards(), went = new Set(kept.filter((r) => r.ruled).map(bare)), again = kept.filter((r) => r.held && !r.answer && own(r) && r.since >= since && bare(r) === same), all = kept.filter((r) => !again.includes(r) && !(r.held && !r.answer && went.has(bare(r))));
		if (all.some((r) => sameQuestion(r.questions![0]!.question, card.question) && (own(r) ? !(r.ruled && r.ruled.at < since) : !r.ruled))) return { again, spoken: "the same question was put before with other facts, by another main, or has a word of his" };
		const named: string[] = fold([card.question, ...card.options, card.need.why, card.need.because].join("\n")).match(/(?<![a-z0-9])q\d+/gu) ?? [];
		const like = all.filter((r) => own(r) && !r.ruled && !r.answer && (r.state === "open" || (r.closed?.at ?? r.since) >= from) && (named.includes(`q${r.n}`) || akin({ ...r.questions![0]!, need: r.need }, card))).at(-1);
		return { again, ...(like ? { spoken: `it reads like Q${like.n}, which ${like.state === "open" ? "waits for him" : "was taken back or closed with no word of his"}; put in other words it is no new question` } : {}) };
	}
	const cardOf = (q: unknown) => (typeof q === "string" && /^Q[1-9]\d{0,8}$/.test(q) ? cards().find((r) => r.n === Number(q.slice(1))) : undefined);
	/** Whether a request speaks for this session or for the one its work went to. */
	const speaks = (request: Record<string, unknown>, session: string) => typeof request.session === "string" && request.session !== "" && (session === request.session || mover()(session) === request.session);
	function withdraw(request: Record<string, unknown>): Reply {
		const r = cardOf(request.q);
		if (!r) return no(`there is no card ${text(request.q, 20)}`);
		if (!speaks(request, r.asker.session)) return no(`Q${r.n} is ${r.asker.name}'s: only its asker takes it back`);
		if (r.state !== "open") return no(`Q${r.n} is ${r.ruled ? "decided by the night rule" : r.state === "closed" ? "closed" : `${r.state} by the boss`} already`);
		d.asks()!.store.close(r.id, "withdrawn");
		d.log("auto-withdraw", { n: r.n, by: String(request.session).slice(0, 8) });
		return { ok: true, q: `Q${r.n}` };
	}
	/** Its asker, or the command center for another main, ends an open card with words he said somewhere else. An unattended computer has no boss to have said them. */
	async function settleWith(request: Record<string, unknown>): Promise<Reply> {
		if (d.unattended()) return no(UNATTENDED);
		if (request.remote || request.subagent) return no("only the main that asked a card settles it: no teammate's turn and no subagent does");
		const by = await main(request.session);
		if (typeof by === "string") return no(by);
		const asks = d.asks(), card = cardOf(request.q);
		if (!asks) return no("the questions are not kept yet; try again in a moment");
		if (!card) return no(`there is no card ${text(request.q, 20)}`);
		return { ...settleNeed({ stateDir: d.dir, now: d.now, store: asks.store, card, by, own: speaks(request, card.asker.session), away: d.auto.view(), log: d.log }, request), [AFTER]: answers.tick };
	}
	function until(request: Record<string, unknown>): Reply {
		settle();
		const r = live(), at = typeof request.until === "string" ? targetAt(request.until, d.now()) : undefined;
		if (!r) return no("no round is open, so there is no target to set");
		if (request.remote || request.subagent || !speaks(request, r.collector.session)) return no(`only ${r.collector.name}, which collects this round, sets its target`);
		if (at === undefined) return no("the target is a time such as 11:00, or a date and time such as 2026-12-26T06:00 within two days");
		save({ ...r, until: iso(at) });
		d.log("auto-until", { id: r.id, until: iso(at) });
		return { ok: true, until: iso(at) };
	}

	const failed = (error: Error): Reply => (d.log("error", { code: "auto-round", text: error.message.slice(0, 200) }), no(`this could not be done: ${text(error.message, 200)}`));
	const off = d.auto.onSwitch(({ from, to }) => {
		if (from.on && !to.on) expire(d.now());
		settle();
		if (to.on && !from.on) moveTo(to.by.requester?.session);
	});
	/** The need cards and the plans of a period for its return list (nightlist.ts). */
	const morning = (since: string, until: string, unread?: string): NightList | undefined => nightList(cards(), round, Date.parse(since), Date.parse(until), mover(), unread === undefined ? undefined : Date.parse(unread), d.settled?.());
	// A period that ended before this server held the round has a list without them: it is made whole now.
	const last = d.auto.report();
	if (last && (!last.night || last.night.carried) && !d.auto.view().on) d.auto.addNight(last.until, morning(last.since, last.until, last.unread));
	/** What follows a reply runs in the socket's own callback, where nobody catches it. */
	const safely = (r: Reply): Reply => ((after) => (after ? { ...r, [AFTER]: () => { try { after(); } catch (error) { failed(error as Error); } } } : r))(r[AFTER]);
	// ---- his page and his paired phone

	const stage = (): { round?: NeedRound } => ((r) => (r && r.state !== "ended" ? { round: r.state } : {}))(round);
	const shown = (r: ReturnType<typeof cards>[number]): NeedCardView => {
		const { question, options } = r.questions![0]!, { round: _round, ...need } = r.need;
		return { id: r.id, n: r.n, digest: r.digest!, question, options, ...need, asker: r.asker.name, ...(r.asker.workspace ? { ws: r.asker.workspace } : {}), ...(r.asker.workspaceLabel ? { project: r.asker.workspaceLabel } : {}), since: r.since };
	};
	/** What this door answers when he cannot be behind it, or nothing is kept yet. */
	const shut = (): Http | undefined => (d.unattended() ? { status: 409, body: { error: "unattended", reason: UNATTENDED } } : d.asks() ? undefined : { status: 503, body: { error: "unavailable", reason: "The questions are not kept yet; try again in a moment." } });
	const need = {
		/** What the snapshot carries: it moves when a card opens or ends or the round changes, never with time alone. */
		count(): NeedCount | undefined {
			const waiting = d.unattended() ? [] : openCards();
			return waiting.length ? { open: waiting.length, oldest: Math.min(...waiting.map((r) => r.since)), ...stage() } : undefined;
		},
		read: (): Http => shut() ?? { status: 200, body: { ...stage(), cards: openCards().map(shown) } satisfies NeedView },
		/** `remote`: from a paired device, as its listener says. `after` runs once the response is written, so the askers hear at once. */
		answer(json: Record<string, unknown>, remote: boolean): Http {
			const no = shut();
			if (no) return no;
			const { ok, error, [AFTER]: after, ...body } = safely(answers.answer({ answers: json.answers }, { by: remote ? "phone" : "gui" }));
			return ok ? { status: 200, body, ...(after ? { after } : {}) } : { status: 400, body: { error: "bad_request", reason: error } };
		},
	};
	return {
		tick, standing, end, morning, need, round: () => round, stop: off,
		/**
		 * The answer to a session's `auto-check`, with what its notice says of the night: for the server's own switch on, in a round. A main opened for a teammate's device is told of auto mode as ever and not of his words, which could
		 * reach that device. A session not on the net gets neither them nor the target, and asks again: after a restart nobody is on it until the first reading. Whatever fails here, the session gets its answer.
		 */
		async withNight(reply: Reply, request: Record<string, unknown>): Promise<Reply> {
			// A round we cannot persist must not change the plain switch reply.
			try { settle(); } catch { return reply; }
			try {
				const session = typeof request.session === "string" ? request.session : "";
				if (reply.own !== true || reply.on !== true || round?.state !== "night" || !session) return reply;
				const { since, by } = d.auto.view(), last = round.words.at(-1)!, until = round.until ? { until: round.until } : {};
				if (!d.lookup(session)?.live) return { ...reply, night: {} };
				// The pane he typed it in collects from now on, also before `moveTo` has written so.
				const typed = last.at === since, collects = session === round.collector.session || (typed && session === by.requester?.session), retarget = collects && typed && otherTime(last.text, round.until);
				const night: Night = { ...until, words: last.text, collector: round.collector.name, ...(collects ? { collects: true as const } : {}), ...(retarget ? { retarget: true as const } : {}) };
				const foreign = await Promise.race([(whose ??= d.foreign().finally(() => (whose = undefined))).catch(() => undefined), new Promise<undefined>((done) => void setTimeout(() => done(undefined), FOREIGN_MS).unref?.())]);
				if (!foreign) return { ...reply, night: {} };
				return { ...reply, night: foreign(session) ? { none: true } : night };
			} catch {
				// An incomplete lookup is not proof that there is no night. Leave the session asking, without sharing the target.
				return { ...reply, night: {} };
			}
		},
		/** What he sees before he confirms auto mode; none without a round that collects. */
		before(): Before | undefined {
			settle();
			if (round?.state !== "collecting") return undefined;
			const waiting = openCards(), where = Object.fromEntries(PLACES.map((p) => [p, waiting.filter((r) => r.need.where.includes(p)).length] as const).filter(([, n]) => n));
			// The mark is of what his yes is about, the target and the cards he leaves open: a report that comes in changes neither, and draws nothing again.
			return { mark: digestOf([round.until ?? "", waiting.map((r) => r.n)]), ...(round.until ? { until: round.until } : {}), ...counts(round), ...(waiting.length ? { where } : {}) };
		},
		/** Resolves once all work now open has ended (tests). */
		settled: async () => { while (open.size) await Promise.all(open); },
		reply(request: Request): Promise<Reply> | Reply | undefined {
			const r = request as Request & Record<string, unknown>;
			switch (request.cmd) {
				case "auto-alert": return alert(r).then(safely).catch(failed);
				case "auto-report": return report(r).catch(failed);
				case "auto-ask": return ask(r).catch(failed);
				case "auto-withdraw": return withdraw(r);
				case "auto-settle": return settleWith(r).then(safely).catch(failed);
				case "auto-until": return until(r);
				case "auto-answer": return bossDoor(r).then((by) => safely(answers.answer(r, typeof by === "string" ? by : { by: "terminal", session: by.session }))).catch(failed);
				case "auto-show": {
					const card = cardOf(r.q);
					return card ? { ok: true, card, standing: standing(card) } : no(`there is no card ${text(r.q, 20)}`);
				}
				case "auto-round": {
					settle();
					const now = round;
					return now ? { ok: true, round: now, ...counts(now), cards: cards().filter((c) => c.state === "open" || c.need.round === now.id) } : { ok: true, cards: openCards() };
				}
				default: return undefined;
			}
		},
	};
}
export type AutoRound = ReturnType<typeof createRound>;

/** The round's commands on any server: a secondary one holds no round and says so. */
export const roundReply = (round: AutoRound | undefined, request: Request, primary: boolean): Promise<Reply> | Reply | undefined => (!COMMANDS.has(request.cmd) ? undefined : round?.reply(request) ?? no(primary ? "the server is still starting; try again in a moment" : ROUND_ELSEWHERE));
