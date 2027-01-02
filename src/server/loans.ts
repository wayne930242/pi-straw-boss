import { randomBytes } from "node:crypto";
import { clock } from "../capacity.ts";
import type { Loan, LoanPush } from "../contracts/loan.ts";
import { execFileExe } from "../exe.mjs";
import { withCli } from "../lineops.ts";
import type { Session } from "../herdr.ts";
import type { LineReading } from "../lineboard.ts";
import { type Free, borrowerText, type Kept, type LoanFile, loanFileOf, readLoan, screenLines } from "../loan.ts";
import { checkLoan, SPAN_MAX } from "../loanask.ts";
import { type Locale, localeOf } from "../locale.ts";
import { lineageOf } from "../pool/lineage.ts";
import { fileId } from "../peertargets.ts";
import { parkedRoles, readRecords, wakeParked } from "../roles.ts";
import { mask } from "../rules/said.ts";
import type { Began } from "../procs/proc.ts";
import { sameLater } from "../startof.ts";
import { heirOfRotation } from "../transfer/fence.ts";
import { standing } from "../waitparking.ts";
import { type Words, wordsOf } from "./hiswords.ts";
import { busy as inUse, type End, endAfter, endOf, type Mine, nextOf, quiet, REST_MS, runs } from "./loanfacts.ts";
import { type LiveSession, liveOf } from "./linewatch.ts";
import { type Slot, writeJson } from "./record.ts";
import type { Reply, Request } from "./socket.ts";
import { inTestRun, refuse } from "./testguard.ts";
import { cliCommand } from "./version.ts";

// His computer on loan (docs/how-it-works.md, "Your Mac is lent"): sb says when he can have it back, whatever becomes of the agent. The primary server keeps the record (loan.ts) and alone changes it.
// - His yes opens one: on a card with `mac` (waitpress.ts), in the dialog of `call_tower` (askops.ts), or in his own words, which have to be all he said there (hiswords.ts). One that asks while another has the computer begins when that
//   one ends.
// - It ends by what happened (loanfacts.ts), looked at on the tick of the lines, and only while there is a loan: 5 minutes after the borrower's last turn, or when it gives back, is gone, or another uses the screen. An end is taken once two
//   looks in a row find it. The computer is free once nobody at all has used the screen for 5 minutes, and stays lent, or another's, until then. He is told that once for a loan: a turn that starts later is shown on his pages alone.
// - One whose loan began as another's ended is told so, by one message.
// - Each notice is written down with the change it tells of and goes out after it, so a restart in between loses none. The banner is struck off right before it shows and the push once it is taken: a push sent again over a crash has the
//   same `at`, and the phone shows it once.

export const FREE_MS = 24 * 3600_000;
/** How long a session whose process was never known may be missing from the broker before it counts as gone; how long until a message to a session, and a push, that did not go out is tried again; the push's doubles each time up to the last. */
const MISSING_MS = 60_000, SLEPT_MS = 60_000, WORDS_MS = 3600_000, GREET_MS = 30_000, RETRY_MS = 60_000, RETRY_MAX_MS = 15 * 60_000, USED_MAX = 50, /** How long a borrower that was asleep as its loan began may take to wake. */ WAKES_MS = 30 * 60_000;
export interface LoanDeps {
	stateDir: string; now(): number; locale(): Locale; log(event: string, facts: Record<string, string | number | boolean>): void;
	/** The live sessions; it throws while the broker is away. */ sessions(): Promise<LiveSession[]>;
	/** Who holds now what `session` had: itself, or the last of those it handed over to, also one that has yet to appear. */ head(session: string): string;
	/** Since when sb has this main asleep: it comes back; `held`: only when the boss lets it. */ asleep(session: string): { at: number; held?: true } | undefined;
	/** What he said to a session and those it took over from, newest first (hiswords.ts). */ said(session: string, now: number): Words[];
	alive(pid: number): boolean; startedLater(pid: number): Promise<string | undefined>;
	/** A notice of this computer's own. */ banner?(title: string, text: string): void;
	/** The command that runs this package's CLI. */ cli: string;
	/** Whether the paired phones are known now: the page's server is up. */ ready?(): boolean;
	/** One message to a session; the same `id` for each try of it. */ tell?(session: string, text: string, id: string): Promise<boolean>;
	/** Opens a main that sb has asleep, with this as its first message; false where nothing opens it. */ wake?(session: string, text: string): boolean;
	/** To his paired phones, or those named: the ones it did not reach and may yet. */ push?(body: LoanPush, ttlMs: number, to?: readonly string[]): Promise<string[]>;
}
export interface Asker { session: string; name?: string }

const WORDS: Record<Locale, Record<"clean" | "mixed" | "early", (at: string) => [string, string]>> = {
	"zh-TW": { clean: (at) => ["電腦可以用了", `${at} 用完的。`], mixed: (at) => ["電腦空出來了", `${at} 用完的，可能沒收好。`], early: (at) => ["電腦空出來了", `${at} 停下來的，可能沒收好。`] },
	en: { clean: (at) => ["Your Mac is free", `Done at ${at}.`], mixed: (at) => ["Your Mac is free", `Done at ${at}, maybe not tidy.`], early: (at) => ["Your Mac is free", `Stopped at ${at}, maybe not tidy.`] },
};
/** The banner of a loan that ended. It names no agent: it may stand on a locked screen. */
export const freeWords = (f: Pick<Free, "ended" | "how" | "untidy">, locale: Locale, now: number): [title: string, text: string] => WORDS[locale][f.how === "given-back" || f.how === "turns-done" ? (f.untidy ? "mixed" : "clean") : "early"](clock(f.ended, now));

/** The banner of macOS. The words are arguments, never part of the script. */
export function macBanner(title: string, text: string): void {
	if (inTestRun()) refuse("a test may not show a notice on this computer", process.env);
	if (process.platform === "darwin") execFileExe("osascript", ["-e", "on run argv", "-e", "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run", title, text], { deadline: 10_000 }, () => {});
}

const view = ({ from: _f, span: _s, yes: _y, words: _w, pid: _p, started: _st, back: _b, lost: _l, owed: _o, greet: _g, ...l }: Kept): Loan => l;
const plain = (text: string) => text.normalize("NFC").replace(/\s+/g, " ").trim();
const bare = (text: string) => plain(text).replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, "");
const cut = (text: string) => ((t) => (t.length > 200 ? `${t.slice(0, 199).join("")}…` : t.join("")))(Array.from(plain(text)));
/** What a question or his own words name, or ask for, when they are about lending his computer; «screenshots», a Mac build and a Mac runner are not. */
const MAC = /(?<![a-z])(?:mac(?:book|s)?|screens?)(?![a-z])|computer|laptop|電腦|筆電|螢幕(?!截圖)/iu, USE = /借|用(?:一下|到)?\s*(?:你|您|這台|電腦|筆電|螢幕|mac)|(?<![a-z])(?:borrow|lend|(?:us(?:e|ing)|take|have|need) (?:your|this))(?![a-z])/iu, ASKS = /[?？]|嗎|呢|要不要|是否/u;
/** His words lend only with a yes among them and nothing that may be a no, a wait or a condition. What they leave out is asked by a card. */
const AGREES = /可以|(?<!\p{L})[好行](?=$|[的啊喔哦吧呀，。！、,.!\s])|同意|沒問題|用吧|借你|借給你|給你用|拿去|(?<!\p{L})(?:yes|yep|yeah|ok|okay|sure|fine|go ahead|take it|use it|you (?:can|may))(?!\p{L})/iu;
const REFUSES = /[不別等先但]|我[^，。、,.\s]{0,10}後|沒(?!問題|關係)|如果|稍後|晚一?點|改天|(?<!\p{L})(?:no|not|nope|never|later|wait|cannot|but|if|once|when(?! (?:you(?: are|.re)? |it is |it.s )?(?:done|finished|ready|through))|as soon as|unless|after|until|(?:do|does|did|ca|wo|is|would|should|could)n['’]?t)(?!\p{L})/iu;
/** Why words that are all he said there lend nothing: they answered something else, refuse, or say no yes. */
function whyNot({ via, mac, about, text }: Words): string | undefined {
	if (via !== "typed" && !mac) return `that was his answer to a card that did not ask for his Mac${about ? `, «${cut(about)}»` : ""}`;
	if (via === "typed" && !(about !== undefined && MAC.test(about) && USE.test(about))) {
		if (about !== undefined && ASKS.test(about)) return `that was his answer to another question, «${cut(about)}»`;
		if (!MAC.test(text)) return "neither they nor what he answered names his Mac";
	}
	return REFUSES.test(text) ? "they refuse, or set a condition" : AGREES.test(text) ? undefined : "they say no clear yes";
}

export function createLoans(d: LoanDeps) {
	let s: LoanFile = readLoan(d.stateDir), busy = false, sending = false, tryAt = 0, fails = 0, found: string | undefined, lookedAt: number | undefined, wokeAt = 0, usedAt = 0, greeting = false, greetAt = 0, queue: Promise<unknown> = Promise.resolve();
	const missing = new Map<string, number>();
	const save = (next: LoanFile) => { const all = { ...next, used: next.used ?? s.used }; writeJson(loanFileOf(d.stateDir), all); s = all; };
	/** One change after another: a look reads the sessions, and nothing is opened or moved under it. */
	const serial = <T>(work: () => Promise<T>): Promise<T> => { const done = queue.then(work); queue = done.catch(() => {}); return done; };
	const mineOf = (l: Kept): Mine => {
		const heads = new Map<string, string>(), head = (id: string) => heads.get(id) ?? ((h) => (heads.set(id, h), h))(d.head(id)); // it reads every main's record
		return (e) => [e.session, e.top].some((id) => id !== undefined && (id === l.who.session || head(id) === head(l.who.session)));
	};
	const same = (l: Kept, session: string) => d.head(l.who.session) === d.head(session);

	/** Whether the session of a loan is gone; undefined when that cannot be told, `slept` while sb has it asleep. What is new of it, its pi or the one it handed over to, goes into `at`. */
	async function gone(l: Kept, list: readonly LiveSession[] | undefined): Promise<{ gone?: boolean; slept?: number; l: Kept }> {
		const id = d.head(l.who.session), there = list?.find((x) => x.id === id) ?? list?.find((x) => x.id === l.who.session);
		if (there) {
			missing.delete(l.id);
			if (there.id === l.who.session && (there.pid === undefined || there.pid === l.pid)) return { gone: false, l };
			const { pid: _p, started: _s, ...rest } = l, started = there.pid === undefined ? undefined : await d.startedLater(there.pid);
			return { gone: false, l: { ...rest, who: { session: there.id, name: there.name ?? l.who.name }, ...(there.pid === undefined ? {} : { pid: there.pid }), ...(started ? { started } : {}) } };
		}
		if (!list) return { l };
		const asleep = d.asleep(id);
		if (asleep) return { slept: asleep.at, l };
		if (l.pid !== undefined) {
			const began: { pid: number } & Began = { pid: l.pid, ...(l.started ? { started: l.started } : {}) };
			return { gone: !d.alive(l.pid) || list.some((x) => x.pid === l.pid) || (l.started !== undefined && (await sameLater(began, { startedLater: d.startedLater })) === false), l };
		}
		const since = missing.get(l.id) ?? d.now();
		missing.set(l.id, since);
		return { gone: d.now() - since >= MISSING_MS, l };
	}

	/** The loan as ended and free, and what he has yet to hear of it: all of it the first time. The phone hears of the newest change alone, and the Mac only that it is free. */
	function free(l: Kept, e: End): void {
		const { mac, phone, to } = l.owed ?? { mac: true, phone: true }, f: Free = { loan: l.id, at: Math.max(d.now(), (l.later ?? 0) + 1), kind: "free", ended: e.at, how: e.how, ...(e.untidy ? { untidy: true } : {}) };
		save({ v: 1, loan: { ...l, ended: e, owed: {} }, then: [], ...(mac ? { mac: f } : {}), ...(phone ? { phone: f, ...(to ? { to } : {}) } : {}) });
		forget();
	}

	/** The next one he said yes to begins, or the loan stands as ended, with who uses the screen now. Until nobody has used it for a while it stays lent. */
	async function finish(l: Kept, e: End, rows: readonly LineReading[], list: readonly LiveSession[] | undefined, rested: boolean): Promise<void> {
		const ends = () => { d.log("loan-ended", { how: e.how }); missing.delete(l.id); }, then = [...s.then];
		for (let heir = then.shift(); heir; heir = then.shift()) {
			const now = await gone(heir, list);
			if (now.gone && d.head(heir.who.session) === heir.who.session) { d.log("loan-dropped", { why: "session-gone" }); continue; }
			const since = Math.max(e.at, heir.since), until = since + heir.span;
			ends();
			greetAt = 0;
			d.log("loan-opened", { how: "next" });
			return save({ v: 1, loan: { ...now.l, since, from: d.now(), until, planned: until, greet: true }, then });
		}
		const next = nextOf(rows, mineOf(l), wakes);
		if (next === undefined && !rested) { if (s.then.length) save({ ...s, then: [] }); return; }
		ends();
		if (next === undefined) return free(l, endAfter(rows, e, l.from, mineOf(l)));
		save({ v: 1, loan: { ...l, ended: { ...e, next: whoOf(next, list) } }, then: [] });
	}
	const wakes = (e: { session: string; to?: string }) => ((z) => z !== undefined && !z.held)(d.asleep(d.head(e.to ?? e.session)));
	/** Who uses the screen, as the page names it; `session` where it is there to be opened, `since` where its turn has started. */
	const whoOf = (e: ReturnType<typeof nextOf>, list: readonly LiveSession[] | undefined) => {
		const there = e ? list?.find((x) => x.id === (e.to ?? e.session)) ?? list?.find((x) => x.id === d.head(e.to ?? e.session)) : undefined;
		return { name: e?.name ?? there?.name ?? e?.session.slice(0, 8) ?? "?", ...(there ? { session: there.id } : {}), ...((since) => (e?.state === "held" && since !== undefined ? { since } : {}))(e?.startedAt ?? e?.takenAt) };
	};

	async function look(all: readonly LineReading[]): Promise<void> {
		const l = s.loan;
		if (!l) return;
		const names = screenLines(d.stateDir), rows = all.filter((r) => names.includes(r.look.line)), again = l.ended && !l.ended.next ? runs(rows) : undefined, at = d.now();
		if (lookedAt !== undefined && at - lookedAt > SLEPT_MS) wokeAt = at;
		lookedAt = at;
		if (inUse(rows)) usedAt = at;
		if (l.ended && !l.ended.next && !again) return;
		const rested = quiet(rows, at, Math.max(wokeAt, usedAt)), list = await d.sessions().catch(() => undefined);
		if (l.ended && again) { // somebody started a turn since: what was still to be said is no longer true, and is said once that turn is done
			const { mac, phone, to, ...rest } = s;
			found = undefined;
			return save({ ...rest, loan: { ...l, owed: { ...(mac ? { mac: true } : {}), ...(phone ? { phone: true, ...(to ? { to } : {}) } : {}) }, ended: { ...l.ended, next: whoOf(again, list) } } });
		}
		/** Whether the look before this one found the same. */
		const twice = (what: string) => { const was = found === what; found = what; return was; };
		if (l.ended) {
			const mine: Mine = () => false, next = nextOf(rows, mine, wakes); // the loan is over: its borrower is one of the others now
			if (next !== undefined) {
				found = undefined;
				const now = whoOf(next, list), was = l.ended.next!, same = now.name === was.name && (now.session ?? was.session) === was.session, since = same ? was.since ?? now.since : now.since; // from its first turn on
				if (!same || since !== was.since) save({ ...s, loan: { ...l, ended: { ...l.ended, next: { ...now, ...(since === undefined ? {} : { since }) } } } });
				return;
			}
			if (!rested) { found = undefined; return; } // it may run again: the page goes on naming it
			if (!twice(`${l.id}:free`)) return;
			const { next: _n, ...was } = l.ended;
			return free(l, endAfter(rows, was, l.from, mineOf(l)));
		}
		const state = await gone(l, list);
		if (state.gone !== undefined && state.gone !== (state.l.lost !== undefined)) state.l = { ...state.l, lost: state.gone ? at : undefined };
		if (state.l !== l) save({ ...s, loan: state.l });
		// With a successor announced, as a rotation does before the new session is there, it is not gone yet.
		const k = state.l, goneAt = state.gone && (d.head(k.who.session) === k.who.session || at - k.lost! >= REST_MS) ? k.lost : undefined;
		const end = endOf(k, rows, mineOf(k), { now: at, gone: goneAt, slept: state.slept === undefined ? undefined : state.slept > k.from ? state.slept : at - Math.max(k.from, wokeAt) >= WAKES_MS ? at : undefined, since: wokeAt, wakes });
		if (!end) { found = undefined; return; }
		if (twice(`${l.id}:${end.how}:${rested}`)) await finish(k, end, rows, list, rested);
	}

	/** A newer push starts its own tries. */
	const forget = () => { tryAt = fails = 0; };
	/** Tells the session whose loan began with the end of another's. */
	function greet(): void {
		const l = s.loan;
		if (!l?.greet || l.ended || l.back !== undefined || !d.tell || greeting || d.now() < greetAt) return;
		const to = d.head(l.who.session), tell = d.tell;
		// One that sleeps may open after its half hour, and what it reads first is cut: the limit stands in front.
		const late = d.asleep(to) ? ` Open only after ${clock(l.from + WAKES_MS, d.now())}, you no longer have it: ask again with call_tower boss.mac.` : "";
		const text = say(`sb: the loan before yours is over, and yours begins now.${late} ${borrowerText(s, l.who.session, d.now())}`);
		greeting = true;
		void (async () => (d.asleep(to) ? d.wake?.(to, text) === true : await tell(to, text, `loan-begins-${l.id}`)))().catch(() => false).then((ok) => serial(async () => {
			if (!ok) greetAt = d.now() + GREET_MS;
			else if (s.loan?.id === l.id) { const { greet: _g, ...told } = s.loan; save({ ...s, loan: told }); }
		})).catch((error: Error) => d.log("error", { code: "loan-tell", text: error.message.slice(0, 200) })).finally(() => { greeting = false; });
	}
	/** Sends what is owed. Nobody waits for it. */
	function deliver(): void {
		greet();
		if (s.mac) { const f = s.mac, { mac: _m, ...rest } = s; save(rest); if (d.now() - f.at < FREE_MS) try { d.banner?.(...freeWords(f, d.locale(), d.now())); } catch (error) { d.log("error", { code: "loan-banner", text: (error as Error).message.slice(0, 200) }); } }
		const p = s.phone;
		if (!p || sending || d.now() < tryAt) return;
		const again = () => { tryAt = d.now() + Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** fails++); };
		const done = (to: string[]) => {
			const { loan: l } = s;
			if (s.phone !== p) { // a turn that started meanwhile took it back: what it reached was told
				if (p.kind === "free" && l?.id === p.loan && l.owed?.phone) { const { phone: _p, to: _t, ...owed } = l.owed; save({ ...s, loan: { ...l, owed: { ...owed, ...(to.length ? { phone: true, to } : {}) } } }); }
				return;
			}
			if (to.length) { again(); save({ ...s, to }); } else { const { phone: _p, to: _t, ...rest } = s; fails = 0; save(rest); }
		};
		const ttl = (p.kind === "free" ? p.at + FREE_MS : p.until) - d.now();
		if (!d.push || ttl <= 0) return done([]);
		if (d.ready?.() === false) return;
		sending = true;
		void d.push(p, ttl, s.to).then((to) => serial(async () => done(to))).catch((error: Error) => { if (s.phone === p) again(); d.log("error", { code: "loan-push", text: error.message.slice(0, 200) }); }).finally(() => { sending = false; });
	}

	/** Opens a loan for a session that lives, or puts it behind the one that stands. The same yes opens one. */
	async function open(who: Asker, ask: { what: string; span: number }, yes: string, words?: string): Promise<string | undefined> {
		const list = await d.sessions().catch(() => undefined), id = d.head(who.session), there = list?.find((x) => x.id === id);
		if (list && !there && !d.asleep(id)) return void d.log("loan-refused", { why: "session-gone" }); // his yes came too late: nobody uses it
		if (s.used?.includes(yes)) return borrowerText(s, id, d.now());
		const started = there?.pid === undefined ? undefined : await d.startedLater(there.pid), at = d.now(), until = at + ask.span, now = s.loan && (!s.loan.ended || s.loan.ended.next) ? s.loan : undefined;
		const used = [...(s.used ?? []), yes].slice(-USED_MAX);
		const l: Kept = { id: randomBytes(8).toString("hex"), who: { session: id, name: there?.name ?? who.name ?? id.slice(0, 8) }, what: ask.what, since: at, planned: until, until, from: at, span: ask.span, yes, ...(words ? { words } : {}), ...(there?.pid === undefined ? {} : { pid: there.pid }), ...(started ? { started } : {}) };
		if (now && !now.ended && !same(now, id)) save({ ...s, used, then: [...s.then.filter((x) => !same(x, id)), l] });
		else if (now && !now.ended) save({ ...s, used, loan: { ...now, back: undefined, from: at, what: l.what, until, later: at, yes, ...(words ? { words } : {}) } }); // he lent it to the same session again: one loan, its end moved
		else save({ v: 1, used, loan: l, then: [] }); // what was still to be said of an earlier one is no longer true
		found = lookedAt = undefined;
		forget();
		d.log("loan-opened", { how: yes.split(":")[0]!, waits: s.then.some((x) => x.id === l.id) });
		return borrowerText(s, id, at);
	}
	/** The session moves the expected end. */
	function later(session: string, r: Record<string, unknown>): string {
		const l = s.loan, at = d.now();
		if (!l || l.ended || !same(l, session)) throw new Error("his Mac is not lent to you now");
		const until = typeof r.until === "number" ? r.until : typeof r.by === "number" ? Math.max(l.until ?? at, at) + r.by : NaN;
		if (!(until > at) || until - at > SPAN_MAX) throw new Error("name an end ahead of now, 12 hours at most");
		const back = l.until !== undefined && until <= l.until, next: Kept = { ...l, back: undefined, until, later: at };
		const tell: LoanPush = { loan: l.id, at, kind: "longer", ...(l.planned === undefined ? {} : { planned: l.planned }), until };
		const { phone: _p, to: _t, ...rest } = s;
		save({ ...rest, loan: next, ...(back ? {} : { phone: tell }) });
		forget();
		d.log("loan-later", { min: Math.round((until - (l.until ?? at)) / 60_000) });
		return back ? `His Mac is due back at about ${clock(until, at)} now.` : `His Mac is due back at about ${clock(until, at)} now, and sb tells him.`;
	}
	function back(session: string): string {
		const l = s.loan;
		if (l && !l.ended && same(l, session)) {
			save({ ...s, loan: { ...l, back: l.back ?? d.now() } });
			return "You gave his Mac back. sb tells him once nobody has used the screen line for 5 minutes.";
		}
		if (!s.then.some((x) => same(x, session))) throw new Error("his Mac is not lent to you now");
		save({ ...s, then: s.then.filter((x) => !same(x, session)) });
		return "You no longer wait for his Mac.";
	}
	/** The one thing he said that these words are, whole; or why they lend nothing. */
	function witness(session: string, words: string): Words | string {
		const quote = bare(mask(words)), from = d.now() - WORDS_MS, rows = quote === "" ? [] : d.said(session, d.now()).filter((r) => r.at >= from), whole = rows.filter((r) => bare(r.text) === quote);
		const ask = "or ask him with call_tower boss.mac", whys = whole.map((r) => ({ r, why: whyNot(r) })), yes = whys.find((x) => x.why === undefined);
		if (yes) return yes.r;
		if (whys.length) return `sb read his words «${cut(whys[0]!.r.text)}», and ${whys[0]!.why}: ask him with call_tower boss.mac`;
		return rows.some((r) => plain(r.text).includes(quote)) ? `that is only a part of what he said: give his whole message or answer, ${ask}` : `that is not what he said to you in the last hour: give his whole message or answer exactly, ${ask}`;
	}

	const say = <T extends string | undefined>(text: T): T => (text === undefined ? text : withCli(text, d.cli)) as T;
	return {
		/** One look at the loan and at what is still to be sent. Without a loan it does nothing. */
		async tick(rows: readonly LineReading[] | undefined): Promise<void> {
			if (busy || (!s.loan && !s.mac && !s.phone)) return;
			busy = true;
			try { await serial(async () => { if (rows) { await look(rows); deliver(); } }); /* without a look nobody knows whether it is still free */ } finally { busy = false; }
		},
		open: (...a: Parameters<typeof open>) => serial(() => open(...a)).then(say),
		/** What his pages show. */ view: (): Loan | undefined => s.loan && view(s.loan),
		/** He saw that it is free (`POST api/loan/seen`): the line goes on every page. Another loan, another end, and one somebody still uses stay. */
		seen(json: Record<string, unknown>): boolean {
			const l = s.loan;
			if (!l?.ended || l.ended.next || l.id !== json.id || l.ended.at !== json.at) return false;
			save({ v: 1, then: [] });
			return true;
		},
		/** `loan {op, session, …}` of the control socket: `cli.mjs turn lend` and `turn back` (loancli.ts), and what a session's own question came to (bossask.ts). */
		reply(request: Request): Promise<Reply> | undefined {
			if (request.cmd !== "loan") return undefined;
			const r = request as Request & Record<string, unknown>, session = typeof r.session === "string" && /^[\w-]{1,200}$/.test(r.session) ? r.session : undefined;
			const answer = async (): Promise<Reply> => {
				if (!session) return { ok: false, error: "loan needs the session" };
				if (r.op === "mine") return { ok: true, text: borrowerText(s, d.head(session), d.now()) ?? "" };
				if (r.op === "back") return { ok: true, text: back(session) };
				if (r.op === "later") return { ok: true, text: later(session, r) };
				if (r.op !== "lend" || typeof r.what !== "string" || typeof r.words !== "string") return { ok: false, error: "loan is lend, later, back or mine" };
				const ask = checkLoan(r.what, typeof r.span === "number" ? r.span : undefined);
				if (typeof ask === "string") return { ok: false, error: ask };
				const row = witness(session, r.words);
				if (typeof row === "string") return { ok: false, error: row };
				const yes = `said:${row.row}`;
				if (s.used?.includes(yes) && ![s.loan, ...s.then].some((l) => l?.yes === yes && !l.ended)) return { ok: false, error: "those words lent you his Mac before, and that loan is over: ask him again" };
				const text = await open({ session }, ask, yes, row.text.slice(0, 300));
				return text ? { ok: true, text } : { ok: false, error: "the sb server does not see your session on intercom" };
			};
			return serial(answer).then((r): Reply => (r.ok ? { ...r, text: say(String(r.text)) } : r), (error: Error) => ({ ok: false, error: error.message }));
		},
	};
}
export type Loans = ReturnType<typeof createLoans>;

export interface StartLoans extends Pick<LoanDeps, "now" | "log" | "alive" | "startedLater" | "push" | "ready"> { slot: Slot; env: NodeJS.ProcessEnv; /** The broker's list. */ sessions(): Promise<Session[]> }
/** The loans of this computer, as the primary server keeps them. */
export const startLoans = ({ slot, env, sessions, ...o }: StartLoans & Partial<Omit<LoanDeps, keyof StartLoans>>) => createLoans({
	stateDir: slot.stateDir, locale: () => localeOf(env, slot.stateDir),
	head: (id) => { const memo: { records?: ReturnType<typeof readRecords> } = {}, head = lineageOf(slot.stateDir, id, memo).at(-1)!; return heirOfRotation(slot.stateDir, memo.records?.find((r) => fileId(r.record.file) === head)?.record.file) ?? head; },
	asleep: (id) => { const r = parkedRoles(slot.stateDir, o.now()).find((r) => r.park.session === id && (!r.park.failed || r.park.byBoss)); return r && { at: r.ended.at, ...(standing(r.park) ? { held: true as const } : {}) }; },
	said: (id, now) => wordsOf(slot, id, now), wake: (id, text) => ((p) => !!p && (p.wake === text || standing(p)))(wakeParked(slot.stateDir, id, text)), banner: macBanner, cli: cliCommand(),
	...o, sessions: async () => (await sessions()).map(liveOf),
});
