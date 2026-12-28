import type { Net } from "../src/contracts/snapshot.ts";
import { putFacts, stateOf } from "./adestate.ts";
import { draftOf, joinDraft, liftDraft } from "./composer.ts";
import { h } from "./dom.ts";
import type { Answer } from "./post.ts";
import { m } from "./sentences.ts";
import { refusalText } from "./termwords.ts";

// A main sb put away, or a tab that closed by itself (docs/specs/2026-12-26-wait-parking.md, "The list"), on ADE's page: its conversation is read as any that ended, and where the message box would stand its foot says what it waits for and wakes it.

type Away = NonNullable<Net["away"]>;
export type Put = Away["rows"][number] | Away["closed"][number];
export const putAway = (net: Net | undefined, key: string | undefined): Put | undefined => net?.away && [...net.away.needs, ...net.away.rows, ...net.away.closed].find((r) => r.session === key);

/** What he pressed, by the session and the time it was put away: "" is asked, anything else why it did not go. */
const asked = new Map<string, string>();
/** What he types is the session's draft: words he had begun, or could not send because its tab was closing, are here, and in its message box once it is open again. */
const keep = (key: string, words: string) => (liftDraft(key), words && joinDraft(key, words));
let shown: { id: string; el: HTMLElement; say: HTMLElement; go: HTMLButtonElement } | undefined;

/** The same element for as long as he is on it, so a snapshot takes neither his words nor the focus. */
export function wakeFoot(p: Put, d: { live: boolean; at: number; post(path: string, body: Record<string, unknown>): Promise<Answer> }): HTMLElement {
	const id = `${p.session}/${p.kind === "closed" ? p.at : p.since}`;
	if (shown?.id !== id) {
		const box = h("textarea", { rows: "1", maxlength: "2000", placeholder: m.board_away_words(), "aria-label": m.board_away_words() }), go = h("button", { type: "button", class: "ask-send" }), say = h("span", null);
		box.value = draftOf(p.session);
		box.oninput = () => void keep(p.session, box.value);
		shown = { id, say, go, el: h("span", { class: "ade-wake" }, say, box, go) };
		go.onclick = () => {
			const text = box.value.trim(), draw = () => shown?.id === id && wakeFoot(p, d);
			asked.set(id, "");
			draw();
			void d.post("board/wake", { session: p.session, ...(text ? { text } : {}) }).catch((): Answer => ({ ok: false, status: 0, body: {} })).then((r) => (r.ok ? (keep(p.session, ""), box.value = "") : asked.set(id, refusalText(r)), draw()));
		};
	}
	const { say, go, el } = shown!, told = asked.get(id), waking = told === "" ? !(p.kind === "parked" && p.status === "failed") : p.kind === "parked" && p.status === "wake";
	const put = (on: HTMLElement, text: string) => void (on.textContent !== text && (on.textContent = text));
	put(say, told || (stateOf(putFacts(p), new Map(), d.at).full ?? ""));
	put(go, waking ? m.board_waking() : p.kind === "closed" ? m.board_away_again() : m.board_wake());
	go.disabled = waking || !d.live;
	return el;
}
