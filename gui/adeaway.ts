import type { Net } from "../src/contracts/snapshot.ts";
import { putFacts, stateOf } from "./adestate.ts";
import { post } from "./post.ts";
import { choose } from "./quit.ts";
import { draftOf, joinDraft, liftDraft } from "./composer.ts";
import { h } from "./dom.ts";
import type { Answer } from "./post.ts";
import { m } from "./sentences.ts";
import { refusalText } from "./termwords.ts";
import { pauseSays } from "./pausewords.ts";

// A main sb put away, or a tab that closed by itself (docs/specs/2026-12-26-wait-parking.md, "The list"), on ADE's page: its conversation is read as any that ended, and where the message box would stand its foot says what it waits for and wakes it.

type Away = NonNullable<Net["away"]>;
export type Put = Away["rows"][number] | Away["closed"][number];
export const putAway = (net: Net | undefined, key: string | undefined): Put | undefined => net?.away && [...net.away.needs, ...net.away.rows, ...net.away.closed].find((r) => r.session === key);

/** What he pressed, by the session and the time it was put away: "" is asked, anything else why it did not go. */
const asked = new Map<string, string>();
/** What he types is the session's draft: words he had begun, or could not send because its tab was closing, are here, and in its message box once it is open again. */
const keep = (key: string, words: string) => (liftDraft(key), words && joinDraft(key, words));
let shown: { id: string; el: HTMLElement; say: HTMLElement; box: HTMLTextAreaElement; go: HTMLButtonElement; stay: HTMLButtonElement } | undefined;

const idOf = (p: Put) => `${p.session}/${p.kind === "closed" ? p.at : p.since}`;
/** It is on its way: what he pressed has gone, or the server says so. */
const waking = (p: Put, told = asked.get(idOf(p))) => (told === "" ? !(p.kind === "parked" && p.status === "failed") : p.kind === "parked" && p.status === "wake");
/** `board/wake`, from the foot or the menu. A refusal is kept for the foot to say. */
export function wake(p: Put, text: string, send: (path: string, body: Record<string, unknown>) => Promise<Answer> = post): Promise<Answer> {
	const id = idOf(p);
	asked.set(id, "");
	return send("board/wake", { session: p.session, ...(text ? { text } : {}) }).catch((): Answer => ({ ok: false, status: 0, body: {} })).then(async (r) => (r.ok || asked.set(id, await refusal(r)), r));
}
/** Why a press did not go, in the pane's words, which load with the first refusal; a page that cannot load them has its own. */
const refusal = (r: Answer) => import("./pauserefusal.ts").then((x) => x.pauseRefusal(r), () => refusalText(r));
/** The foot's button as the list's menu offers it, with no words; nothing where the button is off. */
export function wakeAct(net: Net | undefined, session: string, live: boolean): { say: string; press(): void } | undefined {
	const p = putAway(net, session);
	return p && live && !waking(p) ? { say: p.kind === "closed" ? m.board_away_again() : m.board_wake(), press: () => void wake(p, "").then((r) => void (r.ok || refusal(r).then((words) => choose(words, [])))) } : undefined;
}
/** The same element for as long as he is on it, so a snapshot takes neither his words nor the focus. */
export function wakeFoot(p: Put, d: { live: boolean; at: number; post(path: string, body: Record<string, unknown>): Promise<Answer> }): HTMLElement {
	const id = idOf(p);
	if (shown?.id !== id) {
		const box = h("textarea", { rows: "1", maxlength: "2000", placeholder: m.board_away_words(), "aria-label": m.board_away_words() }), go = h("button", { type: "button", class: "ask-send" }), say = h("span", null), stay = h("button", { type: "button", class: "ade-act" });
		box.oninput = () => void keep(p.session, box.value);
		shown = { id, say, box, go, stay, el: h("span", { class: "ade-wake" }, say, box, go, stay) };
		go.onclick = () => {
			const text = box.value.trim(), draw = () => shown?.id === id && wakeFoot(p, d);
			const sent = wake(p, text, d.post);
			draw();
			void sent.then((r) => (r.ok && box.value.trim() === text && keep(p.session, ""), draw()));
		};
		stay.onclick = () => {
			stay.disabled = true;
			void d.post("board/keep", { session: p.session }).catch((): Answer => ({ ok: false, status: 0, body: {} })).then(async (r) => (r.ok ? asked.delete(id) : asked.set(id, await refusal(r)), (stay.disabled = false), shown?.id === id && wakeFoot(p, d)));
		};
	}
	const { say, box, go, stay, el } = shown!, told = asked.get(id), going = waking(p, told);
	const put = (on: HTMLElement, text: string) => void (on.textContent !== text && (on.textContent = text));
	put(say, told || (p.kind === "closed" ? (stateOf(putFacts(p), new Map(), d.at).full ?? "") : pauseSays(p, d.at)));
	put(go, going ? m.board_waking() : p.kind === "closed" ? m.board_away_again() : m.board_wake());
	if (document.activeElement !== box && box.value !== draftOf(p.session)) box.value = draftOf(p.session); // the pane writes the same draft
	go.disabled = going || !d.live;
	put(stay, m.pu_keep());
	stay.hidden = going || p.kind !== "parked" || p.state !== "long"; // the one thing that ends the question without going on
	go.hidden = p.kind === "parked" && Boolean(p.hold?.stopping); // it is on its way down: nothing to continue yet
	return el;
}
