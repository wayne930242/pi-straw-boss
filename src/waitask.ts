import { noteSaid } from "./rules/said.ts";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { asBoss } from "./autoscope.ts";
import type { AutoCollect, Shown } from "./autocollect.ts";
import { type AgentKind, cancelledText, refusedText } from "./autotext.ts";
import type { Here } from "./heremark.ts";
import { terminalOnlyOpts } from "./intercept.ts";
import type { Ask } from "./host.ts";
import { every } from "./lanface.ts";
import { type Locale as Lang, localeOf } from "./locale.ts";
import { syncWaitAnswers } from "./waitledger.ts";
import { rotatedFrom } from "./rotationmarks.ts";
import type { AskRecord } from "./server/askstore.ts";
import type { Kit } from "./state.ts";
import { card, type CardEnd, keyOf, read, tabsOf, waitDrafts, waitUi, type WaitUi } from "./waitcmd.ts";
import { type Listed, pending, pressedWord } from "./waitview.ts";

// `boss_wait_ask` (docs/specs/2026-11-16-wait-cards-flow.md, C): an agent has sb put open wait cards in front of the boss again, in the terminal, one after another. The agent names cards and nothing else: each dialog is the
// card as the tower recorded it, drawn by `card` of waitcmd.ts (the dialog of `/boss wait`) terminal-only, under the boss's mark and the here mark, so only the keys of this computer choose. The press is a session's request
// (`tower-memory` with `via: "ask"`, the hello secret), never a run's token. This amends decision 2 of docs/specs/2026-11-10-wait-cards-tui.md ("a run's model gets no press"): a model now decides when a card is shown, and still
// neither words it nor presses it. The first answer wins everywhere: while a dialog is open the list is read again every 2 s, and a card pressed or resolved elsewhere, or auto mode starting, aborts the dialog through its signal.
// The need cards of the round (`Q<n>`, server/askstore.ts) are questions to the same person: a main is shown those it raised after its wait cards, in the sheet of `/boss auto ask` (autocollect.ts), whose keys and answer path they keep.

export const WAIT_ASK = "boss_wait_ask";
export const WAIT_ASK_DESCRIPTION = "Show wait and need cards (Q) here, never ask_user_question. ids: W<n> or Q<n>, 1–4; omit for all in scope, W first (main, tower: own; head/command: all). No ids in the auto alert collector opens the sheet. Only the boss presses (Q: his phone too); first answer wins. Needs a screen, attended, auto off; tower runs need his last words here. Unanswered (60 s quiet or 5 min): wait 10 min. quote + where: his words about your W or Q and where he said them; command needs verbatim input this turn for another main's.";
export const waitAskParameters = () => Type.Object({
	ids: Type.Optional(Type.Array(Type.String({ pattern: "^[WQ][0-9]+$" }), { minItems: 1, maxItems: 4 })),
	quote: Type.Optional(Type.String()), where: Type.Optional(Type.String()),
});

/** Whose cards a session may have shown: the ones it raised (a main, by its session id), one tower's (a local run, by its workspace), or every tower's (the head's run). */
export type Scope = { kind: "raised"; by: string; /** The sessions that rotated into `by` (rotationmarks.ts): the cards they raised are its own. */ from?: readonly string[] } | { kind: "tower"; workspace: string } | { kind: "all" };
type Reply = { ok: boolean; error?: string; [key: string]: unknown };
export interface WaitAskDeps {
	collect?: AutoCollect;
	lang: Lang;
	scope(): Scope;
	command?(): { by: string; from?: readonly string[]; verify(quote: string): void } | undefined;
	writeBack?(ctx: import("@earendil-works/pi-coding-agent").ExtensionToolContext): Promise<void>;
	/** Why this session may not ask now (not a main, the boss not at this pane), or undefined: checked before anything is read or drawn. */
	refusal(): string | undefined;
	auto: { on(): boolean; since?(): string | undefined; kind?(): AgentKind };
	/** One request of a session to the sb server (the hello secret); never with a run token. */
	ask(request: Record<string, unknown>): Promise<Reply>;
	here: Here;
	now(): number;
	/** Runs `fn` every `ms` until the returned function is called (the look at the list while a dialog is open). */
	every(fn: () => void, ms: number): () => void;
	tell(text: string, level?: "info" | "warning" | "error"): void;
	/** A headless run tells the server which wait card its dialogs show now (undefined: none), before drawing it: Zen then draws that card, not the dialog (docs/specs/2026-11-24-zen-f.md ZF-3). */
	shown?(wait: { workspace: string; id: string } | undefined): Promise<void>;
	/** Where the cards he left unanswered are kept (owncards.ts); the tool's own when absent. */
	left?: Map<string, number>;
	/** The boss answered a card here, in his own words: the witness of a rule (rules/said.ts). */
	said?(text: string, question: string): void;
	/** A card was settled (owncards.ts): the session's rows of open questions are read again. */
	settled?(): Promise<void>;
}
/** Whether the scope's session raised this card, or one that rotated into it. */
export const raisedBy = (scope: Pick<Extract<Scope, { kind: "raised" }>, "by" | "from">, r: Row) => r.wait.card?.from?.id !== undefined && (r.wait.card.from.id === scope.by || (scope.from ?? []).includes(r.wait.card.from.id));
type Row = Listed["rows"][number];
export const LEFT_MS = 10 * 60_000;
export const QUIET_MS = 60_000;
const CAP_MS = 5 * 60_000;
export function watchDialog(schedule: WaitAskDeps['every'], look: () => void) {
	return schedule(look, 2000);
}
const STAYS = "it stays open for the GUI and /boss wait; do not ask it again for 10 minutes.";
const NOT_OPEN: Record<Scope["kind"], string> = { raised: "not an open wait card you raised.", tower: "not an open wait card of your tower.", all: "not an open wait card of any tower." };
const none = async () => [];
/** The need cards a call may show: a main's own, by the sheet (autocollect.ts). A tower's run has none, since the server takes their answer only from a pane where the boss types to a main. */
export interface NeedSheet { cards(): Promise<AskRecord[]>; show(ids: readonly string[], signal?: AbortSignal): Promise<Shown> }
const NEED_STAYS = "it stays open in /boss auto ask; do not ask it again for 10 minutes.", needKey = (c: AskRecord) => `need/${c.id}`;

export function createWaitAsk(d: WaitAskDeps) {
	/** The cards the boss left unanswered here, and when: not drawn again for `LEFT_MS`. */
	const left = d.left ?? new Map<string, number>();
	const kind = () => d.auto.kind?.() ?? "run";

	/**
	 * The boss answered these cards somewhere else (docs/specs/2026-11-07-wait-cards.md, Amendment 2026-12-25): each is ended with his words, and nothing is drawn, so neither auto mode nor a missing screen is in the way. The server
	 * judges whether the session may (waitsettle.ts, needsettle.ts); here a card is only found by its id.
	 */
	const settleCards = async (ids: string[] | undefined, quote: unknown, where: unknown): Promise<{ text: string; details: unknown }> => {
		const scope = d.scope();
		const command = d.command?.();
		if (scope.kind !== "raised" && !command) throw new Error("A tower ends a card of its memory with tower_memory op resolve; quote and where are for the main that raised it");
		if (!ids) throw new Error("ids names the cards his words answer");
		if (typeof quote !== "string" || !quote.trim() || typeof where !== "string" || !where.trim()) throw new Error("quote (the boss's own words) and where (a form, this pane, a message of which main) go together");
		const mine = ids.some((id) => id.startsWith("W")) ? (await read({ ask: d.ask, own: undefined }, undefined, { ask: true })).rows.filter((r) => scope.kind !== "raised" || raisedBy(scope, r)) : [];
		let settled = 0;
		const lines: string[] = [];
		for (const id of ids) {
			if (id.startsWith("Q")) {
				const done = await settleNeed(id, { quote, where }, command);
				settled += Number(done.settled);
				lines.push(`${id}: ${done.line}`);
				continue;
			}
			const found = mine.filter((r) => r.wait.id === id);
			if (found.length !== 1) { lines.push(found.length ? `${id}: two towers keep a card of yours under this id; show them to him with ids alone.` : `${id}: ${NOT_OPEN.raised}`); continue; }
			const row = found[0]!;
			if (row.wait.response) { lines.push(`${id}: answered already: ${row.wait.response.text}`); continue; }
			const foreign = command && !raisedBy(command, row);
			if (foreign) command.verify(quote);
			const r = await d.ask({ cmd: "tower-memory", workspace: row.tower.workspace, json: { op: "settle", id, quote, where, asker: scope.kind === "raised" ? scope.by : command!.by, ...(foreign && { command: true }) }, via: "ask" });
			const why = String((r.body as { reason?: unknown } | undefined)?.reason ?? r.error ?? "the sb server did not answer");
			if (r.ok && r.status === 200) {
				settled++;
				const receipt = r.body as { name?: string; delivery?: string; to?: string };
				lines.push(foreign ? `${id}: settled with his words; ${receipt.name ?? row.wait.card?.from?.name} (${receipt.to}): ${receipt.delivery ?? "unconfirmed"}.` : `${id}: settled with his words; it is off his list, and the tower reads it with its next run.`);
			}
			// A server from before `settle` names the ops it knows.
			else if (/^op is /.test(why)) lines.push(`${id}: not settled, still open: the sb server runs a version from before this. It takes the new one when it restarts; until then he answers it at the card (${WAIT_ASK} with ids alone, or /boss wait), or the tower resolves it.`);
			else lines.push(`${id}: not settled: ${why}`);
		}
		if (settled) await d.settled?.().catch(() => {});
		return { text: lines.join("\n"), details: { settled } };
	};

	/** One need card he answered somewhere else (server/needsettle.ts): the server says whose it is. Another main's needs the command center, which first proves that he typed the words there this turn. */
	const settleNeed = async (id: string, said: { quote: string; where: string }, command: ReturnType<NonNullable<WaitAskDeps["command"]>>): Promise<{ settled: boolean; line: string }> => {
		if (!d.collect) return { settled: false, line: "a need card is settled by the main that asked it, not here." };
		let r: Reply, foreign = false;
		try {
			r = await d.collect.settle(id, said);
			if (!r.ok && r.foreign === true && command) {
				foreign = true;
				command.verify(said.quote);
				r = await d.collect.settle(id, said, true);
			}
		} catch (error) { return { settled: false, line: `not settled: ${(error as Error).message}` }; }
		if (r.ok) return { settled: true, line: foreign ? `settled with his words; the server sends them to ${String(r.name)}.` : `settled with his words; it is off every list and stands as his answer: ${String(r.say)}` };
		if (r.answered === true) return { settled: false, line: `answered already: ${String(r.error)}` };
		if (/^unknown command/.test(String(r.error))) return { settled: false, line: `not settled, still open: the sb server runs a version from before this. It takes the new one when it restarts; until then he answers it in the sheet (${WAIT_ASK} with ids alone, or /boss auto ask) or on the page.` };
		return { settled: false, line: `not settled: ${String(r.error ?? "the sb server did not answer")}` };
	};

	/** The open need cards a call is about, in the order they were asked; `lines` hears of the others. `named`: the `Q<n>` of the call, none for all in scope. */
	const needCards = async (named: string[] | undefined, scope: Scope, sheet: NeedSheet | undefined, lines: string[]): Promise<AskRecord[]> => {
		if (named && !named.length) return [];
		if (!sheet) return (named?.forEach((id) => lines.push(`${id}: a need card is answered in a main's pane or with /boss auto ask, not here.`)), []);
		let open: AskRecord[];
		try { open = (await sheet.cards()).filter((c) => scope.kind !== "raised" || c.asker.session === scope.by || (scope.from ?? []).includes(c.asker.session)); }
		catch (error) { return (lines.push(`Need cards (Q) could not be read: ${(error as Error).message}`), []); }
		for (const id of named ?? []) if (!open.some((c) => `Q${c.n}` === id)) lines.push(`${id}: not an open need card${scope.kind === "raised" ? " you raised" : ""}.`);
		return open.filter((c) => {
			if (named && !named.includes(`Q${c.n}`)) return false;
			const ago = d.now() - (left.get(needKey(c)) ?? Number.NEGATIVE_INFINITY);
			if (ago < LEFT_MS) lines.push(`Q${c.n}: the boss left it unanswered ${Math.floor(ago / 60_000)} min ago; ${NEED_STAYS}`);
			return ago >= LEFT_MS;
		});
	};
	/** Shows them in one sheet, unless the wait cards before them ended the round (`ended`); a line for each, and how many he answered. */
	const showNeeds = async (needs: AskRecord[], sheet: NeedSheet, ended: string | undefined, signal: AbortSignal | undefined, lines: string[], own: boolean): Promise<number> => {
		const leave = (c: AskRecord, why: string) => (left.set(needKey(c), d.now()), lines.push(`Q${c.n}: ${why}; ${NEED_STAYS}`));
		if (ended === "auto mode started") return (needs.forEach((c) => lines.push(`Q${c.n}: not shown (${ended}); it stays open for the boss.`)), 0);
		if (ended) return (needs.forEach((c) => leave(c, `not shown (${ended})`)), 0);
		let out: Shown;
		try { out = await sheet.show(needs.map((c) => c.id), signal); }
		catch (error) { return (needs.forEach((c) => lines.push(`Q${c.n}: not shown: ${(error as Error).message}`)), 0); }
		const open = out.sent.size < needs.length ? await sheet.cards().then((all) => new Set(all.map((c) => c.id)), () => undefined) : undefined;
		for (const c of needs) {
			if (out.sent.has(c.id)) lines.push(`Q${c.n}: answered by the boss; the server sends ${own ? "you" : c.asker.name} his words in a message.`);
			else if (open && !open.has(c.id)) lines.push(`Q${c.n}: answered elsewhere first, or taken back.`);
			else leave(c, out.failed.has(c.id) ? `his answer was not taken (${out.failed.get(c.id)})` : "no answer");
		}
		return out.sent.size;
	};

	return async (params: { ids?: unknown; quote?: unknown; where?: unknown }, signal: AbortSignal | undefined, ctx: { hasUI: boolean; ui: WaitUi; needs?: NeedSheet }): Promise<{ text: string; details: unknown }> => {
		const no = d.refusal();
		if (no) throw new Error(no);
		const ids = params.ids === undefined ? undefined : Array.isArray(params.ids) && params.ids.length >= 1 && params.ids.length <= 4 && params.ids.every((id) => typeof id === "string" && /^[WQ][0-9]+$/.test(id)) ? [...new Set(params.ids as string[])] : null;
		if (ids === null) throw new Error("ids names 1 to 4 wait cards (W and its number) or need cards (Q and its number), or is left out for every open card in your scope");
		if (params.quote !== undefined || params.where !== undefined) return settleCards(ids, params.quote, params.where);
		if (d.auto.on()) throw new Error(refusedText(d.auto.since?.(), WAIT_ASK, kind()));
		if (!ctx.hasUI) throw new Error("This session has no screen (nobody is at a keyboard here), so no card can be shown; the cards stay open for the GUI and /boss wait.");
		const scope = d.scope(), only = scope.kind === "tower" ? scope.workspace : undefined;
		const own = scope.kind === "raised" ? scope : d.command?.(), asker = own?.by;
		// `ask: true`: a device with no boss at it refuses the read, before anything is drawn (waitpress.ts `askRefused`).
		const list = () => read({ ask: d.ask, own: undefined }, only, { ask: true });
		const raised = (r: Row) => scope.kind !== "raised" || raisedBy(scope, r);
		const listed = await list(), mine = listed.rows.filter(raised);
		const name = (r: Row) => (scope.kind === "all" ? `${r.wait.id} (${r.tower.label})` : r.wait.id);
		const lines: string[] = [], queue: Row[] = [];
		const pressedAt: { workspace: string; id: string }[] = [];
		/** A card of the scope: drawn, or said why not (pressed already, or left unanswered a moment ago). */
		const sort = (r: Row) => {
			const ago = d.now() - (left.get(keyOf(r)) ?? Number.NEGATIVE_INFINITY);
			if (!pending(r.wait)) lines.push(`${name(r)}: answered already (${pressedWord("en", r.wait)}); nothing to ask.`);
			else if (ago < LEFT_MS) lines.push(`${name(r)}: the boss left it unanswered ${Math.floor(ago / 60_000)} min ago; ${STAYS}`);
			else queue.push(r);
		};
		// An id names the card of every tower in the scope that has it (the head's scope holds several memories, each with a W1).
		if (!ids) mine.filter((r) => pending(r.wait)).forEach(sort);
		else for (const id of ids.filter((x) => x.startsWith("W"))) {
			const found = mine.filter((r) => r.wait.id === id);
			if (!found.length) lines.push(`${id}: ${NOT_OPEN[scope.kind]}`);
			found.forEach(sort);
		}
		const needs = await needCards(ids?.filter((x) => x.startsWith("Q")), scope, ctx.needs, lines);
		if (!queue.length && !needs.length) return { text: lines.join("\n") || `No open wait card${ctx.needs ? " or need card" : ""} in your scope.`, details: { asked: 0 } };

		const memory = async (workspace: string, json: Record<string, unknown>) => {
			const r = await d.ask({ cmd: "tower-memory", workspace, json: { ...json, ...(asker ? { asker } : {}) }, via: "ask" });
			return { ok: r.ok, ...(typeof r.error === "string" ? { error: r.error } : {}), ...(typeof r.status === "number" ? { status: r.status } : {}), ...(typeof r.body === "object" && r.body !== null ? { body: Object.fromEntries(Object.entries(r.body)) } : {}) };
		};
		let late = false;
		// The round's end settles each held notice (the server holds one longer than a full round of cards). A stop is read after the clear is decided: then the held notice is recovered and sent.
		const settle = async (workspace: string, id: string) => {
			const call = (extra: Record<string, unknown>) => memory(workspace, { op: "wait-notice", id, ...extra }).catch(() => undefined);
			if (signal?.aborted) return void ((await call({}))?.ok === true && (late = true));
			await call({ clear: true });
			cleared.push({ workspace, id });
		};
		const cleared: { workspace: string; id: string }[] = [];
		/** One card's dialog, with the look at the list beside it: how it ended as the result's line, and why the round ends there, if it does. */
		const firstShown = new Map<string, number>(), drafts = waitDrafts(d);
		const show = async (row: Row, remaining: Row[], at: number): Promise<{ line: string; stop?: string } | { tab: number }> => {
			const ac = new AbortController(), id = name(row), key = keyOf(row);
			let cut: { line: string; stop?: string } | undefined, looking = false, opened = d.now(), selecting = false;
			const began = firstShown.get(key) ?? d.now(); firstShown.set(key, began);
			// The 60 s quiet end is the option select's alone (its age restarts when it reopens); a reason, a reply, and the confirm are the boss typing or reading, bounded by `CAP_MS` per card.
			const shown: WaitUi = { select: (...a) => ((selecting = true), (opened = d.now()), ctx.ui.select(...a)), input: (...a) => ((selecting = false), ctx.ui.input(...a)), confirm: (...a) => ((selecting = false), ctx.ui.confirm(...a)) };
			const question = ctx.ui.question;
			if (question) shown.question = async (q, opts) => {
				if (d.auto.on()) return autoStarted(), undefined;
				const activity = (editing: boolean) => { selecting = !editing && !q.confirm; opened = d.now(); };
				activity(!!q.editing); const answer = await question(q, { ...opts, activity });
				return d.auto.on() ? (autoStarted(), undefined) : answer;
			};
			const end = (why: { line: string; stop?: string }) => void (cut ??= why, ac.abort());
			const stopped = () => end({ line: `${id}: not answered (the turn was stopped).`, stop: "the turn was stopped" });
			const autoStarted = () => end({ line: `${id}: ${cancelledText(d.auto.since?.(), WAIT_ASK, kind())}`, stop: "auto mode started" });
			/** The ends that hang on no answer of the server: a read that never returns holds no turn. */
			const limits = () => {
				if (d.auto.on()) return autoStarted();
				// A dialog no key touched for `QUIET_MS` (the boss is not at the screen) ends: the turn is not held for ever, and the tower's events go on. The card stays open.
				if (selecting && d.now() - opened >= QUIET_MS) return (left.set(key, d.now()), end({ line: `${id}: no answer (the dialog stood ${Math.round((d.now() - opened) / 1000)} s with no key); ${STAYS}`, stop: "the dialog stood quiet" }));
				if (d.now() - began >= CAP_MS) return (left.set(key, d.now()), end({ line: `${id}: no answer (the card stood ${Math.round((d.now() - began) / 60_000)} min open); ${STAYS}`, stop: "the dialog stood quiet" }));
			};
			const look = async () => {
				// A server that does not answer changes nothing: the dialog stays, and a press that lost the race is refused by the server.
				const fresh = await list().catch(() => undefined);
				if (!fresh) return;
				const now = fresh.rows.find((r) => keyOf(r) === key);
				if (now && pending(now.wait)) return;
				end({ line: `${id}: answered elsewhere first: ${now ? pressedWord("en", now.wait) : "it is no longer open"}.` });
			};
			if (ctx.ui.question) {
				// A tab may have changed while another one was open. Never draw its cached acts on return.
				const fresh = await list().catch((e: Error) => ({ error: e.message }));
				if ("error" in fresh) return { line: `${id}: ${fresh.error}`, stop: "the list could not be read" };
				const r = fresh.rows.find((v) => keyOf(v) === key && raised(v));
				if (fresh.auto || d.auto.on()) { autoStarted(); return cut!; }
				if (!r || !pending(r.wait)) return { line: `${id}: answered elsewhere first: ${r ? pressedWord("en", r.wait) : "it is no longer open"}.` };
				if (d.now() - began >= CAP_MS) { left.set(key, d.now()); return { line: `${id}: no answer (the card stood ${Math.floor((d.now() - began) / 60_000)} min open); ${STAYS}`, stop: "the dialog stood quiet" }; }
				row = r;
			}
			if (signal?.aborted) stopped();
			signal?.addEventListener("abort", stopped, { once: true });
			await d.shown?.({ workspace: row.tower.workspace, id: row.wait.id }).catch(() => {});
			const unwatch = watchDialog(d.every, () => void (!cut && (limits(), !cut) && !looking && ((looking = true), look().catch(() => {}).finally(() => (looking = false)))));
			try {
				for (;;) {
					const done: CardEnd = await card({ drafts, lang: d.lang, tell: d.tell, ask: q => d.ask(asker ? { ...q, asker } : q), memory, ui: shown, workspaces: none, tabs: none, focus: async () => {} }, listed.auto, row.tower, row.wait, { ask: true, ...(remaining.length > 1 ? { next: true } : {}) }, { ...terminalOnlyOpts(), signal: ac.signal }, question ? tabsOf(remaining, at) : undefined);
					if (done.kind === "pressed") {
						const c = row.wait.card, words = done.json.act === "choose" ? c?.options?.[Number(done.json.option)]?.label : done.json.act === "decline" ? done.json.reason : undefined;
						if (typeof words === "string") d.said?.(words, c?.do ?? row.wait.text);
						const mine = !!own && raisedBy(own, row);
						if (mine) pressedAt.push({ workspace: row.tower.workspace, id: row.wait.id });
						// His yes to a card for his computer: what the server made of it (server/loans.ts).
						const loan = mine && c?.mac && done.json.act === "choose" && Number(done.json.option) === 0 ? String((await d.ask({ cmd: "loan", op: "mine", session: asker }).catch(() => undefined))?.text || "sb recorded no loan of his Mac.") : undefined;
						return { line: `${id}: ${pressedLine(row, done.json, mine)}${loan ? ` ${loan}` : ""}` };
					}
					if (done.kind === "replied") d.said?.(done.text, row.wait.card?.do ?? row.wait.text);
					if (done.kind === "replied") return { line: `${id}: the boss replied to the tower: "${done.text}"${done.marked ? "" : " (the wait was not marked answered: the memory no longer has it as a wait for him)"}` };
					if (done.kind === "refused") return { line: `${id}: ${/already|no longer|not a wait/.test(done.why) ? "answered elsewhere first" : "the press was refused"}: ${done.why}` };
					if (cut) return cut;
					if (done.kind === "tab" && remaining[done.at]) return { tab: done.at };
					if (done.kind === "kept") continue; // a skip or a reply he did not go through with: the same card again
					left.set(key, d.now());
					return done.kind === "next" ? { line: `${id}: no answer (the boss moved to the next card); ${STAYS}` } : { line: `${id}: no answer (Esc); ${STAYS}`, stop: "the boss left the dialog" };
				}
			} finally {
				unwatch();
				await d.shown?.(undefined).catch(() => {});
				signal?.removeEventListener("abort", stopped);
			}
		};
		// The boss's mark outside, the here mark inside it, as `/boss wait`: a pane that cannot be marked draws nothing.
		let ended: string | undefined;
		if (queue.length) await asBoss(() => d.here(async () => { // the mark of a wait card's dialog, which one key answers
			const remaining = [...queue]; let at = 0;
			while (remaining.length) {
				const out = await show(remaining[at]!, remaining, at);
				if ("tab" in out) { at = out.tab; continue; }
				remaining.splice(at, 1); if (at >= remaining.length) at = 0;
				lines.push(out.line);
				if (!out.stop) continue;
				ended = out.stop;
				const auto = out.stop === "auto mode started";
				for (const r of remaining) (auto || left.set(keyOf(r), d.now()), lines.push(`${name(r)}: ${firstShown.has(keyOf(r)) ? "left unanswered" : "not shown"} (${out.stop}); ${auto ? "it stays parked for the boss." : STAYS}`));
				break;
			}
		}, "wait")).finally(drafts.close);
		const answered = needs.length ? await showNeeds(needs, ctx.needs!, ended, signal, lines, scope.kind === "raised") : 0;
		// The raiser that asked is told by this result alone: the server sends it no `wait_card` for its own ask. A turn stopped after the press never gets the result: sb sends the notice then, and drops what it held once the result does come.
		if (asker) {
			for (const p of pressedAt) await settle(p.workspace, p.id);
			// A stop landing during any settle: each card already cleared this round gets its held notice recovered, once.
			if (signal?.aborted) for (const c of cleared) (await memory(c.workspace, { op: "wait-notice", id: c.id, recover: true }).catch(() => undefined))?.ok === true && (late = true);
		}
		const heard = pressedAt.length > 0 && !late, answers = pressedAt.length || answered ? { answered: true } : {};
		// The answer outlives the card. Preserve its own question, not the agent's paraphrase of it.
		const waits = queue.filter(r => lines.some(line => line.startsWith(`${name(r)}: the boss `) || line.startsWith(`${name(r)}: skipped by the boss`))).map(r => ({ card: name(r), do: r.wait.card?.do ?? r.wait.text }));
		return { text: [...lines, ...(heard ? ["This is the boss's answer: no wait_card message follows."] : [])].join("\n"), details: { asked: queue.length + needs.length, ...(late ? {} : answers), ...(waits.length && !late ? {waits} : {}) } };
	};
}

/** What a press that went through says to the agent that asked; `raiser`: the asker raised the card, so this line is its notice. */
function pressedLine(row: Row, json: Record<string, unknown>, raiser: boolean): string {
	const c = row.wait.card, told = "the tower was told.";
	switch (json.act) {
		case "choose": { const o = c?.options?.[Number(json.option)]; return `the boss chose "${o?.label ?? "?"}" (then: ${o?.then ?? "?"}); ${told}`; }
		case "decline": return `skipped by the boss${typeof json.reason === "string" && json.reason ? `: "${json.reason}"` : ""}; ${told} Do not ask again unless something changed.`;
		case "secret": return `the boss is at this computer to enter ${c?.secret?.name ?? "the secret"}: ${raiser ? "call secret_drop now for it, in this session, and tell the tower with call_tower when it is stored." : `${c?.from?.name ?? "the raiser"} was told to call secret_drop now.`}`;
		case "restate": return "the boss asked the tower to record it again as a card.";
		default: return `the boss did it (${c?.do ?? row.wait.text}); ${told}`;
	}
}

type MainAsk = { collect?: AutoCollect; ask?: Ask; here: Here; auto: WaitAskDeps["auto"] } & Pick<WaitAskDeps, "left" | "settled">;
const mainDeps = ({ cfg, s, me, tell, guiDir }: Kit, o: MainAsk): Omit<WaitAskDeps, "scope" | "refusal"> => ({
	said: (text, about) => noteSaid(guiDir, me(), { at: cfg.now(), via: "answer", text, about }),
	collect: o.collect, lang: localeOf(cfg.env, guiDir), auto: o.auto, here: o.here, ...(o.left ? { left: o.left } : {}), ...(o.settled ? { settled: o.settled } : {}), now: cfg.now, every: cfg.face?.every ?? every, tell,
	ask: async (request) => (o.ask ? o.ask(request.cmd === "boss-waits" ? { ...request, history: true } : request, { start: "never" }) : { ok: false, error: "The sb server is not available in this session." }),
});
/** Shows him one card here, whoever raised it: sb's own question about a rule (rules/tool.ts). */
export function cardHere(kit: Kit, o: MainAsk) {
	const { pi, me, guiDir } = kit, over = new AbortController();
	pi.on("session_shutdown", () => over.abort()); // a reload or a new session leaves no dialog waiting
	return async (at: { workspace: string; id: string }, signal: AbortSignal | undefined, ctx: import("@earendil-works/pi-coding-agent").ExtensionContext): Promise<string> =>
		(await createWaitAsk({ ...mainDeps(kit, o), scope: () => ({ kind: "tower", workspace: at.workspace }), command: () => ({ by: me(), from: rotatedFrom(guiDir, me()), verify: () => {} }), refusal: () => undefined })({ ids: [at.id] }, signal ? AbortSignal.any([signal, over.signal]) : over.signal, { hasUI: ctx.hasUI, ui: waitUi(pi, ctx) })).text;
}
/** `boss_wait_ask` of a joined session (tools.ts): only a tab's main agent asks, only the cards it raised, and its own result is the answer (no `wait_card` follows). */
export function mainWaitAsk(kit: Kit, o: MainAsk): void {
	const { pi, s, me, role, guiDir } = kit;
	registerWaitAsk(pi, {
		...mainDeps(kit, o),
		command: () => s.command?.held() ? { by: me(), from: rotatedFrom(guiDir, me()), verify: text => { s.command!.quote(text, true); } } : undefined,
		writeBack: ctx => syncWaitAnswers(kit, o.ask, ctx),
		scope: () => s.command?.held() ? { kind: "all" } : ({ kind: "raised", by: me(), from: rotatedFrom(guiDir, me()) }),
		refusal: () => (role() !== "main" ? "Only a tab's main agent has sb ask the boss its wait cards again (the ones it raised); a chatter's go through its main, and a train's stay with the tower." : s.remoteOrigin ? "A teammate's turn does not ask the boss of this computer." : undefined),
	});
}

/** Registers the tool on a session's pi. */
export function registerWaitAsk(pi: Pick<ExtensionAPI, "registerTool" | "getAllTools" | "events">, d: WaitAskDeps): void {
	const run = createWaitAsk(d);
	pi.registerTool({
		name: WAIT_ASK, label: WAIT_ASK, description: WAIT_ASK_DESCRIPTION, parameters: waitAskParameters(),
		execute: async (_id, params, signal, _update, ctx) => {
			if (params.ids === undefined && params.quote === undefined && params.where === undefined && d.collect && ctx.hasUI && !d.refusal() && !d.auto.on() && d.scope().kind === "raised") {
				const text = await d.collect.open(ctx, true, signal);
				if (text !== undefined) return { content: [{ type: "text", text }], details: { sheet: true } };
			}
			const { collect } = d, needs = collect && { cards: collect.cards, show: (ids: readonly string[], stop?: AbortSignal) => collect.needs(ctx, ids, stop) };
			const { text, details } = await run(params, signal, { hasUI: ctx.hasUI, ui: waitUi(pi, ctx), ...(needs ? { needs } : {}) });
			await d.writeBack?.(ctx);
			return { content: [{ type: "text", text }], details };
		},
	});
}
