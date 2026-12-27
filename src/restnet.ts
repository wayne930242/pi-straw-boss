import type { Net, Unit } from "./contracts/snapshot.ts";
import { type Place, placesOf } from "./lineforecast.ts";
import { type Named, type Names, named, type ReplyWindow, type RestWire, restOf } from "./rest.ts";
import { snoozeEnd, type WatchFact } from "./snooze.ts";
import { OWED_MS } from "./owed.ts";
import { restRaisers } from "./waitlapse.ts";
import { openBossWait } from "./server/askmirror.ts";

// The server's half of why an agent rests: what its session said (restfacts.ts), joined with what the server holds in memory, the net, the watches and the lines, and given to the rule (rest.ts). No file is read here.

/** The server's watches (server/watches.ts), as the rule reads them. */
export interface WatchBook { facts(session: string): WatchFact[]; list(session: string): object }
export interface RestSources {
	agentOf?(id: string): string;
	before?(id: string): string | undefined;
	replyOf?(session: string): ReplyWindow | undefined;
	/** A unit's session and what it said; none for a session of an older sb. */
	said(key: string): { session: string; rest: RestWire } | undefined;
	watches?: WatchBook | undefined; now: number; waking?: ReadonlySet<string> | undefined; launches?: ReadonlyMap<string, Place> | null | undefined;
}

/** Each branch can speak only for itself. Stop at the first unknown predecessor: even its
 * latest possible ask lapses one day after its immediate successor began, not one day per handover. */
function inherited(u: Unit, started: number | undefined, { now, before, replyOf }: RestSources): boolean {
	if (!u.agent || u.agent === u.key) return false;
	const seen = new Set([u.key]);
	let previous = u.from;
	while (previous && !seen.has(previous)) {
		const report = replyOf?.(previous);
		if (!report) break;
		if (report.replyUntil > now) return true;
		if (previous === u.agent) return false;
		seen.add(previous);
		started = report.started ?? started;
		previous = before?.(previous);
	}
	return started === undefined || now - started < OWED_MS;
}

const AT_REST = new Set(["idle", "commanding", "done"]), WARD = "ward:";
/** Puts `rest` on every unit of this computer whose reason to rest is known. */
export function settleRests(net: Net, sources: RestSources): void {
	const { said, watches, now, waking, launches, agentOf } = sources;
	const unreadable = new Set<string>(), local = net.bases.filter((b) => !b.box);
	const units: Unit[] = local.flatMap((b) => {
		const here = [...(b.tower?.subs ?? []), ...[...b.tabs.flatMap((t) => t.units), ...b.outside].flatMap((u) => [u, ...u.subs])];
		if (b.tower?.service?.memory?.problem || net.head?.service?.memory?.problem) for (const u of here) unreadable.add(u.agent ?? u.key);
		return here;
	});
	const names: Names = { units: units.filter((u) => !u.ended).map((u) => ({ key: u.key, name: u.name, ...(u.todo?.doingUid ? { doing: u.todo.doingUid } : {}) })), ...(net.pool ? { items: net.pool } : {}) };
	const byKey = new Map(names.units.map((u) => [u.key, u.name])), places = net.lines && placesOf(net.lines.lines.map((l) => ({ ...l, holders: l.holders.filter((h) => !h.gone && !h.lapsed), waiters: l.waiters.filter((w) => !w.kept) })), true); // who stands in a line is what queued.ts says
	// A card belongs to the agent that raised it, even when its old session and successor overlap.
	const reports = new Map(units.map((u) => [u.key, said(u.key)]));
	const agents = new Map<string, string>();
	for (const u of units) {
		const id = u.agent ?? u.key, session = reports.get(u.key)?.session;
		agents.set(u.key, id).set(u.id, id);
		if (session) agents.set(session, id); // a subagent's unit key is its run, not its intercom session
	}
	const agent = (key: string) => agents.get(key) ?? agentOf?.(key) ?? key;
	const here = new Set(agents.values()), cards = new Set<string>(), lapsed = new Set<string>(), promises = new Set(Array.from(waking ?? [], agent));
	for (const tower of [...local.map((b) => b.tower), net.head]) {
		for (const r of tower?.service?.memory?.[restRaisers] ?? []) {
			const by = agent(r.id), wait = here.has(by) && tower!.service!.memory!.bossWaits.find((w) => w.id === r.wait);
			if (wait && !wait.card?.from?.key) wait.raiser = by; // never the id of a session that the net does not have
			if (!r.answered) (r.lapsed ? lapsed : cards).add(by);
		}
		for (const w of tower?.service?.memory?.bossWaits ?? []) {
			const key = w.card?.from?.key;
			if (key && openBossWait(w)) cards.add(agent(key));
		}
	}
	const queued = new Map((net.board ?? []).flatMap((row) => row.queued?.length ? [[row.session, { line: row.queued[0]!, at: "waiting" }] as const] : []));
	const slots = net.lines?.heavy;
	/** What a watch is on: an agent of the net, a ward's item, or the key as he gave it. */
	const watched = (session: string, w: WatchFact): Named & { since: number } => {
		const name = byKey.get(w.key), row = w.key.startsWith(WARD) ? (watches!.list(session) as { watches?: { key: string; ward?: { item?: string } }[] }).watches?.find((r) => r.key === w.key) : undefined;
		return { ...(name !== undefined ? { who: name, key: w.key } : w.key.startsWith(WARD) ? (row?.ward?.item ? { who: row.ward.item } : {}) : { who: w.key }), since: w.added };
	};
	for (const u of units) {
		const answer = u.pending || u.mark === "waiting" ? (u.pending?.answer ? "conversation" : "terminal") : cards.has(u.agent ?? u.key) ? "card" : u.asks ? "conversation" : undefined;
		const from = u.ended || !u.control || (!answer && !AT_REST.has(u.mark)) ? undefined : reports.get(u.key);
		if (!from) continue;
		const { session, rest } = from, facts = watches?.facts(session), holds = (rest.held ?? []).filter((h) => snoozeEnd({ ...h, why: "" }, facts, now) === undefined), off = holds.flatMap((h) => h.todo ?? []);
		const free = rest.todo ? (holds.some((h) => h.todo === undefined) ? 0 : Math.max(0, rest.todo.free - off.length)) : 0;
		const wait = rest.todo?.wait ? { ...(rest.todo.wait.on ? named(rest.todo.wait.on, names) : {}), ...(rest.todo.wait.at !== undefined ? { at: rest.todo.wait.at } : {}) } : holds.length ? { at: Math.min(...holds.map((h) => h.until)) } : undefined;
		const heavy: Place[] = u.background?.kind === "heavy" ? [{ line: u.background.label, at: "waiting", place: u.background.place }] : [], kids = u.subs.filter((c) => !c.ended).map((c) => ({ who: c.name, key: c.key }));
		const mine = (job: { session: string }) => job.session === session || job.session === u.key;
		const slot = slots?.waiters.findIndex(mine) ?? -1, running = slots?.holders.find(mine);
		if (!heavy.length && slots && slot >= 0) heavy.push({ line: slots.waiters[slot]!.label, at: "waiting", place: slot + 1 });
		if (running) heavy.push({ line: running.label, at: "using" });
		const launch = launches?.get(session) ?? launches?.get(u.key) ?? queued.get(session) ?? queued.get(u.key);
		const all = [...heavy, ...(places?.get(u.key) ?? []), ...(session === u.key ? [] : places?.get(session) ?? [])];
		if (launch) all.push(launch);
		// The one judge of who stands in a queue (queued.ts) also knows a predecessor's place: what it shows on the unit is never called a stop.
		if (!all.length && u.background?.kind === "line") all.push({ line: u.background.label, at: u.background.state === "running" ? "using" : u.background.state, ...(u.background.place ? { place: u.background.place } : {}) });
		const woken = u.background?.kind === "wake" || waking?.has(session) || promises.has(u.agent ?? u.key);
		const missing = inherited(u, rest.started, sources) ? "inherited" : unreadable.has(u.agent ?? u.key) ? "memory" : undefined;
		const found = restOf({
			you: Boolean(answer), lapsed: lapsed.has(u.agent ?? u.key), ...(missing ? { missing } : {}), uncertain: Boolean(rest.uncertain || launches === null || !places || u.queued?.length),
			turn: rest.turn === true || u.compact?.running === true, ...(rest.end !== undefined ? { end: rest.end } : {}), ...(rest.paused !== undefined ? { paused: rest.paused } : {}),
			...(rest.todo ? { todo: { open: rest.todo.open, free, ...(wait && Object.keys(wait).length ? { wait } : {}) } } : {}),
			monitor: u.monitors?.some((m) => m.status === "running") ?? false, ...(facts ? { watches: facts.filter((w) => w.ended === undefined).map((w) => watched(session, w)) } : {}),
			...(rest.loops || woken ? { loops: { ...rest.loops, n: (rest.loops?.n ?? 0) + Number(Boolean(woken)) } } : {}), kids: kids.length ? kids : rest.kids ? [{}] : [],
			...(places || all.length ? { places: all } : {}),
		}, now);
		if (found === "you" && answer) u.rest = { why: "you", answer };
		else if (typeof found === "object") u.rest = { ...found, ...(off.length ? { off } : {}) };
	}
}
