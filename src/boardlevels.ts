import type { BoardItem, Count } from "./board.ts";
import { safeSession } from "./board.ts";
import { NOTE, readBoard, type BoardReadInput } from "./boardread.ts";
import { capDir } from "./capacity.ts";
import { dirname } from "node:path";
import { lookAway } from "./away.ts";
import { awaySection } from "./parkboard.ts";
import type { AllyBoard } from "./link/holdertypes.ts";
import { linesSection } from "./lineboard.ts";
import { ownTickets } from "./ticketindex.ts";
import { parts } from "./pool/waitnames.ts";

/** Rows reach this projection after the project, team and sharing gates. Only a local reader gets a session or repo to match. */
export interface BoardEntry extends Record<string, unknown> {
	main: string; model?: string; kind: string | null; lead?: true; command?: true; role?: string; workspace: string; tab: string; state: string; now?: string; activity?: string; stale?: boolean;
	session?: string; repo?: string; count?: Count; items: BoardItem[]; topic?: { name: string; scope: string; repos: string[] };
}
export interface BoardData extends Record<string, unknown> {
	local?: BoardEntry[]; capacity?: Record<string, unknown>; remote?: Omit<AllyBoard, "teamId">[]; logbook?: { recent: string[]; elsewhere: string[] }; waits?: unknown[];
}
const sections = ["towers", "logbook", "threads", "capacity", "pool", "lines", "jobs", "held", "holds"];
const json = (details: unknown) => ({ details, text: JSON.stringify(details, null, 2) });
const folded = (s: string) => s.trim().toLowerCase();
const term = (args: Record<string, unknown>, key: string) => typeof args[key] === "string" ? folded(args[key]) : "";
const matchesId = (id: string | undefined, q: string, prefix: boolean) => !!id && (folded(id) === q || (prefix && q.length >= 8 && folded(id).startsWith(q)));

export function summary({ main, model, session, workspace, tab, kind, lead, command, role, state, now, activity, count, items, stale }: BoardEntry) {
	return { main, ...(session && model && { model }), ...(session && { session, ...(activity && { activity }) }), workspace, tab, kind, ...(lead && { lead }), ...(command && { command }), ...(role && { role }), state, ...(now && { now }), count: count ?? { done: items.filter(i => i.done).length, total: items.length }, ...(stale && { stale }) };
}

/** JSON with one physical line per listed entry, not one per field or checklist item. Tool details contain exactly what the text shows. */
function compact(details: { note: string; hint?: string; local?: unknown[]; remote?: { entries: unknown[] }[]; counts?: unknown; pool?: unknown[]; waits?: unknown[] }) {
	const lines = <T>(items: T[], show: (item: T) => string) => items.length ? `[\n${items.map(show).join(",\n")}\n]` : "[]";
	const fields = [`"note":${JSON.stringify(details.note)}`, ...(details.hint ? [`"hint":${JSON.stringify(details.hint)}`] : [])];
	if (details.local) fields.push(`"local":${lines(details.local, r => JSON.stringify(r))}`);
	if (details.remote) fields.push(`"remote":${lines(details.remote, ({ entries, ...peer }) => `{${Object.entries(peer).map(([k,v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`).join(",")},"entries":${lines(entries, e => JSON.stringify(e))}}`)}`);
	for (const k of ['pool','waits'] as const) if (details[k]) fields.push(`"${k}":${lines(details[k],r=>JSON.stringify(r))}`);
	if (details.counts) fields.push(`"counts":${JSON.stringify(details.counts)}`);
	return { details, text: `{\n${fields.join(",\n")}\n}` };
}

interface Extras { towers(): Promise<unknown>; threads?(): Promise<unknown[] | undefined> }
export async function boardResult(input: BoardReadInput, args: Record<string, unknown>, extras: Extras) {
	const dir = dirname(input.dir);
	if (args.only === "waits" || typeof args.wait === "string") {
		const board = await readBoard({ ...input, only: "waits", ...(typeof args.wait === "string" && { wait: args.wait }) }), ours = typeof args.wait !== "string" && input.device === undefined && input.scope !== "remote" && !input.link.remoteScope();
		const away = ours && awaySection(dir, input.now, new Set(input.net.sessions.map(s => s.id)), { name: term(args, "name"), repo: term(args, "repo") }, !!(input.readerTower || input.head));
		return json(away ? { ...board, away } : board);
	}
	const only = args.only, peer = input.device !== undefined || input.scope === "remote";
	if (only !== undefined && (typeof only !== "string" || !sections.includes(only))) throw new Error(`only: waits or ${sections.join(", ")}`);
	if (only === "towers") return json({ note: NOTE, ...(!peer && { towers: await extras.towers() }) });
	if (only === "lines") return json({ note: NOTE, ...(!peer && !input.link.remoteScope() && input.lines && linesSection(input.lines(), input.now)) });
	const moved = only === 'jobs' ? 'link_job status' : only === 'threads' ? 'board_read {thread:"T<n>"}' : only === 'held' || only === 'holds' ? 'board_read {only:"capacity"}' : only === 'logbook' && !input.towerLog ? 'tower board_read {only:"logbook"} or /boss board log' : undefined;
	if (moved) return json({moved});
	const level = args.level ?? "list", name = term(args, "name"), topic = term(args, "topic"), repo = term(args, "repo"), ticket = term(args, "ticket");
	if (level !== "list" && level !== "query" && level !== "detail") throw new Error("level: list, query or detail");
	if (!only && level === "detail" && !name) throw new Error("detail needs a main name, handle or session id; or use thread, wait or only");
	if (!only && level === "list" && (name || topic || repo)) throw new Error("Use level query to filter mains, or detail with name for one main");
	const board = await readBoard({ ...input, selectors: level === "query" && repo ? "repos" : "rows", every: level !== "list" });
	if (typeof only === "string") {
		if (only === 'capacity') return json({note:NOTE,...(!peer && {capacity:{...board.capacity,...(board.held && {held:board.held} || {}),...(board.holds && {holds:board.holds} || {})}}),...(board.remote && {remote:board.remote.map(p=>({device:p.device,capacity:{...p.capacity,...(p.heldBy && {held:p.heldBy}),...(p.holds && {holds:p.holds})}}))})});
		return json({ note: NOTE, ...(Object.hasOwn(board, only) && { [only]: board[only] }) });
	}
	const exact = level === "detail" && (board.local?.some(r => folded(r.main) === name || folded(r.session ?? "") === name) || board.remote?.some(p => p.entries.some(e => folded(e.main) === name || folded(e.id) === name)));
	const match = (r: Pick<BoardEntry, "main" | "items" | "topic" | "session" | "repo">, id = r.session, anyTopic = false) => {
		if (level === "detail") return folded(r.main) === name || matchesId(id, name, !exact);
		if (level === "list") return true;
		if (name && !folded(r.main).includes(name)) return false;
		if (topic && !anyTopic && ![r.topic?.name, r.topic?.scope, r.main].some(t => t && folded(t).includes(topic))) return false;
		if (repo && ![...(r.topic?.repos ?? []), r.repo].some(p => p && (folded(p) === repo || folded(p).startsWith(`${repo}/`)))) return false;
		// Only the local, authorized row carries a session id. A peer's wire handle is never a file lookup key.
		return !ticket || r.items.some(i => i.ticket && folded(i.ticket) === ticket) || !!(r.session && safeSession(r.session) && ownTickets(capDir(input.dir), r.session).some(t => folded(t.id) === ticket));
	};
	const rows = (wanted: typeof match) => ({ local: board.local?.filter(r => wanted(r)),
		remote: board.remote?.map(({ entries, origin, team, device, online, boardSecondsAgo,poolList }) => ({ origin, team, device, online, boardSecondsAgo,...(!input.link.remoteScope() && {pool:poolList??'unknown'}), entries: entries.filter(e => wanted({ main: e.main, items: e.items }, e.id)) })).filter(p => level === "list" || p.entries.length) });
	let { local, remote } = rows(match), hint: string | undefined;
	if (level === "query" && topic && !local?.length && !remote?.length) {
		// A main often has no topic, and its name says what it does: those that share the most words with the topic asked for.
		const said = [...parts(topic.replace(/[-_./]/g, " "))], shared = (main: string) => said.filter(w => folded(main).includes(w)).length;
		const others = rows((r, id) => match(r, id, true)), best = Math.max(0, ...[...(others.local ?? []), ...(others.remote ?? []).flatMap(p => p.entries)].map(r => shared(r.main)));
		if (best) ({ local, remote } = rows((r, id) => match(r, id, true) && shared(r.main) === best));
		hint = best ? `No topic matches "${topic}": these match by name.` : `No topic or main name matches "${topic}". Try name:"<part of a main's name>", or ticket.`;
	}
	if (level === "detail") {
		// A put-away main, or a tab that closed by itself: what it last said, its todos and its file, for its own workspace's tower and the head. A plain main reads of it what it reads of a live one: the row.
		if ((input.readerTower || input.head) && !remote?.length && !input.link.remoteScope() && !peer && (!local?.length || local.length === 1 && local[0]!.state === "parked")) {
			const who = local?.[0]?.session ?? String(args.name);
			try {
				const look = lookAway(dir, who, input.now, input.head ? undefined : input.workspace ?? "");
				if (look) return json({ note: NOTE, away: look });
			} catch (error) {
				if (!local?.length) throw error;
				return json({ note: NOTE, local, refused: (error as Error).message });
			}
		}
		const n = (local?.length ?? 0) + (remote?.reduce((sum, p) => sum + p.entries.length, 0) ?? 0);
		if (n !== 1) throw new Error(n ? "Ambiguous main: query its name, then use its session id or device and handle" : "No matching main in scope");
		return json({ note: NOTE, ...(local?.length && { local }), ...(remote?.length && { remote }) });
	}
	const counts = level === 'list' && {...(board.poolCounts as object),waits:board.waits?.length ?? 0,...(board.away ? {away:board.away} : {})};
	return compact({ note: NOTE, ...(hint && { hint }), ...(local && { local: local.map(summary) }), ...(remote && { remote: remote.map(p => ({ ...p, entries: p.entries.map(({ items: _items, ...e }) => e) })) }), ...(counts && { counts,...(board.pool && {pool:board.pool as unknown[]} || {}),waits:board.waits ?? [] }) });
}
