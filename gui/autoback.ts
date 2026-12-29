import { HEAD_KEY } from "../src/headkey.ts";
import type { BossWait, Net } from "../src/contracts/snapshot.ts";
import { clockOf } from "./auto.ts";
import { onSettings } from "./adelimits.ts";
import { phoneSheet } from "./backstack.ts";
import { h, nodes } from "./dom.ts";
import { type Answer, post } from "./post.ts";
import { fold, psheet, raise } from "./psheet.ts";
import { m } from "./sentences.ts";

// The return panel (docs/specs/2026-11-09-auto-mode.md, section 8, point 3): when the boss is back, one panel with what auto mode left. The parked waits come first, as the same cards the tower's rows draw (pressable): the boss's
// one batch of decisions (boss 2026-12-06, A1), each press resolving its card everywhere; a list written under AR-D3 (2026-11-21 to 2026-12-06) has lines that say where each went back to instead. Then the rest folded:
// what was cancelled or refused, what a tower answered on its own, what still waits, the boss's other computers' asks. Closing it leaves the cards as open waits. The list is the server's (`auto/report`); the panel opens once per report on
// each device: on the page's load, at once when this page's own switch ends auto mode, and on a page left open with the first snapshot after another door ended it (the cards raise no alert of their own, so a page that waited for a
// reload would show them nowhere; boss 2026-12-22).

/** One parked wait of the list, as the server wrote it (src/server/autotower.ts `ParkedRow`). */
export interface BackRow { workspace: string; head?: true; tower: string; id: string; text: string; type: string; from?: string; at: string; /** Where the card went when auto mode ended (docs/specs/2026-11-21-auto-return.md, AR-D3, AR-D4); absent in a list written before. */ returned?: "raiser" | "tower" | "gone" }
export interface BackLine { session: string; tool: string; kind: string; count: number; first: string; gist: string }
/** The last period's return list, the fields the panel reads (src/server/autotower.ts `Report`). */
export interface BackReport {
	v: 1; since: string; until: string; sleptMs?: number; on: string; off: string; parked: BackRow[]; lines: BackLine[];
	decided: { at: string; run: string; to: string; gist: string; basis: string }[]; stillWaiting: BackLine[]; boxes: { box: string; gist: string }[]; foreign: { at: string; why: string }[];
}
/** A report older than this is not news (the boss was away that long and the cards stand as open waits anyway). */
export const BACK_DAYS = 3;
export const BACK_KEY = "sb.auto.back";
type Opts = { locale?: "en" | "zh-TW" };
export interface BackDeps {
	net(): Net | undefined;
	/** The last list this device was shown (its `until`). */
	store: { get(): string | null; set(value: string): void };
	now(): number;
	post?(path: string, body: Record<string, unknown>): Promise<Answer>;
	locale?: Opts["locale"];
}

type Kit = { waitCard: typeof import("./waitcard.ts").waitCard; waitActions: typeof import("./asks.ts").waitActions; answerPost: typeof import("./answer.ts").answerPost };
let loading: Promise<Kit> | undefined;
const load = () => (loading ??= Promise.all([import("./waitcard.ts"), import("./asks.ts"), import("./answer.ts")]).then(([w, a, r]) => ({ waitCard: w.waitCard, waitActions: a.waitActions, answerPost: r.answerPost })));

/** The wait a parked row is about in the snapshot, with where its presses go: a tower's base by its workspace, else the head's own memory. */
export function openWait(net: Net | undefined, row: BackRow): { ws: string; key: string; wait: BossWait } | undefined {
	if (!row.head) {
		for (const b of net?.bases ?? []) {
			if (b.id !== row.workspace || !b.tower) continue;
			const w = b.tower.service?.memory?.bossWaits.find((x) => x.id === row.id);
			return w ? { ws: b.id, key: b.tower.key, wait: w } : undefined;
		}
		return undefined;
	}
	const head = net?.head, w = head?.service?.memory?.bossWaits.find((x) => x.id === row.id);
	return head && w ? { ws: HEAD_KEY, key: head.key, wait: w } : undefined;
}

const KIND: Record<string, (i: object, o?: Opts) => string> = { refused: m.back_kind_refused, cancelled: m.back_kind_cancelled, escaped: m.back_kind_escaped, trust: m.back_kind_trust, "still-waiting": m.back_kind_stillwaiting, "re-asked": m.back_kind_reasked, backstop: m.back_kind_backstop };
const lineText = (l: BackLine, o: Opts) => `${l.session || "?"}: ${l.tool} ${(KIND[l.kind] ?? (() => l.kind))({}, o)}${l.count > 1 ? ` ×${l.count}` : ""}${l.gist ? ` “${l.gist}”` : ""} (${clockOf(l.first)})`;
const list = (title: string, rows: string[]) => (rows.length ? h("section", { class: "auto-back-sec" }, h("h4", null, title), h("ul", null, ...rows.map((r) => h("li", null, r)))) : null);

export function mountBack(host: HTMLElement, d: BackDeps) {
	const o: Opts = d.locale ? { locale: d.locale } : {};
	const send = d.post ?? post;
	let shown: BackReport | undefined, cards = new Map<string, { update(w: BossWait, on?: boolean, ended?: boolean): void }>(), find = new Map<string, BackRow>();
	/** A list may have been written that this page has not read: at its load, after a snapshot with auto mode on, after its stream was down, and after a read that failed. */
	let due = true;
	/** Draws the cards of the open panel whose tower the snapshot lacked when it opened (a server that just started registers its towers one by one). */
	let arrived: ((net: Net | undefined) => void) | undefined;
	host.classList.add("auto-back");
	host.setAttribute("aria-labelledby", "auto-back-title");
	host.setAttribute("tabindex", "-1");
	host.hidden = true;
	const steps = phoneSheet(() => fold(host)), step = (on: boolean) => steps(on && !onSettings()); // in ADE on a phone Back puts it aside, as a swipe does; the settings page has no line to put it on

	async function open(report: BackReport): Promise<void> {
		shown = report;
		arrived = undefined;
		const kit = await load(), net = d.net(), said = h("p", { class: "auto-back-said", role: "status" });
		cards = new Map();
		find = new Map();
		let drawn = 0, settled = 0, absent: BackRow[] = [];
		const heading = h("h3", null), cardList = h("ul", { class: "auto-back-cards" }), settledLine = h("p", { class: "auto-back-settled" });
		// A list written under AR-D3 (2026-11-21 to 2026-12-06) closed its parked cards and sent them back: it says where, and nothing is left here to press.
		const returned = report.parked.filter((row) => row.returned);
		const wentTo = (row: BackRow) => (row.returned === "tower" ? m.back_to_tower({}, o) : row.returned === "gone" ? m.back_gone({ name: row.from ?? "?" }, o) : m.back_to_raiser({ name: row.from ?? "?" }, o));
		const place = (row: BackRow, net: Net | undefined) => {
			const at = openWait(net, row);
			if (!at) return void absent.push(row);
			if (at.wait.state || at.wait.answered) return void settled++;
			const key = `${at.ws}\u001f${row.id}`, card = kit.waitCard({ host: "row", wait: at.wait, ...(at.ws === HEAD_KEY ? { head: true } : {}), actions: kit.waitActions({ ws: at.ws, id: row.id, tower: at.key }, kit.answerPost(at.key)), done: (line) => (said.textContent = line) });
			card.update(at.wait, document.body?.dataset?.stale !== "true");
			cards.set(key, card);
			find.set(key, row);
			drawn++;
			cardList.append(h("li", { class: "auto-back-card" }, h("small", { class: "auto-back-from" }, row.tower), card.el));
		};
		/** The two counts; the line of settled cards goes when none is left. */
		const count = () => {
			const gone = settled + absent.length;
			heading.textContent = m.back_parked({ n: String(drawn) }, o);
			settledLine.textContent = m.back_settled({ n: String(gone) }, o);
			if (!gone) settledLine.remove();
		};
		for (const row of report.parked) if (!row.returned) place(row, net);
		count();
		const close = h("button", { type: "button", class: "pair-btn auto-back-close" }, m.back_close({}, o));
		close.onclick = () => closePanel();
		const rest = h("details", { class: "auto-back-rest" }, h("summary", null, m.back_rest({}, o)),
			list(m.back_cancelled({ n: String(report.lines.reduce((n, l) => n + (l.kind === "re-asked" ? 0 : l.count), 0)) }, o), report.lines.map((l) => lineText(l, o))),
			list(m.back_decided({ n: String(report.decided.length) }, o), report.decided.map((x) => `${clockOf(x.at)} → ${x.to}${x.gist ? `: ${x.gist}` : ""} (${m.back_basis({ basis: x.basis }, o)})`)),
			list(m.back_still({ n: String(report.stillWaiting.length) }, o), report.stillWaiting.map((l) => lineText(l, o))),
			list(m.back_boxes({ n: String(report.boxes.length) }, o), report.boxes.map((b) => `${b.box}: ${b.gist}`)),
			report.foreign.length ? h("p", { class: "auto-back-foreign" }, m.back_foreign({ n: String(report.foreign.length) }, o)) : null);
		fold(host, false); // a new list opens whole
		const fill = () => (host.replaceChildren(...nodes(
			h("h2", { class: "auto-back-title", id: "auto-back-title" }, m.back_title({}, o)),
			h("p", { class: "auto-back-when" }, m.back_when({ from: clockOf(report.since), until: clockOf(report.until) }, o),
				report.sleptMs ? m.back_sleep({ hours: Math.floor(Math.round(report.sleptMs / 60_000) / 60), minutes: Math.round(report.sleptMs / 60_000) % 60 }, o) : ""),
			returned.length ? h("section", { class: "auto-back-returned" }, h("h3", null, m.back_returned({ n: String(returned.length) }, o)), h("ul", null, ...returned.map((row) => h("li", null, `${row.id} · ${row.tower}: ${row.text} — ${wentTo(row)}`)))) : null,
			drawn ? h("section", { class: "auto-back-parked" }, heading, cardList, said) : returned.length ? null : h("p", { class: "auto-back-none" }, m.back_none({}, o)),
			settled + absent.length ? settledLine : null,
			rest, h("div", { class: "auto-back-acts" }, close))),
			// On a phone in ADE it is a sheet that holds questions: swiped away it is put aside, and only its own button records that he has seen it.
			psheet(host, { shut: () => closePanel(), aside: (folded) => step(!folded) }));
		fill();
		arrived = (net) => {
			const rows = absent, had = drawn;
			if (!rows.some((row) => openWait(net, row))) return;
			absent = [];
			for (const row of rows) place(row, net);
			count();
			if (!had) fill(); // with a card already there the new ones only join the list: a redraw would take the focus from what he is typing
		};
		host.hidden = false;
		raise(host as HTMLDialogElement);
		step(true);
		host.focus(); // the panel itself takes the focus when it opens, not its first card
	}
	function closePanel() {
		seen();
		step(false);
		host.hidden = true;
		(host as HTMLDialogElement).close?.();
	}
	/** This device has been shown the list: the close button, and Esc (the dialog's own `close`), both record it. */
	function seen() { if (shown) d.store.set(shown.until); }
	host.addEventListener("close", () => (seen(), step(false)));
	/** Reads the last list and opens it when this device has not been shown it, it is recent, and auto mode is not on again (`force`: this page just ended it, and its snapshot has not said so yet). */
	async function check(force = false): Promise<void> {
		if (!force && d.net()?.auto?.on) return;
		const r = await send("auto/report", {}).catch(() => undefined);
		if (!r || r.status === 0 || (r.status >= 500 && r.body.error !== "unavailable")) return void (due = true); // not read: the next snapshot asks again; a refusal stands, as does a server without auto mode (a secondary slot's)
		const report = r?.ok ? (r.body.report as BackReport | null | undefined) : undefined;
		if (!report || report.v !== 1 || typeof report.until !== "string" || !Array.isArray(report.parked)) return;
		if (shown?.until === report.until) return; // this page opened it already: a second draw would drop what he is answering
		const until = Date.parse(report.until);
		const seen = d.store.get();
		if ((seen && until <= Date.parse(seen)) || d.now() - until > BACK_DAYS * 86_400_000) return;
		await open(report);
	}
	return {
		open, check, close: closePanel,
		/** The page's stream was down: auto mode may have ended meanwhile, with no snapshot of it here. */
		missed: () => void (due = true),
		/** Each snapshot: a card still open follows its wait, one that was answered stays as it ended, and the first one after an end of auto mode opens that period's list. */
		async net(net: Net | undefined): Promise<void> {
			for (const [key, row] of find) {
				const at = openWait(net, row);
				if (at) cards.get(key)?.update(at.wait, document.body?.dataset?.stale !== "true", Boolean(at.wait.state));
			}
			if (!host.hidden) arrived?.(net);
			if (net?.auto?.on) return void (due = true);
			if (!due) return;
			due = false;
			await check();
		},
	};
}
