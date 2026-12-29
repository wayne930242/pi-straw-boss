import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { artifacts, readJson } from "./netdata.ts";
import { readRecords } from "./roles.ts";
import { STALE_MS } from "./dead.ts";
import { readRecord } from "./stragglerrecord.ts";
import { TOP_SESSION } from "./turnmark.ts";
import { readMark, type WorkerMark } from "./workermark.ts";

// What the straggler look reads from disk (docs/specs/2026-12-01-straggler-rescue.md §1, "What is read" and "Lineage and ownership"): the lineage from the role records, the runs a
// launcher's artifacts folder names in the last 24 h, the ends in the lineage's transcripts, and the facts of one run's session file. The rules are straggler.ts's.

/** How far back a lineage is followed. */
export const LINEAGE_STEPS = 8;
/** What the scan read from disk: the cost a test bounds for a main with many old runs. */
export const scanReads = { scripts: 0, activities: 0, transcripts: 0, sessions: 0 };

/** The session id a session file's name ends in. */
export const idOfFile = (file: string) => basename(file, ".jsonl").split("_").pop()!;

/**
 * The lineage of the session `file`: itself, then each predecessor whose role record says it handed over (boss_handover or boss_rotate) to a session already in the lineage, at most 8 steps back.
 * `heads` adds the sessions an adopter took over (their close-out records name it), each with its own lineage.
 */
export function lineageOf(stateDir: string, file: string, heads: string[] = []): string[] {
	const records = readRecords(stateDir), files = [file, ...heads.filter((h) => h !== file)], ids = new Set(files.map(idOfFile));
	for (let step = 0; step < LINEAGE_STEPS; step++) {
		const next = records.filter((r) => r.record.handedOver && ids.has(r.record.handedOver.to) && !files.includes(r.record.file));
		if (!next.length) break;
		for (const r of next) (files.push(r.record.file), ids.add(idOfFile(r.record.file)));
	}
	return files;
}

/** One run a launcher's folder names: its first launch or a resume. */
export interface ScanRun { id: string; launcher: string; /** The main at the top of its line of launches, by session id (turnmark.ts). */ top?: string; session: string; name: string; agent?: string; surface?: string; generated?: number; autoExit: boolean; persistent: boolean; activityMs: number; /** The activity's latest event (Maestro's `latestEvent`). */ lastEvent?: string; /** Its own recorder saw it finish. A shutdown writes the same phase for a pi that was only stopped (a restart, a cancel, a closed pane), so that says nothing here. */ done?: true; resume: boolean; /** The script's full path: what a pane's foreground runs when it is this run. */ script: string }

const env = (text: string, key: string) => text.match(new RegExp(`\\b${key}='((?:[^']|'\\\\'')*)'`))?.[1]?.replaceAll("'\\''", "'") ?? text.match(new RegExp(`\\b${key}=(\\S+)`))?.[1];
const header = (text: string, key: string) => new RegExp(`^# ${key}: (.+)$`, "m").exec(text)?.[1]?.trim();

/** The runs of `launcher`'s artifacts folder whose activity moved in the last 24 h: the activity files older than that are dropped by their mtime before anything else is read. A watched run stays, and an offered one that left its report since: a reopened worker moves no activity file. */
export function runsOf(launcher: string, now: number): ScanRun[] {
	const base = artifacts(launcher), actDir = join(base, "subagent-activity"), scriptDir = join(base, "subagent-scripts");
	const kept = new Set(Object.entries(readRecord(launcher).runs).flatMap(([id, e]) => (e.state === "watching" || (e.state === "offered" && existsSync(`${e.file}.exit`)) ? [id] : [])));
	let acts: string[] = [], scripts: string[] = [];
	try { acts = readdirSync(actDir).filter((n) => n.endsWith(".json")); } catch { return []; }
	const recent = acts.flatMap((n) => {
		try {
			const m = statSync(join(actDir, n)).mtimeMs;
			return now - m <= STALE_MS || kept.has(n.slice(0, -5)) ? [{ id: n.slice(0, -5), mtimeMs: m }] : [];
		} catch { return []; }
	});
	if (!recent.length) return [];
	try { scripts = readdirSync(scriptDir).filter((n) => n.endsWith(".sh")); } catch { /* none */ }
	const read = (name: string) => {
		try { return (scanReads.scripts++, readFileSync(join(scriptDir, name), "utf8")); } catch { return undefined; }
	};
	// A resume's script carries its run id inside; only those written in the last 24 h are opened.
	const resumes = new Map<string, { text: string; name: string }>();
	for (const name of scripts.filter((n) => /-resume-\d+\.sh$/.test(n))) {
		try { if (!kept.size && now - statSync(join(scriptDir, name)).mtimeMs > STALE_MS) continue; } catch { continue; }
		const text = read(name), id = text && env(text, "PI_SUBAGENT_ID");
		if (id) resumes.set(id, { text, name });
	}
	return recent.flatMap(({ id, mtimeMs }): ScanRun[] => {
		const first = scripts.find((n) => n.endsWith(`-${id}.sh`) && !/-resume-\d+\.sh$/.test(n));
		const own = resumes.get(id) ?? (first ? { text: read(first), name: first } : undefined), text = own?.text;
		if (!text) return [];
		const session = env(text, "PI_SUBAGENT_SESSION") ?? header(text, "Session");
		if (!session) return [];
		scanReads.activities++;
		const act = readJson(join(actDir, `${id}.json`)), updated = act.updatedAt, lastEvent = typeof act.latestEvent === "string" ? act.latestEvent : undefined, generated = Date.parse(header(text, "Generated") ?? "");
		const surface = header(text, "Surface") ?? env(text, "PI_SUBAGENT_SURFACE"), agent = env(text, "PI_SUBAGENT_AGENT");
		return [{ id, launcher, session, name: env(text, "PI_SUBAGENT_NAME") ?? header(text, "Subagent (?:launch|resume) script for") ?? id.slice(0, 8), ...(agent ? { agent } : {}), ...((top) => (top ? { top } : {}))(env(text, TOP_SESSION)), ...(surface ? { surface } : {}), ...(Number.isFinite(generated) ? { generated } : {}), autoExit: env(text, "PI_SUBAGENT_AUTO_EXIT") !== "0", persistent: /\bPI_SUBAGENT_PERSISTENT=1\b/.test(text), ...(lastEvent ? { lastEvent } : {}), ...(act.phase === "done" && lastEvent !== "session_shutdown" ? { done: true as const } : {}), activityMs: typeof updated === "number" && Number.isFinite(updated) ? updated : mtimeMs, resume: resumes.has(id), script: join(scriptDir, own!.name) }];
	});
}

/** The ends a transcript holds: results and pings by run id, legacy results by session file (with their time), and cancels by run id. */
export interface Ends { ids: Set<string>; legacy: Map<string, number>; cancels: Set<string> }
export const noEnds = (): Ends => ({ ids: new Set(), legacy: new Map(), cancels: new Set() });
const FINAL = new Set(["subagent_result", "subagent_ping"]);

/** Adds one transcript entry's ends to `into`. */
export function addEnd(into: Ends, e: { type?: string; customType?: string; details?: unknown; timestamp?: unknown; message?: unknown }): void {
	if (e.type === "custom_message" && FINAL.has(e.customType ?? "")) {
		const d = (e.details ?? {}) as { id?: unknown; sessionFile?: unknown; error?: unknown };
		if (typeof d.id === "string") (d.error === "cancelled" ? into.cancels : into.ids).add(d.id); // a cancelled result is the cancel's end: a close-out's own is no end for its reopened main or adopter
		else if (typeof d.sessionFile === "string") into.legacy.set(d.sessionFile, Math.max(into.legacy.get(d.sessionFile) ?? 0, Date.parse(String(e.timestamp)) || 0));
		return;
	}
	const m = e.message as { role?: string; content?: unknown } | undefined;
	if (e.type !== "message" || m?.role !== "assistant" || !Array.isArray(m.content)) return;
	for (const b of m.content as { type?: string; name?: string; arguments?: { id?: unknown } }[]) if (b?.type === "toolCall" && b.name === "subagent_cancel" && typeof b.arguments?.id === "string") into.cancels.add(b.arguments.id);
}

/** The ends of a session file, streamed once: only the lines that name a result, a ping, or a cancel are parsed. */
export function endsOfFile(file: string, into: Ends = noEnds()): Ends {
	scanReads.transcripts++;
	let fd: number | undefined;
	try {
		fd = openSync(file, "r");
		const chunk = Buffer.alloc(1024 * 1024);
		let rest = "";
		const line = (l: string) => {
			if (!/subagent_result|subagent_ping|subagent_cancel/.test(l)) return;
			try { addEnd(into, JSON.parse(l)); } catch { /* a cut line */ }
		};
		for (let n; (n = readSync(fd, chunk, 0, chunk.length, null)) > 0;) {
			const lines = (rest + chunk.subarray(0, n).toString("utf8")).split("\n");
			rest = lines.pop()!;
			lines.forEach(line);
		}
		line(rest);
	} catch { /* unreadable: no ends known */ } finally {
		if (fd !== undefined) closeSync(fd);
	}
	return into;
}

/** What a run's session file and its sidecars say: started, the newest assistant message, the mtime, the `.exit` type, the policy. */
export interface SessionFacts { started: boolean; /** A wrap-up or handover call in its tail: a normal end. */ normalEnd?: true; sessionMs?: number; newestAssistantMs?: number; exit?: string; owner?: string; persistent?: boolean; agent?: string; headerId?: string; cwd?: string; /** Its reopened pi's own mark. */ mark?: WorkerMark }
const TAIL = 512 * 1024;
export function sessionFacts(session: string): SessionFacts {
	scanReads.sessions++;
	let sessionMs: number | undefined, text = "", head = "";
	try {
		const size = statSync(session).size;
		sessionMs = statSync(session).mtimeMs;
		const fd = openSync(session, "r");
		try {
			const from = Math.max(0, size - TAIL), buf = Buffer.alloc(size - from);
			text = buf.subarray(0, readSync(fd, buf, 0, buf.length, from)).toString("utf8");
			const hb = Buffer.alloc(16_384);
			head = hb.subarray(0, readSync(fd, hb, 0, hb.length, 0)).toString("utf8").split("\n")[0] ?? "";
		} finally { closeSync(fd); }
	} catch { /* gone */ }
	let newest: number | undefined, normalEnd = false;
	for (const l of text.split("\n")) {
		if (/"name":"(?:boss_wrap|boss_handover|boss_rotate)"|"action":"handover"/.test(l)) {
			try {
				const e = JSON.parse(l) as { message?: { role?: string; content?: { type?: string; name?: string; arguments?: { action?: unknown } }[] } };
				if (e.message?.role === "assistant" && e.message.content?.some((b) => b?.type === "toolCall" && (["boss_wrap", "boss_handover", "boss_rotate"].includes(b.name ?? "") || (b.name === "intercom" && b.arguments?.action === "handover")))) normalEnd = true;
			} catch { /* a cut line */ }
		}
		if (!l.includes('"assistant"')) continue;
		try {
			const e = JSON.parse(l) as { type?: string; timestamp?: string; message?: { role?: string } };
			if (e.type === "message" && e.message?.role === "assistant") newest = Math.max(newest ?? 0, Date.parse(e.timestamp ?? "") || 0) || newest;
		} catch { /* a cut line */ }
	}
	let headerId: string | undefined, cwd: string | undefined;
	try { const h = JSON.parse(head) as { id?: unknown; cwd?: unknown }; headerId = typeof h.id === "string" ? h.id : undefined; cwd = typeof h.cwd === "string" ? h.cwd : undefined; } catch { /* none */ }
	const exit = existsSync(`${session}.exit`) ? readJson(`${session}.exit`).type : undefined, policy = readJson(`${session}.pi-herdr-subagent-policy.json`);
	const mark = readMark(session);
	return {
		...(mark ? { mark } : {}),
		...(normalEnd ? { normalEnd: true as const } : {}), started: /"type":"message"/.test(text) || /"type":\s*"message"/.test(text), ...(sessionMs !== undefined ? { sessionMs } : {}), ...(newest ? { newestAssistantMs: newest } : {}),
		...(typeof exit === "string" && exit ? { exit } : {}), ...(typeof policy.owner === "string" ? { owner: policy.owner } : {}), ...(policy.persistent === true ? { persistent: true } : {}), ...(typeof policy.agent === "string" ? { agent: policy.agent } : {}),
		...(headerId ? { headerId } : {}), ...(cwd ? { cwd } : {}),
	};
}

/** A scan for one session start: each predecessor's transcript is read once, then kept. */
export function createScan() {
	const read = new Map<string, Ends>();
	return {
		/** The ends of the lineage: the session's own entries, and each other file's transcript, read once per scan. */
		ends(own: string, entries: readonly { type?: string; customType?: string; details?: unknown; timestamp?: unknown; message?: unknown }[], files: string[]): Ends {
			const all = noEnds();
			for (const e of entries) addEnd(all, e);
			for (const f of files) {
				if (f === own) continue;
				if (!read.has(f)) read.set(f, endsOfFile(f));
				const e = read.get(f)!;
				e.ids.forEach((id) => all.ids.add(id));
				e.cancels.forEach((id) => all.cancels.add(id));
				e.legacy.forEach((at, s) => all.legacy.set(s, Math.max(all.legacy.get(s) ?? 0, at)));
			}
			return all;
		},
	};
}
