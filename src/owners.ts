import { createHash, randomUUID } from "node:crypto";

// Dialog contract v1 (docs/specs/2026-10-18-dialog-answers.md): a package that opens a dialog (its owner) publishes it on pi's event bus
// and takes one answer for it through its own completion path, so the owner decides and nothing reads the screen or sends keys.
// Each adapter maps one owner's events onto the bridge's dialog form and hands it an answer; nothing else in the bridge, the hub, or the
// page knows an owner, so swapping one (another ask_user package, another prefix) means replacing its entry in OWNERS.

export interface Bus { emit(channel: string, data: unknown): void; on(channel: string, handler: (data: unknown) => void): () => void }
/** `localOnly`: the choice acts on this computer (a paired device may still pick it). `hereOnly`: only this computer's own page or terminal may pick it; a paired device sees it and cannot (the link_request approvals of docs/specs/2026-10-25-straw-link.md). */
export interface Choice { label: string; note?: string; localOnly?: true; hereOnly?: true; next?: Next; tagged?: true }
/** Where the choice leaves the user once it is taken: `terminal`, a step in this session's terminal (its prompt waits for Enter); `pane`, a new Herdr pane the choice opened. `tagged` (only with `pane`): the owner marks that pane with the token `sb_answer=<answerId>`, so the server grants that pane and no other (spec: Which pane an answer opened). Hints like `note`, not hashed; the page opens that terminal for an accepted answer (control.ts `then`, gui/ask.ts). */
export type Next = "terminal" | "pane";
const NEXT: readonly unknown[] = ["terminal", "pane"];
/** What an accepted answer leaves the user to do in a terminal, for the page to open: this session's terminal, or the new Herdr pane the answer opened (a grant id, answerpane.ts; null when the pane could not be told from others). Filled by control.ts from the stored dialog's choice, never from the request. */
export type Then = { terminal: true; /** The server holds a one-tap grant for the command the answer put in the prompt (runs.ts): the card's Run may name the answer id. */ run?: true } | { pane: string | null };
/** `confirm`: a ctx.ui.confirm relayed as Yes and No, told apart from a select by its digest. A paired device answers it as this computer's page does (docs/how-it-works.md, Remote; R-F027). */
export interface Select { title: string; choices: Choice[]; copy?: string; confirm?: true }
export interface Option { title: string; description?: string; preview?: true }
export interface Question { question: string; header?: string; multiple: boolean; options: Option[] }
/** secret_drop's masked dialog: what it asks for and where the value goes. Never the value itself. */
export interface Secret { label: string; instructions: string[]; url?: string; destination: string }
/** An open dialog as the bridge relays it: a `select` (labelled choices), `questions` (a questionnaire), or a `secret`; `big` when too long to relay, `busy` while an answer is on its way. */
export interface Dialog { owner: string; id: string; toolCallId?: string; digest: string; select?: Select; questions?: Question[]; secret?: Secret; big?: true; busy?: true; /** The dialog is one of sb's own `/boss` command confirms (a hint, not hashed): auto mode's backstop leaves it to the boss. */ command?: true; cancellable?: true /* the bridge's own word that it takes a cancel; an older bridge sends none */; /** The owner's own word in its `pending` that this dialog takes a cancel (pi-robot-hand 0.8.0); read only for an adapter with `cancelAsked`. */ ownerCancel?: true }
/** What the page may answer, carried on a waiting unit's `pending`. */
export interface Answerable { dialog: string; digest: string; command?: true; select?: Select; questions?: Question[]; twin?: true; cancel?: true }
export const REPLY_BYTES = { text: 8192, note: 2048, all: 12_288 } as const;
/** One question's answer: chosen option indexes, own words, a note. */
export interface Reply { choices?: number[]; text?: string; note?: string }
/** An answer for one dialog: `choice` for a select, one `answers` entry per question, `value` for a secret (the owner's contract takes one, but nothing in this extension sends it: SB-F001). `answerId` is the page's idempotency key. */
export interface Answer { id: string; answerId: string; digest: string; choice?: number; answers?: Reply[]; value?: string; cancel?: true; /** A paired device sent it (a hint the boss question records, docs/specs/2026-11-28-boss-asks.md; not hashed, never a grant). */ remote?: true }
export interface Verdict { accepted: boolean; reason?: string }
/** `closed` without `by` leaves it to the bridge (remote when its answer was taken, else local). */
/** `closed`'s `allow` is the verdict of a gate or an approval that ended with an explicit yes (src/link/gate.ts, approval.ts): the sb server takes an ally run's gated tool call only against one (src/server/allows.ts). */
/** `won`: the answerId that won, when the owner knows it (the boss question: its store's winner); the bridge then tells only that answer accepted (asks-r3-F001). */
export interface Report { open(adapter: OwnerAdapter, d: Dialog): void; closed(id: string, by?: string, allow?: true, won?: string): void }
export interface OwnerAdapter {
	name: string;
	/** The tool whose call opens the dialog; a dialog naming a toolCallId must belong to a call of this tool in flight. */
	tool?: string;
	/** A gate: its dialog asks about whichever tool's call its `toolCallId` names (pi-code's hook confirmation), so it binds to a call in flight of any tool but must name one. */
	gate?: true;
	/** A twin: the same dialog as another owner's, relayed from the wrap of ctx.ui (intercept.ts). It yields to a contract owner's dialog on the same tool call. */
	twin?: true;
	/** The owner takes a cancel for its dialog (`Answer.cancel`) and ends it the way Escape does in the terminal. An owner without one gets no cancel button: nothing is sent, no key, no screen read. */
	cancellable?: true;
	/** The owner says per dialog whether it takes a cancel (`cancellable: true` in its `pending`, `Dialog.ownerCancel`): an older owner says nothing and gets no cancel (#140 task 6). */
	cancelAsked?: true;
	listen(bus: Bus, report: Report): () => void;
	/** Hands one answer to the owner; `done` gets the verdict (synchronously when the owner answers inside its listener). Returns the cleanup. */
	answer(bus: Bus, d: Dialog, a: Answer, done: (v: Verdict) => void): () => void;
	/** Closes the dialog when the tool call is aborted, for an owner that ignores the abort signal. */
	cancel?(bus: Bus, d: Dialog): void;
}

const str = (v: unknown): v is string => typeof v === "string";
export const digestOf = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(["pi-dialog/1", ...parts]), "utf8").digest("hex");
/** Notes, `localOnly`, `hereOnly`, and `copy` are hints and not hashed; a confirm is told apart by the digest, so a relay cannot pass one off as a select. */
export const selectDigest = (s: Select) => digestOf(["select", s.title, s.choices.map((c) => c.label), ...(s.confirm ? ["confirm"] : [])]);
export const secretDigest = (s: Secret) => digestOf(["secret", s.label, s.instructions, s.url ?? null, s.destination]);
export const questionsDigest = (qs: Question[]) => digestOf(["questions", qs.map((q) => [q.question, q.header ?? null, q.multiple, q.options.map((o) => [o.title, o.description ?? null])])]);

/** A contract-v1 select dialog, or undefined (another version or shape: a relay never guesses at one). */
export function selectOf(owner: string, raw: unknown): Dialog | undefined {
	const p = raw as { version?: unknown; id?: unknown; toolCallId?: unknown; digest?: unknown; command?: unknown; select?: { title?: unknown; choices?: unknown; copy?: unknown } };
	const choices = Array.isArray(p?.select?.choices) ? (p.select.choices as Choice[]) : undefined;
	if (p?.version !== 1 || !str(p.id) || p.id.length > 64 || !str(p.digest) || !str(p.select?.title) || !choices?.length || (p.toolCallId !== undefined && !str(p.toolCallId))) return;
	if (!choices.every((c) => str(c?.label) && (c.note === undefined || str(c.note)))) return;
	const select = { title: p.select.title, choices: choices.map((c) => ({ label: c.label, ...(c.note ? { note: c.note } : {}), ...(c.localOnly === true ? { localOnly: true as const } : {}), ...(c.hereOnly === true ? { hereOnly: true as const } : {}), ...(NEXT.includes(c.next) ? { next: c.next as Next } : {}), ...(c.next === "pane" && c.tagged === true ? { tagged: true as const } : {}) })), ...(str(p.select.copy) ? { copy: p.select.copy } : {}), ...((p.select as { confirm?: unknown }).confirm === true ? { confirm: true as const } : {}) };
	return { owner, id: p.id, ...(p.toolCallId ? { toolCallId: p.toolCallId as string } : {}), digest: p.digest, ...(p.command === true ? { command: true as const } : {}), ...((p as { cancellable?: unknown }).cancellable === true ? { ownerCancel: true as const } : {}), select };
}

/** A contract-v1 secret dialog (at most 20 instructions of 2000 characters, a label and destination of 500, a url of 2000), or undefined; one over those limits is left to the terminal, since cutting it would break its digest. It must name its tool call. */
export function secretOf(owner: string, raw: unknown): Dialog | undefined {
	const p = raw as { version?: unknown; id?: unknown; toolCallId?: unknown; digest?: unknown; secret?: { label?: unknown; instructions?: unknown; url?: unknown; destination?: unknown } };
	const s = p?.secret, steps = Array.isArray(s?.instructions) ? (s.instructions as unknown[]) : undefined;
	if (p?.version !== 1 || !str(p.id) || p.id.length > 64 || !str(p.digest) || !str(p.toolCallId) || !str(s?.label) || s.label.length > 500 || !str(s.destination) || s.destination.length > 500) return;
	if (!steps || steps.length > 20 || !steps.every((i) => str(i) && i.length <= 2000) || (s.url !== undefined && (!str(s.url) || s.url.length > 2000))) return;
	return { owner, id: p.id, toolCallId: p.toolCallId, digest: p.digest, secret: { label: s.label, instructions: steps as string[], ...(s.url ? { url: s.url } : {}), destination: s.destination } };
}

/** How a contract-v1 owner's dialog is read from its `pending` payload, and what an answer for it carries. */
interface Shape { parse(owner: string, raw: unknown): Dialog | undefined; body(a: Answer): Record<string, unknown> }
const SELECT_SHAPE: Shape = { parse: selectOf, body: (a) => (a.cancel ? { cancel: true } : { selections: [a.choice] }) };
const SECRET_SHAPE: Shape = { parse: secretOf, body: (a) => ({ value: a.value }) };

/** An owner that speaks contract v1 under `prefix` (pi-robot-hand; pi-mcp-adapter's fork once it emits). */
const contract = (name: string, prefix: string, tool?: string, gate?: true, shape = SELECT_SHAPE, twin?: true, cancellable?: true, cancelAsked?: true): OwnerAdapter => ({
	name, tool, ...(gate ? { gate } : {}), ...(twin ? { twin } : {}), ...(cancellable ? { cancellable } : {}), ...(cancelAsked ? { cancelAsked } : {}),
	listen(bus, report) {
		const self = this, offs = [
			bus.on(`${prefix}:pending`, (raw) => { const d = shape.parse(name, raw); if (d) report.open(self, d); }),
			bus.on(`${prefix}:closed`, (raw) => { const c = raw as { version?: unknown; id?: unknown; by?: unknown; allow?: unknown; answerId?: unknown }; if (c?.version === 1 && str(c.id)) report.closed(c.id, str(c.by) ? c.by : "error", c.allow === true ? true : undefined, str(c.answerId) && c.answerId.length <= 64 ? c.answerId : undefined); }),
		];
		return () => offs.forEach((off) => off());
	},
	answer: (bus, d, a, done) => {
		const off = bus.on(`${prefix}:answer-result`, (raw) => {
			const r = raw as { version?: unknown; id?: unknown; answerId?: unknown; accepted?: unknown; reason?: unknown };
			if (r?.version === 1 && r.id === d.id && r.answerId === a.answerId && typeof r.accepted === "boolean") done({ accepted: r.accepted, ...(str(r.reason) ? { reason: r.reason } : {}) });
		});
		bus.emit(`${prefix}:answer`, { version: 1, id: d.id, answerId: a.answerId, digest: a.digest, ...shape.body(a) });
		return off;
	},
});

// @juicesharp/rpiv-ask-user-question 2.13.9 has its own channel (events.ts): a prompt keyed by toolCallId with the full questions, a strict
// all-or-nothing answer (first answer wins), a verdict per attempt, and `blocked {active: false}` when it ends. It has no dialog id or digest,
// so the adapter mints the id and the bridge's digest check stands in for the owner's. It ignores the tool's abort signal: `cancel` closes it.
const RPIV = "rpiv:ask-user", CODES: Record<string, string> = { not_found: "closed", invalid_payload: "malformed", invalid_answer: "not-allowed", unsupported_host: "not-allowed" };
function questionsOf(raw: unknown): Question[] | undefined {
	if (!Array.isArray(raw) || !raw.length || raw.length > 4) return;
	const qs = raw.map((q): Question | undefined => {
		const options = Array.isArray(q?.options) && q.options.every((o: { label?: unknown; description?: unknown }) => str(o?.label) && (o.description === undefined || str(o.description))) ? (q.options as { label: string; description?: string; hasPreview?: unknown }[]) : undefined;
		return str(q?.question) && (q.header === undefined || str(q.header)) && options ? { question: q.question, ...(q.header ? { header: q.header } : {}), multiple: q.multiSelect === true, options: options.map((o) => ({ title: o.label, ...(o.description ? { description: o.description } : {}), ...(o.hasPreview === true ? { preview: true as const } : {}) })) } : undefined;
	});
	return qs.every(Boolean) ? (qs as Question[]) : undefined;
}
export const rpiv: OwnerAdapter = {
	name: "rpiv", tool: "ask_user_question", cancellable: true,
	listen: (bus, report) => {
		const ids = new Map<string, string>(), offs = [
			bus.on(`${RPIV}:prompt`, (raw) => {
				const p = raw as { toolCallId?: unknown; questions?: unknown }, questions = questionsOf(p?.questions);
				if (!str(p?.toolCallId) || !questions || ids.has(p.toolCallId)) return;
				const id = randomUUID();
				ids.set(p.toolCallId, id);
				report.open(rpiv, { owner: rpiv.name, id, toolCallId: p.toolCallId, digest: questionsDigest(questions), questions });
			}),
			bus.on(`${RPIV}:blocked`, (raw) => {
				const b = raw as { active?: unknown; toolCallId?: unknown }, id = b?.active === false && str(b.toolCallId) ? ids.get(b.toolCallId) : undefined;
				if (id) (ids.delete(b.toolCallId as string), report.closed(id));
			}),
		];
		return () => offs.forEach((off) => off());
	},
	answer: (bus, d, a, done) => {
		if (a.digest !== d.digest || !(a.answers || a.cancel)) return done({ accepted: false, reason: a.answers || a.cancel ? "digest" : "malformed" }), () => {};
		const off = bus.on(`${RPIV}:answer-result`, (raw) => {
			const r = raw as { ok?: unknown; code?: unknown; requestId?: unknown; toolCallId?: unknown };
			if (r?.requestId === a.answerId && r.toolCallId === d.toolCallId) done(r.ok === true ? { accepted: true } : { accepted: false, reason: CODES[String(r.code)] ?? "malformed" });
		});
		bus.emit(`${RPIV}:answer`, a.cancel ? { toolCallId: d.toolCallId, requestId: a.answerId, cancel: true } : { toolCallId: d.toolCallId, requestId: a.answerId, answers: a.answers!.map((r, questionIndex) => ({ questionIndex, ...(r.choices?.length ? { optionIndexes: r.choices } : {}), ...(r.text !== undefined ? { text: r.text } : {}), ...(r.note ? { notes: r.note } : {}) })) });
		return off;
	},
	cancel: (bus, d) => bus.emit(`${RPIV}:answer`, { toolCallId: d.toolCallId, requestId: `cancel-${d.id}`, cancel: true }),
};

/** pi-robot-hand 0.3.2 sends no `next`: its three terminal-bound choices are told by the labels it shows (hand.ts `options`); an owner that sends its own word keeps it. */
const HAND_NEXT: [RegExp, Next][] = [[/^Put it in my prompt\b/, "terminal"], [/^Type it into a new Herdr pane\b/, "pane"], [/^Run it in a new Herdr pane\b/, "pane"]];
const HAND_SHAPE: Shape = { ...SELECT_SHAPE, parse: (owner, raw) => { const d = selectOf(owner, raw); if (d?.select) d.select.choices = d.select.choices.map((c) => (c.next ? c : ((next) => (next ? { ...c, next } : c))(HAND_NEXT.find(([re]) => re.test(c.label))?.[1]))); return d; } };
/** pi-robot-hand 0.8.0 takes a cancel (sent with the dialog's digest) and says so in each `pending`; 0.7.x says nothing and gets none. */
export const robotHand = contract("robot-hand", "robot-hand", "robot_hand", undefined, HAND_SHAPE, undefined, true, true);
/** Whether this dialog takes a cancel: its adapter takes one, and, for an adapter whose owner says so per dialog, the dialog's `pending` said so. */
export const takesCancel = (adapter: Pick<OwnerAdapter, "cancellable" | "cancelAsked">, d: Pick<Dialog, "ownerCancel">): boolean => adapter.cancellable === true && (adapter.cancelAsked !== true || d.ownerCancel === true);
/** pi-robot-hand's secret_drop masked dialog (prefix `robot-hand:secret`): the one owner whose answer carries a secret, which this adapter hands to the owner and nothing else. */
export const secretDrop = contract("robot-hand-secret", "robot-hand:secret", "secret_drop", undefined, SECRET_SHAPE);
/** pi-mcp-adapter's tool approval and project trust (its fork, spec task 4): inert until that package emits. */
export const mcpAdapter = contract("pi-mcp-adapter", "pi-mcp-adapter:dialog");
/** pi-code's hooks extension: its confirmation before a gated tool call (Allow or Deny), whichever tool that is. */
export const piCode = contract("pi-code", "pi-code:dialog", undefined, true);
/** Any extension's ctx.ui.select or ctx.ui.confirm, relayed by the wrap of ctx.ui (intercept.ts) as a gate on the one tool call in flight. */
export const UI_PREFIX = "straw-boss:ui";
export const uiPrompt = contract("pi-ui", UI_PREFIX, undefined, true, SELECT_SHAPE, true, true);
/** The gate of a Straw Link remote turn (src/link/gate.ts): its confirmation before a tool call the allowlist does not cover. A gate and not a twin: it names the call it asks about by toolCallId, and it is the only dialog of that call. */
export const GATE_PREFIX = "straw-link:gate";
export const linkGate = contract("straw-link-gate", GATE_PREFIX, undefined, true, SELECT_SHAPE, undefined, true);
/** The approval dialog of a `link_request` (src/link/approval.ts): owned by the tool whose call it asks about, so only that call in flight can open it. */
export const REQUEST_PREFIX = "straw-link:request";
export const linkRequest = contract("straw-link-request", REQUEST_PREFIX, "link_request", undefined, SELECT_SHAPE, undefined, true);
/** `call_tower`'s boss question (bossask.ts): sb's own questionnaire of one question, its options and the boss's own words, so the page and a paired device answer it as rpiv's; it takes a cancel. Its tool's twin select is dropped. */
export const BOSS_PREFIX = "straw-boss:boss";
const QUESTIONS_SHAPE: Shape = { parse: (owner, raw) => { const p = raw as { version?: unknown; id?: unknown; toolCallId?: unknown; digest?: unknown; questions?: Question[] }; return p?.version === 1 && str(p.id) && p.id.length <= 64 && str(p.digest) && str(p.toolCallId) && Array.isArray(p.questions) && p.questions.every((q) => str(q?.question) && Array.isArray(q.options) && q.options.every((o) => str(o?.title))) ? { owner, id: p.id, toolCallId: p.toolCallId, digest: p.digest, questions: p.questions.map((q) => ({ question: q.question, multiple: false, options: q.options.map((o) => ({ title: o.title })) })) } : undefined; }, body: (a) => ({ ...(a.cancel ? { cancel: true } : { answers: a.answers }), ...(a.remote ? { remote: true } : {}) }) };
export const bossQuestion = contract("sb-boss", BOSS_PREFIX, "call_tower", undefined, QUESTIONS_SHAPE, undefined, true);
export const OWNERS: OwnerAdapter[] = [robotHand, secretDrop, rpiv, mcpAdapter, piCode, uiPrompt, linkGate, linkRequest, bossQuestion];
