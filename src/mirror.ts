import { isPiPane } from "./answerpane.ts";
import type { HerdrCall, Pane } from "./herdr.ts";
import type { Found } from "./net.ts";
import { type OpenScreen, polled, type Screen } from "./screen.ts";

// The terminal mirror: what a session's pane shows, for the page's terminal tile. One reader per mirrored pane takes its rows from a screen (screen.ts): Herdr's live stream, or `pane.read` where that does not work.
// The live stream wakes the reader as the pane changes, and it sends at most as often as each stream may be sent to (`every`); polling reads every 250 ms while the screen changed in the last 2 s, else every second.
// Only the rows that changed are sent, on the streams of the pages that have the tile open, with every row again on attach, after a size change, and every 10 s, and an empty frame once a second while nothing changes.
// A stream whose connection is not drained is sent nothing; once it is, it gets the rows it has not got, as they are then.
// A stream asks for a session's mirror with POST …/mirror {stream, on}; the reader is shared by every stream on that session and stops when
// the last one leaves, when the unit leaves the registry or its pane runs something else, or after 10 failed reads in a row (`ended`).
// A pane an answer opened (answerpane.ts; keys `grant:<id>`) is mirrored the same way as a "bare" reader: no registry entry, no pi on it, no secret to hide. Because nothing hides a pi pane's secret, the pane
// is looked at with every read (`pane.get` beside the rows) and a frame is sent only if it still has its terminal and runs no agent and carries no `sb_role`; if not, the reader ends with "The pane closed."
// and its grant ends with it (`Bare.drop`), as it does when Herdr no longer has the pane. A bare reader does not count toward a page's two terminals.
// While the session file's open call is secret_drop no row is read and no live stream is open, and the pages hear `hidden` instead. A live stream may bring the prompt before the file is looked at, so the file is looked at
// again with the rows in hand, and they are dropped if a secret is open by then or was opened and closed since the last look (`covered`). Rows are display data only:
// nothing here reads them for meaning, and the sanitizer keeps SGR (colours and attributes) and drops every other escape and control.

export const FAST_MS = 250, SLOW_MS = 1000, CALM_MS = 2000, WHOLE_MS = 10_000, SIZE_MS = 2000, FAILS = 10, MAX_ROWS = 120, MAX_ROW = 4096, PER_STREAM = 2, PANES = 6, FRESH_MS = 3000, EVERY_MS = 33, RETRY_MS = 60_000;
export type Send = (event: string, data: unknown) => void;
export type TimerId = ReturnType<typeof setTimeout> | number;
export interface Timer { now(): number; set(run: () => void, ms: number): TimerId; clear(id: TimerId | undefined): void }
/** `observe`: Herdr's live stream; without it every pane is polled. `secret`: ask.ts `secretOf`. */
export interface MirrorDeps { call?: HerdrCall; observe?: OpenScreen; lookup(key: string): Found | undefined; secret(file: string): Promise<{ open: boolean; last?: string }>; canonical(file?: string): string | undefined; timer?: Timer }
/** How a page's stream may be sent to: at most once in `every` ms, and only while what it was sent has left (`drained`). */
export interface Pace { every?: number; drained?(): boolean }
interface Viewer extends Required<Pace> { send: Send; at: number; whole: boolean; hidden: boolean; owed: Set<number> }
/** A pane the mirror reads without a session: `terminal` is the one it had when granted; `drop` ends the grant when the reader ends because the pane closed, changed terminal, or turned into a pi session or a tower. */
export interface Bare { pane: string; terminal?: string; drop?(): void }
/** `polls`: until when it is polled (0: the live stream); `again`: something waits to be taken; `wait`: how soon a viewer that was held back may be sent to; `secret`: the last secret_drop the file named. */
interface Reader {
	key: string; pane: string; file: string; bare?: Bare; viewers: Map<string, Viewer>; rows: string[]; raw: string[]; cols: number; lines: number; seq: number; changed: number; whole: number; sized: number; fails: number; hidden: boolean; secret?: string;
	screen?: Screen; polls: number; opened: number; looking?: Promise<void>; busy: boolean; again: boolean; wait: number; timer?: TimerId; gone: boolean;
}

// CSI (kept only as SGR: final m, no intermediates, digits and separators), OSC/DCS/SOS/PM/APC up to BEL or ST, any other escape, C0 and C1.
const ESCAPES = /\x1b(?:\[([0-?]*)([ -/]*)([@-~]|(?=\x1b)|$)|[\]PX^_][^]*?(?:\x07|\x1b\\|$)|[ -/]*[0-~]?)|[\u0000-\u001f\u007f-\u009f]/g;
/** One row as the page may draw it: SGR only, at most 4 KB, never ending inside an escape, and without trailing blanks in the terminal's
 *  own colours (after a reset or no SGR at all), which Herdr pads every row with: they show nothing and were two thirds of a frame. */
export function sanitize(row: string): string {
	let kept = row.replace(ESCAPES, (all, params?: string, inter?: string, final?: string) => (final === "m" && !inter && /^[0-9;:]{0,64}$/.test(params!) ? all : ""));
	const blank = / +$/.exec(kept), last = blank && kept.slice(0, blank.index).match(/\x1b\[[0-9;:]*m/g)?.at(-1);
	if (blank && (!last || last === "\x1b[0m" || last === "\x1b[m")) kept = kept.slice(0, blank.index);
	if (Buffer.byteLength(kept) <= MAX_ROW) return kept;
	return Buffer.from(kept).subarray(0, MAX_ROW).toString("utf8").replace(/\ufffd$/, "").replace(/\x1b(\[[0-9;:]*)?$/, "");
}
const timers: Timer = { now: Date.now, set: (run, ms) => setTimeout(run, ms).unref(), clear: (id) => clearTimeout(id) };
const no = (status: number, error: string, reason: string) => ({ status, body: { error, reason } });

export function createMirrors({ call, observe, lookup, secret, canonical, timer = timers }: MirrorDeps) {
	const streams = new Map<string, Required<Pace> & { send: Send; keys: Set<string> }>(), readers = new Map<string, Reader>(), started = new Map<string, number>();
	const frame = (r: Reader, set: [number, string][], whole?: true) => ({ key: r.key, seq: r.seq, rows: r.rows.length, cols: r.cols, ...(whole && { whole }), set });
	const shut = (r: Reader) => (r.screen?.stop(), (r.screen = undefined));
	const leave = (r: Reader) => (timer.clear(r.timer), shut(r), (r.gone = true));
	const end = (r: Reader, reason: string) => {
		if (r.gone) return;
		leave(r);
		readers.delete(r.key);
		if (r.bare && reason === "The pane closed.") r.bare.drop?.(); // the grant ends with its pane's reader
		r.viewers.forEach((v, id) => void (streams.get(id)?.keys.delete(r.key), v.send("mirror", { key: r.key, ended: reason })));
		r.viewers.clear(); // a read still on its way delivers to nobody
	};
	const detach = (id: string, key: string) => {
		const r = readers.get(key);
		streams.get(id)?.keys.delete(key);
		if (!r?.viewers.delete(id) || r.viewers.size) return;
		leave(r); // the last viewer left: no more reads
		readers.delete(key);
	};
	/** What each viewer gets after a read: every row when it needs them, the ones it has not got, or an empty frame once a second so it knows it is current. One that may not be sent to yet keeps what it is owed. */
	const deliver = (r: Reader, changed: number[]) => {
		const now = timer.now(), all = now - r.whole >= WHOLE_MS;
		if (all) r.whole = now;
		for (const v of r.viewers.values()) {
			for (const i of changed) v.owed.add(i);
			if (all || r.hidden) v.whole = true;
			if ((r.hidden ? v.hidden : !v.whole && !v.owed.size) && now - v.at < SLOW_MS) continue;
			const open = v.drained(), next = open ? v.at + v.every - now : FAST_MS;
			if (!open || next > 0) { r.wait = Math.min(r.wait, next); continue; }
			const set = (v.whole ? r.rows.map((_, i) => i) : [...v.owed].sort((a, b) => a - b)).map((i): [number, string] => [i, r.rows[i]!]);
			v.send("mirror", r.hidden ? { key: r.key, hidden: true } : frame(r, set, v.whole || undefined));
			Object.assign(v, { at: now, whole: r.hidden, hidden: r.hidden });
			v.owed.clear();
		}
	};
	/** Whether a secret keeps this reader from its pane now, or kept it at any time since the last look: then the screen is closed and what it holds is dropped, and the pages hear `hidden` while it is open. */
	const covered = async (r: Reader) => {
		if (r.bare) return false;
		const { open, last } = await secret(r.file), passed = r.secret !== undefined && last !== undefined && last !== r.secret;
		if (r.gone) return true; // detached meanwhile: no Herdr call for nobody
		[r.secret, r.hidden] = [last ?? "", open];
		if (!open && !passed) return false;
		shut(r);
		if (open) (r.rows = r.raw = []), deliver(r, []);
		else r.again = true; // it is over: the screen is opened anew
		return true;
	};
	/** The pane's size, and whether it still runs what it did. A live screen of another size is opened anew. */
	const look = (r: Reader) => (r.looking ??= (async () => {
		const [{ pane }, { layout }] = (await Promise.all([call!("pane.get", { pane_id: r.pane }), call!("pane.layout", { pane_id: r.pane })])) as [{ pane: Pane & { scroll?: { viewport_rows?: number } } }, { layout: { panes: { pane_id: string; rect: { width: number } }[] } }];
		if (r.gone) return;
		if (!r.bare && (pane.agent !== "pi" || canonical(pane.agent_session?.value) !== r.file)) return end(r, "The pane runs something else now.");
		const cols = layout.panes.find((p) => p.pane_id === r.pane)?.rect.width ?? r.cols, lines = pane.scroll?.viewport_rows ?? 0;
		if (cols !== r.cols || lines !== r.lines) (r.whole = 0), r.screen && !r.polls && (shut(r), wake(r));
		if (r.fails) wake(r);
		Object.assign(r, { cols, lines, sized: timer.now(), fails: 0 });
	})().finally(() => (r.looking = undefined)));
	const open = (r: Reader) => {
		const now = timer.now(), live = observe && now >= r.polls && r.lines > 0 && r.cols > 0 ? observe : undefined;
		Object.assign(r, { opened: now, polls: live ? 0 : now + RETRY_MS });
		const screen: Screen = (live ?? polled(call!))(r.pane, { rows: r.lines, cols: r.cols }, (what) => {
			if (r.screen !== screen) return;
			if (what === "broken") (r.polls = timer.now() + RETRY_MS), shut(r);
			if (what === "resized") r.sized = 0;
			wake(r);
		});
		return (r.screen = screen);
	};
	async function read(r: Reader) {
		const found = r.bare ? undefined : lookup(r.key);
		if (!r.bare && (!found?.live || found.pane !== r.pane || found.file !== r.file)) return end(r, "The session is no longer live in this pane.");
		if (await covered(r)) return; // a secret is typed into that screen: nothing is read
		if (r.polls && observe && timer.now() >= r.polls) shut(r); // the live stream is tried again
		if (timer.now() - r.sized >= SIZE_MS) {
			const looked = look(r);
			if (r.screen && !r.polls && r.sized) looked.catch((error) => ((r.sized = timer.now() - SIZE_MS + SLOW_MS), failed(r, error))); // a live screen goes on meanwhile: Herdr answers some requests 100 ms late
			else await looked;
		}
		if (r.gone) return;
		// A bare pane is looked at with every read, and what was read is dropped unsent if it is a pi session or a tower by now.
		const screen = r.screen ?? open(r), [taken, bare] = (await Promise.all([screen.take(), r.bare ? call!("pane.get", { pane_id: r.pane }) : undefined])) as [string[] | undefined, { pane: Pane } | undefined];
		if (r.bare && bare && ((Boolean(r.bare.terminal) && bare.pane.terminal_id !== r.bare.terminal) || isPiPane(bare.pane))) return end(r, "The pane closed.");
		if (r.gone || r.screen !== screen || (await covered(r))) return;
		if (r.polls || r.bare) r.fails = 0;
		else if (r.fails) return; // Herdr does not say what the pane runs: nothing is sent until it does
		if (!taken && timer.now() - r.opened >= FRESH_MS) (r.polls = timer.now() + RETRY_MS), shut(r), (r.again = true); // nothing came: it is polled
		const raw = taken?.slice(-MAX_ROWS) ?? r.raw, rows = raw.map((row, i) => (row === r.raw[i] ? r.rows[i]! : sanitize(row))), changed = rows.flatMap((row, i) => (row !== r.rows[i] ? [i] : []));
		if (!rows.length) return; // the first frame is on its way
		if (rows.length !== r.rows.length) r.whole = 0; // a size change sends every row
		if (changed.length) [r.seq, r.changed] = [r.seq + 1, timer.now()];
		[r.rows, r.raw] = [rows, raw];
		deliver(r, changed);
	}
	const failed = (r: Reader, error: unknown) => {
		if (r.gone) return;
		if (r.bare && (error as { code?: unknown }).code === "pane_not_found") end(r, "The pane closed.");
		else if (++r.fails >= FAILS) end(r, "The pane could not be read.");
	};
	const loop = async (r: Reader) => {
		started.set(r.key, timer.now());
		Object.assign(r, { busy: true, again: false, wait: SLOW_MS });
		await read(r).catch((error) => failed(r, error));
		r.busy = false;
		if (!r.gone) plan(r);
	};
	/** When the reader looks next: as soon as a page may be sent to when something waits, else after a second at most. */
	const plan = (r: Reader) => {
		const now = timer.now(), idle = r.polls && now - r.changed < CALM_MS ? FAST_MS : r.wait;
		timer.clear(r.timer);
		r.timer = timer.set(() => void loop(r), r.again ? Math.max(0, started.get(r.key)! + EVERY_MS - now) : idle);
	};
	const wake = (r: Reader) => ((r.again = true), r.busy || r.gone || plan(r));
	return {
		/** A page's stream connected (`hello`), and may now attach mirrors. */
		open: (id: string, send: Send, { every = EVERY_MS, drained = () => true }: Pace = {}) => void streams.set(id, { send, every, drained, keys: new Set() }),
		/** The stream closed: everything it held is detached. */
		close(id: string) {
			for (const key of streams.get(id)?.keys ?? []) detach(id, key);
			streams.delete(id);
		},
		/** POST …/sessions/<key>/mirror {stream, on}: attach this stream to the session's mirror, or detach it. `bare`: the key is a granted pane (POST …/panes/<grant>/mirror), read with no session behind it. */
		toggle(key: string, { stream, on }: Record<string, unknown>, bare?: Bare) {
			const s = typeof stream === "string" ? streams.get(stream) : undefined;
			if (!s || typeof on !== "boolean") return no(400, "bad_request", "Name this page's stream and whether to show the terminal; reload the page if it reconnected.");
			if (!on) return detach(stream as string, key), { status: 200, body: { attached: false } };
			const found = bare ? undefined : lookup(key);
			if (!bare && (!found?.live || !found.pane || !found.file)) return no(409, "not_live", "This session is no longer live in a pane.");
			const [pane, file] = bare ? [bare.pane, ""] : [found!.pane!, found!.file!];
			if (!call) return no(503, "unavailable", "This server cannot reach Herdr.");
			if (!bare && !s.keys.has(key) && [...s.keys].filter((k) => !readers.get(k)?.bare).length >= PER_STREAM) return no(429, "too_many", `A page shows at most ${PER_STREAM} terminals; close one first.`);
			const kept = readers.get(key), had = kept?.pane === pane && kept.file === file ? kept : (kept && end(kept, "The session moved to another pane."), undefined);
			if (!had && readers.size >= PANES) return no(429, "too_many", `This server mirrors at most ${PANES} terminals at once; close one first.`);
			const r: Reader = had ?? { key, pane, file, ...(bare ? { bare } : {}), viewers: new Map(), rows: [], raw: [], cols: 0, lines: 0, seq: 0, changed: timer.now(), whole: 0, sized: 0, fails: 0, hidden: false, polls: 0, opened: 0, busy: false, again: false, wait: SLOW_MS, gone: false };
			readers.set(key, r).get(key)!.viewers.set(stream as string, { send: s.send, every: s.every, drained: s.drained, at: 0, whole: true, hidden: false, owed: new Set() });
			s.keys.add(key);
			if (!had) r.timer = timer.set(() => void loop(r), Math.max(0, (started.get(key) ?? -FAST_MS) + FAST_MS - timer.now())); // one loop per reader; on and off again keeps 4 reads a second
			else if (r.rows.length || r.hidden) deliver(r, []); // a page joining a running mirror gets every row at once
			return { status: 200, body: { attached: true } };
		},
		/** Whether this stream holds the session's mirror, of this pane, and was sent a frame in the last 3 s (the key pad's precondition). */
		fresh: (id: string, key: string, pane: string) => { const r = readers.get(key), v = r?.pane === pane ? r.viewers.get(id) : undefined; return Boolean(v && v.at && timer.now() - v.at <= FRESH_MS); },
		/** The keys of the mirrors being read now. */
		active: () => [...readers.keys()],
		stop() {
			readers.forEach(leave);
			[readers, streams, started].forEach((m) => m.clear());
		},
	};
}
