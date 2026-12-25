import assert from "node:assert/strict";
import { test } from "node:test";
import { askedInstead, CLAIMS, claimHistory, darkness, DAY, type History, HOUR, judge, KEEP_MAX, lastThere, type LinkFact, question, ranFor, recordOf, type Span, type World } from "../src/claims.ts";

// Thirty random days of a main, hour by hour, over the rules of src/claims.ts (docs/specs/2026-12-24-claims.md): todos, blockers, tickets, links, waits, a clock that is turned back, commits, notes, cars, monitors, dialogs, rotations, restarts, days off, sleep and lists that do not answer.
// The main answers for some of what it is asked about, and what it leaves goes back to the pool. The test keeps its own book of what really happened (`Real`) and holds every question, every return, and every silence against it.

const START = Date.parse("2026-11-01T00:00:00Z"), WEEK = 7 * DAY, DAYS = 30, SOURCES = ["server", "kids", "git"] as const;
type Source = (typeof SOURCES)[number];
/** What really happened to a todo. `work`: its last change; `began`: when its last stretch began; `waits`: what it waits on now, if that counts; `over`: when the last such wait ended or was taken off. */
interface Real { id: number; uid: string; ticket: string; pool: boolean; row: Record<string, unknown>; work: number; began: number; waits?: { until?: number; link?: string; set: number }; over: number; rounds: number; kidTo?: number; tip?: number; owed: number; closed?: true; blockedBy: number[]; /** The time on the commit, where the clock was turned back since. */ stamp?: number; /** It went back to the pool. */ gone?: true; /** The question that said it goes back, and when the turn that took it last spoke. */ said?: { nr: number; at: number; read?: number }; /** The last question that named it. */ nr?: number; /** Its main's last answer, and the question it was for. */ keep?: { nr: number; first: number; until: number }; /** The answers in a row without a change between. */ answers: number; /** The looks since it should have gone back. */ late: number }
const uidOf = (n: number) => `t_${[...n.toString(25)].map((c) => String.fromCharCode(98 + parseInt(c, 25))).join("").padStart(10, "a")}`;

function month(seed: number, turns = false) {
	const calm = seed % 2 === 0; // a main that leaves most of its list alone
	let T0 = START, state = seed * 2654435761 >>> 0, n = 0, entries: Record<string, unknown>[] = [], read = claimHistory(), seen = new Map<string, number>(), now = T0, last = "", lastAsk = -Infinity, busyTo = 0, questions = 0, named = 0, returned = 0, kept = 0;
	const rnd = () => { state = (state + 0x6d2b79f5) >>> 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; // mulberry32
	const chance = (p: number) => rnd() < p, pick = <T>(l: readonly T[]) => l[Math.floor(rnd() * l.length)], hours = (a: number, b: number) => Math.round(a + rnd() * (b - a)) * HOUR;
	const reals: Real[] = [], claims: { ticket: string; at: number }[] = [], links = new Map<string, { to: number; lost?: true; stamp?: number }>(), cars: { ticket: string; to: number; stamp?: number }[] = [], armed = new Map<string, number>(), told = new Set<string>(), slept: Span[] = [], spans: Span[] = [], talks: Span[] = [], out = new Map<Source, [from: number, to: number]>();
	const words: { at: number; stamp?: number } = { at: T0 }, lately = new Map<string, number>();
	let dialog: { id: string; at: number; to: number } | undefined, /** The question whose turn is not over. */ asking: number | undefined, promised = new Set<string>();
	const add = (entry: Record<string, unknown>) => {
		const m = entry.message as { role?: string; stopReason?: string } | undefined, open = reals.filter((r) => asking !== undefined && r.said?.nr === asking);
		if (m?.role === "assistant" && m.stopReason !== "error") for (const r of open) r.said!.read = now;
		if ((entry.type === "custom_message" || m?.role === "user") && open.some((r) => r.said!.read !== undefined)) asking = undefined; // it starts another turn
		entries.push({ id: `e${++n}`, timestamp: new Date(now).toISOString(), ...entry });
	};
	const says = (text: string, stopReason = "stop") => add({ type: "message", message: { role: "assistant", content: [{ type: "text", text }], stopReason } });
	const list = () => { add({ type: "custom", customType: "todo/v1", data: { v: 1, sessionId: "s", tasks: reals.map((r) => r.row), nextId: 1000 } }); last = `e${n}`; };
	const put = (r: Real, more: object) => { r.row = { ...r.row, ...more }; if (n % 25 === 0 || !last) list(); else { add({ type: "custom", customType: "todo/delta-v1", data: { v: 1, sessionId: "s", base: last, changes: [r.row], nextId: 1000 } }); if (deltas++ > 20) (deltas = 0, list()); else last = `e${n}`; } };
	let deltas = 0, turned = -Infinity, night: number | undefined, facts: Pick<World, "ended" | "taken"> = {};
	const worked = (r: Real) => { r.work = r.began = now; r.rounds = r.waits?.until !== undefined ? 1 : 0; r.owed = r.late = r.answers = 0; };
	/** When its present stretch began: an answer that ran out begins one. */
	const stretch = (r: Real) => Math.max(r.began, r.keep && now >= r.keep.until ? r.keep.until : 0), queued = (r: Real) => r.keep !== undefined && now < r.keep.until;
	/** An answer to the last question: it holds for three days at most. */
	const answered = (r: Real, until: number) => { r.keep = { nr: r.nr!, first: now, until: Math.min(until, now + KEEP_MAX) }; };
	/** What goes back only with it, itself among them: what `blockedBy` ties, and the open todos of its ticket. */
	const tied = (r: Real) => { const all = new Set([r]); for (const x of all) for (const y of reals) if (!y.gone && (x.blockedBy.includes(y.id) || y.blockedBy.includes(x.id) || (!x.closed && !y.closed && x.ticket === y.ticket))) all.add(y); return [...all]; };
	const ran = (from: number) => ranFor(spans, from, now), dark = (s: Source) => { const o = out.get(s); return o && now < o[1] ? o : undefined; };
	const md = (r: Real, wait?: object) => ({ metadata: { ...((r.row.metadata as { boundBranch?: object }).boundBranch ? { boundBranch: (r.row.metadata as { boundBranch?: object }).boundBranch } : {}), ...(r.pool && { pool: { key: "k", item: "p_aaaaaaaaaa", claim: 1 } }), ...wait } });
	const wait = (r: Real, w: Real["waits"], meta: object) => { const had = r.waits; put(r, md(r, meta)); r.waits = w; r.owed = 0; if (had && !w) r.over = now; if (w || had) r.began = now; if (w?.until !== undefined) r.rounds++; };
	const riding = (r: { ticket: string }) => cars.some((c) => c.ticket === r.ticket && now < c.to), landed = (ticket: string) => Math.max(0, ...cars.map((c) => (c.ticket === ticket && c.to <= now && now - (c.stamp ?? c.to) < 3 * DAY /* the server keeps an ended car for so long, also for a main that was away */ ? c.to : 0)));

	/** The clock goes back by `by`. What was written keeps its stamp, what is still to come keeps its distance, and the test's book counts nothing as later than the turn. */
	function turn(by: number) {
		const old = now, to = (now -= by), least = (at: number) => Math.min(at, to), next = <T extends { to: number; stamp?: number }>(x: T) => { if (x.to > old) x.to -= by; else (x.stamp ??= x.to, x.to = least(x.to)); };
		for (const r of reals) { if (r.kidTo !== undefined) r.kidTo = r.kidTo > old ? r.kidTo - by : least(r.kidTo); if (r.tip !== undefined) (r.stamp ??= r.tip, r.tip = least(r.tip)); if (r.waits) r.waits = { ...r.waits, set: least(r.waits.set) }; [r.work, r.began, r.over, r.owed] = [least(r.work), least(r.began), least(r.over), 0]; r.late = 0; if (r.said) r.said = { ...r.said, at: least(r.said.at), ...(r.said.read !== undefined && { read: least(r.said.read) }) }; if (r.keep) r.keep = { nr: r.keep.nr, first: least(r.keep.first), until: Math.min(r.keep.until, least(r.keep.first) + KEEP_MAX) }; }
		for (const x of [...links.values(), ...cars]) next(x);
		for (const [k, at] of armed) armed.set(k, at > old ? at - by : least(at));
		for (const [s, [a, b]] of out) out.set(s, [least(a), b > old ? b - by : least(b)]);
		for (const [k, at] of lately) lately.set(k, least(at));
		(words.stamp ??= words.at, words.at = least(words.at)); [lastAsk, busyTo, night, turned] = [least(lastAsk), busyTo - by, night && least(night), to];
		for (const [i, [a, b]] of talks.entries()) talks[i] = [least(a), least(b)];
		spans.splice(0, spans.length, ...slept, ...talks);
		T0 -= by;
	}

	/** The newest stamp of the clock before its turn whose time has come: it counts from then, once more. The claim's own is the ticket's alone. */
	const come = (r: Real, ticket = false) => Math.max(0, ...[r.stamp, ...cars.flatMap((c) => (c.ticket === r.ticket && now - (c.stamp ?? now) < 3 * DAY ? [c.stamp] : [])), ...claims.flatMap((c) => (ticket && c.ticket === r.ticket ? [c.at] : [])), ...(r.waits?.link ? [links.get(r.waits.link)?.stamp] : [])].flatMap((at) => (turns && at !== undefined && at <= now + HOUR ? [at] : [])));

	/** Whether something stands behind the todo by the rules of the spec, as far as anybody can know it. */
	function stands(r: Real, from: readonly Real[] = []): boolean {
		if (from.includes(r)) return false;
		if (queued(r)) return true;
		if (ran(r.work) < DAY || (r.kidTo ?? 0) > now || riding(r) || ran(landed(r.ticket)) < DAY || (r.tip !== undefined && ran(r.tip) < DAY) || ran(r.over) < DAY) return true;
		if (r.blockedBy.some((id) => ((b) => (b.closed ? ran(b.work) < DAY : stands(b, [...from, r])))(reals[id - 1]!))) return true;
		if (come(r) && ran(come(r)) < DAY) return true;
		const w = r.waits;
		if (w?.until !== undefined && r.rounds <= 2 && now < Math.min(w.until, w.set + WEEK)) return true;
		if (w?.link) {
			const own = reals.find((x) => `todo:${x.uid}` === w.link), l = links.get(w.link), a = armed.get(w.link);
			if (own?.gone) return true; // it waits in the pool
			if (own ? (own.closed ? ran(own.work) < DAY : stands(own, [...from, r])) : a !== undefined ? (now < a ? now - w.set < WEEK : ran(a) < DAY) : l!.lost ? from.length > 0 /* what waits on this one is not known either */ || ran(w.set) < WEEK : now < l!.to || ran(l!.to) < DAY) return true;
		}
		return r.row.status === "pending" && reals.some((x) => x !== r && !x.closed && x.ticket === r.ticket && stands(x, [...from, r]));
	}

	function happen() {
		const live = reals.filter((r) => !r.closed), r = calm && chance(0.7) ? undefined : pick(live);
		if (live.length < 8 && chance(0.08)) {
			const id = reals.length + 1, ticket = r && chance(0.2) ? r.ticket : `MP-${id}`, status = chance(0.8) ? "in_progress" : "pending", pool = chance(0.2);
			const real: Real = { id, uid: uidOf(id), ticket, pool, row: { id, uid: uidOf(id), subject: `${ticket} work`, status, metadata: {} }, work: now, began: now, over: 0, rounds: 0, owed: 0, blockedBy: [], answers: 0, late: 0 };
			reals.push(real); put(real, md(real, chance(0.5) ? { boundBranch: { repo: "/r", ref: `b${id}` } } : {}));
			if (!claims.some((c) => c.ticket === ticket) && (status === "pending" || chance(0.7))) claims.push({ ticket, at: now });
		}
		if (r && chance(0.05)) (put(r, { evidence: [...((r.row.evidence as object[]) ?? []), { command: "t", result: "pass", at: new Date(now).toISOString() }] }), worked(r));
		if (r && chance(0.03)) (put(r, { status: r.row.status === "pending" ? "in_progress" : "pending" }), worked(r));
		if (r && chance(0.03)) (put(r, { status: "completed" }), worked(r), (r.closed = true));
		if (r && !r.closed && chance(0.04)) (add({ type: "custom", customType: "todo/launch", data: { item: r.uid } }), worked(r), (r.kidTo = now + hours(1, 40)));
		if (r && !r.closed && (r.row.metadata as { boundBranch?: object }).boundBranch && chance(0.05)) (r.tip = r.began = now, r.owed = r.late = r.answers = 0, delete r.stamp);
		if (r && !r.closed && live.length > 1 && chance(0.04)) { const b = pick(live)!, blockedBy = r.blockedBy.length ? [] : b === r ? [] : [b.id]; put(r, { blockedBy }); r.blockedBy = blockedBy; }
		if (r && chance(0.1)) put(r, { description: `still on it ${n}` });
		if (r && !dialog && !r.closed && !riding(r) && chance(0.02)) { cars.push({ ticket: r.ticket, to: now + hours(2, 60) }); add({ type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: `c${n}`, name: "call_tower", arguments: { why: "shared", message: `car: web | tickets: ${r.ticket} | branch: b | head: ${"a".repeat(40)}` } }] } }); add({ type: "message", message: { role: "toolResult", toolCallId: `c${n - 1}`, isError: false, content: [] } }); for (const x of reals) if (!x.closed && x.ticket === r.ticket) worked(x); }
		if (r && !r.closed && chance(0.12)) {
			const how = pick(["words", "until", "until", "car", "car", "lost", "own", "monitor", "none"] as const), i = links.size + armed.size;
			if (how === "words") wait(r, undefined, { waitsOn: `Molly ${n}` });
			if (how === "until") { const until = Math.floor((now + hours(3, 200)) / 1000) * 1000; if (until !== r.waits?.until) wait(r, { until, set: now }, { waitsOn: "Molly", until: new Date(until).toISOString() }); }
			if (how === "car" || how === "lost") { const link = `car:${(0xabcdef0 + i).toString(16)}`; links.set(link, { to: now + hours(5, 250), ...(how === "lost" && { lost: true as const }) }); wait(r, { link, set: now }, { waitsOn: link }); }
			if (how === "own" && live.length > 1) { const link = `todo:${pick(live)!.uid}`; if (link !== r.waits?.link) wait(r, { link, set: now }, { waitsOn: link }); }
			if (how === "monitor") { const link = `monitor:0f8fad5b-d9cb-469f-a165-${String(i).padStart(12, "0")}`; armed.set(link, now + hours(2, 60)); wait(r, { link, set: now }, { waitsOn: link }); }
			if (how === "none" && (r.row.metadata as { waitsOn?: string }).waitsOn) wait(r, undefined, {});
		}
		for (const [k, to] of armed) if (to <= now && !told.has(k)) (told.add(k), armed.set(k, now), add({ type: "custom_message", customType: "pi-loop-monitor", details: { todoWaits: reals.filter((x) => x.waits?.link === k).map((x) => ({ uid: x.uid })) } }));
		if (chance(0.01)) (words.at = now, delete words.stamp);
		if (!dialog && chance(0.01)) { dialog = { id: `q${n}`, at: now, to: now + hours(1, 20) }; add({ type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: dialog.id, name: "ask_user_question", arguments: {} }] } }); }
		if (dialog && now >= dialog.to) { add({ type: "message", message: { role: "toolResult", toolCallId: dialog.id, content: [] } }); spans.push([dialog.at, now]); talks.push([dialog.at, now]); dialog = undefined; }
		if (chance(0.05)) busyTo = now + hours(1, 6);
		for (const s of SOURCES) if (!dark(s) && chance(0.004)) out.set(s, [now, now + (chance(0.7) ? hours(1, 12) : hours(24, 60))]);
		if (!dialog && chance(0.012)) { const record = recordOf(read(entries, now)); [entries, read, seen, last, deltas] = [[], claimHistory(), new Map(), "", 0]; [asking, promised] = [undefined, new Set()]; for (const x of reals) { delete x.said; /* the heir says it itself */ if (turns && x.keep && lately.get(x.uid) === x.keep.first) x.keep.nr = x.nr!; /* a clock turned back gave the question after an answer the time of that answer: their order does not come along, so the next answer counts into the old round and is asked about sooner */ } add({ type: "custom", customType: CLAIMS, data: JSON.parse(JSON.stringify({ carried: { from: `old${n}`, ...record } })) }); list(); }
	}

	function look() {
		const h: History = read(entries, now), open: Span[] = dialog ? [[dialog.at, now]] : [], live = reals.filter((r) => !r.closed);
		if (dialog) spans.push([dialog.at, now]);
		if (!dark("server")) facts = { ended: cars.flatMap((c) => (c.to <= now && now - (c.stamp ?? c.to) < 3 * DAY ? [{ tickets: [c.ticket], at: c.stamp ?? c.to }] : [])), taken: [{ id: "L1", key: "L1", side: "holder", label: "box", at: words.stamp ?? words.at }] }; // the look keeps the last answer
		const w: World = {
			now, session: "aaaaaaaa-1", spans: [...slept, ...open], claims, dark: new Map([...seen, ...h.dark]), armed: new Set([...armed].flatMap(([k, to]) => (now < to ? [k] : []))),
			...(!dark("kids") && { kids: live.flatMap((r) => ((r.kidTo ?? 0) > now ? [{ name: `w-${r.id}`, uid: r.uid, since: r.work }] : [])) }), ...(!dark("server") && { asks: [], flying: cars.flatMap((c) => (now < c.to ? [{ todos: [], tickets: [c.ticket] }] : [])) }),
			...(!dark("server") && { cars: cars.flatMap((c) => (now < c.to ? [{ tickets: [c.ticket] }] : [])) }), ...facts,
			link: (_t, k): LinkFact => ((l) => (!dark("server") && reals.some((x) => x.gone && `todo:${x.uid}` === k) ? { state: "open" } : dark("server") || !l || l.lost ? { state: "unknown" } : now < l.to ? { state: "open" } : { state: "ended", at: l.stamp ?? l.to }))(links.get(k)),
			commit: (t) => (dark("git") && t.bound ? undefined : t.bound ? ((r) => r.stamp ?? r.tip ?? null)(reals.find((r) => r.uid === t.key)!) : null),
		};
		night = SOURCES.some(dark) ? night ?? now : undefined; // since when some list has not answered: a day of that ends the silence
		const r = judge(h, w), marks = darkness(seen, h, r.dark, now), free = !dialog && now >= busyTo, due = free ? r.items.filter((i) => i.due) : [], q = free && !due.length ? question(r.items, h, now, { back: !dark("server") }) : undefined, day = Math.floor((now - T0) / HOUR);
		if (marks) add({ type: "custom", customType: CLAIMS, data: { dark: marks } });
		const anyDark = night !== undefined && ran(night) >= DAY - HOUR, silent = askedInstead(r.rows, now), at = (what: string) => `seed ${seed}, hour ${day}: ${what}`;
		for (const x of live) if (silent.has(x.id)) assert.ok(queued(x) || now - (lately.get(x.uid) ?? -Infinity) < DAY, at(`#${x.id} is kept from the older reminder, and nobody asked`));
		for (const row of r.rows) {
			const x = reals[row.id - 1]!;
			if (!turns && !SOURCES.some(dark) && (row.state === "queued" || row.state === "unworked") && !links.get(x.waits?.link ?? "")?.lost) assert.equal(row.twice ?? false, Boolean(row.claimed) && x.answers >= 2, at(`#${x.id} was kept ${x.answers} times in a row without a change`));
		}
		for (const item of due) for (const x of item.due!.map((uid) => reals.find((e) => e.uid === uid)!)) {
			const what = at(`#${x.id} goes back: ${JSON.stringify({ ...x, row: x.row.metadata })}`);
			assert.ok(!x.gone, `${what}, a second time`);
			assert.deepEqual(new Set(item.due), new Set(tied(x).map((y) => y.uid)), `${what}, without what is tied to it`);
			assert.ok(!riding(x), `${what}, and its car rides`);
			if (x.closed) continue;
			assert.ok(!queued(x), `${what}, and its main answered for it`);
			assert.ok(!stands(x), `${what}, and something stands behind it`);
			assert.ok(!links.get(x.waits?.link ?? "")?.lost, `${what}, and nobody can read what it waits on`);
			assert.ok(!dark("server") && !dark("kids") && !(dark("git") && (x.row.metadata as { boundBranch?: object }).boundBranch), `${what}, and a list did not answer`);
			assert.ok(x.said?.read !== undefined && ran(x.said.read) >= DAY, `${what}, and its main was not told, or not a day ago`);
			assert.ok(x.said.at >= stretch(x), `${what}, and it changed since`);
		}
		for (const item of due) for (const x of item.due!.map((uid) => reals.find((e) => e.uid === uid)!)) if (!x.gone) {
			if (!x.closed) returned++;
			put(x, { status: "deleted", moved: { moveId: `0f8fad5b-d9cb-469f-a165-${String(n).padStart(12, "0")}`, from: "s", to: "pool", at: new Date(now).toISOString(), status: x.row.status } });
			x.closed = x.gone = true;
		}
		if (due.length) for (let i = claims.length - 1; i >= 0; i--) if (reals.some((x) => x.gone && x.ticket === claims[i]!.ticket) && !reals.some((x) => !x.closed && x.ticket === claims[i]!.ticket)) claims.splice(i, 1); // the server's look frees its ticket
		if (q) {
			assert.ok(now - lastAsk >= DAY, at("a second question in a day"));
			(questions++, lastAsk = now, asking = undefined); const back = new Set(q.details.back);
			for (const key of Object.keys(q.details.asked)) {
				const x = reals.find((e) => key.endsWith(e.uid)), began = x ? Math.max(stretch(x), come(x)) : key.startsWith("link:") ? Math.max(words.at, (words.stamp ?? Infinity) <= now + HOUR ? words.stamp! : 0) : Math.max(...reals.map((e) => (key === `ticket:${e.ticket.toLowerCase()}` ? Math.max(e.began, landed(e.ticket), come(e, true)) : 0)));
				assert.ok(!(lately.get(key)! >= began) || (back.has(key) && (!promised.has(key) || (turns && lately.get(key) === began))), at(`${key} is asked about twice in one stretch`)); lately.set(key, now); named++; // once more where it was not yet said that it goes back
				if (x && key === x.uid) { x.late = 0; x.nr = questions; if (back.has(key)) (promised.add(key), x.said = { nr: questions, at: now }); else (promised.delete(key), delete x.said); }
				if (x && key === x.uid && !anyDark && !(night !== undefined && ran(turned) >= DAY - HOUR && [...tied(x), ...reals.filter((e) => `todo:${e.uid}` === x.waits?.link)].some((e) => e.stamp !== undefined)) /* a commit on it, or on what it waits for, was not known since the turn, and then a list did not answer */) assert.ok(!stands(x), at(`#${x.id} is named, and something stands behind it: ${JSON.stringify({ ...x, row: x.row.metadata })}`));
				if (x) x.owed = 0;
			}
			add({ type: "custom_message", customType: CLAIMS, content: q.text, details: q.details }); asking = questions;
			if (chance(0.8)) says("Still on it.", chance(0.1) ? "error" : "stop");
			const keep: Record<string, { until: number; after: string }> = {};
			for (const x of live) if (!x.closed && x.uid in q.details.asked && chance(0.35)) { const until = now + hours(3, 100); keep[x.uid] = { until, after: "the release" }; answered(x, until); x.answers++; x.owed = 0; kept++; }
			if (Object.keys(keep).length) add({ type: "custom", customType: CLAIMS, data: { keep } });
		} else if (!dialog && chance(0.1)) { add(chance(0.5) ? { type: "message", message: { role: "user", content: "go on" } } : { type: "custom_message", customType: "pi-loop-monitor", details: {} }); says("Nothing changed."); }
		// The same answer once more, before it is asked again: it holds for no longer than three days from the first. A clock that was turned back can bring one back that ran out and was asked about since: then it is another.
		for (const x of live) if (!x.closed && queued(x) && x.work <= x.keep!.first && (x.tip ?? 0) <= x.keep!.first && chance(0.02)) { const until = now + hours(3, 100); add({ type: "custom", customType: CLAIMS, data: { keep: { [x.uid]: { until, after: "the release" } } } }); if (x.nr! > x.keep!.nr) (answered(x, until), x.answers++); else x.keep!.until = Math.min(until, x.keep!.first + KEEP_MAX); }
		// What was announced, read, and left for a day goes back, with all that is tied to it.
		const left = (x: Real) => x.closed ? !riding(x) /* it would go along, away from its car */ : (x.said?.read !== undefined && ran(x.said.read) >= DAY && x.said.at > Math.max(stretch(x), come(x)) && !stands(x));
		const holds = (x: Real) => !x.closed && (x.row.status === "in_progress" || claims.some((c) => c.ticket === x.ticket));
		for (const x of live) {
			if (x.closed || SOURCES.some(dark) || ran(turned) < 2 * DAY + 2 * HOUR || !tied(x).every(left) || !tied(x).some(holds) /* one not started is asked about only for what it is tied to */) { x.late = 0; continue; }
			if (free && ++x.late > 2) assert.fail(at(`#${x.id} was asked about, nobody answered, and after ${x.late} looks it is still here: ${JSON.stringify({ ...x, row: x.row.metadata, item: r.items.find((i) => i.key === x.uid) })}`));
		}
		for (const x of live) {
			if (x.closed) continue;
			const claimed = holds(x), heard = lately.get(x.uid)! >= stretch(x) || lately.get(`wait:${x.uid}`)! >= stretch(x) || (x.waits?.until !== undefined && x.rounds >= 2);
			if (heard || !claimed || stands(x) || SOURCES.some(dark) || ran(turned) < 2 * DAY + 2 * HOUR) { x.owed = 0; continue; }
			if (free && ++x.owed > 25) assert.fail(at(`#${x.id} has stood still for ${x.owed} looks over a day, and nobody was asked: ${JSON.stringify({ ...x, row: x.row.metadata, state: r.rows.find((e) => e.id === x.id) })}`));
		}
		if (dialog) spans.pop();
	}
	/** pi ends and starts again, at once or days later. With its last word the time off is known to the minute; after a crash it counts from its last entry, or from the capacity file, which goes after a day. */
	function restart(hours: number, crash: boolean) {
		const left = Math.max(...entries.map((e) => Date.parse(e.timestamp as string)).filter((at) => at <= now), 0), from = !crash ? now : hours <= 24 ? now - HOUR : Math.min(left, now);
		if (!crash) add({ type: "custom", customType: CLAIMS, data: { off: true } });
		now += hours * HOUR; seen = new Map();
		const said = Math.max(lastThere(entries, now) ?? 0, crash && hours <= 24 ? from : 0);
		if (!turns) assert.equal(said, Math.max(from, crash ? Math.min(left, now) : 0), `seed ${seed}: when it was last there`);
		if (now > said) { add({ type: "custom", customType: CLAIMS, data: { still: [said, now] } }); spans.push([said, now]); talks.push([said, now]); }
	}
	for (let h = 0; h < DAYS * 24; h++) {
		now = T0 + h * HOUR;
		if (!dialog && chance(0.012)) { const hours = pick([0, 0, 1, 12, 15, 48, 64]); restart(hours, chance(0.3)); h += hours; now = T0 + h * HOUR; }
		if (!dialog && chance(0.01)) { const s: Span = [now, now + hours(2, 14)]; slept.push(s); spans.push(s); h += (s[1] - now) / HOUR; now = T0 + h * HOUR; }
		if (turns && !dialog && now - turned > 5 * DAY && chance(0.006)) turn(hours(2, 72));
		happen(); look();
	}
	return { questions, named, returned, kept };
}

test("thirty random days: one question a day and one a stretch, none about work that is under way, no idle claim that nobody hears of, nothing given back that is answered for, under way or not announced, and all the rest given back once; the same where the clock is turned back", () => {
	const seeds = Number(process.env.SB_CLAIM_SEEDS) || 40, first = Number(process.env.SB_CLAIM_FROM) || 1, floor = (r: { questions: number; named: number; returned: number; kept: number }) => r.questions > 5 * seeds && r.named > 7.5 * seeds && r.returned > 2.5 * seeds && r.kept > 2.5 * seeds;
	const began = performance.now(), sum = { questions: 0, named: 0, returned: 0, kept: 0 };
	for (let seed = first; seed < first + seeds; seed++) { const r = month(seed); sum.questions += r.questions; sum.named += r.named; sum.returned += r.returned; sum.kept += r.kept; }
	assert.ok(floor(sum), `the months say something: ${JSON.stringify(sum)}, ${Math.round(performance.now() - began)} ms`);
	const back = { questions: 0, named: 0, returned: 0, kept: 0 };
	for (let seed = first; seed < first + seeds; seed++) { const r = month(seed, true); back.questions += r.questions; back.named += r.named; back.returned += r.returned; back.kept += r.kept; }
	assert.ok(floor(back), `and with a clock that is turned back: ${JSON.stringify(back)}`);
	if (process.env.SB_CLAIM_SEEDS) console.log(sum, back, Math.round(performance.now() - began), "ms");
});
