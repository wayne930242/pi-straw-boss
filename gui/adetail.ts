import type { Item, Todo } from "../src/items.ts";
import type { BossWait, Net } from "../src/contracts/snapshot.ts";
import { HEAD_KEY } from "../src/headkey.ts";
import { inAde } from "./adelimits.ts";
import { agentOf } from "./agent.ts";
import { plainError } from "./adeerror.ts";
import { goOn, type RestState, restTurns, sortTodos, spanOf, stopId, stopOf } from "./aderest.ts";
import { type Asking, drawIcon, iconSlot, nextMinute, noted, raiserOf, STATES, stateOf, waitsOf } from "./adestate.ts";
import type { SessionPost } from "./answer.ts";
import { waitActions } from "./asks.ts";
import type { Chat } from "./chat.ts";
import type { Went } from "./composer.ts";
import { h } from "./dom.ts";
import { prefs } from "./prefs.ts";
import { m } from "./sentences.ts";
import { waitCard } from "./waitcard.ts";

// What stands at the end of a conversation in ADE (docs/specs/2026-12-24-ade.md, section 4), the one entry the session view calls: the cards of the waits this agent raised (they block nothing), what stopped it (an error, or a turn that ended with work left), and the question it waits on, which is the session's own question panel, moved here.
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
export interface TailState { net?: Net; key?: string; /** The stream is live. */ live: boolean; /** The error it stopped on, while it does nothing. */ fault?: Item; /** The agent itself, and its todos. */ u?: RestState["u"]; todos?: readonly Todo[] | null; /** A message may be sent now. */ ready: boolean; /** It has a terminal to show. */ control: boolean; /** Opens the model picker, when the session offers one. */ model?(): void }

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

/** So many of the todos a stopped one can go on with are named. */
const NAMED = 3;
/** So many stops he has taken note of are kept; an agent's new one takes the place of its last. */
const STOPS = 50;
function noteStop(u: Pick<NonNullable<RestState["u"]>, "key" | "rest">) {
	const id = stopId(u);
	noted.add(id);
	prefs.set("adeStops", [...prefs.get("adeStops").split(" ").filter((x) => x && !x.startsWith(`${u.key}/`)), id].slice(-STOPS).join(" "));
	document.dispatchEvent(new Event("sb-seen")); // main.ts draws the list and the header again
}
const halted = (x: NonNullable<RestState["u"]>, waits: ReadonlyMap<string, Asking>, at: number) => stateOf({ ...x, tower: x.role === "tower" }, waits, at).state === "stopped";

export function mountTail({ chat, ask, home, post, retry, terminal }: TailDeps) {
	const waits = h("div", { class: "ade-waits" }), stop = h("div", { class: "ade-stop" }), halts = h("div", { class: "ade-waits" }), tail = h("div", { class: "ade-tail" }, waits, stop, halts);
	let on = false, drawn = "", now: TailState, clock: ReturnType<typeof setTimeout> | undefined;
	// The question's card is its head (frame 13: the pill of the state table, and how long ago it asked) over the session's panel, which draws into its own root.
	const ico = h("span", { class: "ade-ico", "aria-hidden": "true" }), word = h("b", null), pill = h("span", { class: "ade-is", "data-look": "solid" }, ico, word), when = h("span", { class: "ade-when" }), head = h("header", { class: "ade-asked" }, pill, when), card = h("div", { class: "ade-ask" }, head);
	pill.style.setProperty("--ade-state", `var(${STATES.need.token})`);
	drawIcon(ico, "need");
	function drawAsked(net: Net | undefined, key: string | undefined, waits = net && waitsOf(net, Date.now())) {
		clearTimeout(clock);
		const at = Date.now(), since = key ? waits?.get(key)?.since : undefined;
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
	/** 知道了 was pressed: his place is not lost with the card or the button. It goes to the next card's 知道了, not to a button that sends, since Enter may still be down. */
	function takeNote(x: NonNullable<RestState["u"]>) {
		const mine = tail.contains(document.activeElement);
		noteStop(x), drawStop(now), drawHalts(now);
		if (mine) ([...halts.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.dataset.rest!.endsWith(" ok")) ?? chat.log).focus({ preventScroll: true });
	}
	function drawStop({ net, u, key, fault, ready, control, model }: TailState, waits: ReadonlyMap<string, Asking> | undefined = net && waitsOf(net, Date.now())) {
		const halt = fault && u && waits && halted(u, waits, Date.now()); // the list calls it 停住了: this card takes it out of there too
		const id = `${key}/${fault?.id}`, tried = tries.get(id), sig = fault ? JSON.stringify([id, tried, ready, control, Boolean(model), halt]) : "";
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
		const focus = document.activeElement, held = stop.contains(focus) ? focus!.textContent : undefined;
		stop.replaceChildren(h("section", { class: "ade-error" }, h("b", { class: "ade-tag" }, m.ade_tag_error()), h("h3", null, title), h("p", null, todo), fault.error ? h("p", { class: "ade-raw" }, h("span", null, m.ade_raw()), h("code", null, fault.error)) : null, tried === "unsure" && h("p", { role: "status" }, m.unsure()),
			h("div", { class: "ask-acts" }, ready && tried !== "unsure" && again, ready && model && quiet(m.cmd_model(), model), control && quiet(m.cmd_show_terminal(), terminal), halt && quiet(m.tb_ok(), () => takeNote(now.u!)))));
		if (held) [...stop.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent === held)?.focus({ preventScroll: true });
	}
	/** What each refusal of 請它接著做 said, the cards drawn, and what writes the minutes of each. */
	const notes = new Map<string, string>();
	let shown = "[]", minutes: (() => void)[] = [], turn: ReturnType<typeof setTimeout> | undefined;
	/** One card for each that stopped, the agent or a subagent of it, and only when nothing else here asks for him. */
	function drawHalts({ net, u, todos, fault, live }: TailState, waits: ReadonlyMap<string, Asking> | undefined = net && waitsOf(net, Date.now())) {
		clearTimeout(turn);
		const at = Date.now(), free: NonNullable<RestState["u"]>[] = waits && u && !fault && u.mark !== "working" && !waits.has(u.key) ? [u, ...(u.subs ?? [])] : [];
		const cards = free.filter((x) => halted(x, waits!, at)).map((x) => {
			const kid = x !== u, said = stopOf(x, kid, at);
			return { x, kid, said, can: kid || !todos ? [] : sortTodos(todos, x.rest, at).can.map((t) => t.subject), note: said.waits ? undefined : notes.get(said.id), off: said.waits || !live };
		});
		const due = Math.min(...(fault && u ? [u] : free).map((x) => (x.rest?.why !== "stopped" ? Infinity : Math.min(restTurns(x.rest, at), fault ? Infinity : nextMinute(x.rest.end!, at)))));
		if (due < Infinity) turn = setTimeout(() => on && tail.isConnected && (drawStop(now), drawHalts(now)), due - at); // it stops, or a minute passes, with no snapshot
		(turn as unknown as { unref?(): void } | undefined)?.unref?.();
		const sig = JSON.stringify(cards.map(({ said, x, ...rest }) => [said.id, said.say(""), x.name, rest]));
		if (sig === shown) return minutes.forEach((write) => write()); // the button he is on stays
		(shown = sig), (minutes = []);
		const focus = document.activeElement as HTMLElement | null, held = focus && halts.contains(focus) ? focus.dataset.rest : undefined;
		halts.replaceChildren(...cards.map(({ x, kid, said, can, note, off }) => {
			const ico = iconSlot(), pill = h("span", { class: "ade-is", "data-look": STATES.stopped.loud! }, ico, h("b", null, m.ade_why_stopped())), words = h("p", null), go = h("button", { type: "button", class: "ask-send", "data-rest": said.id }, said.label), ok = h("button", { type: "button", class: "ask-cancel", "data-rest": `${said.id} ok` }, m.tb_ok());
			const write = () => ((text) => void (words.textContent !== text && (words.textContent = text)))(said.say(spanOf(Date.now() - x.rest!.end!)));
			drawIcon(ico, "stopped");
			write(), minutes.push(write);
			go.disabled = off;
			go.onclick = () => void (go.disabled || goOn(post(x.key), said.id, notes, () => on && drawHalts(now)));
			ok.onclick = () => takeNote(x);
			const el = h("section", { class: "ade-error ade-halt" }, h("header", { class: "ade-asked" }, pill), words, can.length > 0 && h("ul", null, ...can.slice(0, NAMED).map((t) => h("li", null, t)), can.length > NAMED && h("li", null, m.ade_why_more({ n: String(can.length - NAMED) }))), !kid && h("p", null, m.ade_stop_reply()), note !== undefined && h("p", { role: "status" }, note), h("div", { class: "ask-acts" }, go, ok));
			el.style.setProperty("--ade-state", `var(${STATES.stopped.token})`);
			return el;
		}));
		if (held) [...halts.querySelectorAll<HTMLElement>("button")].find((b) => b.dataset.rest === held)?.focus({ preventScroll: true });
	}
	return {
		update(s: TailState) {
			now = s;
			if (inAde() !== on) {
				on = !on;
				if (on) (card.append(ask), tail.append(card), chat.tail(tail));
				else (home.before(ask), card.remove(), tail.remove());
			}
			if (!on) return;
			const waits = s.net && waitsOf(s.net, Date.now());
			drawWaits(s.net, s.key, s.live), drawStop(s, waits), drawHalts(s, waits), drawAsked(s.net, s.key, waits);
		},
	};
}
