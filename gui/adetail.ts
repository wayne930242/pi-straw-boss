import type { Item } from "../src/items.ts";
import type { BossWait, Net } from "../src/contracts/snapshot.ts";
import { HEAD_KEY } from "../src/headkey.ts";
import { inAde } from "./adelimits.ts";
import { agentOf } from "./agent.ts";
import { plainError } from "./adeerror.ts";
import { spanOf } from "./aderest.ts";
import { drawIcon, nextMinute, raiserOf, STATES, waitsOf } from "./adestate.ts";
import type { SessionPost } from "./answer.ts";
import { waitActions } from "./asks.ts";
import type { Chat } from "./chat.ts";
import type { Went } from "./composer.ts";
import { h } from "./dom.ts";
import { m } from "./sentences.ts";
import { waitCard } from "./waitcard.ts";

// What stands at the end of a conversation in ADE (docs/specs/2026-12-24-ade.md, section 4), the one entry the session view calls: the cards of the waits this agent raised (they block nothing), what stopped it, and the question it waits on, which is the session's own question panel, moved here.
// The other modes keep the panel above the composer and show no cards.

export interface TailDeps {
	chat: Chat;
	/** The question panel's root, and what it stands before in the other modes. */
	ask: HTMLElement; home: HTMLElement;
	/** Where an answer to a wait of the tower `key` goes. */
	post(key: string): SessionPost;
	/** Sends the message that asks it to go on. */
	retry(): Promise<Went>;
	terminal(): void;
}
export interface TailState { net?: Net; key?: string; /** The stream is live. */ live: boolean; /** The error it stopped on, while it does nothing. */ fault?: Item; /** A message may be sent now. */ ready: boolean; /** It has a terminal to show. */ control: boolean; /** Opens the model picker, when the session offers one. */ model?(): void }

type Raised = { id: string; ws: string; tower: string; wait: BossWait; box: boolean };
/** The open waits for the boss, on whichever tower holds them. */
const openWaits = (net: Net | undefined): Raised[] =>
	[...(net?.bases ?? []).map((b) => ({ ws: b.id, tower: b.tower, box: Boolean(b.box) })), { ws: HEAD_KEY, tower: net?.head, box: false }]
		.flatMap(({ ws, tower, box }) => (tower?.service?.memory?.bossWaits ?? []).flatMap((wait) => (wait.state ? [] : [{ id: `${ws}\u001f${wait.id}`, ws, tower: tower!.key, wait, box }])));
/** The workspaces whose tower's waits are in this snapshot. */
const told = (net: Net) => new Set([...net.bases.flatMap((b) => (b.tower?.service?.memory ? [b.id] : [])), ...(net.head?.service?.memory ? [HEAD_KEY] : [])]);
/** Those that the agent of session `key` raised, in this session or an earlier one. */
export const raisedBy = (net: Net | undefined, key: string | undefined): Raised[] => openWaits(net).filter(({ wait }) => ((from) => key && from && agentOf(from) === agentOf(key))(raiserOf(wait)));

/** The cards of the open waits, by wait. They outlive the conversation they were drawn in: a half-typed reply is still there when the agent goes on in another session, and when he comes back from another agent. */
interface Kept { ws: string; card: ReturnType<typeof waitCard>; /** The tower that holds the wait now. */ tower: string }
const cards = new Map<string, Kept>();
/** The errors whose "Try again" was pressed, by session and entry, and whether it is known to have gone: one press for each, however often the card is drawn again. */
const tries = new Map<string, "sent" | "unsure">();

export function mountTail({ chat, ask, home, post, retry, terminal }: TailDeps) {
	const waits = h("div", { class: "ade-waits" }), stop = h("div", { class: "ade-stop" }), tail = h("div", { class: "ade-tail" }, waits, stop);
	let on = false, drawn = "", now: TailState, clock: ReturnType<typeof setTimeout> | undefined;
	// The question's card is its head (frame 13: the pill of the state table, and how long ago it asked) over the session's panel, which draws into its own root.
	const ico = h("span", { class: "ade-ico", "aria-hidden": "true" }), word = h("b", null), pill = h("span", { class: "ade-is", "data-look": "solid" }, ico, word), when = h("span", { class: "ade-when" }), head = h("header", { class: "ade-asked" }, pill, when), card = h("div", { class: "ade-ask" }, head);
	pill.style.setProperty("--ade-state", `var(${STATES.need.token})`);
	drawIcon(ico, "need");
	function drawAsked(net: Net | undefined, key: string | undefined) {
		clearTimeout(clock);
		const at = Date.now(), since = net && key ? waitsOf(net, at).get(key)?.since : undefined;
		if (word.textContent !== m.ade_tag_answer()) word.textContent = m.ade_tag_answer();
		const say = since === undefined ? "" : at - since < 60_000 ? m.ade_just_now() : m.ade_ago({ span: spanOf(at - since) });
		if (when.textContent !== say) when.textContent = say;
		if (since === undefined) return;
		clock = setTimeout(() => card.isConnected && drawAsked(net, key), nextMinute(since, at) - at);
		(clock as unknown as { unref?(): void } | undefined)?.unref?.(); // a test's process is not held by it
	}
	function drawWaits(net: Net | undefined, key: string | undefined, live: boolean) {
		const open = new Set(openWaits(net).map((r) => r.id)), mine = raisedBy(net, key).filter((r) => !r.wait.answered || cards.has(r.id)); // one he answered elsewhere is no question; one he answered here says so until its tower is done with it
		const known = net && told(net);
		for (const [id, { ws, card }] of cards) {
			if (!mine.some((r) => r.id === id)) card.el.remove();
			if (known?.has(ws) && !open.has(id)) cards.delete(id); // a tower that is not there for a moment is not done with it
		}
		for (const { id, ws, tower, wait, box } of mine) {
			const had = cards.get(id), kept: Kept = had ?? { ws, tower, card: waitCard({ host: "row", open: true, wait, actions: waitActions({ ws, id: wait.id, tower }, (action, body) => post(kept.tower)(action, body)), ...(ws === HEAD_KEY && { head: true }), ...(box && { box }) }) };
			kept.tower = tower;
			if (!had) cards.set(id, kept);
			if (!waits.contains(kept.card.el)) waits.append(kept.card.el);
			kept.card.update(wait, live);
		}
	}
	function drawStop({ key, fault, ready, control, model }: TailState) {
		const id = `${key}/${fault?.id}`, tried = tries.get(id), sig = fault ? JSON.stringify([id, tried, ready, control, Boolean(model)]) : "";
		if (sig === drawn) return; // the button he is on stays
		drawn = sig;
		if (!fault) return stop.replaceChildren();
		const { title, todo } = plainError(fault.error), again = h("button", { type: "button", class: "ask-send" }, m.ade_retry());
		const quiet = (label: string, act: () => void) => Object.assign(h("button", { type: "button", class: "ask-cancel" }, label), { onclick: act });
		again.disabled = Boolean(tried);
		again.onclick = () => {
			(again.disabled = true), tries.set(id, "sent"); // once: the card goes when it works again
			void retry().then((went) => (went === "refused" ? ((again.disabled = false), tries.delete(id)) : tries.set(id, went === "unsure" ? "unsure" : "sent"), on && drawStop(now)));
		};
		stop.replaceChildren(h("section", { class: "ade-error" }, h("b", { class: "ade-tag" }, m.ade_tag_error()), h("h3", null, title), h("p", null, todo), fault.error ? h("p", { class: "ade-raw" }, h("span", null, m.ade_raw()), h("code", null, fault.error)) : null, tried === "unsure" && h("p", { role: "status" }, m.unsure()),
			h("div", { class: "ask-acts" }, ready && tried !== "unsure" && again, ready && model && quiet(m.cmd_model(), model), control && quiet(m.cmd_show_terminal(), terminal))));
	}
	return {
		update(s: TailState) {
			now = s;
			if (inAde() !== on) {
				on = !on;
				if (on) (card.append(ask), tail.append(card), chat.tail(tail));
				else (home.before(ask), card.remove(), tail.remove());
			}
			if (on) (drawWaits(s.net, s.key, s.live), drawStop(s), drawAsked(s.net, s.key));
		},
	};
}
