import { able, baseOf, bookedAt, type Entry, type Line, type LineLook, type Pause, type Pin, saidAgain, spent, type Table, type TurnRequest, unasked, waitsFor } from "./lines.ts";
import { clock } from "./capacity.ts";
import { agreed, barredText, forecast, forecastText, heldText, missedText, overrunText, pauseText, rangeText, ranOf, spanText } from "./linetext.ts";
import { ordinal } from "./slotfiles.ts";

// What a session does with its joined entries (`cli.mjs turn join`, `start`, `end`, `extend`, `attach`) and what the tower does with a line (`tower_line`, linetool.ts; `turn order` for a project lead), as changes of one line's table inside
// its step (lines.ts `change`). Each returns the words for its caller and throws the refusal. A word for another session is written into its entry (`news`), and the sb server sends it (server/linewatch.ts), so nothing here needs a connection.
// `cli.mjs turn …` in these texts stands for the whole command: `withCli` puts it in where a text leaves for an agent.

/** Who calls: the session, the pi process it lives in, where it is reached, and whether what another session entered is its own now (a predecessor's). */
export interface Caller { session: string; pid: number; started?: string; to?: string; name?: string; owns(holder: string): boolean }
export const withCli = (text: string, cli: string) => text.replaceAll("cli.mjs turn ", `${cli} turn `);
const quoted = (e: Pick<Entry, "what">) => `«${e.what}»`;
const add = (e: Entry, news: string): Entry => ({ ...e, news: e.news === undefined ? news : `${e.news}\n${news}` });
const entriesOf = (look: LineLook) => [...look.holders.flatMap((h) => h.entry ?? []), ...look.waiters.map((w) => w.entry)];

/** An entry in its session's hands as it is now: the pi it lives in after a revival, or the successor after a handover. */
export function adopted(e: Entry, by: Omit<Caller, "owns">): Entry {
	const { left: _l, to: _t, started: _s, final: _f, ...rest } = e;
	return { ...rest, session: by.session, pid: by.pid, ...(by.started ? { started: by.started } : {}), ...(by.to ? { to: by.to } : {}), ...(by.name ? { name: by.name } : {}) };
}
/** How long a change waits for other processes to leave the line's step, which lasts a few file calls. */
const STEP_MS = 3000;
/** Runs one change of a line, once no other process is in its step. */
export async function changed<T>(line: Line, work: (t: Table) => T, ms = STEP_MS): Promise<T> {
	for (const till = performance.now() + ms; ;) {
		const done = line.change(work);
		if (done) return done.done;
		if (performance.now() >= till) throw new Error(`the line ${line.name} is busy: try again`);
		await new Promise<void>((next) => setTimeout(next, 15 + Math.random() * 35));
	}
}
/** Takes over, in one line, the joined entries of `by` whose pi is gone, or that a predecessor entered. */
export function adopt(t: Table, by: Caller): number {
	const mine = entriesOf(t.look()).filter((e) => e.kind === "join" && by.owns(e.session) && (e.pid !== by.pid || e.left !== undefined || e.session !== by.session));
	for (const e of mine) t.put(adopted(e, by), t.find(e.id)?.k);
	return mine.length;
}

/** The caller's joined entry: the one named, else its only one on the line. `ending`: a turn run may be named too once it has no process, so no monitor to stop. */
function own(t: Table, line: string, by: Caller, id: string | undefined, ending = false): { entry: Entry; k?: number } {
	adopt(t, by);
	const mine = entriesOf(t.look()).filter((e) => e.kind === "join" && by.owns(e.session));
	if (id !== undefined) {
		const found = t.find(id);
		if (!found) throw new Error(`no entry ${id} waits or has the turn on ${line}: it left the line, or its turn is over`);
		if (found.entry.kind !== "join" && !(ending && found.entry.left !== undefined)) throw new Error(`${id} is a turn run: stop its monitor to end or leave it, or run it again with the same --key for another estimate`);
		if (!by.owns(found.entry.session)) throw new Error(`${id} is another session's (${found.entry.name ?? found.entry.session})`);
		return found;
	}
	if (mine.length === 1) return t.find(mine[0]!.id)!;
	throw new Error(mine.length ? `you have ${mine.length} entries on ${line}, so name one: ${mine.map((e) => `${e.id} ${quoted(e)}`).join(", ")}` : `you have no joined entry on ${line}: cli.mjs turn join --line ${line} … makes one`);
}

const startHint = (e: Entry) => `cli.mjs turn start ${e.id}`;
/** The word at an entry's turn. */
export const offerText = (e: Entry) => `your turn on ${e.line} is here: ${quoted(e)}, ${rangeText(e.est)}, cap ${spanText(e.cap)}. Take it within 5 minutes with \`${startHint(e)}\`, and pass it on with \`cli.mjs turn end ${e.id}\` as soon as you are done. Not ready? Do nothing: the next one goes first, and you stay right behind it${e.misses ? "; this is the second offer, and after another miss the entry leaves the line" : ""}.`;
/** The question at a joined holder's cap. */
export const capText = (e: Entry, ms: number) => `${quoted(e)} has had the turn on ${e.line} for ${spanText(ms)}, and its cap is ${spanText(e.cap)}. Pass it on with \`cli.mjs turn end ${e.id}\`${e.extended === undefined ? `, or take up to ${spanText(e.cap / 2)} more, once, with \`cli.mjs turn extend ${e.id} --by <time>\`` : ""}. Without either in 5 minutes the tower is asked; the turn stays yours until you end it.`;

/** Where an entry stands, in words. */
export function placeText(look: LineLook, id: string, now: number): string {
	const list = look.waiters.filter(able), at = list.findIndex((w) => w.entry.id === id), me = look.waiters.find((w) => w.entry.id === id);
	if (me?.carried) return `it stands aside for ${me.entry.with}, whose session ${agreed(look, me.entry) ? "agreed" : "was asked"} to carry it`;
	const times = forecastText(forecast(look, now, ranOf(now)).get(id));
	if (me?.barred !== undefined) return `waiting for a booking: ${barredText(me, look, now)}`;
	return `${at < 0 ? (me && bookedAt(me.entry) !== undefined ? `${heldText(me, look, now)}: it stands first from then on, and nothing starts before that could run into it${((over) => (over ? `; but ${over}` : ""))(overrunText(look, id, now))}` : "waiting for its --after; others pass meanwhile") : `${ordinal(at + 1)} in line`}, ${times}${look.pause ? `; the line is ${pauseText(look, now)}` : ""}`;
}

/** What an entry's `--carries` comes to: which ids count, which are not attached to it, and which attached entries it leaves out. */
export function carriesText(look: LineLook, id: string, carries: readonly string[] = []): string | undefined {
	const on = look.waiters.filter((w) => w.entry.with === id).map((w) => w.entry.id), yes = carries.filter((x) => on.includes(x)), loose = carries.filter((x) => !on.includes(x)), out = on.filter((x) => !carries.includes(x));
	return [
		yes.length && `when it ends done, that counts for ${yes.join(", ")} too`,
		...loose.map((x) => `${x} is not attached to this entry, ${look.holders.some((h) => h.entry?.id === id && h.entry.state === "held") ? "so nothing counts for it" : `and counts only after \`cli.mjs turn attach ${x} --to ${id}\``}`),
		...out.map((x) => `${x} counts on it and is not in its --carries, so it gets a run of its own`),
	].filter(Boolean).join("; ") || undefined;
}
/** Joins with work that is not one command. A second join with the same key changes the estimate and cap of the entry it finds, in its place, and says whose work its run does too: that a holder may still say, at the cap it has. */
export function join(t: Table, line: string, req: TurnRequest, by: Caller, now: number): { id: string; text: string; back: boolean } {
	adopt(t, by);
	const at = t.look().holders.find((h) => h.entry?.kind === "join" && h.entry.key === req.key && by.owns(h.entry.session)), books = at?.entry?.state === "offered" && req.booked !== undefined && !saidAgain(at.entry, req, now);
	if (books) t.back(at.entry!, at.k); // it does not want its turn now, but at that time
	const has = books ? undefined : at?.entry;
	if (has?.state === "held" && !req.carries) throw new Error(`${has.id} ${quoted(has)} has the turn on ${line} already: cli.mjs turn end ${has.id} passes it on`);
	const too = (id: string) => ((text) => (text ? `; ${text}` : ""))(carriesText(t.look(), id, req.carries));
	if (has) {
		const held = has.state === "held", cap = held ? has.cap : req.cap, { carries: _c, ...rest } = has;
		t.put(unasked({ ...rest, est: req.est, cap, ...(req.carries ? { carries: req.carries } : {}) }), t.find(has.id)!.k);
		return { id: has.id, back: true, text: `${held ? `${quoted(has)} has the turn on ${line}: ${rangeText(req.est)}, cap ${spanText(cap)} as before` : `your turn on ${line} is here: ${startHint(has)}`}${too(has.id)}` };
	}
	const { entry, back } = t.place(req, "join", by), missed = req.booked === undefined ? undefined : missedText(entry), look = t.look(), barred = look.waiters.find((w) => w.entry.id === entry.id)?.barred, before = look.waiters.find((w) => w.entry.id === barred)?.entry;
	if (before) t.put({ ...entry, toldOf: bookedAt(before)! }); // the reply says it
	return { id: entry.id, back, text: `${quoted(entry)} ${back ? "is back in its place" : "joined"} on ${line} as ${entry.id}: ${placeText(look, entry.id, now)}${missed ? `; ${missed}` : ""}${too(entry.id)}` };
}

/** Takes the turn that was offered. */
export function start(t: Table, line: string, by: Caller, id: string | undefined, now: number): { started: boolean; text: string } {
	const { entry: e, k: has } = own(t, line, by, id), late = e.state === "offered" && t.look().holders.some((h) => h.k === has && h.barred !== undefined), k = late ? undefined : has;
	if (late) t.back(e, has!); // a booking came too near since the offer, and no look took that back in the minute after a sleep
	if (k === undefined) return { started: false, text: `it is not your turn on ${line} yet: ${quoted(e)} (${e.id}) is ${placeText(t.look(), e.id, now)}. sb wakes you when it comes` };
	if (e.state === "held") return { started: true, text: `${quoted(e)} has the turn on ${line} since ${spanText(now - (e.startedAt ?? now))} ago` };
	const { news, told: _t, unread: _u, misses: _m, offeredAt: _o, ...rest } = e;
	t.put({ ...rest, state: "held", startedAt: now }, k);
	return { started: true, text: `${quoted(e)} has the turn on ${line}: ${rangeText(e.est)}, cap ${spanText(e.cap)}. Pass it on with cli.mjs turn end ${e.id}${news ? `\n${news}` : ""}` };
}

/** Passes the turn on; an entry that has not started leaves the line instead. `yielded`: it made way before it was done, and goes back in right behind the next one. */
export function end(t: Table, line: string, by: Caller, id: string | undefined, how: "done" | "failed" | "yielded", now: number): string {
	const { entry: e, k } = own(t, line, by, id, true);
	if (e.state !== "held" || k === undefined) {
		if (how === "yielded") throw new Error(`${e.id} ${quoted(e)} has not started, so it holds up nobody`);
		t.out(e.kind === "command" && t.here(e) ? { ...e, end: "dropped", news: `«${e.what}» left the line ${line}: its session ended it` } : e, k); // attached a moment ago: its process hears it at its next look
		return `${quoted(e)} (${e.id}) left the line ${line}`;
	}
	if (how === "yielded") {
		const first = t.look().waiters.find(able), next = first?.entry;
		t.makeWay(e, k, first);
		const after = t.look(), can = after.waiters.filter(able).map((w) => w.entry.id), near = next !== undefined && can.indexOf(e.id) === can.indexOf(next.id) + 1;
		return `${line} passed on${next ? ` to ${quoted(next)}; ${quoted(e)} (${e.id}) ${near ? "stands right behind it" : `is ${placeText(after, e.id, now)}`}, and a short one may still pass it` : `; ${quoted(e)} (${e.id}) is back in the line`}, and sb wakes you at its turn`;
	}
	const ms = now - (e.startedAt ?? now);
	t.keep(e, how, ms);
	t.out(e, k);
	return `${line} passed on after ${spanText(ms)}; you had said ${rangeText(e.est)}`;
}

/** More time for a joined holder, once, up to half its cap. */
export function extend(t: Table, line: string, by: Caller, id: string | undefined, ms: number): string {
	const { entry: e, k } = own(t, line, by, id);
	if (e.state !== "held") throw new Error(`${e.id} ${quoted(e)} has not started: join again with the same --key for another range and cap`);
	if (e.extended !== undefined) throw new Error(`${e.id} was extended by ${spanText(e.extended)} already, which works once: end it, or ask the tower for a higher cap (call_tower why shared, first line "line: ${line}")`);
	if (ms > e.cap / 2) throw new Error(`--by goes up to half the cap, ${spanText(e.cap / 2)}`);
	const { asked: _a, raised: _r, news: _n, ...rest } = e;
	t.put({ ...rest, cap: e.cap + ms, extended: ms }, k);
	return `the cap of ${quoted(e)} on ${line} is ${spanText(e.cap + ms)} now`;
}

/** How a carrier says that it does the work of `ids` too. */
const agreeHow = (e: Entry, ids: readonly string[]) => `${e.kind === "join" ? "join again" : "and only while it still waits (`cli.mjs turn list`), stop its monitor and start turn run again, with a program that does it all,"} with the same --key, a range and cap for all, and --carries ${ids.join(",")}${e.kind === "join" ? "" : ". Once it runs, leave it alone"}`;
/** Asks another entry's run to carry this one's work: it stands aside, and is done with that run when its session agreed (`carries`) and it ended done; else it has its old place back. */
export function attach(t: Table, line: string, by: Caller, id: string | undefined, to: string, now: number): string {
	const mine = id !== undefined ? t.find(id) : own(t, line, by, id), carrier = t.find(to);
	if (!mine || !by.owns(mine.entry.session)) throw new Error(`no entry ${id} of yours waits on ${line}`);
	const { entry: e, k } = mine;
	if (k !== undefined) throw new Error(`${e.id} ${quoted(e)} has its turn already`);
	if (!carrier) throw new Error(`no entry ${to} waits on ${line}`);
	if (carrier.entry.id === e.id || carrier.entry.with !== undefined) throw new Error(`${to} cannot carry it: it ${carrier.entry.id === e.id ? "is the same entry" : `stands aside for ${carrier.entry.with} itself`}`);
	if (carrier.entry.state === "held") throw new Error(`${to} ${quoted(carrier.entry)} runs already, without your work in it`);
	if (waitsFor(t.look(), to, e.id)) throw new Error(`${to} ${quoted(carrier.entry)} waits for ${quoted(e)} itself, so its run cannot come first`);
	if (t.look().waiters.some((w) => w.entry.with === e.id)) throw new Error(`${e.id} carries others itself`);
	const { pin: _p, placed: _pl, ...rest } = { ...e, ...spent(e) }, stay = t.without(e.id);
	t.put({ ...rest, with: to, ...(e.kind === "command" ? { left: now } : {}) });
	stay?.();
	const said = carrier.entry.carries ?? [];
	if (!said.includes(e.id)) t.put(add(carrier.entry, `${quoted(e)} of ${e.name ?? e.session} (${e.id}) now counts on your ${quoted(carrier.entry)} (${to}) on ${line}. If you do its work too, ${agreeHow(carrier.entry, [...new Set([...said, ...t.look().waiters.filter((w) => w.entry.with === to).map((w) => w.entry.id)])])}. No answer changes nothing: it gets a run of its own after yours.`), carrier.k);
	return `${quoted(e)} (${e.id}) stands aside for ${quoted(carrier.entry)}. When that session ${said.includes(e.id) ? "ends its run done" : "agrees and its run ends done"}, both are done; else ${quoted(e)} is back in its old place, and sb tells you. ${e.kind === "join" ? "Joining" : "Its turn run ends now; starting it"} again with the same --key takes it out${bookedAt(e) === undefined ? "" : "; its booking is given up"}`;
}

/** Asks the sessions whose entries still wait although the todo they name was closed whether to drop them, once each. The todo itself is only read. */
export async function askClosed(lines: Iterable<Line>, uids: ReadonlySet<string>): Promise<void> {
	const open = (l: LineLook) => l.waiters.map((w) => w.entry).filter((e) => e.todo !== undefined && uids.has(e.todo) && !e.closed);
	for (const line of lines) if (open(line.look()).length) await changed(line, (t) => {
		for (const e of open(t.look())) t.put(add({ ...e, closed: true }, `the todo ${e.title ? `«${e.title}» ` : ""}of your ${quoted(e)} (${e.id}) is closed, and the entry still waits on ${line.name}. Not needed any more? ${e.kind === "join" || e.left !== undefined ? `\`cli.mjs turn end ${e.id}\` drops it` : "Stop its monitor, and it leaves the line"}. No answer keeps its place.`));
	});
}

/** The session `owns` says is the caller's has ended for good, so nobody comes back for its places: each is dropped once its process is gone. A turn that has begun stands as before. */
export async function leaveForGood(lines: Iterable<Line>, owns: (holder: string) => boolean): Promise<void> {
	const mine = (l: LineLook) => [...l.holders.flatMap((h) => h.entry ?? []), ...l.waiters.map((w) => w.entry)].filter((e) => owns(e.session) && !e.final && !(e.state === "held" && (e.kind === "join" || e.program)));
	for (const line of lines) if (mine(line.look()).length) await changed(line, (t) => { for (const e of mine(t.look())) t.put({ ...e, final: true }, t.find(e.id)?.k); }, 1000);
}

// ---- the tower's

const waiterOf = (t: Table, line: string, id: string): Entry => {
	const found = t.find(id);
	if (!found) throw new Error(`no entry ${id} is on ${line}; board_read {only:"lines"} lists them`);
	if (found.k !== undefined) throw new Error(`${id} ${quoted(found.entry)} has its turn already, so it has no place in line`);
	return found.entry;
};
/** Puts one waiting entry directly before another. It stops nobody. A lead (`may`: its own project's entries) puts the other one directly behind instead, so the project gives up its own place and no other project's entry stands later. */
export function order(t: Table, line: string, id: string, before: string, now: number, may?: (e: Entry) => boolean, by?: "boss"): string {
	const e = waiterOf(t, line, id), other = waiterOf(t, line, before);
	if (e.id === other.id) throw new Error("an entry cannot go before itself");
	const stood = t.look().waiters.map((w) => w.entry), at = (x: Entry) => stood.findIndex((y) => y.id === x.id);
	for (const x of [e, other, ...stood.filter((y) => y.with === other.id)]) if (may && !may(x)) throw new Error(`${x.id} ${quoted(x)} is of ${x.project ? `project ${x.project}` : "no project sb knows"}: a lead orders its own project's entries, and across projects only the tower decides (call_tower why shared, first line "line: ${line}")`);
	if (may && at(e) < at(other)) return `${quoted(e)} stands before ${quoted(other)} on ${line} already`;
	// The short ones that went ahead of that place keep theirs, given just before this one, so every version puts them in the same order: neither what is placed here nor the clock puts them behind what they stood before.
	const seen = t.look().waiters, moves = may ? other : e;
	const ids = baseOf(t.look()).map((w) => w.entry.id), given = new Map<string, Pick<Pin, "before" | "behind" | "by">>(), move = (id: string, to: string, step: 0 | 1) => { ids.splice(ids.indexOf(id), 1); ids.splice(ids.indexOf(to) + step, 0, id); };
	seen.slice(0, at(may ? e : other) + 1).forEach((w, i) => {
		if (!w.jumped || w.entry.id === moves.id) return;
		const long = seen.slice(i + 1).find((x) => !x.jumped)!.entry.id;
		move(w.entry.id, long, 0);
		given.set(w.entry.id, { before: long, by: "short" });
	});
	// The places of the whole line are written with this one, so it replaces whatever said otherwise.
	move(moves.id, may ? e.id : other.id, may ? 1 : 0);
	given.set(moves.id, may ? { behind: e.id } : { before: other.id, ...(by ? { by } : {}) });
	t.settle(ids, given);
	if (may) { // the entry put back may have kept short ones from going ahead of another project's: that one holds them back itself now
		const ahead = (list: readonly string[], id: string) => list.slice(0, list.indexOf(id)).filter((x) => x !== e.id), was = seen.map((w) => w.entry.id), is = t.look().waiters, late = is.filter((w) => !w.carried && !may(w.entry) && ahead(is.map((x) => x.entry.id), w.entry.id).length > ahead(was, w.entry.id).length);
		if (late.length) { for (const w of late) given.set(w.entry.id, { behind: e.id }); t.settle(ids, given); }
	}
	const until = [e, other].flatMap((x) => ((time) => (time !== undefined && time > now ? [`. Until ${clock(time, now)} only: from then on ${quoted(x)}, which booked it, stands first, and nothing starts before that could run into it`] : []))(bookedAt(x)));
	return `${quoted(e)} goes before ${quoted(other)} on ${line}: ${t.look().waiters.map((w) => quoted(w.entry)).join(", ")}${until[0] ?? ""}`;
}
export function pause(t: Table, line: string, p: Pause): string {
	t.configure({ pause: p });
	return `${line} is paused: ${p.why}. The running turn goes on, and no next one starts${p.until === undefined ? "; without an until you are asked again in 30 minutes" : ""}`;
}
export function resume(t: Table, line: string): string {
	const was = t.look().pause;
	t.configure({ pause: undefined });
	return was ? `${line} goes on` : `${line} was not paused`;
}
export function width(t: Table, line: string, n: number): string {
	t.configure({ width: n });
	return `${n} turn${n === 1 ? "" : "s"} at once on ${line}`;
}
/** Removes a line nobody is in, its times too. */
export function remove(t: Table, line: string): string {
	const used = entriesOf(t.look());
	if (used.length || !t.remove()) throw new Error(`${used.length ? used.map((e) => `${quoted(e)} (${e.id})`).join(", ") : "a turn or a word for a session"} is on ${line}: a line goes when nobody is in it`);
	return `The line ${line} is gone; the next turn on it makes it anew`;
}
/** Another cap, for a waiting entry or a running turn: a running `turn run` reads it within a second. */
export function cap(t: Table, line: string, id: string, ms: number): string {
	const found = t.find(id);
	if (!found) throw new Error(`no entry ${id} is on ${line}`);
	const { asked: _a, raised: _r, ...rest } = found.entry;
	t.put({ ...rest, cap: ms }, found.k);
	return `the cap of ${quoted(rest)} is ${spanText(ms)} now, it was ${spanText(found.entry.cap)}`;
}
/** Asks a holder to stop at a safe point. The holder decides. */
export function askYield(t: Table, line: string, id: string | undefined, why: string, now: number): string {
	const held = t.look().holders.flatMap((h) => (h.entry && h.entry.state === "held" ? [{ e: h.entry, k: h.k }] : [])), one = id === undefined ? (held.length === 1 ? held[0] : undefined) : held.find((h) => h.e.id === id);
	if (!one) throw new Error(held.length ? `name the entry that has the turn on ${line}: ${held.map((h) => `${h.e.id} ${quoted(h.e)}`).join(", ")}` : `nobody has the turn on ${line}`);
	const { e, k } = one, next = t.look().waiters.find(able)?.entry, how = e.kind === "join" ? `\`cli.mjs turn end ${e.id} --yield\`` : "stop its monitor, and start the same turn run again with the same --key";
	t.put(add({ ...e, yield: { at: now, why } }, `the tower asks ${quoted(e)} (${e.id}) to make way on ${line}: ${why}. Stop at a safe point if there is one: ${how}. It goes back in right behind ${next ? quoted(next) : "the next one"}, and a short one may still pass it. You decide: no answer changes nothing.`), k);
	return `${e.name ?? e.session} is asked to stop ${quoted(e)} at a safe point; it decides`;
}
/** Suggests one run for entries that wait. They decide. */
export function suggest(t: Table, line: string, ids: readonly string[], why: string): string {
	const all = [...new Set(ids)].map((id) => waiterOf(t, line, id)), first = all[0];
	if (!first || all.length < 2) throw new Error("suggest needs two or more waiting entries; the first one is proposed to carry the run");
	const names = all.map((e) => `${quoted(e)} (${e.id}, ${e.name ?? e.session})`).join(", ");
	for (const e of all) t.put(add(e, `the tower suggests one run on ${line} for ${names}: ${why}. ${e.id === first.id ? `If you agree to do the others' work in your run, ${agreeHow(first, all.slice(1).map((x) => x.id))}` : `If you agree, \`cli.mjs turn attach ${e.id} --to ${first.id}\`: you are done when that session agrees and its run ends done, and have your old place back when not`}. No answer changes nothing.`));
	return `suggested to ${all.length} sessions; ${quoted(first)} would carry the run. They decide`;
}
/** Takes an entry off the line, a joined holder's turn too; a running command is stopped by nobody but its cap, its own session, and the boss (`stop`). `why`: a tower's reason; none, and the boss did it. */
export function drop(t: Table, line: string, id: string, why: string | undefined, now: number): string {
	const found = t.find(id);
	if (!found) throw new Error(`no entry ${id} is on ${line}`);
	const { entry: e, k } = found;
	if (e.state === "held" && e.kind === "command") throw new Error(`${id} ${quoted(e)} is a running command: ask with yield, or lower its cap`);
	if (e.state === "held") t.keep(e, "dropped", now - (e.startedAt ?? now));
	t.out({ ...e, end: "dropped", news: `${why === undefined ? "the boss" : "the tower"} took ${quoted(e)} (${id}) off the line ${line}${why === undefined ? "" : `: ${why}`}.${e.state === "held" ? " Its turn is over: do not use the resource any more." : ""}` }, k);
	return `${quoted(e)} left the line ${line}, and its session is told`;
}

/** The boss stops a turn: a joined holder's is over at once, and its session is told; a running command ends itself with all it started, and passes the turn on (server/turncli.ts). */
export function stop(t: Table, line: string, id: string, now: number): string {
	const found = t.find(id), { entry: e, k } = found ?? {};
	if (!e || k === undefined) throw new Error(`no entry ${id} has a turn on ${line}`);
	if (e.kind === "join") return drop(t, line, id, undefined, now);
	t.put({ ...e, stop: e.stop ?? now }, k);
	return `${quoted(e)} on ${line} is told to end`;
}

/** Waiting entries of one line that one run could serve: the same key in the same repository, or a branch, train, database, host or port they both name. */
export function pairsOf(look: LineLook, named: (text: string) => readonly string[]): { a: Entry; b: Entry; why: string; names?: string[] }[] {
	const repo = (e: Entry) => (e.folder ?? e.project) || undefined, list = look.waiters.filter((w) => !w.carried).map((w) => w.entry), names = list.map((e) => named(`${e.what} ${e.title ?? ""}`)), out: ReturnType<typeof pairsOf> = [];
	list.forEach((a, i) => list.slice(i + 1).forEach((b, j) => {
		const both = names[i]!.filter((x) => names[i + 1 + j]!.includes(x));
		if (repo(a) !== undefined && repo(a) === repo(b) && a.key === b.key) out.push({ a, b, why: `both run ${a.key} of ${repo(a)}` });
		else if (both.length) out.push({ a, b, why: `both name ${both.slice(0, 2).join(", ")}`, names: both.slice(0, 2) });
	}));
	return out;
}
