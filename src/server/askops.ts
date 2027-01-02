import { join } from "node:path";
import { type AskView, ROWS_OLD_MS } from "../asktypes.ts";
import { type Found, type Net, tookMs } from "../net.ts";
import { openCalls } from "../ask.ts";
import { askOf, lends } from "../loanask.ts";
import { STOP_MS } from "../rest.ts";
import { UID } from "../items.ts";
import { successorOf } from "../peertargets.ts";
import { asksOfNet, cardOf, countOn, rowsFor, viewsOf } from "./askmirror.ts";
import { type AnswerBy, type AskQuestion, type AskRecord, type CloseWhy, createAskStore, GONE_MS, type Judged, oneLine } from "./askstore.ts";
import type { Slot } from "./record.ts";
import type { Reply, Request } from "./socket.ts";

// The server's side of the Asks (docs/specs/2026-11-28-boss-asks.md): the store under the slot's asks/, kept in step with every reading of the net (askmirror.ts), the control socket's commands, and the page's
// answer route. Kept out of main.ts.
//
//   ask-open {session, name, ask: {subject, questions, toolCallId?, item?, itemUid?}} a blocking Ask of `call_tower`'s boss question; answers the record
//   ask-answer {id, answerId, digest, replies | cancel, by}                    one answer (`by`: terminal, gui, phone); answers {status, body} as the page's route does
//   ask-get {id}                                                               the record, which an asker looks at while its dialog is open
//   ask-close {id, session, why}                                               the asker ends its own question with no answer (esc, abort, auto)
//   asks-rows {session, idle?, close?}                                         the rows of `straw-boss:ask-rows:v1`, with the age of the reading they are placed by (`ageMs`); idle also asks when the session stopped, close whether its tab may close
//
// `asks-rows` is the one of them that wants a reading of the net, and a busy Mac takes minutes for one: past `WAIT_MS` the rows come from the last reading and the new one goes on for the next question. While no reading ever succeeded it answers
// `unread`. A reading is as old as its beginning, here and at the session (askrows.ts). Nobody is called stopped and no tab closes on an old one, so an idle question and a close check wait for a young one until the reading asked for ends.
//
// A need card (needcard.ts) is in none of them: the rows and the page's views leave it out, and neither `ask-answer` nor the page's route answers it.

/** `FRESH_MS`: how long after its beginning a reading still shows the net as it is. `WAIT_MS`: how long the rows wait (a session asks every 15 s and gives up after 10). `SURE_MS`: the longest wait for a young reading (an idle question or a close check gives up after 30 s). */
const FRESH_MS = ROWS_OLD_MS, WAIT_MS = 2_000, SURE_MS = 20_000, SWEEP_MS = 3600_000, CLOSE_WHY = new Set<CloseWhy>(["esc", "abort", "auto"]), BY = new Set<AnswerBy>(["terminal", "gui", "phone"]);
export interface NetWatch { onRead(cb: (net: Net) => void): () => void; read(): Promise<Net>; lookup(key: string): Found | undefined }
/** `slot`: the server's slot (record.ts), whose own folder holds the store, so two Herdr servers of one account never write one (asks-r2-F003). `openCalls`: the open tool calls of a session file (ask.ts; a test gives its own). */
export interface AskOpsDeps { slot: Pick<Slot, "dir">; now(): number; watch(): NetWatch | undefined; log(event: string, facts: Record<string, string | number | boolean>): void; /** Runs `fn` after `ms` and returns its cancel; a test gives one on a clock it moves. */ timer?(ms: number, fn: () => void): () => void; /** He said yes to a question for his computer. */ lend?(who: { session: string; name: string }, ask: { what: string; span: number }, yes: string): void; openCalls?(file: string): Promise<{ id: string }[] | "cut">; /** Each session that rotated, and the one it rotated to (rotationmarks.ts `rotations`): a need card goes with its asker. */ rotations?(): Map<string, string>; /** Whether a wait card still waits for the boss, read now: a card that ended since the last reading of the net gives no row. */ cardOpen?(card: { workspace: string; id: string }): boolean }

const str = (v: unknown, max: number): string | undefined => (typeof v === "string" && v.trim() && v.length <= max ? v : undefined);
/** The questions of an `ask-open`: one to four, each with up to eight options of one line. */
function questionsOf(raw: unknown): AskQuestion[] | undefined {
	if (!Array.isArray(raw) || !raw.length || raw.length > 4) return;
	const qs = raw.map((q) => (str(q?.question, 600) && Array.isArray(q.options) && q.options.length <= 8 && q.options.every((o: unknown) => str(o, 120)) ? { question: q.question as string, options: q.options as string[] } : undefined));
	return qs.every(Boolean) ? (qs as AskQuestion[]) : undefined;
}

interface Stop { end: number; until: number; current: boolean }
/** A wait can end long after the turn. Allow one minute look and 30 s for delivery then.
 * A missing reading of a live main neither grants a wake nor renews the grace period. */
function stoppedMains(net: Net, at: number, previous?: ReadonlyMap<string, Stop>) {
	const stops = new Map<string, Stop>();
	if (net.auto?.on) return stops;
	for (const base of net.bases) if (!base.box) for (const tab of base.tabs) for (const u of tab.units) {
		if (u.role !== "main" || (u.duty && u.duty !== "coordinator" && u.duty !== "integrator")) continue;
		const r = u.rest, prior = previous?.get(u.key);
		if (r?.why !== "stopped" || r.end === undefined) {
			if (!r && prior) stops.set(u.key, { ...prior, current: false });
			continue;
		}
		const until = prior?.end === r.end ? prior.until : at + 90_000;
		stops.set(u.key, { end: r.end, until, current: true });
		if (until > r.end + STOP_MS) r.nudgeUntil = until;
	}
	return stops;
}

export function startAsks(d: AskOpsDeps) {
	const store = createAskStore(join(d.slot.dir, "asks"), d.now);
	/** `began`: when the reading was begun, which is what it shows; `at`: when it came. */
	let last: { net: Net; at: number; began: number; stops: ReturnType<typeof stoppedMains> } | undefined, off: (() => void) | undefined;
	const seenIn = (net: Net) => asksOfNet(net, { now: d.now(), paneOf: (key) => d.watch()?.lookup(key)?.pane });
	// A blocking Ask whose asker is on the net but whose tool call ended (the asker's close never reached the store): two readings `GONE_MS` apart that found the call no longer open in the session file end it as
	// `asker-ended`; a file not read through says nothing (asks-r2-F002).
	const ended = new Map<string, number>(), callsOf = d.openCalls ?? openCalls;
	let checking = false;
	const orphans = () => {
		if (checking) return;
		checking = true;
		const asking = store.list({ open: true }).filter((r) => r.blocking && r.toolCallId);
		void Promise.all(asking.map(async (r) => {
			const file = d.watch()?.lookup(r.asker.session)?.file, on = file ? await callsOf(file).then((c) => (Array.isArray(c) ? c.some((x) => x.id === r.toolCallId) : undefined), () => undefined) : undefined;
			if (on !== false) return void ended.delete(r.id);
			const first = ended.get(r.id) ?? (ended.set(r.id, d.now()), d.now());
			if (d.now() - first >= GONE_MS && store.get(r.id)?.state === "open") (ended.delete(r.id), store.close(r.id, "asker-ended"), d.log("ask-ended", { n: r.n, why: "call-ended" }));
		})).catch(() => {}).finally(() => void (checking = false));
	};
	const timer = d.timer ?? ((ms: number, fn: () => void) => { const t = setTimeout(fn, ms); t.unref?.(); return () => clearTimeout(t); });
	const young = () => last !== undefined && d.now() - last.began < FRESH_MS;
	/** The questions that wait: a young reading lets them all go, whoever began it, and so does the end of the one asked for here, which may have failed; else each goes when its time is over. */
	const waits = new Set<() => void>(), letGo = () => { for (const go of [...waits]) go(); };
	const wait = (ms: number) => new Promise<void>((resolve) => { const cancel = timer(ms, () => go()), go = () => { waits.delete(go); cancel(); resolve(); }; waits.add(go); });
	const synced = (net: Net) => {
		const at = d.now(), began = at - tookMs(net);
		last = { net, at, began, stops: stoppedMains(net, at, last?.stops) };
		try {
			const seen = seenIn(net);
			let moved: Map<string, string> | undefined; // the role records are read once a reading, and only when a card's asker is not on it
			store.sync(seen.entries, seen.live, seen.place, (id) => successorOf(id, (moved ??= d.rotations?.() ?? new Map()), ""), began);
			orphans();
		} catch (error) {
			d.log("error", { code: "asks", text: oneLine((error as Error).message) });
		}
		if (young()) letGo();
	};
	/** The watch is the GUI host's, built before this: every reading it makes, the page's and the watchdog's, keeps the store in step. */
	const attach = () => (off ??= d.watch()?.onRead(synced));
	attach();
	const sweep = setInterval(() => { try { store.sweep(); } catch { /* the next sweep tries again */ } }, SWEEP_MS);
	sweep.unref?.();
	store.sweep();
	/** The reading asked for here that has not come yet, and the wait all rows share: forty sessions ask, and once it was too long for one the next do not wait again. */
	let reading: Promise<void> | undefined, host: Promise<void> | undefined;
	const begin = (w: NetWatch) => {
		const before = last;
		void w.read().then((net) => { if (last === before) synced(net); }, () => {}).finally(() => { reading = undefined; letGo(); }); // the reading, or a later one, has reached `synced` through the watch
		return wait(WAIT_MS);
	};
	const fresh = async (sure: boolean) => {
		attach();
		if (young()) return;
		const w = d.watch();
		if (!w) return;
		// The page's host reads every 10 s. Its next reading is on its way while the last one came a moment ago: one more for the rows alone would double the readings of a slow Mac.
		if (!sure && !reading && last && d.now() - last.at < FRESH_MS) return (host ??= wait(WAIT_MS).finally(() => void (host = undefined)));
		const rows = (reading ??= begin(w));
		// Others' light readings stand in the same queue and never come here, so only the end of the one asked for tells whether it is young.
		return sure ? wait(SURE_MS) : rows;
	};
	/** The open Asks now, listed once for the questions one reading or one timer lets go together: each wait card is a file read, and forty sessions of them in a row held up the socket. */
	let listed: AskRecord[] | undefined;
	const openNow = () => {
		if (!listed) (listed = store.list({ open: true }).filter((r) => ((card) => !card || (d.cardOpen?.(card) ?? true))(cardOf(r))), queueMicrotask(() => void (listed = undefined)));
		return listed;
	};
	/** An answer by one of the doors of a question that blocks; a need card has its own. */
	const judge = (id: string, a: Parameters<typeof store.answer>[1]): Judged => {
		const r = store.get(id);
		if (r?.kind === "need") return { status: 403, body: { outcome: "refused", code: "owner", reason: `Q${r.n} is a need card: the boss answers it in the list of the round.` } };
		const judged = store.answer(id, a);
		// His yes lends his computer (loans.ts), whichever door took it; a resent answer finds the question ended.
		if (judged.status === 200 && r?.mac && r.state === "open" && store.get(id)?.answer?.replies?.[0]?.choices?.[0] === 0) d.lend?.(r.asker, r.mac, `ask:${id}`);
		return judged;
	};
	/** The page's answer route (`POST api/asks/<id>/answer`): this computer's page is `gui`, a paired device `phone`. */
	const answer = (id: string, json: Record<string, unknown>, remote: boolean): Judged => judge(id, { answerId: json.answerId, digest: json.digest, replies: json.replies, cancel: json.cancel, by: remote ? "phone" : "gui" });
	return {
		store,
		answer,
		/** Who the last reading of the net shows, and when it began; undefined before the first. */
		seen: () => last && { at: last.began, ...(({ live, place }) => ({ live, place }))(seenIn(last.net)) },
		/** The open Asks as the page draws them, from the reading just made. */
		view: (net: Net): AskView[] => ((views) => (countOn(net, views), views))(viewsOf(store.list({ open: true }), net)),
		stop: () => (clearInterval(sweep), off?.()),
		/** The Asks' commands; undefined for a command that is not theirs. */
		reply(request: Request): Promise<Reply> | undefined {
			const r = request as Request & Record<string, unknown>, id = str(r.id, 64);
			switch (request.cmd) {
				case "ask-open": {
					const ask = (r.ask ?? {}) as Record<string, unknown>, session = str(r.session, 128), questions = questionsOf(ask.questions), item = Number.isSafeInteger(ask.item) && (ask.item as number) > 0 ? (ask.item as number) : undefined;
					if (!session || !questions) return Promise.resolve({ ok: false, error: "ask-open needs a session and one to four questions of up to eight options" });
					const mac = ask.mac === undefined ? undefined : askOf(ask.mac);
					if (typeof mac === "string") return Promise.resolve({ ok: false, error: mac });
					if (mac && !(questions.length === 1 && lends(questions[0]!.options[0]))) return Promise.resolve({ ok: false, error: "a question for his Mac has sb's own option that lends it first" });
					const place = last ? seenIn(last.net).place(session) : undefined; // the net's name and place of the session, when the last reading has it
					const rec = store.open({ kind: "boss", asker: { session, name: str(r.name, 128) ?? session.slice(0, 8), ...place }, subject: str(ask.subject, 2000) ?? questions[0]!.question, questions, ...(str(ask.toolCallId, 128) ? { toolCallId: ask.toolCallId as string } : {}), ...(item ? { item: { session, id: item, ...(typeof ask.itemUid === "string" && UID.test(ask.itemUid) && { uid: ask.itemUid }) } } : {}), ...(mac ? { mac } : {}) });
					d.log("ask-open", { n: rec.n, kind: rec.kind });
					return Promise.resolve({ ok: true, ask: rec });
				}
				case "ask-answer": {
					if (!id || !BY.has(r.by as AnswerBy)) return Promise.resolve({ ok: false, error: "ask-answer needs an id and by (terminal, gui, or phone)" });
					const judged = judge(id, { answerId: r.answerId, digest: r.digest, replies: r.replies, cancel: r.cancel, by: r.by as Exclude<AnswerBy, "owner"> });
					if (judged.status === 200) d.log("ask-answer", { id: id.slice(0, 8), by: String(r.by) });
					return Promise.resolve({ ok: true, status: judged.status, body: judged.body });
				}
				case "ask-get": {
					const rec = id ? store.get(id) : undefined;
					return Promise.resolve(rec ? { ok: true, ask: rec } : { ok: false, error: "not_found" });
				}
				case "ask-close": {
					const rec: AskRecord | undefined = id ? store.get(id) : undefined;
					if (!rec || !rec.blocking || rec.asker.session !== r.session || !CLOSE_WHY.has(r.why as CloseWhy)) return Promise.resolve({ ok: false, error: "ask-close is the asker's own, for its blocking Ask, with why esc, abort, or auto" });
					return Promise.resolve({ ok: true, ask: store.close(rec.id, r.why as CloseWhy) });
				}
				case "asks-rows": {
					const session = str(r.session, 128);
					if (!session) return Promise.resolve({ ok: false, error: "asks-rows needs a session" });
					return fresh(r.idle === true || r.close === true).then((): Reply => {
						if (!last) return { ok: false, unread: true, error: "the sb server has not read the net yet, so it cannot say what waits; ask again in a moment" };
						const rows = rowsFor(openNow(), last.net, session), ageMs = Math.max(0, d.now() - last.began);
						// A failed or slow read can give back old rows, never permission to wake. A direct Ask can post between readings.
						const stop = r.idle === true && ageMs < FRESH_MS && !rows.some(row => row.mine) && last.stops.get(session);
						return { ok: true, rows, ageMs, ...(stop && stop.current && { stopped: stop.end }) };
					});
				}
				default:
					return undefined;
			}
		},
	};
}
export type AskOps = ReturnType<typeof startAsks>;
