import type { EndedRow, MachineEvent, MachinesView, MachineView, Sender, SentRecordView, SentRow, SentState, WorkRow, WorkState } from "../src/contracts/machines.ts";
import { narrow, onNarrow } from "./adelimits.ts";
import { drawState, iconSlot, type State } from "./adestate.ts";
import { sheet } from "./backstack.ts";
import { h, hc, type Kid, nodes, put, tap } from "./dom.ts";
import { type Answer, get } from "./post.ts";
import { psheet } from "./psheet.ts";
import { getLocale } from "./paraglide/runtime.js";
import { m } from "./sentences.ts";

// 遠端機器 in ADE (docs/specs/2026-12-31-remote-machines.md, sections 1, 7 and 8; the reply: src/contracts/machines.ts): what runs on each unattended machine, who sent it, and what this Mac sent there. A chunk of its own with machines.css,
// loaded when he opens it (pagedoor.ts). On a phone it is a sheet of ADE's; on a wide window ADE's list stays and the page takes the conversation's place.
// View only: nothing here stops, switches or takes back. It is read again when the snapshot's `rev` changes, with no timer. While he is on the page no row moves: what came in since waits for his press.
// Every title, name, folder and branch a machine sent is data: it is set as text and no path is ever opened.

export type Ask = (path: string) => Promise<Answer>;
export interface PageDeps { /** Puts it where it belongs. */ stand(page: HTMLElement): void; /** The page is off: `back` is whether the focus is to go back to the button. */ gone(seen?: number, back?: boolean): void; now?(): number; ask?: Ask }

const SENT: Record<SentState, [State, () => string]> = {
	waiting: ["wait", m.mx_sent_waiting], received: ["line", m.mx_sent_received], running: ["busy", m.mx_sent_running], done: ["done", m.mx_sent_done],
	stopped: ["stopped", m.mx_sent_stopped], back: ["idle", m.mx_sent_back], lost: ["stopped", m.mx_sent_lost], ended: ["idle", m.mx_sent_ended],
};
const WORK: Record<WorkState["is"], [State, () => string]> = {
	working: ["busy", m.ade_word_busy], monitoring: ["watch", m.ade_why_watch], asking: ["need", m.mx_asking], idle: ["idle", m.mx_idle],
	parked: ["wait", m.mx_parked], away: ["unknown", m.mx_away], unknown: ["unknown", m.ade_word_unknown], queued: ["line", m.ade_why_queue],
};
const stateWords = (s: WorkState) => (s.is === "queued" ? m.mx_queued({ n: s.place }) : WORK[s.is][1]());

const two = (n: number) => String(n).padStart(2, "0");
/** 05:52 today, 昨天 23:40, else the date too. */
function when(at: number, now: number) {
	const d = new Date(at), time = `${two(d.getHours())}:${two(d.getMinutes())}`, day = (t: number) => new Date(t).toDateString();
	if (day(at) === day(now)) return time;
	const y = new Date(now);
	y.setDate(y.getDate() - 1);
	return day(at) === y.toDateString() ? m.mx_yesterday({ time }) : `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}
/** A name as it stands before Chinese words: one that ends in a Latin letter or a figure is parted from them. */
const apart = (name: string) => (getLocale() === "zh-TW" && /[A-Za-z0-9]$/.test(name) ? `${name} ` : name);
/** Who it is from. `short`: the name alone, where the words around it already say that it sent it. */
export function senderWords(by: Sender, short = false): string {
	switch (by.is) {
		case "tab": return short ? by.tab : m.mx_by_tab({ name: by.tab });
		case "mac": return short ? m.mx_this_mac() : m.mx_by_mac();
		case "view": return by.label === undefined ? m.mx_by_view() : m.mx_by_their_view({ name: apart(by.label) });
		case "device": return short ? by.label : m.mx_by_device({ name: apart(by.label) });
		case "ticket": return m.mx_by_ticket();
		case "self": return m.mx_by_self();
		case "hand": return m.mx_by_hand();
		default: return m.mx_by_unknown();
	}
}
/** A group's name, by its key. */
function groupWords(x: MachineView, key: string): string {
	if (key === "mac") return m.mx_this_mac();
	if (key === "self") return m.mx_by_self();
	if (key === "hand") return m.mx_by_hand();
	if (key === "unknown") return m.mx_by_unknown();
	return x.groups.find((g) => g.key === key)?.label ?? m.mx_by_unknown();
}
function eventWords(e: MachineEvent) {
	const title = e.title ?? "";
	switch (e.what) {
		case "sent": return m.mx_ev_sent({ title });
		case "started": return m.mx_ev_started({ title });
		case "ended": return m.mx_ev_ended({ title });
		case "broke": return m.mx_ev_broke({ title });
		case "back": return m.mx_ev_back({ title });
		case "gone": return m.mx_ev_gone();
		case "reached": return m.mx_ev_reached();
		default: return m.mx_ev_visit();
	}
}
const eventKey = (e: MachineEvent) => `${e.at}:${e.what}:${e.title ?? ""}`;

/** Where each line of a machine stands since it took its place. */
interface Places { rows: { id: string; mine: boolean }[]; ended: string[]; sent: string[]; events: string[] }
interface Open { device: string; kind: "piece" | "sent"; id: string }

export function mountMachines({ stand, gone, now = Date.now, ask = get }: PageDeps) {
	let view: MachinesView | undefined, closed = false, reading = false, again = false, failed = false, readAt = 0, wanted: number | undefined;
	let open: Open | undefined, record: SentRecordView | "none" | "unread" | undefined, at = 0, from: string | undefined, listTop = 0;
	const places = new Map<string, Places>(), last = new Map<string, MachineView>(), rowsSeen = new Map<string, WorkRow>(), endedSeen = new Map<string, EndedRow>(), sentSeen = new Map<string, SentRow>(), eventsSeen = new Map<string, MachineEvent>();
	const unfolded = new Set<string>();
	const head = h("header", null), list = hc("div", "mx-list"), pane = hc("div", "mx-read");
	const el = h("section", { class: "mx-page ade-sheet", role: "region", "data-hush": "", "aria-label": m.mx_title() }, head, list, pane);
	const step = sheet(() => { if (!back()) leave(true); else step(true); });

	// ---------- the places ----------
	const key = (device: string, id: string) => `${device}/${id}`;
	const empty = (p: Places) => !p.rows.length && !p.ended.length && !p.sent.length && !p.events.length;
	function place(x: MachineView) {
		places.set(x.device, { rows: x.rows.map((r) => ({ id: r.id, mine: r.group === "mac" })), ended: x.ended.map((r) => r.id), sent: x.sent.map((r) => r.id), events: x.events.map(eventKey) });
	}
	/** What came in since the lines took their places. A piece that ended where its row still stands is no news. */
	function held(x: MachineView) {
		const p = places.get(x.device)!, rows = new Set(p.rows.map((r) => r.id)), ended = new Set(p.ended), sent = new Set(p.sent), events = new Set(p.events);
		return x.rows.filter((r) => !rows.has(r.id)).length + x.ended.filter((r) => !ended.has(r.id) && !rows.has(r.id)).length + x.sent.filter((r) => !sent.has(r.id)).length + x.events.filter((e) => !events.has(eventKey(e))).length;
	}
	function take(next: MachinesView) {
		view = next;
		for (const x of next.machines) {
			last.set(x.device, x);
			for (const r of x.rows) rowsSeen.set(key(x.device, r.id), r);
			for (const r of x.ended) endedSeen.set(key(x.device, r.id), r);
			for (const r of x.sent) sentSeen.set(key(x.device, r.id), r);
			for (const e of x.events) eventsSeen.set(key(x.device, eventKey(e)), e);
			const p = places.get(x.device);
			if (!p || empty(p)) place(x);
			forget(x);
		}
	}
	/** What neither the lines on the page, the list as it is now, nor what he has open refers to is dropped: a machine may send new ids for as long as the page stands. */
	function forget(x: MachineView) {
		const p = places.get(x.device)!, of = open?.device === x.device ? open : undefined;
		const keep = (seen: Map<string, unknown>, ids: (string | undefined)[]) => {
			const kept = new Set(ids.map((id) => key(x.device, String(id))));
			for (const k of seen.keys()) if (k.startsWith(`${x.device}/`) && !kept.has(k)) seen.delete(k);
		};
		keep(rowsSeen, [...p.rows.map((r) => r.id), ...x.rows.map((r) => r.id), of?.kind === "piece" ? of.id : of && sentSeen.get(key(x.device, of.id))?.piece]);
		keep(endedSeen, [...p.ended, ...x.ended.map((r) => r.id)]);
		keep(eventsSeen, [...p.events, ...x.events.map(eventKey)]);
		keep(sentSeen, [...p.sent, ...x.sent.map((r) => r.id), of?.kind === "sent" ? of.id : undefined]);
	}
	/** One read at a time: an answer is never thrown away for a newer question, which waits its turn. One that does not come ends in 45 seconds. */
	async function refresh(): Promise<void> {
		if (reading) return void (again = true);
		reading = true;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const answer = await Promise.race([ask("machines").catch(() => undefined), new Promise<undefined>((r) => (timer = setTimeout(() => r(undefined), 45_000)))]);
		clearTimeout(timer);
		reading = false;
		if (closed) return;
		const next = answer?.ok && Array.isArray(answer.body.machines) ? (answer.body as unknown as MachinesView) : undefined;
		if (next) {
			const start = !view;
			[failed, readAt] = [false, now()];
			take(next);
			if (open?.kind === "sent") void fetchRecord(open);
			draw(start && el.contains(document.activeElement) ? "title" : undefined);
		} else {
			failed = true;
			draw();
		}
		if (again) ((again = false), void refresh());
	}
	async function fetchRecord(of: Open) {
		const answer = await ask(`machines/${encodeURIComponent(of.device)}/sent/${encodeURIComponent(of.id)}`).catch(() => undefined);
		if (closed || open !== of) return;
		record = answer?.ok && Array.isArray(answer.body.states) ? (answer.body as unknown as SentRecordView) : answer?.status === 404 ? "none" : typeof record === "object" ? record : "unread"; // one already read stays
		draw();
	}

	// ---------- his presses ----------
	function show(device: string, kind: Open["kind"], id: string) {
		if (!open) listTop = list.scrollTop;
		from = `${kind}:${device}:${id}`;
		[open, record] = [{ device, kind, id }, undefined];
		pane.scrollTop = 0;
		draw("title");
		if (kind === "sent") void fetchRecord(open);
	}
	/** One level up, or false where there is none. */
	function back(): boolean {
		if (!open) return false;
		const device = open.device;
		[open, record] = [undefined, undefined];
		draw(from, `machine:${device}`);
		if (matchMedia("(max-width: 1099px)").matches) list.scrollTop = listTop; // where it was hidden meanwhile (machines.css)
		return true;
	}

	// ---------- the list ----------
	const button = (words: string, focus: string, press: () => void, cls = "") => {
		const b = tap(`mx-btn ${cls}`.trim(), words);
		put(b, "data-focus", focus);
		b.onclick = () => press();
		return b;
	};
	const icon = (state: State, host?: HTMLElement) => ((i) => (drawState(host ?? i, i, state), i))(iconSlot());
	const dot = (...kids: (string | undefined | false)[]) => kids.filter(Boolean).join(" · ");
	/** A line that opens what it is of. */
	function line(focus: string, state: State, title: string, told: Kid[], side: Kid[], press: (() => void) | undefined, more?: string) {
		const b = press ? tap("mx-row") : hc("div", "mx-row");
		put(b, "data-focus", focus);
		if (press) b.onclick = press;
		b.append(...nodes(icon(state, b), hc("span", "mx-name", h("span", { class: "mx-what" }, title), more ? hc("span", "mx-more", more) : null), hc("span", "mx-side", ...side), ...told));
		return b;
	}
	const item = (...kids: Kid[]) => h("li", null, ...kids);
	const under = (text: string | undefined | false) => Boolean(text) && hc("span", "mx-told", text as string);

	function workRow(x: MachineView, id: string) {
		const r = x.rows.find((y) => y.id === id), had = r ?? rowsSeen.get(key(x.device, id))!, end = r ? undefined : x.ended.find((y) => y.id === id);
		const [state, word]: [State, string] = r ? [WORK[r.state.is][0], stateWords(r.state)] : end ? (end.how === "lost" ? ["stopped", m.mx_sent_lost()] : ["done", m.mx_sent_done()]) : ["unknown", m.mx_off_list()];
		const parts = had.parts.length - 1 + (had.partsMore ?? 0), helpers = r ? had.helpers.length + (had.helpersMore ?? 0) : 0; // of a piece off the list, nobody is said to run
		const low = narrow(), since = had.since === undefined ? undefined : m.mx_since({ time: when(had.since, now()) });
		const b = line(`piece:${x.device}:${id}`, state, had.title, [
			under(low ? dot(senderWords(had.by, true), had.project, since) : dot(senderWords(had.by), had.project, helpers > 0 && m.mx_helpers_n({ n: helpers }))),
			under(parts > 0 && m.mx_parts({ n: parts })),
			under(Boolean(had.also?.length) && m.mx_mixed({ names: [had.group, ...(had.also ?? [])].map((k) => groupWords(x, k)).join(m.mx_and()) })),
			under(r?.state.is === "away" && m.mx_away_more()),
			under(r?.asOf !== undefined && m.mx_as_of({ time: when(r.asOf, now()) })),
		], low ? [hc("span", "mx-sr", word)] : [h("span", null, word), since !== undefined && h("small", null, since)], () => show(x.device, "piece", id), helpers > 0 ? `+${helpers}` : undefined);
		if (open?.device === x.device && (open.kind === "piece" ? open.id === id : sentSeen.get(key(x.device, open.id))?.piece === id)) put(b, "aria-current", "true");
		return item(b);
	}
	function endedRow(x: MachineView, id: string) {
		const r = x.ended.find((y) => y.id === id) ?? endedSeen.get(key(x.device, id))!, lost = r.how === "lost";
		const low = narrow(), word = lost ? m.mx_lost_more() : m.mx_sent_done(), at = when(r.at, now()); // a phone has no column at the side: the word and the time stand under the title
		return item(line(`ended:${x.device}:${id}`, lost ? "stopped" : "done", r.title, [under(dot(low && word, senderWords(r.by, low), r.project, low && at))], low ? [] : [h("span", null, word), h("small", null, at)], undefined));
	}
	function sentRow(x: MachineView, id: string) {
		const r = x.sent.find((y) => y.id === id) ?? sentSeen.get(key(x.device, id))!, [state, word] = SENT[r.state] ?? ["unknown", m.ade_word_unknown], low = narrow(), sent = m.mx_sent_at({ time: when(r.at, now()) });
		const b = line(`sent:${x.device}:${id}`, state, r.title, [under(dot(low && word(), r.tab, sent)), under(r.refused && m.mx_refused()), under(r.before && m.mx_before())], low ? [] : [icon(state), h("span", null, word())], r.before ? undefined : () => show(x.device, "sent", id));
		if (!low) b.firstElementChild!.replaceWith(hc("span", r.before ? "mx-chevron mx-off" : "mx-chevron"));
		if (open?.device === x.device && open.kind === "sent" && open.id === id) put(b, "aria-current", "true");
		return item(b);
	}
	function eventRow(x: MachineView, k: string) {
		const e = eventsSeen.get(key(x.device, k))!, by = e.by ? senderWords(e.by, true) : e.what === "gone" || e.what === "reached" ? m.mx_this_mac() : undefined;
		return h("li", { class: "mx-event" }, h("time", null, when(e.at, now())), h("span", null, eventWords(e)), by ? h("small", null, by) : null);
	}
	const ul = (label: string, ...rows: Node[]) => h("ul", { "aria-label": label }, ...rows);
	const note = (text: string) => hc("p", "mx-note", text);
	/** A part of a machine that a phone folds. */
	function part(x: MachineView, which: "sent" | "events", title: string, count: number | undefined, folded: boolean, body: () => Kid[]) {
		const id = `${which}:${x.device}`, low = narrow(), isOpen = !low || unfolded.has(id) === folded;
		const words: Kid[] = [h("span", null, title), low && count !== undefined && h("small", null, m.mx_count({ n: count }))];
		let top: HTMLElement;
		if (low) {
			const b = tap("mx-turn", ...words);
			put(b, "aria-expanded", String(isOpen));
			put(b, "data-focus", id);
			b.onclick = () => ((unfolded.has(id) ? unfolded.delete(id) : unfolded.add(id)), draw(id));
			top = h("h4", null, b);
		} else top = h("h4", null, ...words);
		return h("section", { class: `mx-part mx-${which}` }, top, ...(isOpen ? nodes(...body()) : []));
	}

	/** How it is reached, and what it runs: what its head says. */
	function status(x: MachineView) {
		const lost = x.reach === "lost", known = x.list === "full" || x.list === "old";
		const reach = hc("span", lost ? "mx-reach mx-bad" : "mx-reach");
		reach.append(icon(lost ? "error" : "done", reach), lost ? m.mx_lost() : m.mx_online());
		// An old machine lists only the mains opened for someone: none listed says nothing of its other work.
		const counted = known && (x.list === "full" || x.running > 0);
		const running = !counted ? undefined : lost ? m.mx_was_running({ n: x.running }) : x.running ? m.mx_running({ n: x.running }) : m.mx_no_work();
		return [(lost || x.at !== undefined) && reach, lost && x.at !== undefined && hc("span", "mx-dim", m.mx_last_list({ time: when(x.at, now()) })), running && h("b", null, running)];
	}
	function machine(x: MachineView) {
		const p = places.get(x.device)!, id = `mx-${x.device}`;
		const title = h("h3", { id, tabindex: "-1", "data-focus": `machine:${x.device}` }, x.label);
		const notes = [
			x.reach === "lost" && x.list !== "none" && note(m.mx_may_run()),
			x.list === "old" && note(x.sb ? `${m.mx_old()} (straw-boss ${x.sb})` : m.mx_old()),
			x.list === "old" && note(m.mx_old_only()),
			x.list === "no-grant" && note(m.mx_no_grant()),
			x.list === "none" && note(m.mx_none()),
		];
		const running = (mine: boolean) => {
			const rows = p.rows.filter((r) => r.mine === mine), name = mine ? m.mx_group_mac() : m.mx_group_other();
			const on = rows.filter((r) => x.rows.some((y) => y.id === r.id)).length; // a row that has ended keeps its place and is not counted
			return rows.length > 0 && hc("div", "mx-group", h("h5", null, h("span", null, name), " ", on > 0 && h("small", null, m.mx_count({ n: on }))), ul(name, ...rows.map((r) => workRow(x, r.id))));
		};
		const ended = p.ended.filter((e) => !p.rows.some((r) => r.id === e));
		const some = p.rows.length > 0 || ended.length > 0 || x.more > 0 || x.hidden > 0 || Boolean(x.endedMore);
		const heading = x.reach === "lost" && x.at !== undefined ? m.mx_work_then({ time: when(x.at, now()) }) : m.mx_work();
		const work = some && hc("div", "mx-col",
			(p.rows.length > 0 || x.more > 0 || x.hidden > 0) && (!narrow() || x.reach === "lost") && h("h4", null, heading), running(true), running(false),
			x.more > 0 && note(m.mx_more({ n: x.more })), x.hidden > 0 && note(m.mx_hidden({ n: x.hidden })),
			(ended.length > 0 || Boolean(x.endedMore)) && hc("div", "mx-group", h("h5", null, m.mx_ended()), ul(m.mx_ended(), ...ended.map((e) => endedRow(x, e))), Boolean(x.endedMore) && note(m.mx_ended_more({ n: x.endedMore! }))));
		const side = hc("div", "mx-col mx-aside",
			p.sent.length > 0 && part(x, "sent", m.mx_sent(), p.sent.length + (x.sentMore ?? 0), true, () => [ul(m.mx_sent(), ...p.sent.map((s) => sentRow(x, s))), Boolean(x.sentMore) && note(m.mx_sent_more({ n: x.sentMore! }))]),
			p.events.length > 0 ? part(x, "events", m.mx_events(), undefined, false, () => [ul(m.mx_events(), ...p.events.map((e) => eventRow(x, e)))]) : note(m.mx_no_events()));
		return h("section", { class: "mx-machine", "aria-labelledby": id, "data-device": x.device }, hc("div", "mx-head", title, hc("div", "mx-status", ...status(x))), ...nodes(...notes), hc("div", "mx-cols", ...nodes(work || hc("div", "mx-col"), side)));
	}
	const machines = () => [...places.keys()].flatMap((d) => view!.machines.find((x) => x.device === d) ?? []);
	function tiles(all: MachineView[]) {
		if (!narrow() || all.length < 2) return false;
		return hc("div", "mx-tiles", ...all.map((x, i) => {
			const b = tap("mx-tile", h("b", null, x.label), hc("span", "mx-status", ...status(x)));
			put(b, "data-focus", `tile:${x.device}`);
			if (i === at) put(b, "aria-current", "true");
			b.onclick = () => ((at = i), draw(), list.querySelector<HTMLElement>(`[data-device="${x.device}"]`)?.scrollIntoView?.({ block: "start" }));
			return b;
		}));
	}
	const card = (text: string, acts?: Kid) => h("div", { class: "mx-card", role: "status" }, h("p", null, text), acts ? acts : null);
	const stale = (focus: string) => failed && view !== undefined && card(m.mx_stale({ time: when(readAt, now()) }), button(m.ade_retry(), focus, () => void refresh()));
	/** What floats at the foot of what he reads, over no row's place. */
	const float = (...kids: Kid[]) => nodes(...kids).length > 0 && hc("div", "mx-float", ...kids);
	const marks = () => [...list.querySelectorAll<HTMLElement>(".mx-row")];
	function drawList() {
		// The first row in sight stays where it is: what comes in above it moves the scroll with it. At the top, what comes in is seen.
		const top = list.scrollTop, anchor = top ? marks().find((x) => x.offsetTop >= top) : undefined, was = anchor?.offsetTop ?? 0, of = anchor?.dataset.focus;
		if (!view) return list.replaceChildren(...nodes(failed ? card(m.mx_unread(), button(m.ade_retry(), "again", () => void refresh())) : h("p", { class: "mx-dim", role: "status" }, m.loading())));
		const all = machines(), idle = all.length > 0 && all.every((x) => x.list === "full" && x.reach === "online" && !x.running);
		const behind = all.filter((x) => held(x) > 0), news = behind.reduce((n, x) => n + held(x), 0);
		list.replaceChildren(...nodes(
			tiles(all),
			idle && hc("div", "mx-none", hc("span", "mx-circle"), hc("div", "", h("h3", null, m.mx_empty()), h("p", null, m.mx_empty_more(), all.every((x) => !x.sent.length) ? m.mx_empty_unsent() : null))),
			!all.length && note(m.mx_no_machines()),
			...all.map(machine),
			float(stale("again"), news > 0 && button(m.mx_new({ n: news }), "held", () => (behind.forEach(place), draw(`machine:${behind[0]!.device}`)), "mx-held"))));
		const still = of === undefined ? undefined : marks().find((x) => x.dataset.focus === of);
		list.scrollTop = still ? top + still.offsetTop - was : top;
	}

	// ---------- what he opened ----------
	const facts = (...rows: [string, Kid | Kid[]][]) => h("dl", null, ...rows.flatMap(([name, what]) => {
		const kids = nodes(...(Array.isArray(what) ? what : [what]));
		return kids.length ? [h("div", null, h("dt", null, name), h("dd", null, ...kids))] : [];
	}));
	const each = (words: (string | false)[]) => words.filter(Boolean).map((w) => h("span", null, w as string));
	function piece(x: MachineView, id: string): Kid[] {
		const r = x.rows.find((y) => y.id === id), had = r ?? rowsSeen.get(key(x.device, id));
		if (!had) return [note(m.mx_off_list())];
		const state = hc("p", "mx-state"), end = r ? undefined : x.ended.find((y) => y.id === id);
		state.append(...nodes(icon(r ? WORK[r.state.is][0] : end ? (end.how === "lost" ? "stopped" : "done") : "unknown", state), h("span", null, r ? stateWords(r.state) : end ? (end.how === "lost" ? m.mx_lost_more() : m.mx_sent_done()) : m.mx_off_list()), had.since !== undefined && h("small", null, m.mx_since({ time: when(had.since, now()) }))));
		const stays = had.stays, sent = x.sent.find((s) => s.piece === id && !s.before);
		const kept = !stays ? [] : [
			stays.folder !== undefined && h("div", null, h("dt", null, m.mx_folder()), h("dd", null, stays.folder)),
			stays.branch !== undefined && h("div", null, h("dt", null, m.mx_branch()), h("dd", null, stays.branch)),
			stays.head !== undefined && h("div", null, h("dt", null, m.mx_head()), h("dd", null, stays.head)),
			stays.unpushed !== undefined && h("div", null, h("dt", null, m.mx_unpushed()), h("dd", null, stays.unpushed ? m.mx_unpushed_n({ n: stays.unpushed, name: x.label }) : m.mx_nothing())),
			stays.dirty !== undefined && h("div", null, h("dt", null, m.mx_dirty()), h("dd", null, stays.dirty ? m.mx_dirty_n({ n: stays.dirty }) : m.mx_nothing())),
		];
		return [
			h("h3", { tabindex: "-1", "data-focus": "title" }, had.title), state,
			r?.state.is === "away" && note(m.mx_away_more()),
			r?.asOf !== undefined && note(m.mx_as_of({ time: when(r.asOf, now()) })),
			x.reach === "lost" && x.at !== undefined && note(m.mx_last_list({ time: when(x.at, now()) })),
			facts(
				[m.mx_where(), x.label], [m.mx_who(), had.by.is === "tab" ? m.mx_who_tab({ name: had.by.tab }) : senderWords(had.by)], [m.mx_ticket(), had.by.is === "ticket" && had.by.ticket], [m.mx_project(), had.project],
				[m.mx_also(), (had.parts.length > 1 || Boolean(had.partsMore)) && each([...had.parts.slice(1).map((p) => `${p.title} · ${senderWords(p.by)}`), Boolean(had.partsMore) && m.mx_parts_unlisted({ n: had.partsMore! })])],
				[m.mx_helpers(), r !== undefined && had.helpers.length > 0 && each([...had.helpers.map((p) => m.mx_pair({ a: p.name, b: p.state === "working" ? m.ade_word_busy() : m.mx_idle() })), Boolean(had.helpersMore) && m.mx_count_more({ n: had.helpersMore! })])],
				[m.mx_commands(), r !== undefined && had.commands.length > 0 && each([...had.commands.map((c) => m.mx_pair({ a: c.name, b: m.mx_since({ time: when(c.since, now()) }) })), Boolean(had.commandsMore) && m.mx_count_more({ n: had.commandsMore! })])],
			),
			sent ? button(m.mx_what_sent(), "to-sent", () => show(x.device, "sent", sent.id), "mx-link") : false,
			nodes(...kept).length > 0 ? hc("div", "mx-card", h("h4", null, r ? m.mx_stays() : m.mx_stays_then()), h("dl", null, ...nodes(...kept))) : x.list === "old" && note(m.mx_old_facts()),
		];
	}
	function thing(x: MachineView, id: string): Kid[] {
		const r = x.sent.find((y) => y.id === id) ?? sentSeen.get(key(x.device, id));
		if (!r) return [note(m.mx_no_record())];
		const [icons, word] = SENT[r.state] ?? ["unknown", m.ade_word_unknown], state = hc("p", "mx-state");
		state.append(icon(icons, state), h("span", null, word()), h("small", null, r.tab ? m.mx_tab_sent_to({ tab: r.tab, time: when(r.at, now()), name: x.label }) : m.mx_sent_to({ time: when(r.at, now()), name: x.label })));
		return [
			h("h3", { tabindex: "-1", "data-focus": "title" }, r.title), state,
			x.reach === "lost" && x.at !== undefined && note(m.mx_last_list({ time: when(x.at, now()) })),
			r.refused && note(m.mx_refused()),
			record === undefined ? h("p", { class: "mx-dim", role: "status" }, m.loading()) : record === "none" ? note(m.mx_no_record()) : record === "unread" ? card(m.mx_record_unread(), button(m.ade_retry(), "again-record", () => ((record = undefined), draw("title"), void fetchRecord(open!)))) : hc("div", "mx-card", h("h4", null, m.mx_history()), ul(m.mx_history(), ...record.states.map((s) => h("li", { class: "mx-event" }, h("time", null, when(s.at, now())), h("span", null, (SENT[s.state]?.[1] ?? m.ade_word_unknown)()))))),
			r.piece !== undefined && x.rows.some((y) => y.id === r.piece) && button(m.mx_see_work(), "to-piece", () => show(x.device, "piece", r.piece!), "mx-link"),
		];
	}
	function drawRead() {
		const top = pane.scrollTop, x = open && last.get(open.device);
		pane.replaceChildren(...(x && open ? nodes(!narrow() && closer(() => void back()), ...(open.kind === "piece" ? piece(x, open.id) : thing(x, open.id)), float(stale("again-read"))) : [])); // the list may be hidden behind it
		pane.scrollTop = top;
	}
	function closer(press: () => void) {
		const x = tap("x", "×");
		put(x, "aria-label", m.close());
		put(x, "data-focus", "x");
		x.onclick = press;
		return x;
	}
	function drawHead() {
		const low = narrow(), title = h("h2", { tabindex: "-1", "data-focus": "head" }, m.mx_title());
		head.replaceChildren(...nodes(low && open ? button(m.ru_all(), "up", () => void back(), "mx-up") : title, low ? closer(() => leave(true)) : button(m.tb_back(), "leave", () => leave(true))));
	}
	/** `want`: what the focus goes to, `else` where that is gone. */
	function draw(want?: string, other?: string) {
		if (closed) return;
		const active = document.activeElement as HTMLElement | null, inside = Boolean(active && el.contains(active)), was = inside ? active!.dataset.focus : undefined;
		put(el, "data-open", open ? "" : undefined);
		drawHead();
		drawList();
		drawRead();
		const aim = (id: string | undefined) => (id === undefined ? undefined : [...el.querySelectorAll<HTMLElement>("[data-focus]")].find((x) => x.dataset.focus === id));
		if (inside && active!.isConnected && !want) return;
		const to = want ? (aim(want) ?? aim(other) ?? aim("title") ?? aim("head")) : was !== undefined ? (aim(was) ?? aim("title") ?? aim("head")) : undefined;
		to?.focus({ preventScroll: true });
	}
	list.addEventListener("scroll", () => {
		if (!narrow()) return;
		const all = [...list.querySelectorAll<HTMLElement>(".mx-machine")], end = list.scrollTop > 0 && list.scrollTop + list.clientHeight >= list.scrollHeight - 2;
		const next = end ? all.length - 1 : all.reduce((found, s, i) => (s.offsetTop - list.scrollTop <= 90 ? i : found), 0);
		if (next === at || next < 0) return;
		at = next;
		list.querySelectorAll<HTMLElement>(".mx-tile").forEach((t, i) => put(t, "aria-current", i === at ? "true" : undefined));
	}, { passive: true });
	const turned = () => draw();
	const deaf = onNarrow(turned);
	psheet(el, { shut: () => leave(true), tab: "more", open: () => el.isConnected });
	stand(el);
	step(true);
	draw("head");
	void refresh();
	function leave(focus = false) {
		if (closed) return;
		closed = true;
		deaf();
		step(false);
		const veil = el.nextElementSibling;
		if (veil?.classList.contains("psheet-veil")) veil.remove();
		el.remove();
		gone(undefined, focus);
	}
	return {
		el, leave,
		/** The snapshot's `rev`: a new one reads the list again. */
		changed(rev: number) {
			if (rev === wanted) return;
			const first = wanted === undefined;
			wanted = rev;
			if (!first && !closed) void refresh();
		},
		unfold: () => {},
		away: () => leave(),
		/** A level up, or out. */
		escape: () => (back() || leave(true), true),
	};
}
export type MachinesPage = ReturnType<typeof mountMachines>;
