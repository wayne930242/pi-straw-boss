import { randomBytes } from "node:crypto";
import type { AskOps } from "./askops.ts";
import { type AnswerIn, type AskRecord, GONE_MS, type Judged } from "./askstore.ts";
import { answersText } from "./roundtext.ts";
import { AFTER, type Reply } from "./socket.ts";
import { AT_ONCE, messageId, PACE_MS, RETRY_MS, type Took } from "./tellonce.ts";
import { secretShaped } from "./waitcard.ts";

// The boss's answers to need cards (docs/specs/2026-12-25-auto-alert.md, The answer): one `auto-answer` carries all he marked. Each is judged alone against its card as it stands now, so one that was answered elsewhere fails
// alone. The server then tells each asker once, in one message with all its answers of that submit, quoted from the stored records. Which of them an asker has not heard is written with the answer itself (`told`), so a server
// that restarts goes on, and a message that did not arrive is made again on the server's tick while its asker lives.
//
//   auto-answer {session, name?, subagent?, remote?, answers: [{id, digest, answerId, replies | cancel}]}   → {results: [{id, q?, status, outcome, reason?}], telling: [name]}
//
// `POST api/need/answer` of his page and his paired phone comes in here too (autoround.ts `need`), through a door of its own: who he answered as is the door's word, never the request's.

/** The most one submit may carry: a full round of 36 mains with 12 cards each, so no asker hears one submit in two messages. */
export const ANSWERS_MAX = 500;
/** Who let his answer in: a pane of his (`session`), this computer's page or a paired phone. */
export interface Door { by: AnswerIn["by"]; session?: string }
export interface AnswerDeps {
	now(): number;
	log(event: string, facts: Record<string, string | number | boolean>): void;
	asks(): Pick<AskOps, "store" | "seen"> | undefined;
	/** The session a session's work is in now, after its rotations, as of a reading of the net made at `at`. */
	mover(at?: number): (session: string) => string;
	/** Whether his answer to the card still holds (autoround.ts). */
	holds(card: AskRecord): boolean;
	tell(to: string, text: string, id: string): Promise<Took>;
	cli: string;
	/** Keeps a send in the round's list of open work. */
	track(work: Promise<unknown>): void;
}
type Waiting = AskRecord & { told: NonNullable<AskRecord["told"]> };
/** Whether he typed something that looks like a secret into an answer: it would be stored, and sent to its asker. */
const hides = (replies: unknown) => Array.isArray(replies) && replies.some((x: { note?: unknown; text?: unknown } | null) => [x?.note, x?.text].some((t) => typeof t === "string" && secretShaped(t)));

export function createAnswers(d: AnswerDeps) {
	const flying = new Set<string>(), next = new Map<string, number>(), missed = new Map<string, number>();
	let batchAt = -Infinity;
	const waiting = () => (d.asks()?.store.list() ?? []).filter((r): r is Waiting => r.told?.status === "waiting");

	/** `door`: the boss's own (autoround.ts), or why this is not he. */
	function answer(request: Record<string, unknown>, door: Door | string): Reply {
		const asks = d.asks(), list = request.answers;
		if (typeof door === "string") return { ok: false, error: door };
		if (!asks) return { ok: false, error: "the questions are not kept yet; try again in a moment" };
		if (!Array.isArray(list) || !list.length || list.length > ANSWERS_MAX) return { ok: false, error: `auto-answer takes 1 to ${ANSWERS_MAX} answers` };
		const batch = randomBytes(6).toString("hex"), telling = new Set<string>();
		const results = list.map((raw: unknown) => {
			const a = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>, id = typeof a.id === "string" ? a.id : "", r = asks.store.get(id);
			const judged: Judged = r && hides(a.replies) ? { status: 400, body: { outcome: "refused", code: "secret", reason: `Q${r.n} is not answered: your words look like a secret or a key, and they would be sent to its asker. Answer it again without that.` } }
				: r && r.kind !== "need" ? { status: 403, body: { outcome: "refused", reason: `Q${r.n} is no need card: it is answered where it was asked.` } }
				: a.cancel !== undefined && door.by !== "terminal" ? { status: 400, body: { outcome: "refused", reason: "A card is declined in a terminal of this computer (/boss auto ask), never on the page." } } : asks.store.answer(id, { answerId: a.answerId, digest: a.digest, replies: a.replies, cancel: a.cancel, by: door.by, batch });
			if (judged.status === 200 && r?.state === "open") telling.add(r.asker.name);
			d.log("auto-answer", { ...(r ? { n: r.n } : {}), status: judged.status, via: door.by, ...(door.session ? { by: door.session.slice(0, 8) } : {}) });
			const { ask: _ask, ...body } = judged.body;
			return { id, ...(r ? { q: `Q${r.n}` } : {}), status: judged.status, ...body };
		});
		return { ok: true, results, telling: [...telling], [AFTER]: tick };
	}

	/** The server's look every two seconds, and right after a submit has been answered. */
	function tick(): void {
		const asks = d.asks(), unheard = asks?.store.list().filter((r): r is Waiting => r.told !== undefined && r.told.status !== "delivered") ?? [];
		if (!asks || !unheard.length) return;
		const seen = asks.seen(), moved = d.mover(seen?.at), here = (id: string) => seen?.live.has(id) === true;
		// An asker that was gone and is on the net again hears what still holds.
		for (const r of unheard) if (r.told.status === "gone" && (here(r.asker.session) || here(moved(r.asker.session))) && d.holds(r)) asks.store.told(r.id, { ...r.told, status: "waiting" });
		const all = waiting();
		if (!all.length) return;
		const t = d.now(), groups = new Map<string, Waiting[]>();
		for (const r of all) groups.set(`${r.told.batch} ${r.asker.session}`, [...(groups.get(`${r.told.batch} ${r.asker.session}`) ?? []), r]);
		let free = t - batchAt < PACE_MS ? 0 : AT_ONCE;
		for (const [key, records] of groups) {
			const asker = records[0]!.asker, to = seen?.live.has(asker.session) ? asker.session : moved(asker.session);
			const mark = (told: Partial<Waiting["told"]>) => records.forEach((r) => asks.store.told(r.id, { ...r.told, ...told }));
			if (seen && !seen.live.has(to)) {
				const first = missed.get(to) ?? seen.at;
				missed.set(to, first);
				if (seen.at - first >= GONE_MS) (mark({ status: "gone", at: t }), d.log("auto-answer-untold", { by: asker.session.slice(0, 8), cards: records.length, why: "gone" }));
				continue;
			}
			missed.delete(to);
			if (!free || flying.has(key) || (next.get(key) ?? 0) > t) continue;
			free--;
			batchAt = t;
			flying.add(key);
			const fails = records[0]!.told.fails ?? 0, body = answersText([...records].sort((a, b) => a.n - b.n), d.cli);
			d.track(d.tell(to, body, messageId("answer", records[0]!.told.batch, to, fails, body)).catch((): Took => "unknown").then((took) => {
				flying.delete(key);
				if (took === "delivered") (next.delete(key), mark({ status: "delivered", at: d.now() }));
				else (next.set(key, d.now() + RETRY_MS), took === "failed" && mark({ fails: fails + 1 }));
				d.log("auto-answer-sent", { to: to.slice(0, 8), cards: records.length, took });
			}).catch((error: Error) => d.log("error", { code: "auto-answer", text: error.message.slice(0, 200) })));
		}
	}
	return { answer, tick, /** Whether an asker has yet to hear his answer. */ waiting: () => waiting().length > 0 };
}
