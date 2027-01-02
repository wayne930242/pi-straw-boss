import { join } from "node:path";
import type { MainCap, MainFacts } from "../capacity.ts";
import { type ClaimRow, keyOf, leadOf, stillOf, stillText } from "../claims.ts";
import { coordinator, currentLead, type LocalNet, projectMains, wrapHeld } from "../factory.ts";
import { leadSessions } from "../lead.ts";
import { readJson } from "../netdata.ts";
import { writeJson } from "./record.ts";

const HALF_HOUR = 30 * 60_000, KEEP_MS = 90 * 24 * 3600_000, AWAY_MS = 24 * 3600_000;
const STILL = "claimed, not worked", IDLE = ["done", "waiting", "left open"] as const;
type Group = (typeof IDLE)[number] | typeof STILL;
/** `todos`, of the fourth group (docs/specs/2026-12-24-claims.md): the claimed todos the lead was told of. */
interface Member { id: string; name: string; group: Group; pending: boolean; todos?: string[] }
/** `dark`: per main, what the lead was told of and nobody can tell now, or that the main's file does not say: no news when it is known again. */
interface List { lead: string; sent?: number; members: Member[]; dark?: Record<string, string[]>; /** The same of a main no look shows now, kept for a day: a reload takes it off the net for a moment. */ away?: Record<string, { at: number; todos: string[] }>; /** When the lead was last told that a main only waits: each turn of it ends and starts the group anew, which is no news for a day. */ waited?: Record<string, number> }

/** Deferral is a fact of every open row, including those past the capacity file's display cut. */
function idleGroup(m: MainFacts | undefined, cap: MainCap | undefined, now: number): Group | undefined {
	if (!m || !cap || cap.chat || m.state !== "idle" || ["working", "blocked"].includes(m.paneStatus ?? "") || m.workers.length || m.commanding || m.background || m.places || cap.pause || cap.background) return;
	if (now - Math.max(m.worked ?? m.fileMtime ?? cap.updated, m.queueLeft ?? 0) < HALF_HOUR) return;
	if (!cap.open) return "done";
	if (cap.todos?.every(t => (t.until ?? 0) > now) && (cap.open === cap.todos.length || (cap.rest ?? 0) > now)) return "waiting";
}

/** A claimed todo as a list's mark: a second wait that ran out (R6) is news of its own. Its uid, so that a rotation is none. */
const markOf = (session: string, r: ClaimRow) => `${r.uid ?? `${session}${keyOf(r)}`}${r.state === "lead" ? "!" : r.twice ? "~" : ""}`;

/** One capacity scan, no sessions polled. Exits retire their marks immediately. A failed send or a throttled entry stays pending only while it still belongs on the list. */
export async function wrapLists(dir: string, net: LocalNet, facts: MainFacts[], readings: MainCap[], now: number, tell: (id: string, text: string, kind?: undefined, o?: { noWake?: boolean }) => Promise<unknown>) {
	const leads = leadSessions(dir);
	if (!leads.size) return;
	const mains = projectMains(dir, net), caps = new Map(readings.map(c => [c.session, c]));
	for (const { id: lead, project } of mains) {
		if (!leads.has(lead) || currentLead(dir, project, net) !== lead) continue;
		const file = join(dir, "leads", project, "wrap-list.json"), raw = readJson(file);
		const prior = raw.lead === lead && Array.isArray(raw.members) ? raw.members as Member[] : [];
		const was = raw.lead === lead && typeof raw.dark === "object" && raw.dark !== null ? raw.dark as Record<string, string[]> : {}, dark: Record<string, string[]> = {};
		const gone = raw.lead === lead && typeof raw.away === "object" && raw.away !== null ? raw.away as NonNullable<List["away"]> : {};
		const marks = (id?: string) => [...prior.flatMap(r => (id === undefined || r?.id === id) && Array.isArray(r?.todos) ? r.todos : []), ...[...Object.entries(was), ...Object.entries(gone).map(([k, g]) => [k, g?.todos] as const)].flatMap(([k, l]) => (id === undefined || k === id) && Array.isArray(l) ? l : [])];
		const waited = Object.fromEntries(Object.entries(raw.lead === lead && typeof raw.waited === "object" && raw.waited !== null ? raw.waited as Record<string, number> : {}).filter(([, at]) => now - at < AWAY_MS));
		const away: NonNullable<List["away"]> = {}, here = new Set(mains.map(m => m.id));
		for (const id of new Set([...prior.map(r => r?.id), ...Object.keys(was), ...Object.keys(gone)])) {
			const at = gone[id]?.at ?? now, todos = [...new Set(marks(id))];
			if (!here.has(id) && todos.length && now - at < AWAY_MS) away[id] = { at, todos };
		}
		const told = new Set(marks()), still = new Map<Member, ClaimRow[]>();
		const next: List = { lead, ...(typeof raw.sent === "number" && { sent: raw.sent }), members: [] };
		for (const m of mains) {
			if (m.project !== project || m.id === lead) continue;
			const claims = caps.get(m.id)?.claims, rows = m.left ? [] : leadOf(claims);
			const kept = m.left ? [] : claims ? claims.filter(r => (r.state === "unknown" && !r.lost) || (r.state === "queued" && !r.twice)).flatMap(r => [markOf(m.id, r), markOf(m.id, { ...r, state: "lead" }), markOf(m.id, { ...r, twice: true })]).filter(k => told.has(k)) : marks(m.id);
			if (kept.length) dark[m.id] = kept;
			if (rows.length) {
				const keys = rows.map(r => markOf(m.id, r)), known = keys.filter(k => told.has(k)), member: Member = { id: m.id, name: m.name, group: STILL, pending: known.length < keys.length, todos: known };
				next.members.push(member); still.set(member, rows);
			}
			if (wrapHeld(dir, m.id)) continue;
			const group = m.left ? "left open" : coordinator(m) && idleGroup(facts.find(f => f.session === m.id), caps.get(m.id), now);
			if (!group) continue;
			const last = prior.find(r => r?.id === m.id && r.group === group);
			next.members.push({ id: m.id, name: m.name, group, pending: last ? last.pending !== false : !(group === "waiting" && waited[m.id] !== undefined) });
		}
		if (next.members.some(m => m.pending) && (next.sent === undefined || now - next.sent >= HALF_HOUR)) {
			const who = (m: Member) => `${m.pending ? "+" : ""}${JSON.stringify(m.name)} (${m.id})`, idle = next.members.some(m => m.group !== STILL);
			const rows = idle ? IDLE.map(group => `${group}: ` + (next.members.filter(m => m.group === group).map(who).join(", ") || "none")) : [];
			const text = [`Project ${project} ${idle ? "wrap-up " : ""}(+ new):`, ...rows, ...(still.size ? [`${STILL}: ${[...still].map(([m, r]) => `${who(m)}: ${stillText(r, now)}`).join("; ")}`] : []),
				...(idle ? ["Use your judgment: ask a main to wrap (boss_close_wrapped with request: true), leave it open, or give it work. Bring what remains to the boss in one list, not one question per main."] : []),
				...(still.size ? ["sb asks each of these mains itself which it keeps, and gives back to the pool what gets no answer for a day. Step in where a second wait ran out, a link cannot be read, or a main keeps work twice without a change: give it to another main, or bring it to the boss."] : [])];
			// A main that only waits asks nothing of the lead, so alone it starts no turn of his.
			const quiet = next.members.every(m => !m.pending || m.group === "waiting");
			const result = await tell(lead, text.join("\n"), undefined, ...(quiet ? [{ noWake: true }] : [])).catch(() => undefined);
			if (result === "delivered" || result === "queued") {
				next.sent = now;
				for (const m of next.members) { if (m.pending && m.group === "waiting") waited[m.id] = now; m.pending = false; }
				for (const [m, r] of still) m.todos = r.map(x => markOf(m.id, x));
			}
		}
		if (Object.keys(waited).length) next.waited = waited;
		if (Object.keys(dark).length) next.dark = dark;
		if (Object.keys(away).length) next.away = away;
		if (JSON.stringify(raw) !== JSON.stringify(next)) writeJson(file, next);
	}
}

/** R6 where no lead hears of it (a project without one, and the lead's own todos): the tower of the main's workspace, once per todo until something changes on it. */
export async function waitedOut(dir: string, net: LocalNet, facts: MainFacts[], readings: MainCap[], now: number, tellTower: (workspace: string, text: string, key: string) => Promise<boolean>) {
	const file = join(dir, "capacity", "_waited.json"), raw = readJson(file).told, told: Record<string, number> = typeof raw === "object" && raw !== null ? { ...raw as Record<string, number> } : {}, was = JSON.stringify(told);
	const projects = new Map(projectMains(dir, net).map(m => [m.id, m.project])), caps = new Map(readings.map(c => [c.session, c]));
	const kinds = [
		{ is: (r: ClaimRow) => r.state === "lead", as: { state: "lead" }, text: "waited twice on a name and both waits ran out, with no change between", then: "sb asks it no more. Decide who goes on with it: that main, another, or the boss." },
		{ is: (r: ClaimRow) => r.state !== "lead" && r.twice === true, as: { twice: true }, text: "was asked twice, and answered both times that it will do it, with no change between", then: "sb keeps asking it, and gives nothing back that it answers for. Decide whether the work waits there or goes to another main." },
	] as const;
	for (const m of facts) for (const kind of kinds) {
		const claims = caps.get(m.session)?.claims, project = projects.get(m.session), lead = project && currentLead(dir, project, net);
		if (!claims || m.role !== "main") continue; // a file that says nothing forgets nothing
		const rows = leadOf(claims).filter(kind.is), mark = (r: ClaimRow) => markOf(m.session, { ...r, state: "unworked", ...kind.as });
		for (const r of claims) if (!kind.is(r) && r.state !== "unknown") delete told[mark(r)];
		const news = rows.filter(r => told[mark(r)] === undefined);
		if (!news.length || (lead && lead !== m.session)) continue;
		const text = `sb: claimed work of main ${JSON.stringify(m.name)} (session ${m.session}) ${kind.text}: ${stillText(news.map(r => ({ ...r, twice: undefined })), now, "")}. ${kind.then}`;
		if (await tellTower(m.workspace, text, `claims:${m.session}:${news.map(keyOf).join(",")}:${now}`).catch(() => false)) for (const r of news) told[mark(r)] = now;
	}
	for (const [k, at] of Object.entries(told)) if (!(now - at < KEEP_MS)) delete told[k];
	if (JSON.stringify(told) !== was) writeJson(file, { v: 1, told });
}
