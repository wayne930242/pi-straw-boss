import { readMark } from "./stragglerrecord.ts";
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { type ChildLaunch, displayedChildren } from "./coordination/domain/child-attribution.ts";
import { childActivity, type Mark, sessionActivity } from "./coordination/domain/marks.ts";
import { type Duty, dutyOfAgent } from "./duty.ts";
import type { Pane, Session } from "./herdr.ts";
import { boardRows } from './transfer/board-record.ts';
export { commanding, type Mark } from "./coordination/domain/marks.ts";

// The tower dashboard's data, without its screen: the marks, the rows, and the subagents a session launched. It imports no pi-tui,
// typebox, or pi-coding-agent (tests/pure-imports.test.ts walks the graph), so the server can load it where pi is not on disk.
// A child's activity stays in its launcher's artifacts/subagent-activity. boardRows also checks the live controller's receipt.

/** One line of the tree. `net` rows are tab (0) > session (1) > subagent (2); `towers` rows are flat.
 * `ended` includes a missing pi; `finished` requires a completion record. Neither says the parent received a result. */
export interface Row { group: "net" | "towers"; depth: number; mark: Mark; text: string; /** A subagent's full name as pi-herdr-agents launched it (`PI_SUBAGENT_NAME`), when its row shows another (the script's file name): what a todo's `owner` holds. */ alias?: string; steeredAt?: string; agent?: string; kind?: string; note?: string; workspace?: string; id?: string; file?: string; pane?: string; ended?: boolean; /** When its run ended: the last time its record changed. */ endedAt?: number; finished?: boolean; /** A subagent's kind (D16): the agent role its launch script names, or a main's `sb_duty` (dashboard.ts). */ duty?: Duty }

const HERDR_MARK: Record<string, Mark> = { working: "working", blocked: "waiting", idle: "idle", done: "done" };
const RECENT_MS = 10 * 60_000;
const MAX_CHILDREN = 8;

export const markOf = (status?: string): Mark => HERDR_MARK[status ?? ""] ?? "unknown";
export function sessionMark(s: Session, pane?: Pane): Mark {
	const busy = s.status ? s.status !== "idle" : undefined;
	return sessionActivity(markOf(pane?.agent_status), busy);
}

/** Whether a session file is the child `id`'s: pi-herdr-agents names it `<timestamp>_<id>-<hex>-<hex>-<hex>.jsonl`, so `kid` does not match `kid-2`'s or `kidney`'s. */
export const ownFile = (file: string | undefined, id: string) => new RegExp(`_${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(-[0-9a-f]{1,8}-[0-9a-f]{1,8}-[0-9a-f]{1,4})?\\.jsonl$`).test(file ?? "");

/** The artifacts directory pi-herdr-agents keeps for the session file `file`: its launch records and the activity of the children it launched. */
export const artifacts = (file: string) => join(dirname(file), "artifacts", basename(file, ".jsonl").split("_").pop()!);

export function readJson(path: string): Record<string, unknown> {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return {};
	}
}

// What a tick re-reads for every child is cached: the pane that runs each child (indexed once per pane list), the names in the two
// directories pi-herdr-agents keeps per session (until the directory changes), and a launch script's session file (until the script does).
const RACY_MS = 2000;
const childPanes = new WeakMap<Pane[], { size: number; index: Map<string, Pane> }>();
const listings = new Map<string, { mtime: bigint; readAt: number; names: string[] }>();
/**
 * A parent's launch scripts, kept per scripts folder so one parent with many launches cannot evict another's (review R0790-F001): the scripts read, and the
 * resumes by the child id they carry, both kept while the folder lists the same names. Only a resume's script is read to find a child; a first launch is found by its name.
 */
interface Resume { script: string; launch: Launch; started: number }
interface Scripts { names: string[]; reads: Map<string, Launch & { mtimeMs: number }>; resumes?: Map<string, Resume> }
const folders = new Map<string, Scripts>();
/** How many launch scripts were read from disk: the cost tests/kinds-net.test.ts bounds for a parent with many old launches. */
export const scriptReads = { count: 0 };
/** What a launch script says: the child's id, its session file, the agent role of a first launch (a resume names none), whether it is a persistent specialist, and its full name. */
interface Launch { id?: string; session?: string; surface?: string; persistent: boolean; agent?: string; name?: string }
const SUFFIX = /^(.*)-[0-9a-f]{1,8}-[0-9a-f]{1,8}-[0-9a-f]{1,4}$/;

/** The child ids a pane's session file can belong to: `ownFile` read from the file's side, so one pass over the panes replaces a match per child and pane. */
function childIds(file: string | undefined): string[] {
	if (!file?.endsWith(".jsonl")) return [];
	const name = file.slice(Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\")) + 1, -".jsonl".length), ids: string[] = [];
	for (let at = name.indexOf("_"); at >= 0; at = name.indexOf("_", at + 1)) {
		const tail = name.slice(at + 1), stripped = SUFFIX.exec(tail)?.[1];
		ids.push(tail, ...(stripped === undefined ? [] : [stripped]));
	}
	return ids;
}

/** The first pane in list order that runs each child. The index belongs to the list it was built from, which is a reading of Herdr and not changed after (one that grew or shrank is indexed again). */
function paneOfChild(all: Pane[], id: string): Pane | undefined {
	let cached = childPanes.get(all);
	if (cached?.size !== all.length) {
		const index = new Map<string, Pane>();
		for (const pane of all) for (const child of childIds(pane.agent_session?.value)) if (!index.has(child)) index.set(child, pane);
		childPanes.set(all, (cached = { size: all.length, index }));
	}
	return cached.index.get(id);
}

/** The file names in `dir`, read again only once the directory has changed (a directory changed in the last two seconds is always read, as its timestamp may not tell two changes apart). */
function listed(dir: string): string[] {
	try {
		const stat = statSync(dir, { bigint: true }), cached = listings.get(dir);
		// A listing read within RACY_MS of the directory's timestamp may have missed a change in the same tick (git's racy-index rule).
		if (cached?.mtime === stat.mtimeNs && cached.readAt - Number(stat.mtimeNs / 1_000_000n) > RACY_MS) return cached.names;
		const readAt = Date.now(), names = readdirSync(dir);
		if (listings.size > 200) listings.clear();
		listings.set(dir, { mtime: stat.mtimeNs, readAt, names });
		return names;
	} catch {
		listings.delete(dir);
		return []; // the directory is not there: nothing was ever launched from this session
	}
}

/** The scripts kept for `dir` while it lists `names`; a folder that lists other names starts afresh. */
function scriptsOf(dir: string, names: string[]): Scripts {
	const kept = folders.get(dir);
	if (kept && kept.names.length === names.length && kept.names.every((n, i) => n === names[i])) return kept;
	if (folders.size > 200) folders.clear();
	const fresh: Scripts = { names, reads: new Map() };
	folders.set(dir, fresh);
	return fresh;
}

/** The child id, session file, and agent role a launch script names (`PI_SUBAGENT_ID`, `PI_SUBAGENT_SESSION`, `PI_SUBAGENT_AGENT`), and whether it launched a persistent specialist, read again only when the script changed. */
function scriptRead(folder: Scripts, path: string): Launch | undefined {
	try {
		const { mtimeMs } = statSync(path), cached = folder.reads.get(path);
		if (cached?.mtimeMs === mtimeMs) return cached;
		scriptReads.count++;
		const text = readFileSync(path, "utf8"), read = { mtimeMs, surface: /^# Surface: (\S+)$/m.exec(text)?.[1], id: text.match(/\bPI_SUBAGENT_ID='([^']+)'/)?.[1], session: text.match(/PI_SUBAGENT_SESSION='([^']+)'/)?.[1], persistent: /\bPI_SUBAGENT_PERSISTENT=1\b/.test(text), agent: text.match(/\bPI_SUBAGENT_AGENT='([^']+)'/)?.[1], name: text.match(/\bPI_SUBAGENT_NAME='((?:[^']|'\\'')+)'/)?.[1]?.replaceAll("'\\''", "'").slice(0, 120) };
		folder.reads.set(path, read);
		return read;
	} catch {
		return undefined; // the launch script is only a fallback source for the name and the session file
	}
}

/** Every launch script of a parent's artifacts folder `dir`, as the child tie reads them (src/server/childtie.ts): the script's name and the child id, session file, and agent role it carries. */
export const launchScripts = (dir: string, scriptDir = join(dir, "subagent-scripts"), names = listed(scriptDir).filter((f) => f.endsWith(".sh")), folder = scriptsOf(scriptDir, names)) => names.flatMap((script) => ((l) => (l ? [{ script, id: l.id, session: l.session, agent: l.agent }] : []))(scriptRead(folder, join(scriptDir, script))));

// A child records its role in its session file at its first turn (childkind.ts): `straw-boss { agent }`, the first such entry wins. AK4 found it within the first 30 KB of every child session sampled, so
// only the first 64 KB are read. A role, once found, is kept by path; a file read without one is read again only once it has grown, and never once 64 KB of it held none.
const ROLE_BYTES = 64 * 1024;
const roles = new Map<string, string>(), roleless = new Map<string, number>();

/** The agent role a child's session file records: its first `straw-boss { agent }` entry in the first 64 KB, or undefined (none yet, a handoff, a bare spawn). */
export function agentOfSession(file: string | undefined): string | undefined {
	if (!file) return undefined;
	const known = roles.get(file);
	if (known !== undefined) return known;
	let fd: number | undefined;
	try {
		const { size } = statSync(file), missed = roleless.get(file);
		if (missed !== undefined && (missed >= ROLE_BYTES || missed === size)) return undefined;
		fd = openSync(file, "r");
		const buffer = Buffer.alloc(Math.min(size, ROLE_BYTES)), read = readSync(fd, buffer, 0, buffer.length, 0);
		const lines = buffer.subarray(0, read).toString("utf8").split("\n");
		lines.pop(); // the last piece is a line cut off by the read, or the empty tail after the last newline
		for (const line of lines) {
			if (!line.includes('"straw-boss"') || !line.includes('"agent"')) continue;
			try {
				const e = JSON.parse(line) as { type?: unknown; customType?: unknown; data?: { agent?: unknown } };
				if (e.type !== "custom" || e.customType !== "straw-boss" || typeof e.data?.agent !== "string") continue;
				if (roles.size > 2000) roles.clear();
				roles.set(file, e.data.agent);
				return e.data.agent;
			} catch { /* a line pi is still writing, or not JSON: the next one is read */ }
		}
		if (roleless.size > 2000) roleless.clear();
		roleless.set(file, read >= ROLE_BYTES ? ROLE_BYTES : size);
	} catch { /* no session file yet: pi writes it with the first message */ } finally {
		if (fd !== undefined) closeSync(fd);
	}
	return undefined;
}

/** The pane whose pi runs the session file `file`: how a resumed child, whose new id its session file's name does not carry, is found. */
const paneOfSession = (all: Pane[], file: string | undefined) => (file ? all.find((p) => p.agent === "pi" && p.agent_session?.value === file) : undefined);

type Candidate = ChildLaunch<Row>;

/** The subagents a pi session launched: live ones, plus those that finished in the last 10 minutes. The dashboard shows the first `limit`. */
export function subagents(parent: Pane | undefined, all: Pane[], now: number, limit = MAX_CHILDREN): Row[] {
	return displayedChildren([candidates(parent, all, now)], limit)[0]!;
}

/**
 * The subagents of every parent of one reading of Herdr, a session file shown once across them. When another parent resumes a child, the resume lives in its folder under a new id, and the original parent still holds the
 * first launch, recorded done beside a pane that runs on: `subagents` alone showed it `done` next to the resumer's running row. Of the runs of one session file the latest resume wins, even if an earlier run touched its activity later, as within one
 * parent (R0790-F002), and the loser goes before the parent's `limit`. Two panes on one session file hold the same launches, which do not compete. Join every pane's candidates once, when first asked about a parent with children.
 */
export function subagentsOfAll(all: Pane[], now: number, limit = MAX_CHILDREN, displaySurfaces = false, json?: (file: string) => unknown): (parent: Pane | undefined) => Row[] {
	let kept: Map<string, Row[]> | undefined;
	return (parent) => {
		if (!parent?.agent_session?.value) return [];
		if (!kept) {
			// Token refreshes normally ask about a single main or tower. With no children of its own, it need not scan the other sessions' histories.
			const own = candidates(parent, all, now, displaySurfaces, json);
			if (!own.length) return [];
			const parents = all.filter((p) => p.agent_session?.value), per = parents.map((p) => p === parent ? own : candidates(p, all, now, displaySurfaces, json));
			const rows = displayedChildren(per, limit);
			kept = new Map(parents.map((p, i) => [p.pane_id, rows[i]!]));
		}
		return kept.get(parent.pane_id) ?? subagents(parent, all, now, limit); // a parent the reading does not hold is read alone
	};
}

/** Every launch of a session that a pane runs or that was active in the last 10 minutes. */
function candidates(parent: Pane | undefined, all: Pane[], now: number, displaySurfaces = false, json?: (file: string) => unknown): Candidate[] {
	return boardRows(parent, (file, only) => localCandidates(file, all, now, displaySurfaces, only, json), json);
}
function localCandidates(file: string, all: Pane[], now: number, displaySurfaces: boolean, only?: Set<string>, json: (file: string) => unknown = readJson): Candidate[] {
	const dir = artifacts(file), scriptDir = join(dir, "subagent-scripts"), launched = listed(scriptDir).filter((f) => f.endsWith(".sh")), steerDir = join(dir, "subagent-steers"), steered = new Set(listed(steerDir));
	const folder = scriptsOf(scriptDir, launched), read = (f: string) => scriptRead(folder, join(scriptDir, f));
	// A first launch's script is named `<name>-<id>.sh`; a resume's is `<name>-resume-<ts>.sh` and names a new id inside only (pi-herdr-agents launch-resume.ts), so it is found by what it carries.
	const resumeIndex = () => {
		if (!folder.resumes) {
			const index = new Map<string, Resume>();
			let whole = true;
			for (const f of launched) {
				const stamp = /-resume-(\d+)\.sh$/.exec(f);
				if (!stamp) continue;
				const launch = read(f);
				if (!launch?.id || !launch.session) whole = false;
				else if (!f.endsWith(`-${launch.id}.sh`)) index.set(launch.id, { script: f, launch, started: Number(stamp[1]) });
			}
			// A script that names no id yet is still being written (R0790-D001): the index is not kept, so the next read looks again.
			if (whole) folder.resumes = index;
			else return index;
		}
		return folder.resumes;
	};
	const resumes = resumeIndex();
	const launchOf = (id: string) => {
		const own = launched.find((f) => f.endsWith(`-${id}.sh`));
		if (own) return { script: own, name: own.slice(0, -`-${id}.sh`.length), launch: read(own) };
		const resume = resumes.get(id);
		return resume && { script: resume.script, name: resume.script.replace(/-resume-[^-]*\.sh$/, ""), launch: resume.launch };
	};
	// Before the child's first turn its session file holds no role yet: the first launch's script stands in, found by the id the session file's name carries (`ownFile`).
	const firstLaunchAgent = (session: string | undefined) => {
		for (const id of childIds(session)) {
			const own = launched.find((f) => f.endsWith(`-${id}.sh`)), launch = own === undefined ? undefined : read(own);
			if (launch && launch.session === session && launch.agent) return launch.agent;
		}
		return undefined;
	};
	const activityDir = join(dir, "subagent-activity"), ids = new Set(listed(activityDir).map(name => name.replace(/\.json$/, "")));
	if (only) for (const id of only) if (launchOf(id)?.launch?.id === id) ids.add(id);
	if (!resumes.size && !ids.size) return [];
	const surfaces = resumes.size ? new Map(all.map(p => [p.pane_id, p])) : undefined;
	const liveResume = (launch: Launch) => {
		const p = launch.surface ? surfaces?.get(launch.surface) : undefined;
		return p?.agent === "pi" && (p.agent_session?.value === launch.session || (displaySurfaces && !p.agent_session?.value && p.tokens?.piha_delegated_v1 === "live")) ? p : undefined;
	};
	// Display tokens can precede session detection. Control and transcript readers still require Herdr's session path; a label or a marker cannot grant access.
	for (const [id, { launch, started }] of resumes) if (!ids.has(id) && (liveResume(launch) || (displaySurfaces && now - started < RECENT_MS))) ids.add(id);
	const rows = [...ids]
		.flatMap(id => {
			if (only && !only.has(id)) return [];
			const path = join(activityDir, `${id}.json`), resume = resumes.get(id), launch = only ? launchOf(id)?.launch : resume?.launch;
			if (only && (launch?.id !== id || !launch.session)) return [];
			const matched = only ? paneOfSession(all, launch?.session) : launch?.surface ? liveResume(launch) : paneOfChild(all, id) ?? paneOfSession(all, launch?.session);
			let at: number;
			try { at = statSync(path).mtimeMs; } catch { if (!resume && !(only && matched)) return []; at = resume?.started ?? now; }
			if (!matched && now - at >= RECENT_MS) return []; // avoid reading old launches
			const found = launchOf(id), surface = found?.launch?.surface;
			// The old transcript's filename still names A's run. Its launch script did not acquire B's pane.
			const pane = surface && matched?.tokens?.piha_delegated_v1 === "live" && matched.pane_id !== surface ? undefined : matched;
			return pane || now - at < RECENT_MS ? [{ id, path, at, pane, found, resumeAt: resume?.started ?? -1 }] : [];
		})
		.map(({ id, path, at, found, pane, resumeAt }) => {
			const activity = (json(path) ?? {}) as Record<string, unknown>, launch = found?.launch;
			// A pi that was only stopped writes `done` too. With its pane open again (a Herdr restart), the pane says how it stands, unless the boss made it a main.
			const { mark, ended, finished } = childActivity({
				pi: pane?.agent === "pi" ? markOf(pane.agent_status) : undefined,
				recorded: activity.phase === "done" && !(pane?.agent === "pi" && activity.latestEvent === "session_shutdown" && !((m) => m?.main && m.run === id)(readMark(launch?.session ?? ""))) ? "completion" : activity.phase === "waiting" ? "question" : undefined,
				persistent: launch?.persistent ?? false, transferred: !!only,
			});
			// Only a pi pane's session file is the child's transcript; a reused pane running another agent is not read.
			const file = (pane?.agent === "pi" ? pane.agent_session?.value : undefined) ?? launch?.session;
			const name = pane?.label || (found?.name ?? id.slice(0, 8));
			const stamp = steered.has(`${id}.json`) && (json(join(steerDir, `${id}.json`)) as { at?: unknown } | undefined)?.at, lastSteer = typeof stamp === "number" && Number.isFinite(new Date(stamp).getTime()) ? new Date(stamp).toISOString() : undefined;
			const doing = activity.toolActive ? String(activity.toolName) : String(activity.phase ?? "");
			const agent = agentOfSession(file) ?? launch?.agent ?? firstLaunchAgent(file), duty = dutyOfAgent(agent);
			return { at, resumeAt, launch: `${dir}/${id}`, row: { group: "net" as const, depth: 2, mark, text: name, ...(launch?.name && launch.name !== name ? { alias: launch.name } : {}), kind: "subagent", ...(agent ? { agent } : {}), ...(duty ? { duty } : {}), workspace: pane?.workspace_id, id, file, pane: pane?.agent === "pi" ? pane.pane_id : undefined, ...(typeof lastSteer === "string" && { steeredAt: lastSteer }), ...(ended && { ended }), ...(finished && { finished, endedAt: at }), note: { working: doing, waiting: "waiting on a question", done: "finished" }[mark as "working"] } };
		});
	return rows;
}
