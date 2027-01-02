import type { ShipAgent, ShipEntryView, ShipStepView, ShipStop, ShipTargetView, ShipVersionView, ShipView } from "../contracts/ship.ts";
import { questions } from "./allow.ts";
import { type Target, tabSession } from "./events.ts";
import { aboard, broken, type Entry, gateGreen, type Hold, isTab, joining, lastOf, openRuns, openTabs, overtaken, type State, stepRuns, waiting } from "./fold.ts";
import { AGAIN_MS, soft } from "./lane.ts";
import { choose, covers, failedOn, firsts, isLive, nowOn, place, shipping, targetsOf, undoFrom } from "./targets.ts";
import { line, short } from "./words.ts";

// One repository as the list shows it (src/contracts/ship.ts), from its state. What the later slices bring (customer plans) is missing here, never guessed.

const DAY = 24 * 3600_000, VERSIONS = 10, TITLE = 200;
/** What a session is called, and whether it is there: the server knows its live ones. */
export type NameOf = (session: string) => { name: string; live: boolean } | undefined;
export interface ViewDeps { id: string; name: string; project?: string | undefined; now: number; nameOf: NameOf; /** What an entry waits for, as it is shown. */ waits?(e: Entry): string[] }

/** When sb tries again by itself: every quarter of an hour from the stop's own time, so that the view stands still in between. */
const nextTry = (until: number, now: number): number => (until > now ? until : until + (Math.floor((now - until) / AGAIN_MS) + 1) * AGAIN_MS);

export function viewOf(s: State, d: ViewDeps): ShipView {
	const guarding = new Set(openRuns(s).flatMap((r) => (r.kind === "guard" ? [r.of] : [])));
	const agent = (session: string, is: ShipAgent["is"], known?: string): ShipAgent => { const at = d.nameOf(session); return { session, name: line(at?.name ?? known ?? session.slice(0, 8), 80), ...(is ? { is } : {}), ...(at?.live ? {} : { closed: true as const }) }; };
	const off = s.on === "off" && !s.join; // the lane tries nothing there: of its stops only his own time ends one by itself
	const stop = (h: Hold, rests = false): ShipStop => {
		const told = s.told[h.n];
		return { why: h.why, since: h.since, ...(told ? { told: agent(told.session, told.as, told.name) } : {}), next: rests && !(h.by === "boss" && h.until !== undefined) ? { is: "press" } : broken(h) || h.on === "settings" ? { is: "repair" } : h.until !== undefined ? { is: "until", at: soft(h) ? nextTry(h.until, d.now) : h.until } : { is: "press" }, ...(h.by === "boss" ? { his: true as const } : {}), ...(h.run ? { run: h.run } : {}) };
	};
	const waits = (e: Entry): string[] => (e.state === "ready" && !joining(s, e.id) ? d.waits?.(e) ?? [] : []);
	const on = firsts(s), liveOn = (v: string) => on.filter((k) => isLive(s, k, v)).flatMap((k) => place(s, k).since.filter((x) => covers(x, v)).slice(0, 1).map((x) => ({ target: k, at: x.at, upto: x.upto })));
	/** The later version it went live inside, on the first target that had it. */
	const inside = (v: string) => ((first) => (first && first.upto !== v ? { inside: first.upto } : {}))(liveOn(v).sort((a, b) => a.at - b.at)[0]);
	const stateOf = (e: Entry): Pick<ShipEntryView, "state" | "since"> => {
		if (e.state !== "merged") return { state: joining(s, e.id) ? "joining" : e.state, since: e.since };
		if (e.over !== undefined) return on.length ? { state: "live", since: e.over } : { state: "merged", since: e.since };
		const at = shipping(s, e.version!) ? on.flatMap((k) => place(s, k).tries?.run ?? []).map((run) => s.runs[run]?.at ?? e.since).sort((a, b) => a - b)[0] : undefined;
		return at === undefined ? { state: "merged", since: e.since } : { state: "shipping", since: at };
	};
	const entry = (e: Entry): ShipEntryView => ({
		id: e.id, place: e.place, title: line(e.title, TITLE), ...stateOf(e), owner: agent(e.owner.session, "owner"),
		...(waits(e).length ? { waits: waits(e) } : {}), ...(e.seen.of ? { repaired: e.seen.lines ?? 0 } : {}), ...(e.alone ? { alone: true as const } : {}), ...(e.undo ? { undo: line(e.undo) } : {}), ...(e.note ? { note: line(e.note) } : {}), ...(e.urgent ? { urgent: line(e.urgent) } : {}),
		...(guarding.has(e.id) ? { guarding: true as const } : {}), ...(e.why ? { why: e.why } : {}), ...(e.run ? { run: e.run } : {}),
		...(e.left ? { left: { others: e.left.others, ...(e.left.version ? { version: e.left.version } : {}) } } : {}), ...(e.version ? { version: e.version, ...inside(e.version) } : {}),
	});
	const passed = s.versions.findLast((v) => !v.unchecked)?.n ?? 0; // a later version that passed holds the earlier ones: none of them is tested again
	const failures = (v: string): NonNullable<ShipVersionView["failed"]> => Object.keys(targetsOf(s)).flatMap((target) => place(s, target).failed.filter((f) => f.version === v).slice(-1).map((f) => ({ target, at: f.at, why: f.why, run: f.read ?? f.run, ...(f.undone ? { undoneTo: f.undone } : {}) })));
	const asked = questions(s), target = (key: string, t: Target): ShipTargetView => {
		const p = place(s, key), x = p.tries, failed = failedOn(s, key), now = nowOn(s, key), h = s.holds[key], back = x?.undo ? x.from?.version ?? short(x.from?.commit ?? "") : undefined, { next, waits } = t.ask || h?.why.is === "by-hand" || h?.why.is === "lacks" ? {} : choose(s, key, t), q = asked.find((a) => a.asks.some((y) => y.target === key)), yes = q?.asks.find((y) => y.target === key), tab = openTabs(s).find((r) => r.kind === "deployer" && s.runs[r.of]?.of === key);
		return {
			target: key, name: line(t.name, 80), kind: kindOf(t), ...(t.after ? { after: t.after } : {}), ...(now ? { now } : {}), ...(failed ? { undoFrom: failed } : p.there?.said === undefined ? {} : { said: line(p.there.said) }), ...(t.deploy && !t.read ? { unread: true as const } : {}),
			...(next && next.version !== x?.version ? { next: next.version, ...(waits ? { waits } : {}) } : {}),
			...(x && (!undoFrom(s, x) || (x.undo && !s.runs[x.undo]?.end)) ? { running: { version: back ?? x.version, since: s.runs[x.undo ?? x.run]?.at ?? d.now, ...(x.undo ? { undo: true as const } : {}), run: x.undo ?? x.run } } : {}),
			...(p.notNow ? { notNow: { line: p.notNow.line, since: p.notNow.since, again: p.notNow.at + AGAIN_MS } } : {}), ...(h ? { hold: stop(h) } : {}), ...(tab ? { agent: agent(tabSession(tab), "deployer", "deployer") } : {}),
			...(q && yes ? { yes: { id: q.id, why: { is: yes.why }, command: yes.command, ...(yes.before === undefined ? {} : { before: yes.before }), ...(yes.after === undefined ? {} : { after: yes.after }), ...(yes.was ? { was: yes.was } : {}), since: yes.since } } : {}),
		};
	};
	/** Where a version failed and still stands, no other is called live. */
	const proven = (v: string) => liveOn(v).filter((x) => !failedOn(s, x.target));
	const versions = s.versions.slice(-VERSIONS).reverse().map((v): ShipVersionView => ({ id: v.version, name: v.label ?? v.version, at: v.at, entries: v.places.map((p) => ({ ...p, title: line(p.title, TITLE) })), live: proven(v.version).map(({ upto: _upto, ...x }) => x), ...(proven(v.version).length ? inside(v.version) : {}), ...(failures(v.version).length ? { failed: failures(v.version) } : {}), ...(v.alone ? { alone: true as const } : {}), ...(v.unchecked && v.n > passed ? { unchecked: true as const } : {}), ...(v.noTests ? { noTests: true as const } : {}), ...(v.greenAfterRerun ? { greenAfterRerun: true as const } : {}) }));
	const targets = Object.entries(s.settings?.targets ?? {}), hold = s.holds.lane ?? (s.settings ? undefined : s.holds.settings), j = s.join, round = j?.rounds.at(-1);
	const agents = Object.values(s.runs).filter(isTab).filter((r) => r.of === j?.id).map((r) => agent(tabSession(r), r.kind === "read" ? "reader" : r.kind, `${r.kind === "read" ? "reader" : r.kind} ${j!.version}`));
	const found = s.settings ? { gate: s.settings.gate, targets: targets.map(([key]) => key) } : s.found ?? { gate: [], targets: [] };
	const shown = [...aboard(s), ...waiting(s), ...Object.values(s.entries).filter((e) => e.state !== "ready" && !e.replaced && (e.state === "merged" ? e.done === undefined || d.now - e.done < DAY : d.now - e.since < DAY)).sort((a, b) => b.since - a.since)];
	const stopped: ShipStop | undefined = s.unknown ? { why: { is: "unknown-event", raw: s.unknown.what }, since: s.unknown.at, next: { is: "press" } } : hold && stop(hold, off);
	return {
		id: d.id, repo: d.name, ...(d.project ? { project: d.project } : {}), base: s.base ?? "", on: s.on ?? "off", onAt: s.onAt ?? 0, found,
		lane: { state: stopped ? "stopped" : j ? "joining" : "idle", ...(j ? { join: { version: j.version, since: j.at, round: round?.round ?? 1, entries: aboard(s).map((e) => e.id), steps: steps(s), agents } } : {}), ...(stopped ? { stop: stopped } : {}) },
		entries: shown.map(entry),
		targets: targets.map(([key, t]) => target(key, t)),
		versions, older: Math.max(0, s.merged - versions.length), readAt: d.now,
	};
}
const kindOf = (t: Target) => (t.ask ? "ask" as const : t.after ? "after" as const : "first" as const);
/** The steps of the open join, with their times. */
function steps(s: State): ShipStepView[] {
	const j = s.join!, r = j.rounds.at(-1), joiner = openTabs(s).find((x) => x.of === j.id && x.kind === "joiner"), repair = joiner ? [{ is: "repair" as const, state: "doing" as const, at: joiner.at }] : [];
	if (!r || overtaken(s, j, r)) return [{ is: "join", state: "doing", at: j.at }, ...repair, ...(["gate", "read", "push"] as const).map((is) => ({ is, state: "todo" as const }))];
	const runs = j.settings.gate.flatMap((step) => stepRuns(s, j.id, r.head, step)), green = gateGreen(s, j, r), last = runs.at(-1), seen = s.verdicts.findLast((v) => v.head === r.head), tab = openTabs(s).find((x) => x.of === j.id && x.kind === "read");
	const times = (at?: number, end?: number) => ({ ...(at === undefined ? {} : { at }), ...(end === undefined ? {} : { end }) }), tested = green ? Math.max(r.at, ...runs.map((x) => x.end?.at ?? 0)) : undefined;
	return [
		{ is: "join", state: "done", ...times(j.at, r.at) },
		{ is: "gate", state: !j.settings.gate.length ? "skipped" : green ? "done" : lastOf(runs) === "red" ? "failed" : "doing", ...times(runs[0]?.at, green ? tested : last?.end?.result === "red" ? last.end.at : undefined) },
		tab ? { is: "read", state: "doing", at: tab.at } : { is: "read", state: seen ? (seen.ok ? "done" : "failed") : "skipped", ...times(undefined, seen?.at) },
		...repair,
		{ is: "push", state: green && !tab ? "doing" : "todo", ...times(tested) },
	];
}
