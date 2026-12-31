import { basename } from "node:path";
import { projectRoot } from "@weihung1017/work-store";
import type { Policy } from "../link/policy.ts";
import { fitThings, fitWork, ROW_NAMES, ROW_PARTS, ROW_SENDERS, type WireOrigin, type WireRow, type WireThing, type WorkList } from "../link/workwire.ts";
import { type Origin, type Part, type Piece, holder, sentOf, teamOf, teamsOf } from "../work/piece.ts";
import { readPieces } from "../work/store.ts";
import { checkOperate, type MemberOf } from "./operatescope.ts";
import { waitingWork } from "./waitingwork.ts";
import type { Seen } from "./worklook.ts";

// The list of its work an unattended machine gives one device on one team (docs/specs/2026-12-31-remote-machines.md, "The report"). Only a device the machine's own policy grants `operate: "box"` gets one, and each piece passes the operate
// check with its own owner; one that fails, or whose owner is not known yet, is a number and nothing else. Each open piece is counted in one team's list, so the reader joins them by adding.
// What became of each thing the device itself sent is said apart from the rows (`things`), from every piece there is: the device sent it, so it may know, and only this machine sees all of them at once.

const DAY = 24 * 3600_000, FRESH_MS = 2 * 60_000;
export interface WorkListDeps { stateDir: string; now(): number; version: string; policy(): Policy; member: MemberOf; seen(id: string): Seen | undefined }

export function createWorkList(d: WorkListDeps): (team: string, device: string) => WorkList | undefined {
	const names = new Map<string, string>();
	const projectOf = (cwd: string | undefined): string | undefined => {
		if (!cwd) return undefined;
		let name = names.get(cwd);
		if (name === undefined) {
			try { name = basename(projectRoot(cwd).root); } catch { name = basename(cwd); }
			if (names.size > 500) names.clear();
			names.set(cwd, name);
		}
		return name || undefined;
	};
	/** Whether the part may be told in an envelope of `team`: it came by that team, or by none. Work that was handed on for several teams came by each of them. */
	const own = (x: Part, team: string) => { const its = teamsOf(x.origin); return !its.length || its.includes(team); };
	/** The sender as the row of `piece` tells it to `device`: an id only of its own things, or a ticket's. `things`: those the list names. */
	const byOf = (device: string, things: ReadonlyMap<string, WireThing>, piece: string) => (o: Origin): WireOrigin => ({
		kind: o.kind, ...(o.device ? { device: o.device } : {}), ...(o.ref && (o.kind === "ticket" || o.device === device) ? { ref: o.ref } : {}),
		...(o.device === device && o.sent?.every((x) => x.device === device && x.ref !== undefined && things.get(x.ref)?.piece === piece) ? { several: true as const } : {}),
	});
	/**
	 * What became of each thing `device` sent, by all the pieces of the last 24 hours: an open one before any that ended, and of several open ones the newest that is `shown`. A run may have settled one of its messages and not another. What it took of a
	 * session here (`parent`) was that session's work: while that session goes on, and once the run has ended, that session's piece says how it goes. Work that waits here with nobody at it is open too.
	 */
	function thingsOf(pieces: readonly Piece[], device: string, now: number, shown: (p: Piece) => boolean): WireThing[] {
		const out = new Map<string, WireThing>(), going = new Set(pieces.flatMap((p) => (p.end ? [] : [p.id])));
		for (const p of pieces) if (!p.end || now - p.end.at <= DAY) for (const x of p.parts) for (const { device: from, ref } of sentOf(x.origin)) if (from === device && ref !== undefined) {
			const run = holder(p).kind === "run", ran = run && p.end !== undefined, of = x.origin.parent;
			if (run && of !== undefined && (ran || going.has(of))) continue;
			const next: WireThing = { id: ref, is: ran && x.done !== undefined ? "done" : (p.end?.how ?? "open"), at: p.end?.at ?? x.at, ...(shown(p) ? { piece: p.id } : {}) }, was = out.get(ref);
			if (!was || (next.is === "open" ? was.is !== "open" || next.piece !== undefined || was.piece === undefined : was.is !== "open" && next.at >= was.at)) out.set(ref, next);
		}
		for (const { origin, at, known } of waitingWork(d.stateDir)) for (const { device: from, ref } of sentOf(origin)) if (from === device && ref !== undefined) {
			const was = out.get(ref);
			if (was ? was.is !== "open" : !known) out.set(ref, { id: ref, is: "open", at });
		}
		return [...out.values()];
	}
	/** A title that may speak of several teams' work goes in no one team's envelope: the piece then goes by its main's name. */
	const titleOf = (p: Piece, x: Part) => (teamsOf(x.origin).length > 1 ? undefined : x.title) ?? p.name ?? projectOf(p.cwd) ?? "";
	/** The first part, one of each sender, and then the newest that are not settled. The envelope is `team`'s: what another team sent is only counted in it. */
	function partsOf(p: Piece, team: string, by: (o: Origin) => WireOrigin): Pick<WireRow, "parts" | "partsMore"> {
		const key = (x: Part) => `${x.origin.kind}\0${x.origin.device ?? ""}`, all = p.parts.filter((x) => own(x, team)), picked = new Set<number>(), senders = new Set<string>();
		all.forEach((x, i) => { if (!senders.has(key(x)) && picked.size < ROW_SENDERS) (senders.add(key(x)), picked.add(i)); });
		for (const settled of [false, true]) for (let i = all.length - 1; i > 0 && picked.size < ROW_PARTS; i--) if ((all[i]!.done !== undefined) === settled) picked.add(i);
		const more = p.parts.length - picked.size;
		return { parts: [...picked].sort((a, b) => a - b).map((i) => ({ title: titleOf(p, all[i]!), by: by(all[i]!.origin) })), ...(more ? { partsMore: more } : {}) };
	}
	function rowOf(p: Piece, team: string, by: (o: Origin) => WireOrigin, now: number): WireRow {
		const s = d.seen(p.id), project = projectOf(p.cwd), helpers = s?.helpers ?? [], commands = s?.commands ?? [];
		return {
			id: p.id, ...partsOf(p, team, by), ...(project ? { project } : {}), since: p.at,
			// A piece no look has seen yet has just begun.
			state: s?.state ?? (p.away !== undefined ? "away" : now - p.touched < FRESH_MS ? "working" : "idle"), ...(s?.state === "queued" ? { place: s.place ?? 1 } : {}),
			helpers: helpers.slice(0, ROW_NAMES), ...(helpers.length > ROW_NAMES ? { helpersMore: helpers.length - ROW_NAMES } : {}),
			commands: commands.slice(0, ROW_NAMES), ...(commands.length > ROW_NAMES ? { commandsMore: commands.length - ROW_NAMES } : {}),
			...(s?.stays ? { stays: s.stays } : {}),
		};
	}
	return (team, device) => {
		const policy = d.policy(), now = d.now();
		if (policy.mode !== "unattended" || policy.operateRefused !== undefined || policy.operate.get(device) !== "box") return undefined;
		const teams = [...policy.teams.keys()], scope = { teams, box: true }, may = (owner: Piece["team"]) => checkOperate({ policy, member: d.member, owner: () => owner }, { team, from: device, scope }, { unit: "piece" }).ok;
		if (!may({ box: true })) return undefined; // no member of this team, not attended, or no longer at `dispatch`
		const with_ = teams.filter((t) => d.member(t, device)?.attended);
		const listed = (p: Piece) => ((its) => (its !== undefined && with_.includes(its) ? its : with_[0]))(teamOf(p));
		// A piece that took work of several teams is shown only to a device that may see each of them; one whose owner nothing names yet, to none.
		const open = (p: Piece) => { const owners = [...(p.team ? [p.team] : []), ...p.parts.flatMap((x) => teamsOf(x.origin)).map((t) => ({ team: t }))]; return (p.team !== undefined || teamOf(p) !== undefined) && owners.every(may); };
		const pieces = readPieces(d.stateDir), told = fitThings(thingsOf(pieces, device, now, open)), named = new Map(told.things.map((t) => [t.id, t]));
		const listOf = (t: string): WorkList => {
			const mine = pieces.filter((p) => listed(p) === t).reverse(), shown = mine.filter(open), by = (p: Piece) => byOf(device, named, p.id);
			const ended = shown.flatMap((p) => { const first = p.parts[0]!, project = projectOf(p.cwd); return p.end && now - p.end.at <= DAY ? [{ id: p.id, title: titleOf(p, first), by: by(p)(first.origin), ...(project ? { project } : {}), since: p.at, at: p.end.at, how: p.end.how }] : []; });
			const rows = shown.filter((p) => !p.end).map((p) => rowOf(p, t, by(p), now));
			return fitWork({ at: now, sb: d.version, can: [], rows, more: 0, hidden: mine.filter((p) => !p.end).length - rows.length, ended: ended.sort((a, b) => b.at - a.at), ...told });
		};
		// Every team's list says the same of the things, so a piece is named by any that has a row for it.
		const lists = new Map(with_.map((t) => [t, listOf(t)])), rows = new Set([...lists.values()].flatMap((l) => [...l.rows, ...l.ended]).map((r) => r.id));
		return { ...lists.get(team)!, things: told.things.map(({ piece, ...t }) => ({ ...t, ...(piece !== undefined && rows.has(piece) ? { piece } : {}) })) };
	};
}
