import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AskRowV1 } from "./asktypes.ts";
import { capDir, type MainCap, readCaps, readSent } from "./capacity.ts";
import { queueDir, readTickets } from "./capqueue.ts";
import type { CarRowV1 } from "./carline.ts";
import { CARRY_MS, readCarry } from "./carry.ts";
import { claimBack } from "./claimback.ts";
import { type AskItem, claimHistory, type ClaimRow, CLAIMS, darkness, DAY, type Ended, type History, HOUR, inLine, judge, type Kid, lastThere, type LinkFact, question, ranFor, type Span, STEP, STILL_MIN, type Taken, type Track, WEEK, type Work, type World } from "./claims.ts";
import { execFileExe } from "./exe.mjs";
import { heavyDirOf, openTable, slotCountOf } from "./heavyslots.ts";
import { readHold } from "./hold.ts";
import type { Ask } from "./host.ts";
import { hostRows } from "./host/launch-proof.ts";
import { leadProject } from "./lead.ts";
import { readLines } from "./lineboard.ts";
import { ownsIn } from "./lines.ts";
import type { createPool } from "./pool/tool.ts";
import { poolEnabled, readPools } from "./pool/store.ts";
import { ticketClaims } from "./pool/tickets.ts";
import { seatOwner } from "./seat.ts";
import { readSlept } from "./server/awake.ts";
import { lockDirOf } from "./server/trainlock.ts";
import type { Kit } from "./state.ts";
import { CHANGED_EVENT } from "./todoledger.ts";

// The look behind claims.ts in a main's own session (docs/specs/2026-12-24-claims.md): it rides the minute look the session has, gathers what stands behind each claimed todo, writes the answer into the main's capacity file, and
// asks the main once a day at most. It reads this session's branch in memory and small local files; it starts no server and reads no other session's file.

const RETRY = 2 * 60_000, GIT_MS = 10_000, LIVE_JOB = 60_000, ON_ITS_WAY = new Set(["sent", "waiting", "riding"]);
export interface ClaimDeps {
	/** The rows this session already gets from the server for its cars and for the questions open to the boss; undefined while the server has not answered lately. */
	cars(): readonly CarRowV1[] | undefined;
	asks(): readonly AskRowV1[] | undefined;
	/** Since when a quota pause holds this session. */
	paused(): number | undefined;
	/** Writes the rows into the main's capacity file; undefined when this session judges none. */
	write(rows: ClaimRow[] | undefined): void;
	/** When its capacity file was last written before this start: a crash leaves it, and every hour writes it. */
	before?(): number | undefined;
	/** The pool's way back for todos of this list (pool/tool.ts). */
	pool?: Pick<ReturnType<typeof createPool>, "giveBack" | "itemOfTodo">;
	/** This wake's turn is no new work to the idle clocks (wrapup.ts). */
	ownWake(): void;
	ask?: Ask;
	/** pi-loop-monitor's folder (`~/.pi/loops`). */
	loopsDir?: string;
	tip?: typeof branchTip;
}

/** The newest commit of a branch, here or as last fetched (epoch ms); null when the branch or its repository is gone, undefined when git did not say. */
export const branchTip = (repo: string, ref: string) => new Promise<number | null | undefined>((done) => {
	if (!existsSync(repo)) return done(null);
	execFileExe("git", ["-C", repo, "for-each-ref", "--format=%(committerdate:unix)", `refs/heads/${ref}`, `refs/remotes/*/${ref}`], { encoding: "utf8", deadline: GIT_MS, windowsHide: true }, (error, out) =>
		done(error ? undefined : ((at) => (Number.isFinite(at) ? at * 1000 : null))(Math.max(...String(out).split("\n").flatMap((l) => (/^\d+$/.test(l.trim()) ? [Number(l)] : []))))));
});

type Named = { id: number; uid?: string };
/** What another main's own file says of a todo it holds; undefined when no file here names it. Two mains that wait on each other wait on nothing. */
export function elsewhere(caps: readonly MainCap[], me: string, start: Pick<Track, "key" | "id">, link: string, seen: ReadonlySet<string> = new Set()): LinkFact | undefined {
	const ref = link.slice("todo:".length), [prefix, id] = ref.startsWith("t_") ? [] : ref.split("#"), is = (t: Named) => (prefix === undefined ? t.uid === ref : t.id === Number(id));
	const c = caps.find((x) => (prefix === undefined || x.session.slice(0, 8) === prefix) && (x.claims?.some(is) || x.closed?.some(is) || x.waitTodos?.some(is)));
	if (!c) return undefined;
	const row = c.claims?.find(is);
	if (!row) return { state: c.closed?.some(is) ? "ended" : c.claims ? "idle" : "unknown" };
	if (row.state !== "waiting" && row.state !== "unknown") return { state: row.state === "worked" || row.state === "queued" ? "open" : "idle" };
	const blind = { state: row.state === "waiting" ? "open" : "unknown" } as const, key = `${c.session}#${row.id}`;
	if (!row.on?.length) return blind;
	if (seen.has(key)) return { state: "idle" };
	const self = (l: string) => l === `todo:${start.key}` || l === `todo:${me.slice(0, 8)}#${start.id}`, all = row.on.map((l) => (self(l) ? "idle" : elsewhere(caps, me, start, l, new Set([...seen, key]))?.state));
	// What it waited on has closed: its own main judges that at its next look.
	return all.every((x) => x === "idle") ? { state: "idle" } : all.includes("open") ? { state: "open" } : all.includes("ended") ? { state: "unknown" } : blind;
}

/** A main's look, which answers whether it sent something; and `answer`, the main's own to the question (`pool answer`). */
export function registerClaims(kit: Kit, d: ClaimDeps) {
	const { pi, cfg, s, me, role, guiDir } = kit, dir = capDir(join(guiDir, "board")), loops = d.loopsDir ?? join(homedir(), ".pi", "loops"), tip = d.tip ?? branchTip;
	let history = claimHistory(), stamp: string | undefined, due = 0, items: AskItem[] = [], ended0: Ended[] = [], dialogs = 0, dialogAt: number | undefined, busy = false, before = 0, still: number | undefined, sent: number | undefined, taken: { at: number; list: Taken[]; ended?: World["ended"]; flying?: World["flying"] } | undefined, judges = false, heavy = false, ran: number | undefined, away: Span | undefined;
	const unseen = new Map<string, number>(), tips = new Map<string, { at: number; tip: number | null }>(), firstEnd = new Map<string, number>(), stale = new Map<string, { mtime: number; at: number }>();
	const back = claimBack(kit, d, { history: (now) => history(s.branch(), now), again: () => { due = 0; }, judged: (cwd) => { const now = cfg.now(), { h, spans, work, children } = gather(now); taken = undefined; return judgeAll(h, now, spans, work, children, cwd).then((r) => r.go); } }), refused = new Map<string, number>();
	const reset = () => { unseen.clear(); refused.clear(); ended0 = []; [history, stamp, due, items, dialogs, dialogAt, still, sent, taken, heavy, ran] = [claimHistory(), undefined, 0, [], 0, undefined, undefined, undefined, undefined, false, undefined]; };
	const mark = (to: number) => { if (still !== undefined && to - still >= STILL_MIN) pi.appendEntry(CLAIMS, { still: [still, to] }); still = undefined; };
	/** A predecessor's record comes with its list, before the first turn that could import it. */
	const inherit = () => { const c = me() ? readCarry(guiDir, me()) : undefined; if (c?.claims && !history(s.branch(), cfg.now()).from.has(c.from)) pi.appendEntry(CLAIMS, { carried: { from: c.from, ...c.claims } }); };
	/** The time without a pi process stands still too: a main that was away has the rest of its day. A reload ends none. Written once this session is known to be a main, or was one: a run that never joined the net leaves no gap either. */
	const ours = () => role() === "main" || s.branch().some((e) => (e as { customType?: string }).customType === CLAIMS);
	const settle = () => { if (!away || !ours()) return; const from = Math.max(away[0], d.before?.() ?? 0), to = away[1]; away = undefined; if (to - from >= STILL_MIN) pi.appendEntry(CLAIMS, { still: [from, to] }); };
	pi.on("session_start", (event, ctx) => { reset(); const now = cfg.now(), from = event.reason === "reload" ? undefined : lastThere(ctx.sessionManager.getBranch(), now); away = from === undefined ? undefined : [from, now]; });
	pi.on("before_agent_start", () => { try { inherit(); settle(); } catch { /* a record that does not read: the ages start anew */ } });
	pi.on("agent_start", () => { busy = true; });
	pi.on("agent_settled", () => { busy = false; });
	pi.on("ui_prompt_start", () => { if (++dialogs > 0) dialogAt ??= cfg.now(); }); // an end can precede its start (blocked.ts)
	pi.on("ui_prompt_end", () => { if (--dialogs <= 0) dialogAt = undefined; });
	pi.on("session_shutdown", (event) => { try { settle(); mark(cfg.now()); if (heavy) ended(cfg.now()); if (event.reason !== "reload" && ours()) pi.appendEntry(CLAIMS, { off: true }); } catch { /* the session is gone */ } });
	pi.events?.on(CHANGED_EVENT, () => { due = 0; });

	/** The session hands its work over, waits for the list of the one it took over from, or ends: nothing is asked. The stale reminder still names its todos. */
	const handing = () => Boolean(s.closing || s.stopped || s.rotating || s.handing || s.fence || s.saved.wrapped || s.saved.successor || s.saved.pendingTransfer || s.saved.pendingRotation || s.saved.rotation || cfg.now() - (readCarry(guiDir, me())?.at ?? -Infinity) <= CARRY_MS);
	/** The running monitors and armed loops among what the todos wait on; undefined when a file did not read, or a runner may only have slept with the computer. */
	const armed = (h: History, now: number): Set<string> | undefined => {
		const out = new Set<string>(), named = new Set([...h.tracks.values()].flatMap((t) => (t.closed === undefined ? (t.wait?.match(/(?<!\S)(?:loop|monitor):[\da-f-]{36}(?!\S)/g) ?? []) : [])));
		if (!named.size) return out;
		try {
			const file = join(loops, `loops-${me()}.json`), list = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { loops?: { waitId?: string; status?: string; expiresAt?: number }[] }).loops ?? [] : [];
			for (const l of list) if (l.waitId && l.status === "active" && (l.expiresAt ?? Infinity) > now) out.add(l.waitId);
			for (const id of named) if (id.startsWith("monitor:")) {
				const state = join(loops, "monitor-v1", id.slice("monitor:".length), "state"), st = statSync(state, { throwIfNoEntry: false });
				if (!st || (JSON.parse(readFileSync(state, "utf8")) as { entry?: { status?: string } }).entry?.status !== "running") continue;
				// Its runner writes every ten seconds. After a sleep the first look may come before the first write.
				const seen = stale.get(id), old = now - st.mtimeMs >= LIVE_JOB;
				if (!old) { stale.delete(id); out.add(id); } else if (seen?.mtime !== st.mtimeMs) { stale.set(id, { mtime: st.mtimeMs, at: now }); return undefined; } else if (now - seen.at < LIVE_JOB) return undefined;
			}
			return out;
		} catch { return undefined; }
	};
	/** The children that run, and the launches that wait for their turn. A child whose session has not moved for a day runs no more. */
	const kids = (now: number, spans: readonly Span[]): Kid[] | undefined => {
		const rows = hostRows();
		if (!rows) return undefined;
		const past = (at: number) => (at <= now + HOUR ? at : 0), moved = (file: string | undefined) => { try { return file ? past(statSync(file).mtimeMs) : 0; } catch { return 0; } };
		return [...[...rows.values()].filter((r) => ranFor(spans, Math.max(past(r.startTime ?? now), moved(r.sessionFile)), now) < DAY).map((r) => ({ id: r.id, name: r.name, since: r.startTime ?? now })),
			...readTickets(queueDir(dir), now).filter((t) => t.session === me()).map((t) => ({ name: t.name, since: t.queuedAt, ...(t.todo !== undefined && { todo: t.todo }), ...(t.uid !== undefined && { uid: t.uid }) }))];
	};

	/** What the resource lines say of this main's work (lines.ts); its predecessor's place is its own. */
	const lines = (h: History, now: number) => {
		const owns = ownsIn(guiDir), own = new Map<string, boolean>();
		const mine = (session: string) => own.get(session) ?? (own.set(session, owns(session, me())), own.get(session)!);
		const places = readLines(guiDir, cfg.env, () => now).flatMap(({ look: l, past }) => [
			...[...l.holders.flatMap((x) => x.entry ?? []), ...l.waiters.flatMap((x) => (x.parted ? [] : [x.entry]))].map((e) => ({ session: e.session, todo: e.todo, since: e.takenAt ?? e.queuedAt })),
			...past().flatMap((p) => (now - p.at < WEEK ? [{ session: p.session, todo: p.todo, since: p.at, end: p.at }] : [])),
		]).filter((p) => mine(p.session) || (p.todo !== undefined && h.tracks.has(p.todo)));
		let mains: Set<string> | undefined;
		return inLine(places, mine, (session) => (mains ??= new Set(readCaps(dir, now, true).map((c) => c.session))).has(session));
	};
	/** A heavy command of this main has ended, as far as a look can tell; the session's file gets a word of it an hour at most. */
	const ended = (at: number) => { ran = at; if (at - (history(s.branch(), at).ran ?? -Infinity) >= HOUR) pi.appendEntry(CLAIMS, { ran: at }); };

	/** Whether another main leads this project, by the seat's lock alone. */
	const led = () => { const p = leadProject(cfg.cwd()), owner = p.ok ? seatOwner(guiDir, "leads", p.project, { startOf: () => undefined }) : undefined; return owner !== undefined && owner !== me(); };
	/** Judges every todo anew, reading only what the rules ask for: first the links, then the branches of the todos about to be shown. */
	async function judgeAll(h: History, now: number, spans: readonly Span[], work: readonly Work[], children: Kid[] | undefined, cwd: string) {
		const dark = new Map([...unseen, ...h.dark]), caps = readCaps(dir, now, true), wakes = readSent(join(guiDir, "pool")), facts = new Map<string, LinkFact>(), silent = new Set<string>(), asks = d.asks(), cars = d.cars(), on = armed(h, now), sessions = [me(), ...h.from].slice(0, 16);
		const claims = (await Promise.all(readPools(guiDir).map(({ key }) => ticketClaims(guiDir, key, () => {})))).flat().filter((c) => c.session === me()).map(({ ticket, at }) => ({ ticket, at }));
		let complete = Boolean(asks && cars && children && on), tried = false;
		const server = async (links: string[]) => {
			tried = true;
			const r = await d.ask?.({ cmd: "claim-facts", sessions, links }, { start: "never" }).catch(() => undefined);
			if (r?.ok) { taken = { at: now, list: Array.isArray(r.taken) ? r.taken as Taken[] : [], ...(Array.isArray(r.ended) && { ended: r.ended as World["ended"] }), ...(Array.isArray(r.flying) && { flying: r.flying as World["flying"] }) }; for (const [l, f] of Object.entries((r.links ?? {}) as Record<string, LinkFact>)) facts.set(l, f); }
			else complete = false;
			for (const l of links) if (!facts.has(l)) facts.set(l, { state: "unknown" });
		};
		/** An end without a time counts from the word this main got of it; before that word it is not known yet. */
		const dated = (t: Track, link: string, f: LinkFact): LinkFact => {
			if (f.state !== "ended" || f.at !== undefined) return f;
			const told = sessions.flatMap((x) => [t.key, `#${t.id}`].flatMap((k) => ["landed", "dropped", "returned"].flatMap((state) => wakes[`wake:${x}:${k}:${link}:${state}`] ?? [])));
			if (told.length) return { state: "ended", at: Math.max(...told) };
			const first = firstEnd.get(`${t.key} ${link}`) ?? (firstEnd.set(`${t.key} ${link}`, now), now);
			return now - first < HOUR ? { state: "unknown" } : f;
		};
		const { stray, stuck, ticketEnd, settles } = back.reader(now, cwd);
		for (let pass = 0; ; pass++) {
			const links = new Set<string>(), branches = new Map<string, { repo: string; ref: string }>();
			const world: World = {
				now, session: me(), spans, work, claims, dark, ...(children && { kids: children }), ...(on && { armed: on }), ...(taken && { taken: taken.list, ended: taken.ended }), ...(taken?.at === now && taken.flying && { flying: taken.flying }), stray, stuck, ...(ticketEnd && { ticketEnd, settles }),
				...(asks && { asks: asks.filter((a) => a.mine).map((a) => (a.item?.session === me() ? { id: a.item.id, ...(a.item.uid && { uid: a.item.uid }) } : {})) }),
				...(cars && { cars: cars.filter((c) => ON_ITS_WAY.has(c.phase)).map((c) => ({ tickets: c.tickets, since: c.since, ...(c.item && { item: c.item }) })) }),
				link: (t, link) => { const f = (link.startsWith("todo:") ? elsewhere(caps, me(), t, link) : undefined) ?? facts.get(link); if (!f) links.add(link); return f ? dated(t, link, f) : { state: "unknown" }; },
				commit: (t) => {
					if (!t.bound) return null;
					if (links.size) return undefined; // git is asked once the links have answered
					const key = `${t.bound.repo}\n${t.bound.ref}`, had = tips.get(key);
					if (had && now - had.at < HOUR) return had.tip;
					if (!silent.has(key)) branches.set(key, t.bound);
					return undefined;
				},
			};
			const out = judge(h, world), old = !tried && (!taken || now - taken.at >= HOUR); // a server that does not answer is asked again at the next judging, not in this one
			if (pass === 4 || (!links.size && !branches.size && !old)) return { ...out, complete };
			await Promise.all([...(links.size || old ? [server([...links].slice(0, 200))] : []), ...[...branches].map(async ([key, b]) => { const at = await tip(b.repo, b.ref); if (at === undefined) (silent.add(key), complete = false); else tips.set(key, { at: now, tip: at }); })]);
			for (const l of links) if (!facts.has(l)) facts.set(l, { state: "unknown" });
		}
	}

	/** The computer's clock was turned back: what this look keeps by the old one is read again, and no moment stays ahead of now. The branch is claims.ts's. */
	const turnBack = (now: number) => {
		[due, taken, stamp] = [0, undefined, undefined];
		for (const m of [tips, firstEnd, stale]) m.clear();
		for (const [k, at] of unseen) if (at > now) unseen.set(k, now);
		if (sent !== undefined) sent = Math.min(sent, now);
		if (still !== undefined) still = Math.min(still, now);
		if (ran !== undefined) ran = Math.min(ran, now);
		if (dialogAt !== undefined) dialogAt = Math.min(dialogAt, now);
	};
	/** What a judging starts from: the history, the clock's pauses, what runs for this main. */
	const gather = (now: number, idle = true) => {
		const h = history(s.branch(), now), table = openTable({ dir: heavyDirOf(lockDirOf(guiDir)), now: () => now, slots: () => slotCountOf(guiDir, now) }).look();
		// The clock stands still from the first of these to the end of the last.
		const since = [d.paused(), readHold(dir, now)?.since, ...table.waiters.filter((w) => w.session === me()).map((w) => w.queuedAt), dialogAt, idle ? undefined : h.dialog].filter((x) => x !== undefined);
		if (since.length) still = Math.min(still ?? now, ...since); else mark(now);
		const spans: Span[] = [...readSlept(dir), ...(still !== undefined ? [[still, now] as const] : [])], held = table.holders.filter((x) => x.session === me()).map((x) => ({ since: Date.parse(x.since) })), children = kids(now, spans);
		if (heavy && !held.length) ended(now);
		heavy = held.length > 0;
		const last = ran ?? h.ran, work: Work[] = [...held, ...lines(h, now), ...(last !== undefined ? [{ since: last, end: last }] : [])];
		return { h, spans, work, children };
	};
	const look = async (ctx: ExtensionContext): Promise<boolean> => {
		if (role() !== "main" || s.isTrain || s.isTower || s.stopped || !me()) { if (judges) { judges = false; d.write(undefined); } return false; }
		inherit(); settle();
		const now = cfg.now();
		if (now < before - STEP) turnBack(now);
		before = now;
		const { h, spans, work, children } = gather(now, ctx.isIdle());
		const seen = JSON.stringify([h.tracks.size, [...h.tracks.values()].reduce((n, t) => n + t.since, 0), work, children?.map((k) => k.id ?? k.name) ?? null, h.last ?? 0]);
		const judgeNow = async () => {
			const r = await judgeAll(h, now, spans, work, children, ctx.cwd ?? cfg.cwd());
			[items, ended0, stamp, due, judges] = [r.items, r.ended, seen, now + (r.complete ? HOUR : RETRY), true];
			d.write(r.rows);
			const dark = darkness(unseen, h, r.dark, now);
			if (dark) pi.appendEntry(CLAIMS, { dark });
		};
		const judged = seen !== stamp || now >= due;
		if (judged) await judgeNow();
		const free = () => !busy && dialogs <= 0 && still === undefined && ctx.isIdle() && !ctx.hasPendingMessages() && !handing() && role() === "main";
		if (!free()) return false;
		// What sb gives back or closes is judged on facts of this very look; one that was refused is tried again an hour later.
		const ripe = () => [...items.flatMap((i) => (i.due ? [i.key] : [])), ...ended0.map((e) => e.key)].some((k) => !(now - (refused.get(k) ?? -Infinity) < HOUR));
		if ((ripe() && back.able()) || back.owed(h)) {
			if (ripe()) { taken = undefined; await judgeNow(); }
			if (!free()) return false;
			if (await back.act({ ctx, items: items.filter((i) => i.due && !(now - (refused.get(i.key) ?? -Infinity) < HOUR)), ended: ended0.filter((e) => !(now - (refused.get(e.key) ?? -Infinity) < HOUR)), now, free, refused })) { due = 0; return true; }
		}
		const can = { pool: poolEnabled(guiDir), back: back.able() && taken?.flying !== undefined }, asking = () => sent === undefined || now - sent >= DAY;
		if (!asking() || !question(items, h, now, can)) return false;
		if (!judged) await judgeNow(); // what was judged up to an hour ago is judged again before it is asked
		const q = question(items, h, now, { ...can, team: pi.getAllTools().some((t) => t.name === "team_work"), lead: led() });
		if (!q || !free()) return false;
		sent = now;
		d.ownWake();
		pi.sendMessage({ customType: CLAIMS, content: q.text, display: true, details: q.details }, { triggerTurn: true });
		return true;
	};
	// The minute's other looks wait on this one: a file that does not read is "not known", and stops none of them.
	return Object.assign((ctx: ExtensionContext) => look(ctx).catch(() => ((stamp = undefined), judges && ((judges = false), d.write(undefined)), false)), { answer: back.answer });
}
