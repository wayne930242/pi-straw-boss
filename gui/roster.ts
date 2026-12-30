import type { Net } from "../src/contracts/snapshot.ts";
import { listed } from "../src/lineforecast.ts";
import { backShuts } from "./backstack.ts";
import type { EntryView, HeavyJob, HolderView, LineView, LinesView, WaiterView } from "../src/lineview.ts";
import { psheet, raise } from "./psheet.ts";
import { h, type Kid } from "./dom.ts";
import type { Answer } from "./post.ts";
import { formatRoute } from "./router.ts";
import { clock, type Fact, type HolderSay, sayHold, sayHolder, sayPast, sayPause, sayRelated, sayWaiters, span, type WaiterSay } from "./rosterwords.ts";
import { m } from "./sentences.ts";
import { unitsOf } from "./units.ts";

// The roster of the resource lines (排隊清冊, docs/specs/2026-12-23-baton.md, "The roster in the GUI"): one section per line with who has the turn, who waits and why, a pause and what ends it, and the last runs; then the computer's heavy jobs.
// `mountRoster` is the roster itself, an element that sits in any panel; `mountRosterSheet` is the sheet the page opens it in. What an entry says is an agent's text, so everything is drawn with `h`: text and attributes, never markup.
// Only his acts change a line: each names the entry he saw, a stop and a take-off ask first, and what the server refuses is said in the status line.

type Choose = <T extends string>(text: string, choices: { label: string; value: T; tone?: "danger" | "plain" }[]) => Promise<T | undefined>;
export interface RosterIo { post(path: string, body: Record<string, unknown>): Promise<Answer>; choose: Choose; now?(): number; every?(fn: () => void, ms: number): unknown; stop?(id: unknown): void }
export interface Roster { el: HTMLElement; net(net: Net): void; /** Draws and keeps the times moving while it is seen. */ show(seen: boolean): void }
interface Who { ws: string; key: string; name: string }

const TICK_MS = 15_000;
const facts = (list: readonly Fact[]) => h("p", { class: "ln-facts" }, ...list.map((f) => h("span", f.tone ? { "data-tone": f.tone } : null, f.text)));
const notes = (list: readonly Fact[]) => (list.length ? h("ul", { class: "ln-notes" }, ...list.map((n) => h("li", n.tone ? { "data-tone": n.tone } : null, n.text))) : null);
/** Whose it is: the way to its session when the net has it, else its name alone. `mark`: as a button's (`act`). */
function whose(mark: string, who: Who | undefined, name: string | undefined, title?: string): Kid {
	const text = who?.name ?? name, route = who && formatRoute({ view: "session", ws: who.ws, key: who.key });
	if (!text && !title) return null;
	return h("p", { class: "ln-who" }, route ? h("a", { href: route, "data-route": route, "data-mark": mark, "aria-label": m.roster_open_session({ name: text! }) }, text) : text && h("span", null, text), title && h("span", { class: "ln-todo" }, title));
}
/** A button of the roster. `mark` names it across a redraw, which keeps the focus on it. */
const act = (label: string, name: string, mark: string, run: () => void, cls = "") => {
	const b = h("button", { type: "button", class: `pair-btn ${cls}`.trim(), "aria-label": name, "data-mark": mark }, label);
	b.onclick = run;
	return b;
};

/** Makes what is drawn say what `next` says and touches nothing else, so a redraw takes neither the focus nor a press from a control that stays. One that stands for something else now (its mark, its line) is another element. */
function settle(old: HTMLElement, next: HTMLElement) {
	if (old.tagName !== next.tagName || old.className !== next.className || old.dataset.mark !== next.dataset.mark || old.dataset.line !== next.dataset.line) return old.replaceWith(next);
	for (const name of old.getAttributeNames()) if (!next.hasAttribute(name)) old.removeAttribute(name);
	for (const name of next.getAttributeNames()) if (old.getAttribute(name) !== next.getAttribute(name)) old.setAttribute(name, next.getAttribute(name)!);
	old.onclick = next.onclick; // it names the entries beside this one, which may have changed
	const was = [...old.children] as HTMLElement[], will = [...next.children] as HTMLElement[];
	if (!was.length && !will.length && old.textContent !== next.textContent) old.textContent = next.textContent; // an element here holds text or elements, never both
	will.forEach((kid, i) => (was[i] ? settle(was[i], kid) : old.append(kid)));
	for (const kid of was.slice(will.length)) kid.remove();
}

/** How long, and why: his pause of a line. */
function askPause(line: string): Promise<{ why: string; minutes?: number } | undefined> {
	return new Promise((done) => {
		const why = h("input", { type: "text", maxlength: "300", id: "ln-why" }), times = h("select", { id: "ln-for" }, ...[[30, m.roster_min({ n: 30 })], [60, m.roster_hour({ n: 1 })], [180, m.roster_hour({ n: 3 })], [0, m.roster_pause_open()]].map(([value, text]) => h("option", { value: String(value) }, String(text))));
		const no = h("button", { type: "button", class: "later" }, m.cancel()), yes = h("button", { type: "submit", class: "sheet-yes" }, m.roster_pause());
		const form = h("form", { class: "ln-pause-form" }, h("p", { id: "ln-pause-ask" }, m.roster_pause_ask({ line })), h("label", { for: "ln-for" }, m.roster_pause_for()), times, h("label", { for: "ln-why" }, m.roster_pause_why()), why, h("div", { class: "sheet-row" }, no, yes));
		const d = h("dialog", { class: "sheet", "aria-labelledby": "ln-pause-ask" }, form);
		no.onclick = () => d.close();
		form.addEventListener("submit", (e) => { e.preventDefault(); const minutes = Number(times.value); done({ why: why.value.trim(), ...(minutes ? { minutes } : {}) }); d.close(); });
		d.addEventListener("close", () => (d.remove(), done(undefined)));
		document.body.append(d);
		d.showModal();
		backShuts(d);
		times.focus();
	});
}

export function mountRoster(io: RosterIo): Roster {
	const now = io.now ?? Date.now, every = io.every ?? ((fn: () => void, ms: number) => window.setInterval(fn, ms)), halt = io.stop ?? ((id: unknown) => window.clearInterval(id as number));
	const body = h("div", { class: "ln-body" }), status = h("p", { class: "ln-status", role: "status" }), el = h("div", { class: "roster" }, status, body);
	let last: Net | undefined, sig = "", seen = false, busy = false, timer: unknown;
	const closed = new Map<string, boolean>(); // the folds he opened or shut himself

	/** One act of his: asked first, posted, and said. Nothing is drawn under an open question, so the entry he answers for stays the one he saw. */
	async function run(mark: string, line: string, ask: () => Promise<{ op: string; body: Record<string, unknown>; said: string } | undefined>) {
		if (busy) return;
		busy = true;
		try {
			const want = await ask();
			if (!want) return;
			const a = await io.post(`line/${want.op}`, want.body).catch((): Answer => ({ ok: false, status: 0, body: {} }));
			status.toggleAttribute("data-bad", !a.ok);
			const booked = a.body.booked as { what: string; at: number } | undefined; // a move does not put it behind (server/linepanel.ts)
			status.textContent = a.ok ? (booked ? m.roster_did_move_booked({ what: booked.what, time: clock(booked.at, now()) }) : want.said) : a.body.error === "changed" ? m.roster_changed() : a.body.error === "started" ? m.roster_started() : a.body.reason ?? m.no_answer();
		} finally {
			busy = false;
			draw(mark, line);
		}
	}
	const stop = (l: LineView, e: EntryView) => run(`stop ${e.id}`, l.line, async () => (await io.choose(e.kind === "join" ? m.roster_stop_ask_join({ what: e.what, line: l.line }) : m.roster_stop_ask_command({ what: e.what, line: l.line }), [{ label: m.roster_stop(), value: "stop", tone: "danger" }]))
		? { op: "stop", body: { line: l.line, entry: e.id }, said: m.roster_did_stop({ what: e.what }) } : undefined);
	const adjust = (l: LineView, i: number) => {
		// A kept place is listed last and counts where it stood: beside it there is no one earlier or later to choose.
		const { entry: e, kept } = l.waiters[i]!, ids = l.waiters.filter((w) => !w.kept).map((w) => w.entry.id), { line } = l;
		return run(`adjust ${e.id}`, line, async () => {
			const pick = await io.choose(m.roster_adjust_ask({ what: e.what, line }), [
				...(i > 0 ? [{ label: m.roster_first(), value: "first" as const, tone: "plain" as const }] : []), ...(!kept && i > 1 ? [{ label: m.roster_earlier(), value: "earlier" as const, tone: "plain" as const }] : []),
				...(!kept && i < ids.length - 1 ? [{ label: m.roster_later(), value: "later" as const, tone: "plain" as const }] : []), { label: m.roster_drop(), value: "drop" as const, tone: "danger" as const },
			]);
			if (!pick) return undefined;
			if (pick === "drop") return (await io.choose(m.roster_drop_ask({ what: e.what, line }), [{ label: m.roster_drop(), value: "drop", tone: "danger" }])) ? { op: "drop", body: { line, entry: e.id }, said: m.roster_did_drop({ what: e.what }) } : undefined;
			return { op: "move", body: pick === "first" ? { line, entry: e.id, first: true } : pick === "earlier" ? { line, entry: e.id, before: ids[i - 1]! } : { line, entry: ids[i + 1]!, before: e.id }, said: m.roster_did_move() }; // one later: the next goes before it
		});
	};
	const pause = ({ line }: LineView) => run(`pause ${line}`, line, async () => ((a) => a && { op: "pause", body: { line, ...a }, said: m.roster_did_pause({ line }) })(await askPause(line)));
	const resume = ({ line }: LineView) => run(`pause ${line}`, line, async () => ({ op: "resume", body: { line }, said: m.roster_did_resume({ line }) }));

	const holder = (l: LineView, x: HolderView, s: HolderSay, who: Who | undefined) => h("li", { class: "ln-turn", "data-state": s.state, ...(s.needs ? { "data-needs": "" } : {}) },
		h("div", { class: "ln-main" }, x.entry && h("h4", null, x.entry.what), whose(`open ${x.entry?.id}`, who, x.entry?.name, x.entry?.title), facts(s.facts), notes(s.notes)),
		x.entry && x.entry.stop === undefined && act(m.roster_stop(), m.roster_stop_label({ what: x.entry.what, line: l.line }), `stop ${x.entry.id}`, () => void stop(l, x.entry!), "ln-stop"));
	const waiter = (l: LineView, { entry: e }: WaiterView, s: WaiterSay, i: number, who: Who | undefined) => h("li", { class: "ln-wait", ...(s.place === undefined ? { "data-passed": "" } : {}) },
		h("span", { class: "ln-place", ...(s.place === undefined ? { "aria-hidden": "true" } : {}) }, s.place === undefined ? "–" : String(s.place)),
		h("div", { class: "ln-main" }, h("h4", null, e.what), whose(`open ${e.id}`, who, e.name, e.title), facts(s.facts), notes(s.notes)),
		act(m.roster_adjust(), m.roster_adjust_label({ what: e.what, line: l.line }), `adjust ${e.id}`, () => void adjust(l, i)));
	/** A fold that keeps the way he left it across redraws. */
	const fold = (mark: string, open: boolean, cls: string, summary: string, ...kids: Kid[]) => {
		const d = h("details", { class: cls, ...(closed.get(mark) ?? open ? { open: "" } : {}) }, h("summary", { "data-mark": mark }, summary), ...kids);
		d.addEventListener("toggle", () => closed.set(mark, d.open));
		return d;
	};
	function section(all: LineView, find: (session: string) => Who | undefined, at: number) {
		const left = all.waiters.filter((w) => w.parted), line = left.length ? { ...all, waiters: all.waiters.filter((w) => !w.parted) } : all, says = new Map(sayWaiters(line, at).map((s, i) => [line.waiters[i], s])), l = { ...line, waiters: listed(line.waiters) }; // one that left waits for nothing: it has no place, no count and no way to move it
		const p = sayPause(l, at), turns = l.holders.map((x) => sayHolder(l, x, at)), waits = l.waiters.map((w) => says.get(w)!), related = sayRelated(l);
		return h("section", { class: "ln", "data-line": l.line, "aria-label": l.line, ...(p ? { "data-paused": "" } : {}), ...(turns.some((t) => t.needs) ? { "data-needs": "" } : {}) },
			h("header", { class: "ln-head" }, h("h3", null, l.line), h("p", { class: "ln-count" }, l.waiters.length ? h("span", null, m.roster_waiting({ count: l.waiters.length })) : null, l.width > 1 ? h("span", null, m.roster_at_once({ count: l.width })) : null),
				p ? act(m.roster_resume(), m.roster_resume_label({ line: l.line }), `pause ${l.line}`, () => void resume(l), "ln-go") : act(m.roster_pause(), m.roster_pause_label({ line: l.line }), `pause ${l.line}`, () => void pause(l))),
			p && h("p", { class: "ln-paused" }, h("b", null, p.head), h("span", null, p.ends)),
			l.holders.length ? h("ul", { class: "ln-turns" }, ...l.holders.map((x, i) => holder(l, x, turns[i]!, x.entry && find(x.entry.session)))) : h("p", { class: "ln-free" }, m.roster_free()),
			l.waiters.length ? fold(`wait ${l.line}`, true, "ln-queue", m.roster_order(),
				h("ol", { class: "ln-waits", "aria-label": m.roster_wait_label({ line: l.line }) }, ...l.waiters.map((w, i) => waiter(l, w, waits[i]!, i, find(w.entry.session)))), related.length ? h("ul", { class: "ln-related" }, ...related.map((x) => h("li", null, x))) : null) : null,
			left.length ? h("ul", { class: "ln-notes" }, ...left.map((w) => h("li", null, m.roster_left({ what: w.entry.what })))) : null,
			l.past.length ? fold(`past ${l.line}`, false, "ln-past", m.roster_past(), h("ul", null, ...l.past.map((r) => ((s) => h("li", { "data-end": r.end }, h("b", null, r.what), h("span", null, s.end), h("span", null, s.took), h("time", { datetime: new Date(r.at).toISOString() }, clock(r.at, at))))(sayPast(r))))) : null,
		);
	}
	function heavy(v: NonNullable<LinesView["heavy"]>, find: (session: string) => Who | undefined, at: number) {
		const job = (j: HeavyJob, text: string) => h("li", null, h("b", null, j.label), whose(`open heavy ${j.id}`, find(j.session), j.name), h("span", null, text), j.asleep ? h("span", null, (j.asleep.lent ? m.roster_asleep_lent : m.roster_asleep)({ time: span(at - j.asleep.since) })) : null);
		return h("section", { class: "ln ln-heavy", "aria-label": m.roster_heavy() },
			h("header", { class: "ln-head" }, h("h3", null, m.roster_heavy()), h("p", { class: "ln-count" }, h("span", null, m.roster_slots({ used: v.holders.filter((j) => !j.asleep?.lent).length, total: v.inForce })), v.waiters.length ? h("span", null, m.roster_waiting({ count: v.waiters.length })) : null)),
			...(v.holds ?? []).map((x) => h("p", { class: "ln-paused" }, h("b", null, sayHold(x, at)))),
			h("p", { class: "ln-hint" }, m.roster_heavy_note()),
			v.holders.length ? h("ul", null, ...v.holders.map((j) => job(j, m.roster_ran({ time: span(at - j.since) })))) : null,
			v.waiters.length ? h("ol", { "aria-label": m.roster_wait_label({ line: m.roster_heavy() }) }, ...v.waiters.map((j) => job(j, m.roster_waited({ time: span(at - j.since) })))) : null);
	}
	/** Draws what changed: the lines, a name, or the minute. `focus` is the control he just used; when it is gone, as when the one that has the focus goes, its line gets it, so the keyboard does not start over. */
	function draw(focus?: string, line?: string) {
		if (!seen || busy) return;
		const at = now(), v = last?.lines, who = new Map<string, Who>((last ? unitsOf(last) : []).flatMap(({ base, unit }) => (unit.key ? [[unit.key, { ws: base.id, key: unit.key, name: unit.name }] as const] : [])));
		const used = new Set([...(v?.lines ?? []).flatMap((l) => [...l.holders, ...l.waiters].flatMap((x) => x.entry?.session ?? [])), ...(v?.heavy ? [...v.heavy.holders, ...v.heavy.waiters].map((j) => j.session) : [])]);
		const next = JSON.stringify([v, [...used].map((s) => who.get(s)), Math.floor(at / TICK_MS)]);
		if (next !== sig) {
			sig = next;
			const held = document.activeElement as HTMLElement | null, inside = held && body.contains(held), its = held?.closest<HTMLElement>("[data-line]")?.dataset.line;
			const find = (session: string) => who.get(session), empty = !v || (!v.lines.length && !v.heavy?.holders.length && !v.heavy?.waiters.length && !v.heavy?.holds);
			settle(body, h("div", { class: "ln-body" }, ...(empty ? [h("p", { class: "ln-empty" }, m.roster_empty())] : [...v.lines.map((l) => section(l, find, at)), ...(v.heavy && (v.heavy.holders.length || v.heavy.waiters.length || v.heavy.holds) ? [heavy(v.heavy, find, at)] : [])])));
			if (inside && !focus && !body.contains(held)) [focus, line] = [held.dataset.mark, its];
		}
		if (!focus) return;
		const all = [...body.querySelectorAll<HTMLElement>("[data-mark]")];
		(all.find((x) => x.dataset.mark === focus) ?? all.find((x) => x.dataset.mark === `pause ${line}`) ?? all[0])?.focus({ preventScroll: true });
	}
	return {
		el,
		net(net) { last = net; draw(); },
		show(on) {
			if (on === seen) return;
			seen = on;
			if (on) { sig = ""; status.textContent = ""; draw(); timer = every(() => draw(), TICK_MS); } else halt(timer);
		},
	};
}

export interface RosterSheet { open(from?: HTMLElement): void; net(net: Net): void }
/** The roster in a sheet over the page, as the yard's (yard.ts): a modal dialog, which Escape, its button, a click beside it, and the way to a session close. */
export function mountRosterSheet(io: RosterIo): RosterSheet {
	const roster = mountRoster(io), close = h("button", { type: "button", class: "pair-btn" }, m.close());
	const dialog = h("dialog", { class: "sheet roster-sheet", "aria-labelledby": "roster-title" }, h("div", { class: "roster-bar" }, h("h2", { id: "roster-title" }, m.roster_title()), close), roster.el);
	let opener: HTMLElement | undefined;
	close.onclick = () => dialog.close();
	dialog.addEventListener("click", (e) => { const at = e.target as Element | null; if (at === dialog || at?.closest?.("a[data-route]")) dialog.close(); });
	dialog.addEventListener("close", () => { roster.show(false); if (opener?.isConnected && !opener.closest("[inert]")) opener.focus(); opener = undefined; }); // Safari does not focus a clicked button, so its own restore cannot be trusted
	document.body.append(dialog);
	psheet(dialog, { shut: () => dialog.close(), tab: "more" });
	return {
		open(from) {
			roster.show(true);
			if (dialog.open) return;
			opener = from;
			raise(dialog);
			backShuts(dialog);
			close.focus();
		},
		net: roster.net,
	};
}
