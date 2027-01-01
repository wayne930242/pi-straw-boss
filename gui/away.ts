import type { AwayLook } from "../src/contracts/pause.ts";
import type { Net } from "../src/contracts/snapshot.ts";
import { h } from "./dom.ts";
import { getLocale } from "./paraglide/runtime.js";
import type { Answer } from "./post.ts";
import { conditionWords } from "./pausewords.ts";
import { prefs } from "./prefs.ts";
import { m } from "./sentences.ts";

// The mains sb put away, under the work board's rows (docs/specs/2026-12-26-wait-parking.md, "The list"): one folded line with their count and the next wake, the projects behind it, and behind each name a look into its file and the wake. All its text is model-written and drawn as text only.

type Away = NonNullable<Net["away"]>;
export interface AwayDeps { post(path: string, body: Record<string, unknown>): Promise<Answer>; failure(r: Answer): string; say(text: string): void; redraw(): void; now: number }
/** What the boss opened and typed here, kept through a redraw; the outer fold is remembered on this device. */
const opened = new Set<string>(), looks = new Map<string, AwayLook | string>(), words = new Map<string, string>(), asked = new Set<string>();
const when = (at: number, now: number) => new Date(at).toLocaleString(getLocale(), new Date(at).toDateString() === new Date(now).toDateString() ? { hour: "2-digit", minute: "2-digit" } : { dateStyle: "short", timeStyle: "short" });
const sep = (parts: unknown[]) => parts.filter(Boolean).join(m.board_cap_sep());
/** What the rows show beyond the net's own, for the board's signature. */
export const awaySign = () => [[...opened], [...looks.keys()], [...asked], prefs.get("away")];

function fold(id: string, title: string, kids: () => (Node | string)[], d: AwayDeps, onOpen?: () => void) {
	const kept = id === "away", open = kept ? prefs.get("away") : opened.has(id), el = h("details", { class: "board-items", "data-away": id, ...(open ? { open: "" } : {}) }, h("summary", null, title), ...(open ? kids() : []));
	el.addEventListener("toggle", () => {
		const now = el.hasAttribute("open");
		if (now === (kept ? prefs.get("away") : opened.has(id))) return;
		if (kept) prefs.set("away", now); else if (now) opened.add(id); else opened.delete(id);
		if (now) onOpen?.();
		d.redraw();
	});
	return el;
}
const byProject = <T extends { project: string }>(rows: T[], line: (r: T) => Node) => [...new Set(rows.map((r) => r.project))].map((p) => rows.filter((r) => r.project === p)).map((list) => h("section", { class: "board-group" }, h("h4", null, `${list[0]!.project} (${list.length})`), ...list.map(line)));

/** One conversation: its look is read when he opens the line, and again when he opens it anew. */
function one(id: string, title: string, facts: string, closed: boolean, d: AwayDeps) {
	const read = () => {
		looks.delete(id);
		void d.post("board/look", { session: id }).catch((): Answer => ({ ok: false, status: 0, body: {} })).then((r) => (looks.set(id, r.ok ? (r.body as { look: AwayLook }).look : d.failure(r)), d.redraw()));
	};
	return fold(id, title, () => {
		const look = looks.get(id), box = h("input", { class: "away-words", size: "32", maxlength: "2000", placeholder: m.board_away_words(), "aria-label": m.board_away_words() }), wake = h("button", { type: "button", class: "pair-btn board-wake", ...(asked.has(id) ? { disabled: "" } : {}) }, asked.has(id) ? m.board_waking() : closed ? m.board_away_again() : m.board_wake());
		box.value = words.get(id) ?? "";
		box.oninput = () => void words.set(id, box.value);
		wake.onclick = () => {
			if (asked.has(id)) return;
			asked.add(id); d.redraw();
			const text = words.get(id)?.trim();
			void d.post("board/wake", { session: id, ...(text ? { text } : {}) }).catch((): Answer => ({ ok: false, status: 0, body: {} })).then((r) => (r.ok ? (words.delete(id), d.say("")) : (asked.delete(id), d.say(d.failure(r))), d.redraw()));
		};
		const read = typeof look === "object" ? look : undefined;
		return [h("p", { class: "board-now" }, sep([facts, read?.waits.join(", "), read?.wake])),
			...(read ? [h("ul", null, ...read.todos.map((t) => h("li", { "data-done": String(t.status === "completed") }, `#${t.id} ${t.subject}`))), h("p", { class: "board-now" }, read.answer ?? m.board_away_silent()), h("p", { class: "board-age" }, `${read.session} · ${read.file}`)] : [h("p", { class: "board-now" }, typeof look === "string" ? look : m.board_away_reading())]),
			h("div", { class: "board-acts" }, box, wake)];
	}, d, read);
}
/** The folded line; undefined when nothing is put away. */
export function awayFold(a: Away | undefined, d: AwayDeps) {
	if (!a || !a.rows.length && !a.closed.length) return;
	for (const id of asked) if (!a.rows.some((r) => r.session === id) && !a.closed.some((r) => r.session === id)) (asked.delete(id), opened.delete(id), looks.delete(id));
	const line = (r: Away["rows"][number]) => one(r.session, sep([r.name, r.why, r.overdue !== undefined ? m.board_park_overdue({ time: when(r.overdue, d.now) }) : r.hold?.stopping ? m.pu_pausing() : r.status === "wake" ? m.board_park_waking() : conditionWords(r, d.now) ?? m.pu_wait()]), m.board_away_since({ time: when(r.since, d.now) }), false, d);
	return fold("away", sep([m.board_away({ count: a.rows.length }), a.next !== undefined && m.board_away_next({ time: when(a.next, d.now) }), a.room && m.board_away_room({ count: a.room })]), () => [...byProject(a.rows, line),
		...(a.closed.length ? [fold("closed", m.board_away_closed({ count: a.closed.length }), () => byProject(a.closed, (r) => one(r.session, sep([r.name, when(r.at, d.now)]), m.board_away_done(), true, d)), d)] : [])], d);
}
