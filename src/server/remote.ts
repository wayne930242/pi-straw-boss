import type { MachineEvent, MachineGroup, MachinesCount, MachinesView, MachineView, Sender, SentRow, SentState, WorkRow } from "../contracts/machines.ts";
import type { Reply } from "../control.ts";
import { bodyOf } from "../headerfields.ts";
import { readAsk } from "../jobs/ledger.ts";
import { type RemoteSink, UNITS_FRESH_MS } from "../link/holdertypes.ts";
import type { MainStatus } from "../link/kinds.ts";
import { WORK_CAP, type WireEnded, type WireOrigin, type WireRow } from "../link/workwire.ts";
import type { Item } from "../pool/rule.ts";
import { readItems, readPools } from "../pool/store.ts";
import { addEvents, DEVICE, dropEvent, readEvents, shownEvents, trimEvents } from "./remotefiles.ts";
import { createRemoteLists } from "./remotelists.ts";
import { createSentRecord, idsOf, over, type Sending, type SentRecord, stateOf } from "./sentrecord.ts";

// The unattended machines as an attended computer knows them (docs/specs/2026-12-31-remote-machines.md, sections 1, 4 and 7): their lists of work (remotelists.ts), what was sent there (sentrecord.ts) and what happened lately
// (remotefiles.ts), put together for the page. It asks a machine for nothing and changes nothing there. On an unattended computer it does nothing.

/** An unattended teammate: `caps` are its fresh ones, `up` since when this computer has had the relay on that team. */
export interface Machine { device: string; label: string; teams: { team: string; caps: readonly string[]; up: number | null }[] }
export interface RemoteDeps {
	stateDir: string; now(): number; attended(): boolean;
	/** This computer's own device id. */ self(): string | undefined;
	/** Undefined while no link holder runs. */ machines(): Machine[] | undefined;
	/** A teammate's label, by the roster. */ label(device: string): string;
	/** Whether `device` is on `team`'s roster; undefined when that cannot be read. */ member(team: string, device: string): boolean | undefined;
	/** What an older machine says of its mains. */ mains(device: string): { at: number; sb?: string; mains: MainStatus[] }[];
	log(event: string, facts: Record<string, string | number | boolean>): void;
}
/** The sent things the page shows, and how many places the finished ones have when the unfinished fill it. */
export const SENT_SHOWN = 50, SENT_OVER = 10, VISIT_MS = 10 * 60_000;
/** A machine that speaks without a list this long lets this computer see none; one whose list stood before, after 3 minutes. */
const BARE_MS = 90_000;
const DAY = 24 * 3600_000;
/** What one machine can make this computer do: one list of a team is taken every 2 seconds (the newest of those that come sooner waits for the next look), and its lists change at most 100 records at once and 2 a second after that. */
const LIST_MS = 2000, CHANGES = 100, CHANGE_MS = 500;
/** Two lists of different teams that are written together do not come together: one has to be this much newer than the last that named a piece before it says that the piece is gone. */
const GONE_MS = 30_000;

export function createRemote(d: RemoteDeps) {
	let rev = d.now(), said = "", pruned = 0;
	const born = d.now(), changed = () => void rev++;
	const sender = (device: string, o: WireOrigin, row: WireRow | WireEnded): Sender => {
		if (o.kind === "ticket") return { is: "ticket", ...(o.ref ? { ticket: o.ref } : {}) };
		if (o.kind === "self" || o.kind === "hand" || o.kind === "unknown") return { is: o.kind };
		if (!o.device) return { is: "unknown" };
		const mine = o.device === d.self();
		if (o.kind === "operate") return mine ? { is: "view" } : { is: "view", device: o.device, label: d.label(o.device) };
		if (o.device === device) return { is: "self" };
		if (!mine) return { is: "device", device: o.device, label: d.label(o.device) };
		// Work that serves several things has a tab only when all that this computer has in the row are of that one.
		const tabs = new Set((o.ref ? [o.ref] : o.several && !row.refsMore ? row.refs ?? [] : []).map((ref) => sent.find(device, ref)?.tab)), tab = tabs.size === 1 ? [...tabs][0] : undefined;
		return tab ? { is: "tab", tab } : { is: "mac" };
	};
	const lists = createRemoteLists({ stateDir: d.stateDir, now: d.now, sender, changed, log: d.log }), sent = createSentRecord({ stateDir: d.stateDir, now: d.now, changed });
	/** An event that cannot be written stops nothing. */
	const happened = (device: string, events: MachineEvent[]) => { try { addEvents(d.stateDir, device, events, d.now()); if (events.length) changed(); } catch (error) { d.log("remote-event-unsaved", { error: (error as Error).message.slice(0, 160) }); } };

	// ---- What a machine is known by ----------------------------------------------------------------------------------------------------------------------

	/** The teams whose list stands: one that a machine no longer sends, though it speaks, does not. */
	const standing = (m: Machine) => {
		const kept = lists.of(m.device);
		return m.teams.flatMap(({ team }) => { const list = kept.get(team), bare = lists.bareSince(m.device, team); return list && !(bare !== undefined && d.now() - bare > UNITS_FRESH_MS) ? [{ team, ...list }] : []; });
	};
	function look(m: Machine): { kind: MachineView["list"]; reach: MachineView["reach"]; at?: number } {
		const now = d.now(), kept = standing(m), told = m.teams.flatMap(({ team }) => lists.toldAt(m.device, team) ?? []);
		const kind = kept.length ? "full" : !told.length ? "none" : m.teams.some((t) => t.caps.includes(WORK_CAP)) ? (m.teams.some(({ team }) => now - (lists.bareSince(m.device, team) ?? now) > BARE_MS) ? "no-grant" : "none") : m.teams.some((t) => t.caps.length) ? "old" : "none";
		const at = Math.max(...(kept.length ? kept.map((k) => k.at) : told));
		return { kind, reach: Number.isFinite(at) ? (now - at > UNITS_FRESH_MS ? "lost" : "online") : now - born > UNITS_FRESH_MS ? "lost" : "online", ...(Number.isFinite(at) ? { at } : {}) };
	}

	// ---- What became of a thing that was sent ------------------------------------------------------------------------------------------------------------

	const poolItems = (): Map<string, Item> => { try { return new Map(readPools(d.stateDir).flatMap((p) => readItems(d.stateDir, p.key)).map((it) => [it.id, it])); } catch { return new Map(); } };
	/** No list is to be expected on a team: the machine's policy need not name each team it is in. It has sent none for 3 minutes in which this computer listened, whether it said something else there or nothing. */
	function mute(device: string, t: Machine["teams"][number]): boolean {
		const bare = lists.bareSince(device, t.team);
		return t.up !== null && d.now() - Math.max(born, t.up, bare ?? lists.toldAt(device, t.team) ?? 0) > UNITS_FRESH_MS;
	}
	/** What this computer's things became there, by the lists: the piece that does each, or the one that did it. `pieces`: every open one with the time of its list. `cut`: an open piece or an id was left out of a list that still counts, so a
	 * thing that no open row names may be at work all the same. `whole`: the time of the oldest list, when together they name all that is open there now. */
	function doing(m: Machine) {
		const open = new Map<string, WireRow>(), ended = new Map<string, { id: string; at: number; how: "done" | "lost" }>(), pieces = new Map<string, number>(), self = d.self(), lists = standing(m), now = d.now();
		for (const { list, at } of lists) {
			for (const r of list.ended) for (const ref of r.refs) if ((ended.get(ref)?.at ?? -1) < r.at) ended.set(ref, r);
			for (const r of list.rows) { pieces.set(r.id, at); for (const ref of r.refs ?? r.parts.flatMap((p) => (p.by.ref && p.by.device === self ? [p.by.ref] : []))) open.set(ref, r); }
		}
		const cut = lists.some((x) => now - x.at <= UNITS_FRESH_MS && (x.list.more > 0 || x.list.rows.some((r) => r.refsMore)));
		const whole = !cut && lists.length > 0 && m.teams.every((t) => lists.some((x) => x.team === t.team) || mute(m.device, t)) && lists.every((x) => now - x.at <= UNITS_FRESH_MS && !x.list.hidden && !x.list.ended.some((r) => r.refsMore)) ? Math.min(...lists.map((x) => x.at)) : undefined;
		return { open, ended, pieces, cut, whole };
	}
	type Doing = ReturnType<typeof doing>;
	type Now = { state: SentState; at?: number; refused?: boolean; piece?: string } | undefined;
	/** For a running record, the piece that does it and when a list last held that piece. */
	const named = new Map<string, { piece: string; at: number }>();
	/** The piece of a running record is on no list, though they name all there is: it ended while nobody here listened. `row` is the piece that names the record now. */
	function vanished(device: string, r: SentRecord, w: Doing, row: WireRow | undefined): Now {
		const { state, piece } = stateOf(r), key = `${device}\n${r.id}`, last = named.get(key), at = row?.id ?? last?.piece ?? piece;
		if (state !== "running" || !at) return void named.delete(key);
		const there = w.pieces.get(at);
		if (there !== undefined || !last) return void named.set(key, { piece: at, at: there ?? d.now() }); // one not seen since this server started: the next lists tell
		return w.whole !== undefined && w.whole - last.at >= GONE_MS ? { state: "ended", at: d.now(), piece: at } : undefined;
	}
	const room = new Map<string, { left: number; at: number }>();
	/** Whether a machine's lists may change one more record now. */
	function mayChange(device: string): boolean {
		const now = d.now(), was = room.get(device), left = was ? Math.min(CHANGES, was.left + Math.max(0, now - was.at) / CHANGE_MS) : CHANGES;
		room.set(device, { left: left < 1 ? left : left - 1, at: now });
		return left >= 1;
	}
	function itemNow(it: Item, device: string, was: SentState, w: Doing): Now {
		const a = it.away?.device === device ? it.away : undefined;
		if (!a) {
			const back = it.history.findLast((h) => h.what === "returned");
			return { state: "back", ...(back ? { at: back.at, refused: /^refused by/.test(back.why ?? "") } : {}) };
		}
		if (it.state === "done" || a.finished) return { state: "done", ...(it.state === "done" && it.last ? { at: it.last.at } : {}) };
		if (it.state === "sending") return { state: "waiting" };
		if (it.state !== "sent") return { state: "back" };
		const row = w.open.get(it.id), end = w.ended.get(it.id);
		if (row) return { state: "running", at: row.since, piece: row.id };
		return end?.how === "lost" ? { state: "lost", at: end.at, piece: end.id } : { state: was === "running" || was === "lost" || was === "ended" ? was : "received", ...(a.acked !== undefined ? { at: a.acked } : {}) };
	}
	function jobNow(id: string, was: SentState, w: Doing): Now {
		const a = (() => { try { return readAsk(d.stateDir, id); } catch { return undefined; } })(), s = a?.states.at(-1), no = a?.states.find((x) => x.op === "refused" || x.op === "stale");
		if (a?.result) return { state: "done", ...(s ? { at: s.at } : {}) };
		if (no) return { state: "back", at: no.at, refused: no.op === "refused" };
		const row = w.open.get(id), queued = was === "waiting" ? a?.states.find((x) => x.op === "queued") : undefined;
		return row ? { state: "running", at: row.since, piece: row.id } : queued ? { state: "received", at: queued.at } : undefined;
	}
	/** A message that went again, and one that opened a wait, are found by the record's other ids. */
	function messageNow(r: SentRecord, w: Doing): Now {
		const ids = idsOf(r), row = ids.map((id) => w.open.get(id)).find(Boolean), end = ids.map((id) => w.ended.get(id)).find(Boolean);
		// While something is left out, the work may have gone on in another piece: "done" is for good, so it waits.
		return row ? { state: "running", at: row.since, piece: row.id } : end && !(end.how === "done" && w.cut) ? { state: end.how, at: end.at, piece: end.id } : undefined;
	}
	/** Brings each record to what the pool, the job ledger and the lists say now. A record that cannot be written keeps its state until the next look. */
	function settle(m: Machine, items = poolItems()): Doing {
		const w = doing(m);
		for (const r of sent.list(m.device)) {
			const it = r.kind === "item" ? items.get(r.id) : undefined, was = stateOf(r).state;
			if (over(r) && !(it && (it.state === "sending" || it.state === "sent") && it.away?.device === m.device && was !== "done")) continue;
			const ids = idsOf(r), gone = vanished(m.device, r, w, ids.map((id) => w.open.get(id)).find(Boolean));
			let now = r.kind === "item" ? it && itemNow(it, m.device, was, w) : r.kind === "job" ? jobNow(r.id, was, w) : messageNow(r, w);
			if ((!now || now.state === was) && !ids.some((id) => w.ended.has(id))) now = gone;
			// A piece that broke off does not go on: only another one can have taken the thing up again.
			if (!now || now.state === was || (now.state === "running" && r.states.some((x) => x.state === "lost" && x.piece === now!.piece))) continue;
			if (now.piece && !mayChange(m.device)) continue; // the pool and the job ledger are this computer's own word
			try {
				if (sent.mark(m.device, r.id, now.state, now.at, now) && now.state === "back") happened(m.device, [{ at: Math.max(r.at, now.at ?? d.now()), what: "back", title: r.title, by: r.tab ? { is: "tab", tab: r.tab } : { is: "mac" } }]);
			} catch (error) { d.log("sent-record-unsaved", { error: (error as Error).message.slice(0, 160) }); }
		}
		return w;
	}
	function sentRows(m: Machine, items: Map<string, Item>, w: Doing): { rows: SentRow[]; more: number } {
		const piece = (ids: string[]) => ids.map((id) => w.open.get(id)?.id ?? w.ended.get(id)?.id).find(Boolean);
		const rows = sent.list(m.device).filter((r) => !r.quiet || stateOf(r).state !== "waiting").map((r): SentRow => { const s = stateOf(r), p = piece(idsOf(r)); return { id: r.id, kind: r.kind, title: r.title, ...(r.tab ? { tab: r.tab } : {}), at: r.at, state: s.state, ...(s.refused ? { refused: true } : {}), ...(p ? { piece: p } : {}) }; });
		// What went before there were records is known from the pool alone.
		for (const it of items.values()) if (it.away?.device === m.device && !sent.find(m.device, it.id)) { const p = piece([it.id]); rows.push({ id: it.id, kind: "item", title: it.task.subject, ...(it.posted.name ? { tab: it.posted.name } : {}), at: it.away.at, state: itemNow(it, m.device, "received", w)!.state, ...(p ? { piece: p } : {}), before: true }); }
		const late = (r: SentRow) => r.state !== "done" && r.state !== "back" && r.state !== "stopped" && r.state !== "ended";
		rows.sort((a, b) => b.at - a.at);
		const going = rows.filter(late).slice(0, 4 * SENT_SHOWN), shown = new Set([...going, ...rows.filter((r) => !late(r)).slice(0, Math.max(SENT_OVER, SENT_SHOWN - going.length))]);
		return { rows: rows.filter((r) => shown.has(r)), more: rows.length - shown.size };
	}

	// ---- The page ----------------------------------------------------------------------------------------------------------------------------------------

	const groupOf = (by: Sender): MachineGroup =>
		by.is === "tab" || by.is === "mac" || (by.is === "view" && !by.device) ? { key: "mac", kind: "mac", ticked: true }
		: by.is === "ticket" || by.is === "self" ? { key: "self", kind: "self", ticked: true }
		: by.is === "hand" || by.is === "unknown" ? { key: by.is, kind: by.is, ticked: false }
		: { key: `device:${by.device}`, kind: "device", label: (by as { label?: string }).label ?? "", ticked: false };
	const RANK = { mac: 0, self: 1, device: 2, hand: 3, unknown: 4 } as const;
	const byRank = (a: MachineGroup, b: MachineGroup) => RANK[a.kind] - RANK[b.kind] || (a.label ?? "").localeCompare(b.label ?? "") || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
	/** Its parts in their groups: a row with one part from a group that is not ticked stands in that one. */
	function placed(senders: readonly Sender[]): { group: MachineGroup; also: string[]; all: MachineGroup[] } {
		const all = [...new Map(senders.map(groupOf).map((g) => [g.key, g])).values()].sort(byRank), group = all.find((g) => !g.ticked) ?? all[0]!;
		return { group, also: all.filter((g) => g !== group).map((g) => g.key), all };
	}
	const same = (a: Sender, b: Sender) => JSON.stringify(a) === JSON.stringify(b);
	function rowOf(device: string, r: WireRow, asOf: number | undefined): { row: WorkRow; group: MachineGroup } {
		const { parts: wire, place, state, id, refs: _refs, refsMore: _more, ...rest } = r, parts = wire.map((p) => ({ title: p.title, by: sender(device, p.by, r) })), { group, also } = placed(parts.map((p) => p.by));
		return { group, row: { id, title: parts[0]!.title, by: parts[0]!.by, parts, ...(parts.some((p) => !same(p.by, parts[0]!.by)) ? { mixed: true } : {}), group: group.key, ...(also.length ? { also } : {}), ...rest, state: state === "queued" ? { is: "queued", place: place ?? 1 } : { is: state }, ...(asOf !== undefined ? { asOf } : {}) } };
	}
	function viewOf(m: Machine, items: Map<string, Item>): MachineView {
		const now = d.now(), l = look(m), w = settle(m, items), kept = standing(m).sort((a, b) => b.at - a.at), things = sentRows(m, items, w);
		const seen = new Set<string>(), fresh = <T extends { id: string }>(xs: T[]) => xs.filter((x) => !seen.has(x.id) && seen.add(x.id));
		let made = kept.flatMap((k) => fresh(k.list.rows).map((r) => rowOf(m.device, r, l.reach === "online" && now - k.at > UNITS_FRESH_MS ? k.at : undefined)));
		const ended = kept.flatMap((k) => fresh(k.list.ended)).filter((r) => now - r.at <= DAY).sort((a, b) => b.at - a.at).map((e) => { const { refs: _refs, refsMore: _more, by, ...r } = e; return { ...r, by: sender(m.device, by, e) }; });
		const more = kept.reduce((n, k) => n + k.list.more, 0), hidden = kept.reduce((n, k) => n + k.list.hidden, 0), endedMore = kept.reduce((n, k) => n + (k.list.endedMore ?? 0), 0);
		let sb: string | undefined = kept[0]?.list.sb;
		if (l.kind === "old") {
			const said = d.mains(m.device);
			sb = said.find((x) => x.sb)?.sb;
			made = fresh(said.flatMap((x) => x.mains).map((x) => ({ ...x, id: x.handle }))).map((x) => {
				const by: Sender = x.by === d.self() ? { is: "mac" } : DEVICE.test(x.by) ? { is: "device", device: x.by, label: d.label(x.by) } : { is: "unknown" }, group = groupOf(by);
				return { group, row: { id: x.id, title: x.name, by, parts: [{ title: x.name, by }], group: group.key, state: { is: x.state === "working" ? "working" : "unknown" }, helpers: [], commands: [] } };
			});
		}
		made.sort((a, b) => byRank(a.group, b.group) || (b.row.since ?? 0) - (a.row.since ?? 0));
		return {
			device: m.device, label: m.label, reach: l.reach, list: l.kind, ...(l.at !== undefined ? { at: l.at } : {}), ...(sb ? { sb } : {}), can: [], running: made.length + more + hidden,
			groups: [...new Map(made.map((x) => [x.group.key, x.group])).values()], rows: made.map((x) => x.row), ended, ...(endedMore ? { endedMore } : {}), more, hidden,
			sent: things.rows, ...(things.more ? { sentMore: things.more } : {}), events: shownEvents(readEvents(d.stateDir, m.device)),
		};
	}
	const machines = () => (d.attended() ? d.machines()?.toSorted((a, b) => a.label.localeCompare(b.label) || (a.device < b.device ? -1 : 1)) : undefined) ?? [];
	const reply = (status: number, body: unknown): Reply => ({ status, body });
	function view(): MachinesView {
		takeWaiting();
		const items = poolItems(), all = machines().map((m) => viewOf(m, items));
		return { rev: count()?.rev ?? rev, at: d.now(), machines: all };
	}
	/** What the page shows of an older machine's mains, which come without a list: no list then says that something is new. */
	const mainsShown = (device: string) => d.mains(device).map((x) => [x.sb, x.mains.map((y) => [y.handle, y.name, y.by, y.state === "working"].join("\0")).sort()]);
	/** What the snapshot carries: nothing when no team has an unattended machine. */
	function count(): MachinesCount | undefined {
		takeWaiting();
		const all = machines();
		if (!all.length) return undefined;
		const looks = all.map((m) => ({ m, l: look(m) })), now = JSON.stringify(looks.map(({ m, l }) => [m.device, m.label, l.kind, l.reach, standing(m).map((k) => d.now() - k.at > UNITS_FRESH_MS), l.kind === "old" ? mainsShown(m.device) : []]));
		if (now !== said) (said = now, rev++);
		return { running: looks.reduce((n, { m, l }) => n + (l.kind === "old" ? new Set(d.mains(m.device).flatMap((x) => x.mains.map((y) => y.handle))).size : new Set(standing(m).flatMap((k) => k.list.rows.map((r) => r.id))).size + standing(m).reduce((k, x) => k + x.list.more + x.list.hidden, 0)), 0), stuck: 0, rev };
	}

	/** What did not leave after all is no event either. */
	const unhappened = (device: string, at: number, title: string) => { try { dropEvent(d.stateDir, device, (e) => e.what === "sent" && e.at === at && e.title === title); } catch (error) { d.log("remote-event-unsaved", { error: (error as Error).message.slice(0, 160) }); } };
	const note = (s: Sending): (() => void) => {
		const undo = sent.note(s), title = sent.find(s.device, s.id)!.title;
		happened(s.device, [{ at: s.at, what: "sent", title, by: s.tab ? { is: "tab", tab: s.tab } : { is: "mac" } }]);
		return () => { undo(); unhappened(s.device, s.at, title); };
	};
	/** The newest list of a team that came too soon after the one before it, and when that one was taken. */
	const waiting = new Map<string, Told>(), taken = new Map<string, number>();
	type Told = Parameters<typeof lists.take>[0];
	function take(m: Told): void {
		const key = `${m.device}\n${m.team}`, x = d.machines()?.find((y) => y.device === m.device);
		waiting.delete(key);
		taken.set(key, d.now());
		lists.take(m);
		if (x) settle(x);
	}
	const soon = (key: string, now: number) => { const last = taken.get(key); return last !== undefined && now >= last && now - last < LIST_MS; };
	const takeWaiting = () => { for (const [key, m] of [...waiting]) if (!soon(key, d.now())) take(m); };
	const sink: RemoteSink = {
		// The first of a message that goes again may have been taken back by its refusal: then this is the one there is.
		sending: (m) => { if (m.first && sent.find(m.device, m.first)) sent.again(m.device, m.first, m.id); else note({ id: m.id, ...(m.wait ? { wait: m.wait } : {}), kind: "message", title: bodyOf(m.text), team: m.team, device: m.device, at: m.at, ...(m.tab ? { tab: m.tab } : {}), ...(m.quiet ? { quiet: true } : {}) }); },
		// A message that went again under a second id is refused only with that one.
		unsent: (id) => { const x = sent.holder(id); if (x && (x.record.also?.at(-1) ?? x.record.id) === id && stateOf(x.record).state === "waiting") try { sent.drop(x.device, id); unhappened(x.device, x.record.at, x.record.title); } catch (error) { d.log("sent-record-unsaved", { error: (error as Error).message.slice(0, 160) }); } },
		answered: (id) => { const x = sent.holder(id); if (x && !over(x.record)) try { sent.mark(x.device, id, "done"); } catch (error) { d.log("sent-record-unsaved", { error: (error as Error).message.slice(0, 160) }); } },
		told: (m) => {
			if (!d.attended()) return;
			lists.heard(m);
			if (!m.work) return;
			const key = `${m.device}\n${m.team}`, next = { ...m, work: m.work };
			if (soon(key, m.at)) waiting.set(key, next); else take(next);
		},
	};
	return {
		sink, view, count,
		/** Whether a thing sent to `device` gets a record: from an attended computer to an unattended machine. */
		keeps: (device: string): boolean => d.attended() && (d.machines()?.some((m) => m.device === device) ?? false),
		note,
		read: (): Reply => reply(200, view()),
		sent: (device: string, id: string): Reply => { const found = machines().some((m) => m.device === device) ? sent.view(device, id) : undefined; return found ? reply(200, found) : reply(404, { error: "not_found", reason: "No record of that." }); },
		/** The boss looks at one of its terminals: one line for a visit, however many he opens. */
		visited(device: string): void { if (!DEVICE.test(device)) return; const last = readEvents(d.stateDir, device).findLast((e) => e.what === "visit"); if (!last || d.now() - last.at > VISIT_MS) happened(device, [{ at: d.now(), what: "visit", by: { is: "view" } }]); },
		/** The server's look: what became of what was sent, a machine lost or back, and what need not be kept. */
		tick(): void {
			const all = d.attended() ? d.machines() : undefined, now = d.now();
			if (!all) return;
			takeWaiting();
			for (const { device, team } of lists.all()) { const m = all.find((x) => x.device === device), bare = lists.bareSince(device, team); if (d.member(team, device) === false || (m && bare !== undefined && now - bare > UNITS_FRESH_MS)) lists.drop(device, team); }
			const items = all.length ? poolItems() : new Map<string, Item>();
			for (const m of all) {
				settle(m, items);
				const l = look(m), gone = readEvents(d.stateDir, m.device).findLast((e) => e.what === "gone" || e.what === "reached")?.what === "gone";
				// Only while this computer itself has had the relay for as long: a Mac that wakes up has not lost the machine.
				if (l.reach === "lost" && !gone && l.at !== undefined && m.teams.some((t) => t.up !== null && now - t.up > UNITS_FRESH_MS)) happened(m.device, [{ at: now, what: "gone" }]);
				else if (l.reach === "online" && gone && l.at !== undefined) happened(m.device, [{ at: now, what: "reached" }]);
			}
			if (now - pruned > DAY) { pruned = now; sent.prune(); for (const m of all) trimEvents(d.stateDir, m.device, now); }
		},
	};
}
export type Remote = ReturnType<typeof createRemote>;
