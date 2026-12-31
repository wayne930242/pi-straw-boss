import { basename } from "node:path";
import { projectRoot } from "@weihung1017/work-store";
import type { Policy } from "../link/policy.ts";
import { fitWork, ROW_NAMES, ROW_PARTS, ROW_REFS, ROW_SENDERS, type WireEnded, type WireOrigin, type WireRow, type WorkList } from "../link/workwire.ts";
import { type Origin, type Part, type Piece, sentOf, teamsOf } from "../work/piece.ts";
import { readPieces } from "../work/store.ts";
import { checkOperate, type MemberOf } from "./operatescope.ts";
import type { Seen } from "./worklook.ts";

// The list of its work an unattended machine gives one device on one team (docs/specs/2026-12-31-remote-machines.md, "The report"). Only a device the machine's own policy grants `operate: "box"` gets one, and each piece passes the operate
// check with its own owner; one that fails, or whose owner is not known yet, is a number and nothing else. Each open piece is counted in one team's list, so the reader joins them by adding.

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
	const by = (o: Origin): WireOrigin => ({ kind: o.kind, ...(o.device ? { device: o.device } : {}), ...(o.ref ? { ref: o.ref } : {}), ...(o.device && !o.ref && o.sent?.every((x) => x.ref !== undefined) ? { several: true as const } : {}) });
	/** The ids of what `device` itself sent for this piece, whatever team it came by; of too many, those of the newest work that is not settled. */
	function refsOf(p: Piece, device: string): { refs: string[]; refsMore?: number } {
		const parts = [...p.parts.filter((x) => x.done !== undefined), ...p.parts.filter((x) => x.done === undefined)];
		const all = [...new Set(parts.flatMap((x) => sentOf(x.origin)).flatMap((x) => (x.device === device && x.ref !== undefined ? [x.ref] : [])).reverse())].reverse(), more = all.length - ROW_REFS;
		return { refs: all.slice(-ROW_REFS), ...(more > 0 ? { refsMore: more } : {}) };
	}
	/** A title that may speak of several teams' work goes in no one team's envelope: the piece then goes by its main's name. */
	const titleOf = (p: Piece, x: Part) => (teamsOf(x.origin).length > 1 ? undefined : x.title) ?? p.name ?? projectOf(p.cwd) ?? "";
	/** The first part, one of each sender, and then the newest that are not settled. The envelope is `team`'s: what another team sent is only counted in it. */
	function partsOf(p: Piece, team: string): Pick<WireRow, "parts" | "partsMore"> {
		const key = (x: Part) => `${x.origin.kind}\0${x.origin.device ?? ""}`, all = p.parts.filter((x) => own(x, team)), picked = new Set<number>(), senders = new Set<string>();
		all.forEach((x, i) => { if (!senders.has(key(x)) && picked.size < ROW_SENDERS) (senders.add(key(x)), picked.add(i)); });
		for (const settled of [false, true]) for (let i = all.length - 1; i > 0 && picked.size < ROW_PARTS; i--) if ((all[i]!.done !== undefined) === settled) picked.add(i);
		const more = p.parts.length - picked.size;
		return { parts: [...picked].sort((a, b) => a - b).map((i) => ({ title: titleOf(p, all[i]!), by: by(all[i]!.origin) })), ...(more ? { partsMore: more } : {}) };
	}
	function rowOf(p: Piece, team: string, device: string, now: number): WireRow {
		const s = d.seen(p.id), project = projectOf(p.cwd), helpers = s?.helpers ?? [], commands = s?.commands ?? [];
		return {
			id: p.id, ...partsOf(p, team), ...(project ? { project } : {}), since: p.at,
			// A piece no look has seen yet has just begun.
			state: s?.state ?? (p.away !== undefined ? "away" : now - p.touched < FRESH_MS ? "working" : "idle"), ...(s?.state === "queued" ? { place: s.place ?? 1 } : {}),
			helpers: helpers.slice(0, ROW_NAMES), ...(helpers.length > ROW_NAMES ? { helpersMore: helpers.length - ROW_NAMES } : {}),
			commands: commands.slice(0, ROW_NAMES), ...(commands.length > ROW_NAMES ? { commandsMore: commands.length - ROW_NAMES } : {}),
			...(s?.stays ? { stays: s.stays } : {}), ...refsOf(p, device),
		};
	}
	return (team, device) => {
		const policy = d.policy(), now = d.now();
		if (policy.mode !== "unattended" || policy.operateRefused !== undefined || policy.operate.get(device) !== "box") return undefined;
		const teams = [...policy.teams.keys()], scope = { teams, box: true }, may = (owner: Piece["team"]) => checkOperate({ policy, member: d.member, owner: () => owner }, { team, from: device, scope }, { unit: "piece" }).ok;
		if (!may({ box: true })) return undefined; // no member of this team, not attended, or no longer at `dispatch`
		const with_ = teams.filter((t) => d.member(t, device)?.attended);
		const here = (p: Piece) => ((its) => (its !== undefined && with_.includes(its) ? its : with_[0]))(p.team && "team" in p.team ? p.team.team : undefined) === team;
		// A piece that took work of several teams is shown only to a device that may see each of them, and never by a first part that is another team's than the envelope.
		const open = (p: Piece) => p.team !== undefined && may(p.team) && own(p.parts[0]!, team) && [...new Set(p.parts.flatMap((x) => teamsOf(x.origin)))].every((t) => may({ team: t }));
		const rows: WireRow[] = [], ended: WireEnded[] = [];
		let hidden = 0;
		for (const p of readPieces(d.stateDir).filter(here).reverse()) {
			if (!p.end) { if (open(p)) rows.push(rowOf(p, team, device, now)); else hidden++; continue; }
			if (now - p.end.at > DAY || !open(p)) continue;
			const first = p.parts[0]!, project = projectOf(p.cwd);
			ended.push({ id: p.id, title: titleOf(p, first), by: by(first.origin), ...refsOf(p, device), ...(project ? { project } : {}), since: p.at, at: p.end.at, how: p.end.how });
		}
		return fitWork({ at: now, sb: d.version, can: [], rows, more: 0, hidden, ended: ended.sort((a, b) => b.at - a.at) });
	};
}
