import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AskRowV1 } from "./asktypes.ts";
import type { Dialogs } from "./opendialogs.ts";
import type { Ask } from "./host.ts";
import { ARM_MESSAGE, idleClock } from "./idlewake.ts";
import { OWN_CARDS_ANSWERED, OWN_CARDS_IDLE } from "./moments.ts";
import { waitsInQueue } from "./queued.ts";
import { rotatedFrom } from "./rotationmarks.ts";
import { commandOwner } from './seat.ts';
import type { Kit } from "./state.ts";
import { offerWaitItem, registerWaitAnswers } from "./waitledger.ts";
import { keyOf, read } from "./waitcmd.ts";
import { LEFT_MS, raisedBy, type Scope, WAIT_ASK } from "./waitask.ts";
import { type Listed, pending } from "./waitview.ts";

// A session's own open wait cards (docs/specs/2026-11-07-wait-cards.md, Amendment 2026-12-25): the one place that knows them. An answer the boss gives anywhere but on the card reaches only this session, so sb says here which of
// its cards still wait: after each answer of his (AC4), when the wait of a todo with an open card changes (AC4), and once per idle period while he is at the computer (AC5). `board_read` lists them too (AC6). It reads and says;
// only `boss_wait_ask` settles or shows a card.

export const CARDS_MESSAGE = "straw-boss-cards";
export const CARDS_IDLE_MS = 3 * 60_000;
/** An answer waits this long for the server's list, then goes on without the line. */
const READ_MS = 1500;
/** The tools whose result is the boss's answer; `call_tower` only when its boss question was answered here. */
const ANSWER_TOOLS = new Set(["ask_user_question", "ask_user", "question"]);
/** pi-better-show's messages: a form he sent, a passage he commented, a document he edited. */
const FORM = "better-show";
/** sb's own idle messages: the turn one starts is no new work, so it opens no new idle period here and takes back no close he asked for (parkmain.ts). */
export const OWN_WAKES: ReadonlySet<string> = new Set([CARDS_MESSAGE, "straw-boss-wrap", ARM_MESSAGE, "straw-boss-claims"]);

type Row = Listed["rows"][number];
export interface OwnCardsDeps {
	ask?: Ask;
	/** A person sits at this device. */
	attended(): boolean;
	/** The turn is a teammate's. */
	remote(): boolean;
	/** The open questions of this computer as the last look had them (askrows.ts), which name the todo a card blocks; undefined when no server answered lately. */
	rows(): AskRowV1[] | undefined;
	/** The dialogs open in this session (opendialogs.ts): the idle message waits for them. */
	dialogs: Pick<Dialogs, "open">;
	/** The rows are read again now, so a line that ended goes at once. */
	refresh(): Promise<void>;
	/** The idle clocks of the other wakes: the turn this one starts is no new work. */
	ownWake(): void;
}

export function createOwnCards(kit: Kit, d: OwnCardsDeps) {
	const { pi, cfg, s, me, role, guiDir } = kit;
	registerWaitAnswers(kit, d.ask, d.remote);
	/** The cards he left unanswered in this session's dialog, and when: `boss_wait_ask` writes it, and the idle check keeps to it. */
	const left = new Map<string, number>();
	const clock = idleClock(cfg.now, CARDS_IDLE_MS);
	const scope = (): Extract<Scope, { kind: "raised" }> => ({ kind: "raised", by: me(), from: rotatedFrom(guiDir, me()) });
	const mine = () => role() === "main" && !s.isTrain && !s.isTower && !s.stopped && Boolean(me()) && !s.remoteOrigin && !d.remote();
	const ask = async (request: Record<string, unknown>) => (d.ask ? await d.ask(request, { start: "never" }) : { ok: false, error: "The sb server is not available in this session." });
	/** The cards this session raised that no press has ended yet; none when the server does not say. */
	const list = async (): Promise<Row[]> => {
		if (!mine() || !d.ask) return [];
		const who = scope();
		return (await read({ ask, own: undefined }, undefined)).rows.filter((r) => raisedBy(who, r) && pending(r.wait));
	};
	/** The sessions that rotated into this one, read once: their marks are written before it first stands idle. */
	let before: { me: string; ids: string[] } | undefined;
	/** Whether the last rows rule out a card of this session, so the server need not be asked. A predecessor's card stands under its tower there, since no session of the net raised it. */
	const none = (): boolean => {
		const cards = d.rows()?.filter((r) => r.wait !== undefined);
		if (!cards || cards.some((r) => r.mine)) return false;
		return !cards.length || !(before?.me === me() ? before.ids : rotatedFrom(guiDir, me())).length;
	};
	/** Those he has not answered in the card's own box either; bounded, since a turn waits for it. */
	const open = async (): Promise<Row[]> => {
		if (none()) return [];
		let timer: ReturnType<typeof setTimeout> | undefined;
		const late = new Promise<Row[]>((done) => void ((timer = setTimeout(() => done([]), READ_MS)), timer.unref?.()));
		try { return (await Promise.race([list(), late])).filter((r) => r.wait.state === "open"); } catch { return []; } finally { clearTimeout(timer); }
	};
	const names = (rows: Row[]) => rows.map((r) => `${r.wait.id} «${(r.wait.card?.do ?? r.wait.text).replace(/\s+/g, " ").slice(0, 100)}»`).join(", ");
	const answered = async (only?: string) => {
		if (!mine() || !d.attended()) return undefined;
		const rows = (await open()).filter((r) => only === undefined || r.wait.id === only);
		return rows.length ? OWN_CARDS_ANSWERED(names(rows), only !== undefined) : undefined;
	};
	const steer = () => void answered().then((text) => { if (text) pi.sendMessage({ customType: CARDS_MESSAGE, content: text, display: false }, { deliverAs: "steer" }); }).catch(() => {});

	// His own message or form: one that starts a turn gets the line with it, one that comes while a turn runs is followed by it.
	let typed = false, opened: string | undefined;
	pi.on("input", (e, ctx) => {
		if (e.source !== "interactive" && e.source !== "rpc") return;
		if (ctx.isIdle()) typed = true;
		else steer();
	});
	pi.on("before_agent_start", async (e) => {
		const m = e.messageType === "custom" ? (e as { message?: { customType?: string; content?: unknown } }).message : undefined, form = m?.customType === FORM;
		if (m?.customType !== undefined && OWN_WAKES.has(m.customType)) clock.ownTurn();
		const his = form || (e.messageType !== "custom" && typed);
		typed = false;
		opened = form ? JSON.stringify(m!.content) : undefined;
		const text = his ? await answered() : undefined;
		return text ? { message: { customType: CARDS_MESSAGE, content: text, display: false } } : undefined;
	});
	pi.on("message_end", (e) => {
		const m = e.message as { role?: string; customType?: string; content?: unknown };
		if (m.role !== "custom" || m.customType !== FORM) return;
		// The form that started this turn had its line with it.
		if (opened !== undefined && opened === JSON.stringify(m.content)) return void (opened = undefined);
		steer();
	});
	pi.on("tool_result", async (e) => {
		if (e.isError) return;
		const input = (e.input ?? {}) as Record<string, unknown>;
		const his = ANSWER_TOOLS.has(e.toolName) ? (e.details as { cancelled?: boolean } | undefined)?.cancelled !== true : e.toolName === "call_tower" && (e.details as { boss?: unknown } | undefined)?.boss === "answered";
		// The card on the todo whose wait changes: the rows name it by the todo's id here.
		const card = e.toolName === "todo" && input.action === "update" && (Object.hasOwn(input, "waitsOn") || Object.hasOwn((input.metadata ?? {}) as object, "waitsOn")) ? d.rows()?.find((r) => r.wait !== undefined && r.item?.session === me() && r.item.id === input.id)?.wait : undefined;
		if (!his && card === undefined) return;
		const text = await answered(card);
		return text ? { content: [...e.content, { type: "text" as const, text }] } : undefined;
	});
	pi.on("agent_start", () => clock.start());
	pi.on("agent_settled", () => clock.settle());

	const drafting = () => { try { return !!s.ui?.getEditorText().trim(); } catch { return false; } };
	return {
		left, list, scope,
		/** A card was settled here: the todo list's line goes now, not at the next look. */
		settled: () => d.refresh(),
		/** For `board_read` (AC6). */
		async rows(): Promise<Record<string, unknown>[]> {
			const rows = await list().catch((): Row[] => []);
			return rows.map((r) => ({ card: r.wait.id, ...((item) => item ? { item } : {})(offerWaitItem(kit, r, rows)), for: "boss", type: r.wait.card?.type ?? "text", do: r.wait.card?.do ?? r.wait.text, since: r.wait.at, state: r.wait.state, tower: r.tower.label, settle: `${WAIT_ASK} {ids: ["${r.wait.id}"], quote, where} once he has answered` }));
		},
		/** The minute's look: one message per idle period while he is here and a card of this session waits. */
		async idle(ctx: ExtensionContext): Promise<boolean> {
			const free = () => clock.due(s.autoOn()) && mine() && s.hasUI && d.attended() && !s.closing && ctx.isIdle() && !ctx.hasPendingMessages() && !drafting() && !d.dialogs.open();
			if (!free() || waitsInQueue(guiDir, me(), s.file, cfg.now())) return false; // it waits in a queue, so it is not idle (queued.ts)
			if (before?.me !== me()) before = { me: me(), ids: rotatedFrom(guiDir, me()) };
			const rows = (await open()).filter((r) => cfg.now() - (left.get(keyOf(r)) ?? Number.NEGATIVE_INFINITY) >= LEFT_MS);
			if (!rows.length || !free()) return false;
			clock.sent();
			d.ownWake();
			const hint = rows.length === 1 && !s.command?.held() && commandOwner(guiDir, cfg.now(), true)
				? ` If this card is your only wait and nothing else needs you here, you may instead call boss_wrap {park:{until:ISO,why:"waiting for the boss",boss:{need:"what he should give, in his language",card:"${rows[0]!.wait.id}"}}}.` : '';
			pi.sendMessage({ customType: CARDS_MESSAGE, content: OWN_CARDS_IDLE(names(rows), rows.slice(0, 4).map((r) => r.wait.id)) + hint, display: true }, { triggerTurn: true });
			return true;
		},
	};
}
export type OwnCards = ReturnType<typeof createOwnCards>;
