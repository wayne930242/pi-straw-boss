import type { Net } from "../src/contracts/snapshot.ts";
import { putFacts, stateOf } from "./adestate.ts";
import { post } from "./post.ts";
import { choose } from "./quit.ts";
import { draftBox, wentOff } from "./composer.ts";
import { h } from "./dom.ts";
import type { Answer } from "./post.ts";
import { m } from "./sentences.ts";
import { refusalText } from "./termwords.ts";
import { pauseSays } from "./pausewords.ts";

// A main sb put away, or a tab that closed by itself (docs/specs/2026-12-26-wait-parking.md, "The list"), on ADE's page: its conversation is read as any that ended, and where the message box would stand its foot says what it waits for and wakes it.

type Away = NonNullable<Net["away"]>;
export type Put = Away["rows"][number] | Away["closed"][number];
export const putAway = (net: Net | undefined, key: string | undefined): Put | undefined => net?.away && [...net.away.needs, ...net.away.rows, ...net.away.closed].find((r) => r.session === key);

/** What he pressed, by the session and the time it was put away: no words is asked, else why it did not go, and what its row was then; once that changes the note is done. */
const asked = new Map<string, { text: string; of: string }>();
interface Foot { live: boolean; at: number; post(path: string, body: Record<string, unknown>): Promise<Answer> }
let shown: { id: string; p: Put; d: Foot; el: HTMLElement; say: HTMLElement; box: HTMLTextAreaElement; go: HTMLButtonElement; stay: HTMLButtonElement; take(): void; off?: boolean } | undefined;

const idOf = (p: Put) => `${p.session}/${p.kind === "closed" ? p.at : p.since}`;
const sign = (p: Put) => (p.kind === "closed" ? "" : `${p.state} ${p.status} ${p.hold?.stopping}`);
/** It is on its way: what he pressed has gone, or the server says so. */
const waking = (p: Put, told = asked.get(idOf(p))) => (told?.text === "" ? !(p.kind === "parked" && p.status === "failed") : p.kind === "parked" && p.status === "wake");
/** `board/wake`, from the foot or the menu. A refusal is kept for the foot to say. */
export function wake(p: Put, text: string, send: (path: string, body: Record<string, unknown>) => Promise<Answer> = post): Promise<Answer> {
	const id = idOf(p);
	asked.set(id, { text: "", of: "" });
	return send("board/wake", { session: p.session, ...(text ? { text } : {}) }).catch((): Answer => ({ ok: false, status: 0, body: {} })).then(async (r) => (r.ok || (await unsent(p, r)), r));
}
/** Why a press did not go, in the pane's words, which load with the first refusal; a page that cannot load them has its own. */
const refusal = (r: Answer) => import("./pauserefusal.ts").then((x) => x.pauseRefusal(r), () => (r.status ? refusalText(r) : m.pu_unsure()));
/** Keeps why it did not go. A refusal is about the row as it is now; an answer that never came, about the one he pressed. */
const unsent = async (p: Put, r: Answer) => { const id = idOf(p), of = sign(r.status && shown?.id === id ? shown.p : p); asked.set(id, { text: await refusal(r), of }); };
/** The foot's button as the list's menu offers it, with no words; nothing where the button is off. */
export function wakeAct(net: Net | undefined, session: string, live: boolean): { say: string; press(): void } | undefined {
	const p = putAway(net, session);
	return p && live && !waking(p) ? { say: p.kind === "closed" ? m.board_away_again() : m.board_wake(), press: () => void wake(p, "").then((r) => void (r.ok || refusal(r).then((words) => choose(words, [])))) } : undefined;
}
/** The same element for as long as he is on it, so a snapshot takes neither his words nor the focus. */
export function wakeFoot(p: Put, d: Foot): HTMLElement {
	const id = idOf(p);
	if (shown?.id !== id) {
		const box = h("textarea", { rows: "1", maxlength: "2000", placeholder: m.board_away_words(), "aria-label": m.board_away_words() }), go = h("button", { type: "button", class: "ask-send" }), say = h("span", null), stay = h("button", { type: "button", class: "ade-act" });
		const mine = (shown = { id, p, d, say, box, go, stay, take: draftBox(p.session, box), el: h("span", { class: "ade-wake" }, say, box, go, stay) } as NonNullable<typeof shown>), draw = () => shown?.id === id && wakeFoot(shown.p, shown.d); // he may have come back to it: then another foot stands here
		go.onclick = () => {
			const text = box.value.trim(), sent = wake(mine.p, text, mine.d.post);
			draw();
			void sent.then((r) => (r.ok && text && wentOff(p.session, text), draw()));
		};
		stay.onclick = () => {
			const on = mine.p;
			mine.off = true;
			draw();
			void mine.d.post("board/keep", { session: p.session }).catch((): Answer => ({ ok: false, status: 0, body: {} })).then(async (r) => (r.ok ? asked.delete(id) : await unsent(on, r), (mine.off = false), draw()));
		};
	}
	Object.assign(shown!, { p, d });
	const { say, go, stay, el, take, off } = shown!;
	let told = asked.get(id);
	if (told?.text && told.of !== sign(p)) (asked.delete(id), (told = undefined));
	const going = waking(p, told), put = (on: HTMLElement, text: string) => void (on.textContent !== text && (on.textContent = text));
	put(say, told?.text || (p.kind === "closed" ? (stateOf(putFacts(p), new Map(), d.at).full ?? "") : pauseSays(p, d.at)));
	put(go, going ? m.board_waking() : p.kind === "closed" ? m.board_away_again() : m.board_wake());
	take();
	go.disabled = going || !d.live;
	put(stay, m.pu_keep());
	stay.disabled = Boolean(off) || !d.live;
	stay.hidden = going || p.kind !== "parked" || p.state !== "long"; // the one thing that ends the question without going on
	go.hidden = p.kind === "parked" && Boolean(p.hold?.stopping); // it is on its way down: nothing to continue yet
	return el;
}
