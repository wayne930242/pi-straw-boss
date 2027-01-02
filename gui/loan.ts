import type { Loan } from "../src/contracts/loan.ts";
import type { Net } from "../src/contracts/snapshot.ts";
import { bare, narrow, onNarrow, whenOf } from "./adelimits.ts";
import { h, hc, put, tap } from "./dom.ts";
import { type Answer, post } from "./post.ts";
import { html } from "./render.ts";
import { formatRoute, type Route } from "./router.ts";
import { locate } from "./scene.ts";
import { m } from "./sentences.ts";

// The line «his Mac is lent to X» (`net.loan`, src/contracts/loan.ts): one line at the top of ADE's list, above a phone's bar, in Dashboard's header, and under Zen's strip. One element, moved to where the page's mode has it; a chunk of its own,
// loaded with loan.css by loandoor.ts. The names and what still runs come from others: text alone, never markup.

export interface LoanDeps {
	net(): Net | undefined;
	/** He goes to the conversation: what stands over it goes (ADE). */
	talk(): void;
	/** Takes the page to it, out of Zen first. */
	open(route: Route): void;
	post?(path: string, body: Record<string, unknown>): Promise<Answer>;
	now?(): number;
	/** Runs `fn` in `ms`; the function it gives takes that back. */
	later?(fn: () => void, ms: number): () => void;
}
export type LoanState = "lent" | "later" | "late" | "next" | "free" | "early";
export interface LoanWords {
	state: LoanState;
	/** The words before a name, the name, and those after it: a long name is cut alone, and the rest stays whole. */
	title: [before: string, name: string, after: string];
	time?: string;
	/** Who is done, where there is room for it. */
	done?: string;
	/** What still runs. */
	left?: string;
}

/** It ended well, and nothing that went wrong before may have left the computer untidy. */
const clean = ({ how, untidy }: NonNullable<Loan["ended"]>) => !untidy && (how === "given-back" || how === "turns-done");

/** What the line says of `loan` at `now`: every mode says it from here. */
export function loanWords(loan: Loan, now: number): LoanWords {
	const { ended, until, planned } = loan, at = (t: number) => whenOf(t, now), nameOf = (name: string) => bare(name).slice(0, 200);
	const whole = (words: string): LoanWords["title"] => [words, "", ""];
	const around = (say: (of: { name: string }) => string, name: string): LoanWords["title"] => {
		const [before, after = ""] = say({ name: "\0" }).split("\0");
		return [before!, nameOf(name), after];
	};
	if (ended) {
		const time = at(ended.at);
		if (ended.next) return { state: "next", title: around(m.loan_next, ended.next.name), ...(ended.next.since === undefined ? {} : { time: m.loan_since({ time: at(ended.next.since) }) }) };
		if (clean(ended)) return { state: "free", title: whole(m.loan_free({ time })), done: m.loan_done({ name: nameOf(loan.who.name) }) };
		return { state: "early", title: whole(m.loan_early()), time, ...(ended.left ? { left: m.loan_left({ left: ended.left }) } : {}) };
	}
	const lent = around(m.loan_lent, loan.who.name);
	if (until === undefined) return { state: "lent", title: lent, time: m.loan_since({ time: at(loan.since) }) };
	if (now > until) return { state: "late", title: around(m.loan_late, loan.who.name), time: m.loan_due({ time: at(until) }) };
	if (loan.later !== undefined && (planned === undefined || until > planned)) return { state: "later", title: lent, time: m.loan_later({ time: at(until) }) };
	return { state: "lent", title: lent, time: m.loan_until({ time: at(until) }) };
}
/** All of it as one sentence, as Zen writes it and a screen reader hears it. */
const sentence = (w: LoanWords) => [w.title.join(""), w.time, w.left].filter(Boolean).join(m.loan_join());

/** He has seen that it is free this long after a sign that he is there. */
const SEEN_MS = 10_000;
/** A field he wrote in this lately is one he is typing in; and so often it looks again while it waits. */
const TYPING_MS = 5000, AGAIN_MS = 1000;
const FIELD = "textarea, input, [contenteditable]";
/** The computer: its frame and foot, and what stands on its screen while it is in use. */
const ICON = '<span class="loan-ico" aria-hidden="true"><svg viewBox="-80 -80 160 160" focusable="false"><path d="M-52-51c10 0 20 5 30 6 10 0 19-1 30-2 11-1 23-2 31-1 7 0 12 1 12 8 1 8-1 20-1 32-1 11 0 21-3 25-3 4-10 3-20 2-11-2-23-3-34-3-11 1-24 3-32 3-7 1-11-1-12-9-2-7-1-20-1-30 0-10-2-20-1-30 0-1-2-1-2 0-1 10-3 20-5 30-1 10-2 21-1 31 1 11 12 21 22 22 10 1 23 0 33-1 10-1 20 1 31 1 12 1 23 3 32-9 8-11 3-23 3-32 0-10 3-22 3-32 0-11-13-21-23-23-9-1-22-1-32-1-11 0-21-1-31 1-9 1-19 7-29 8-3 0-3 4 0 4zM-72 56c16 0 33 7 49 5 16-1 31-2 47-2 16-1 33-4 49-4 2 1 2-2 0-2-16-1-32-7-48-9-16-1-33-2-49-3-16-1-32 8-48 9-4 0-3 6 0 6z"/><path class="loan-in" d="M-31-31c5-3 21-2 31-2 10 0 25-1 30 2 5 3 2 12 2 17 0 6 3 13-2 16-5 3-20 2-30 2-10 0-26 1-31-2-5-3-2-11-2-17 0-5-3-13 2-16z"/></svg></span>';
const wait = (fn: () => void, ms: number) => {
	const t = setTimeout(fn, ms);
	(t as unknown as { unref?(): void }).unref?.();
	return () => clearTimeout(t);
};
/** Writes only what differs. */
const write = (on: HTMLElement, value: string) => void (on.textContent !== value && (on.textContent = value));

export function mountLoan({ net, talk, open, post: send = post, now = Date.now, later = wait }: LoanDeps) {
	const before = hc("span", "loan-before"), name = hc("span", "loan-name"), after = hc("span", "loan-after"), done = hc("span", "loan-done");
	const words = hc("span", "loan-words", hc("span", "loan-title", before, name, after), done), join = hc("span", "loan-join"), time = hc("span", "loan-time"), left = hc("span", "loan-left");
	const go = hc("a", "loan-go", html(ICON), words, join, time, left), x = tap("loan-x", "×"), el = hc("div", "loan", go, x);
	const said = h("p", { class: "loan-said", role: "status", "aria-live": "polite" });
	document.body.append(said);

	/** What a screen reader was last given: each state once. It is written a moment later, once the region is one it follows. */
	let heard = "", unsaid: (() => void) | undefined;
	const say = (text: string) => {
		if (text === heard) return;
		heard = text;
		unsaid?.();
		if (!text) return void write(said, "");
		unsaid = later(() => write(said, text), 100);
	};

	// ---------- seen ----------
	/** An end he could have seen: nobody goes on, so the computer is his. */
	const stands = () => {
		const loan = net()?.loan, ended = loan?.ended;
		return loan && ended && !ended.next ? { id: loan.id, at: ended.at, clean: clean(ended), key: `${loan.id}@${ended.at}` } : undefined;
	};
	type End = NonNullable<ReturnType<typeof stands>>;
	let armed: { key: string; cancel(): void } | undefined, told: string | undefined, failed: string | undefined, shut: string | undefined, typed = -Infinity, over: Element | undefined;
	const inSight = () => {
		if (!el.isConnected || document.hidden || el.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) === false) return false;
		const at = el.getBoundingClientRect(), hit = document.elementFromPoint?.(at.left + at.width / 2, at.top + at.height / 2);
		return hit === undefined || el.contains(hit); // nothing lies over it
	};
	/** Nothing moves under him: not while he types, nor while the pointer is on what would shift. */
	const busy = () => (now() - typed < TYPING_MS && Boolean(document.activeElement?.matches(FIELD))) || Boolean(over && (el.closest(".ade-list, #hud") ?? el).contains(over));
	/** Tells the server which end he saw; false: it did not get there. */
	async function tell(end: End) {
		told = end.key;
		const answer = await send("loan/seen", { id: end.id, at: end.at }).catch(() => undefined);
		if (answer?.ok) return true;
		[told, failed] = [undefined, end.key];
		return false;
	}
	const disarm = () => (armed?.cancel(), (armed = undefined));
	const arm = (key: string, ms: number) => {
		armed = { key, cancel: later(() => {
			const end = stands();
			armed = undefined;
			if (end?.key !== key) return;
			if (busy()) return arm(key, AGAIN_MS);
			void tell(end);
		}, ms) };
	};
	// ---------- from the phone's notice ----------
	/** The loan whose notice he pressed (empty: a notice that did not say which). Until he has seen its line once, a card of Zen's does not hide it (loan.css). */
	let notice: string | undefined, leaving: (() => void) | undefined;
	const met = () => void (leaving = later(() => {
		if (busy()) return met();
		leaving = notice = undefined;
		draw();
	}, leaving ? AGAIN_MS : SEEN_MS));
	/** A press, a key or a touch of his. A page that stands open says nothing of him, nor does what the pointer passes over. */
	function press() {
		const end = stands();
		if (!end && el.hasAttribute("data-came") && !leaving && inSight()) met(); // the computer is not his yet: there is no end to see
		// Any other end may have left the computer untidy: only × says he saw that.
		if (!end?.clean || now() <= end.at || [told, shut, armed?.key].includes(end.key) || !inSight()) return;
		disarm();
		arm(end.key, end.key === failed ? 0 : SEEN_MS);
	}
	const wrote = (e: Event) => void ((e.target as Element | null)?.matches?.(FIELD) && (typed = now()));
	for (const type of ["keydown", "input"]) document.addEventListener(type, wrote, true);
	for (const type of ["pointerdown", "keydown", "touchstart"]) document.addEventListener(type, press, { capture: true, passive: true });
	document.addEventListener("pointerover", (e) => (over = e.pointerType === "touch" ? undefined : (e.target as Element)), true);
	document.addEventListener("pointerout", (e) => void (e.relatedTarget || (over = undefined)), true); // it left the window
	x.onclick = () => {
		const end = stands();
		if (!end) return;
		disarm();
		shut = end.key; // gone from this page at once
		draw();
		void tell(end).then((ok) => {
			if (ok || shut !== end.key) return;
			shut = undefined;
			draw();
		});
	};

	// ---------- the way to the agent ----------
	let route: Route | undefined;
	const routeTo = (loan: Loan): Route | undefined => {
		const next = loan.ended?.next, session = next ? next.session : loan.who.session, away = net()?.away;
		if (!session || (!next && loan.ended?.how === "session-gone")) return; // the line names the next one, so it leads to no other
		const ws = locate(net(), session)?.base.id ?? [...(away?.needs ?? []), ...(away?.rows ?? [])].find((r) => r.session === session)?.workspace;
		return ws === undefined ? undefined : { view: "session", ws, key: session };
	};
	go.onclick = (e) => {
		if (!route || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // a new tab or window is the browser's
		e.preventDefault(); // and the router leaves it alone
		talk();
		open(route);
	};

	// ---------- where it stands ----------
	/** ADE's list, or a phone's bar; Zen's layer; else the header, as on ADE's settings page, which has neither list nor bar. */
	function place() {
		const page = document.documentElement.dataset, ade = page.mode === "ade" && document.body.dataset.route !== "settings";
		const where = ade ? (narrow() ? "bar" : "ade") : page.view === "zen" ? "zen" : "dash";
		const host = ade ? document.querySelector<HTMLElement>(where === "bar" ? ".ade-bar" : ".ade-find") : document.getElementById(where === "zen" ? "zen" : "hud");
		if (!host) return el.remove(); // ADE's page is not here yet
		el.dataset.where = where;
		if (where === "bar") return void (host.firstElementChild !== el && host.prepend(el));
		if (where === "dash") {
			const nav = document.getElementById("map-nav")!;
			return void (nav.nextElementSibling !== el && nav.after(el));
		}
		if (host.lastElementChild !== el) host.append(el);
	}
	/** It follows the clock by itself: past the expected end, and over midnight, where a time is named by its day. */
	let tick: (() => void) | undefined;
	function draw() {
		tick?.();
		const loan = net()?.loan, end = stands();
		if (armed && armed.key !== end?.key) disarm();
		if (!loan || (end && end.key === shut)) {
			if (el.hasAttribute("data-came")) (notice = undefined), el.removeAttribute("data-came");
			return (el.remove(), say(""));
		}
		el.toggleAttribute("data-came", notice === "" || notice === loan.id);
		const at = now(), w = loanWords(loan, at), turns = !loan.ended && loan.until !== undefined && at <= loan.until ? loan.until + 1 : Infinity;
		tick = later(draw, Math.min(turns, new Date(at).setHours(24, 0, 0, 0)) - at);
		el.dataset.state = w.state;
		[before, name, after].forEach((part, i) => write(part, w.title[i]!));
		write(done, w.done ?? "");
		write(join, w.time ? m.loan_join() : "");
		write(time, w.time ?? "");
		write(left, w.left ?? "");
		route = routeTo(loan);
		const href = route && formatRoute(route);
		put(go, "href", href);
		put(go, "data-route", href);
		x.hidden = !end;
		put(x, "aria-label", m.loan_got());
		say(sentence(w));
		place();
	}
	onNarrow(draw);
	document.addEventListener("visibilitychange", () => void (document.hidden || draw())); // a hidden page's timers run late
	return { draw, came: (loan: string) => ((notice = loan), draw()) };
}
