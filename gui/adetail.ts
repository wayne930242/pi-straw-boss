import type { Item } from "../src/items.ts";
import type { BossWait, Net } from "../src/contracts/snapshot.ts";
import { HEAD_KEY } from "../src/headkey.ts";
import { inAde } from "./adelimits.ts";
import { agentOf } from "./agent.ts";
import { plainError } from "./adeerror.ts";
import type { SessionPost } from "./answer.ts";
import { waitActions } from "./asks.ts";
import type { Chat } from "./chat.ts";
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
	/** Sends the message that asks it to go on; false when it did not go. */
	retry(): Promise<boolean>;
	terminal(): void;
}
export interface TailState { net?: Net; key?: string; /** The stream is live. */ live: boolean; /** The error it stopped on, while it does nothing. */ fault?: Item; /** A message may be sent now. */ ready: boolean; /** It has a terminal to show. */ control: boolean; /** Opens the model picker, when the session offers one. */ model?(): void }

type Raised = { id: string; ws: string; tower: string; wait: BossWait; box: boolean };
/** The open waits for the boss that the agent of session `key` raised, in this session or an earlier one, on whichever tower holds them. */
export const raisedBy = (net: Net | undefined, key: string | undefined): Raised[] =>
	[...(net?.bases ?? []).map((b) => ({ ws: b.id, tower: b.tower, box: Boolean(b.box) })), { ws: HEAD_KEY, tower: net?.head, box: false }]
		.flatMap(({ ws, tower, box }) => (tower?.service?.memory?.bossWaits ?? []).flatMap((wait) => (((from) => key && from && !wait.state && agentOf(from) === agentOf(key))(wait.card?.from?.key) ? [{ id: `${ws}\u001f${wait.id}`, ws, tower: tower!.key, wait, box }] : [])));

export function mountTail({ chat, ask, home, post, retry, terminal }: TailDeps) {
	const waits = h("div", { class: "ade-waits" }), stop = h("div", { class: "ade-stop" }), tail = h("div", { class: "ade-tail" }, waits, stop), cards = new Map<string, ReturnType<typeof waitCard>>();
	let on = false, drawn = "";
	ask.dataset.tag = m.ade_tag_answer(); // drawn in ADE only (adetalk.css)
	function drawWaits(net: Net | undefined, key: string | undefined, live: boolean) {
		const now = raisedBy(net, key).filter((r) => !r.wait.answered || cards.has(r.id)); // one he answered elsewhere is no question; one he answered here says so until its tower is done with it
		for (const [id, card] of cards) if (!now.some((r) => r.id === id)) (card.el.remove(), cards.delete(id));
		for (const { id, ws, tower, wait, box } of now) {
			const had = cards.get(id), card = had ?? waitCard({ host: "row", open: true, wait, actions: waitActions({ ws, id: wait.id, tower }, post(tower)), ...(ws === HEAD_KEY && { head: true }), ...(box && { box }) });
			if (!had) (cards.set(id, card), waits.append(card.el));
			card.update(wait, live);
		}
	}
	function drawStop({ fault, ready, control, model }: TailState) {
		const sig = fault ? JSON.stringify([fault.id, ready, control, Boolean(model)]) : "";
		if (sig === drawn) return; // the button he is on stays
		drawn = sig;
		if (!fault) return stop.replaceChildren();
		const { title, todo } = plainError(fault.error), again = h("button", { type: "button", class: "ask-send" }, m.ade_retry());
		const quiet = (label: string, act: () => void) => Object.assign(h("button", { type: "button", class: "ask-cancel" }, label), { onclick: act });
		again.onclick = () => ((again.disabled = true), void retry().then((went) => (again.disabled = went))); // once: the card goes when it works again
		stop.replaceChildren(h("section", { class: "ade-error" }, h("b", { class: "ade-tag" }, m.ade_tag_error()), h("h3", null, title), h("p", null, todo), fault.error ? h("p", { class: "ade-raw" }, h("span", null, m.ade_raw()), h("code", null, fault.error)) : null,
			h("div", { class: "ask-acts" }, ready && again, ready && model && quiet(m.cmd_model(), model), control && quiet(m.cmd_show_terminal(), terminal))));
	}
	return {
		update(s: TailState) {
			if (inAde() !== on) {
				on = !on;
				if (on) (tail.append(ask), chat.tail(tail));
				else (home.before(ask), tail.remove());
			}
			if (on) (drawWaits(s.net, s.key, s.live), drawStop(s));
		},
	};
}
