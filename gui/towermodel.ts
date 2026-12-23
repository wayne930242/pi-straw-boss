import { HEAD_KEY } from "../src/headkey.ts";
import type { MemoryProposal, MemorySummary, TowerService } from "../src/contracts/snapshot.ts";
import type { Mark } from "../src/netdata.ts";
import { m } from "./sentences.ts";
import { LABEL } from "./unitwords.ts";
import type { Answer } from "./post.ts";
import { waitLine } from "./waits.ts";
import { lastOutcome, towerRows, towerStatus, type Subject, type TowerRow } from "./towerstate.ts";
export type { Act } from "./towerstate.ts";
export interface Row extends TowerRow<string> {}
type Opts = { locale?: "en" | "zh-TW" };
/** The path of a tower's buttons below `api/`: `tower/<workspace>`, or `head` for the head tower's stand-in (`api/tower/@head/…` answers 404, since the head has the one route family `api/head/…`). */
export const towerRoute = (ws: string) => (ws === HEAD_KEY ? "head" : `tower/${encodeURIComponent(ws)}`);
export type Word = (mk: Mark) => string;
export const allyWord = (service: TowerService, o?: Opts) => (service.allyRuns.length === 1 ? m.tower_state_ally({ device: service.allyRuns[0]!.label }, o) : service.allyRuns.length > 1 ? m.ally_runs({ count: service.allyRuns.length }, o) : m.role_ally({}, o));

type Conversation = NonNullable<TowerService["conversation"]>;
const clock = (v: number | string) => new Date(v).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
const minutes = (c: Conversation) => Math.max(1, Math.round(c.idleMs / 60_000));
export const conversationWord = (c: Conversation, o?: Opts) => (c.closing ? m.conv_state_closing({}, o) : (c.idle ? m.conv_state_waiting : m.conv_state_working)({ minutes: minutes(c) }, o));
export function conversationFacts(c: Conversation, o?: Opts): { began: string; why?: string; now: string; cap: string } {
	return {
		began: c.resumed ? m.conv_resumed({ turns: c.turns }, o) : c.why ? m.conv_new_why({ why: c.why }, o) : m.conv_new({}, o),
		...(c.why ? { why: c.why } : {}),
		now: c.closing ? m.conv_closing({}, o) : c.idle && c.idleAt ? m.conv_idle_deadline({ time: clock(c.idleAt) }, o) : m.conv_working({ minutes: minutes(c) }, o),
		cap: m.conv_cap({ time: clock(c.capAt) }, o),
	};
}
export function conversationDivider(r: NonNullable<TowerService["localRuns"]>[number], o?: Opts): { title: string; ended?: string } {
	return { title: (r.resumed ? m.conv_divider_resumed : m.conv_divider_new)({ time: clock(r.startedAt) }, o), ...(r.endedAt ? { ended: [m.conv_ended({ time: clock(r.endedAt) }, o), r.note].filter(Boolean).join(" · ") } : {}) };
}
const STATE = { __proto__: null, held: m.tower_state_held, waking: m.tower_state_waking, closing: m.tower_state_closing, standing: m.mark_standing };
export function towerWord(service: TowerService | undefined, mk: Mark, word: Word, o?: Opts): string {
	const status = towerStatus(service, mk);
	if (!status || typeof status !== "object") return STATE[status]?.({}, o); // a newer server's unknown state has no word
	return status.ally ? allyWord(status.ally, o) : status.conversation ? conversationWord(status.conversation, o) : word(status.mark);
}
export function lastLine(service: TowerService | undefined, o?: Opts): string | undefined {
	const outcome = lastOutcome(service), how = outcome && { crashed: m.tower_last_crashed, timeout: m.tower_last_timeout, quit: m.tower_last_quit }[outcome]({}, o);
	return how && [how, service?.crashes ? m.tower_failures({ count: service.crashes }, o) : ""].filter(Boolean).join(" · ");
}
export const statusLine = (service: TowerService | undefined, mk: Mark, word: Word = k => LABEL[k](), o?: Opts) => [towerWord(service, mk, word, o), lastLine(service, o)].filter(Boolean).join(" · ");
export const queueChip = (service: TowerService | undefined, o?: Opts): string | undefined => (service?.queued ? m.tower_queued({ count: service.queued }, o) : undefined);

const START = "A run could not start: ", UNCHECKED = "The tower could not check the standing pane for a program of yours, so it types nothing there; press Retry when it is free", NOT_AT_SHELL = "The standing pane is not at its own shell: a nested shell or a program runs there. Leave it, then press Retry", NOTHING_TYPED = "The tower types nothing in the standing pane: ", LATE = "An event was parked after two runs crashed with it: ", BACKOFF_WHY: Record<string, (i: Record<string, never>, o?: Opts) => string> = { unclaimed: m.tower_backoff_unclaimed, busy: m.tower_backoff_busy, model: m.tower_backoff_model };
/** A notice the server wrote (English, src/server/runs.ts) in the page's language; one it does not know stays as written. The reasons inside (a path, a Herdr error) are the server's own text. */
function noticeText(n: TowerService["notices"][number], o?: Opts): string {
	if ((n.kind === "settings" || n.kind === "start") && n.text.startsWith(START)) return m.tower_notice_start({ reason: n.text.slice(START.length) }, o);
	if (n.kind === "start" && n.text === UNCHECKED) return m.tower_notice_unchecked({}, o);
	if (n.kind === "start" && n.text === NOT_AT_SHELL) return m.tower_notice_not_at_shell({}, o);
	if (n.kind === "start" && n.text.startsWith(NOTHING_TYPED)) return m.tower_notice_nothing_typed({ reason: n.text.slice(NOTHING_TYPED.length) }, o);
	if (n.kind === "loop" && n.id.startsWith("ally-loop-")) {
		const window = /^(\d+) ally runs for one device crashed or timed out in (\d+) minutes,/.exec(n.text);
		if (window) return m.tower_notice_ally_loop({ runs: window[1]!, minutes: window[2]! }, o);
	}
	if (n.kind === "loop" && n.retryAt === undefined && n.text === "The tower is held after repeated start failures; check the standing pane.") return m.tower_notice_start_hold({}, o);
	if (n.kind === "loop" && n.id === "loop") return n.retryAt === undefined ? m.tower_notice_loop({}, o) : m.tower_notice_retry_at({ time: clock(n.retryAt) }, o);
	if (n.kind === "start" && n.id === "model" && n.retryAt !== undefined && n.provider) return modelNotice(n, n.provider, n.retryAt, o); // the model breaker's (src/server/runroutes.ts)
	if (n.kind === "start" && n.id.startsWith("backoff") && n.retryAt !== undefined) return n.cause === "model-retry" ? m.tower_notice_model_retry({ time: clock(n.retryAt) }, o) : (n.id === "backoff" ? m.tower_notice_backoff : m.tower_notice_backoff_ally)({ why: BACKOFF_WHY[n.cause ?? ""]?.({}, o) ?? n.text, time: clock(n.retryAt), n: String(n.n ?? 1) }, o); // runinfra.ts; a held tower's own retry is the `loop` notice
	if (n.id === "quarantine") {
		const count = /^(\d+) quarantined /.exec(n.text)?.[1]; // server/crashhold.ts showQuarantine
		if (count) return m.tower_notice_quarantine({ count }, o);
		if (n.text.startsWith("Cannot read quarantine count")) return m.tower_notice_quarantine_unread({}, o);
	}
	if (n.kind === "late" && n.text.startsWith(LATE)) return m.tower_notice_late({ what: n.text.slice(LATE.length) }, o);
	return n.text;
}
const MODEL_WHY: Record<string, (i: Record<string, never>, o?: Opts) => string> = { usage: m.tower_model_usage, auth: m.tower_model_auth, other: m.tower_model_other }, MODEL_BLOCKED: Record<string, (i: Record<string, never>, o?: Opts) => string> = { limit: m.tower_model_blocked_limit, usage: m.tower_model_blocked_usage, held: m.tower_model_blocked_held, same: m.tower_model_blocked_same, unknown: m.tower_model_blocked_unknown, format: m.tower_model_blocked_format, ledger: m.tower_model_blocked_ledger };
/** The model breaker's notice (src/server/runroutes.ts): the fallback in use, or a provider held and why its fallback is not used now. */
const modelNotice = (n: TowerService["notices"][number], provider: string, at: number, o?: Opts): string => (n.level === "info" && n.fallback ? m.tower_notice_model_fallback({ model: n.fallback, provider, time: clock(at) }, o) : [m.tower_notice_model_held({ provider: provider === "Pi's default model" ? m.tower_model_default({}, o) : provider, n: String(n.n ?? 1), why: (MODEL_WHY[n.cause ?? ""] ?? m.tower_model_other)({}, o), time: clock(at) }, o), n.fallback && n.blocked && MODEL_BLOCKED[n.blocked] ? m.tower_notice_model_blocked({ model: n.fallback, why: MODEL_BLOCKED[n.blocked]!({}, o) }, o) : ""].filter(Boolean).join(" "));
function rowText(subject: Subject, now: number, o?: Opts): string {
	if (typeof subject === "string") return STATE[subject]({}, o);
	if ("notice" in subject) return noticeText(subject.notice, o);
	if ("wait" in subject) return waitLine(subject.wait, now, o);
	if ("proposal" in subject) return proposalText(subject.proposal, o);
	if ("problem" in subject) return subject.problem;
	const { kind, from, first } = subject.parked;
	return from ? m.tower_parked({ kind, from, first }, o) : m.tower_parked_anon({ kind, first }, o);
}
export function noticeRows(service: TowerService | undefined, o?: Opts, now = Date.now()): Row[] {
	return towerRows(service).map(row => ({ ...row, text: rowText(row.text, now, o) }));
}

export function actionWhy(r: Pick<Answer, "status" | "body">, o?: Opts): string | undefined {
	if (r.status < 400) return undefined;
	if (r.body.reason === "No such parked event") return m.tower_err_no_event({}, o);
	if (r.body.reason?.startsWith("The sb server stands in for no tower")) return m.tower_err_no_tower({}, o);
}
/** Disable until the reply and hold after success. Show failures beside the button. */
export async function guarded(button: { disabled: boolean; textContent: string | null }, note: (text?: string) => void, run: () => Promise<Pick<Answer, "ok" | "status" | "body">>, holdMs = 1200): Promise<void> {
	const label = button.textContent;
	(button.disabled = true), (button.textContent = m.tower_working()), note(undefined);
	try {
		const r = await run();
		if (!r.ok) note(m.tower_action_failed({ reason: actionWhy(r) ?? r.body.reason ?? r.body.error ?? String(r.status) }));
		else if (holdMs) await new Promise((done) => setTimeout(done, holdMs));
	} catch {
		note(m.tower_action_failed({ reason: m.unreachable() }));
	} finally {
		(button.disabled = false), (button.textContent = label);
	}
}

// Tower memory panel: `view` and caps in src/server/towermemory.ts.
export interface MemoryEntry { id: string; kind: "standing" | "decision" | "wait"; text: string; by: "boss" | "run"; via: "gui" | "proposal" | "run"; at: string; for?: "boss" | "agent"; on?: string; state?: "open" | "answered" | "resolved" | "expired"; due?: string; answered?: string; outcome?: string; ended?: string }
export interface MemoryView { rev: number; entries: MemoryEntry[]; proposals: (MemoryProposal & { at: string })[] }
export const MEMORY_CAP = { standing: 12, decision: 24 } as const;
/** The memory in its three lists: standing in the order kept, decisions newest first, waits with the live ones before the ended. */
export function memoryGroups(entries: MemoryEntry[]) {
	const ended = (e: MemoryEntry) => e.state === "resolved" || e.state === "expired";
	return {
		standing: entries.filter((e) => e.kind === "standing"),
		decisions: entries.filter((e) => e.kind === "decision").reverse(),
		waits: entries.filter((e) => e.kind === "wait").sort((a, b) => Number(ended(a)) - Number(ended(b))),
	};
}
export const proposalText = (p: Pick<MemoryProposal, "op" | "kind" | "text" | "target">, o?: Opts): string => (p.op === "retire" ? m.memory_proposal_retire({ id: p.target ?? "", text: p.text }, o) : (p.kind === "standing" ? m.memory_proposal_add_standing : m.memory_proposal_add_decision)({ text: p.text }, o));
export const memoryChip = (s: MemorySummary, o?: Opts) => (s.proposals.length ? m.memory_counts_pending({ standing: s.standing, decisions: s.decisions, waits: s.waits, proposals: s.proposals.length }, o) : m.memory_counts({ standing: s.standing, decisions: s.decisions, waits: s.waits }, o));
/** Where an entry came from, and for a wait its state: an entry is the boss's words or a proposal the boss confirmed, a wait is the tower's own note. */
export function memoryMeta(e: MemoryEntry, o?: Opts): string {
	const from = e.kind === "wait" ? m.memory_by_run_note({}, o) : e.via === "proposal" ? m.memory_by_proposal({}, o) : m.memory_by_boss({}, o);
	const who = e.kind !== "wait" ? undefined : e.for === "boss" ? m.memory_wait_boss({}, o) : m.memory_wait_agent({ who: e.on ?? "" }, o);
	const state = e.state === "answered" ? (e.for === "boss" ? m.memory_wait_answered_boss({}, o) : m.memory_wait_answered({ who: e.on ?? "" }, o)) : e.state === "resolved" ? m.memory_wait_resolved({ outcome: e.outcome ?? "" }, o) : e.state === "expired" ? m.memory_wait_expired({}, o) : undefined;
	return [from, who, state].filter(Boolean).join(" · ");
}
export function memoryWhy(r: Pick<Answer, "status" | "body">, o?: Opts): string {
	return r.body.error === "rev" ? m.memory_rev({}, o) : String(r.body.reason ?? r.body.error ?? r.status);
}
