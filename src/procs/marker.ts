import { readFileSync } from "node:fs";
import { run, type Run } from "./table.ts";

// The owner marker: a pi that is a registered owner sets STRAW_BOSS_OWNER=<id> in its own environment, and everything its bash starts inherits it. Readers look for that one key and keep the id only.
// The heavy-slot marker: a bash call that holds a heavy slot exports SB_HEAVY_ID=<holder id> (heavyguard.ts), so the processes of its command are told from the pi's other children (server/slotuse.ts).
// No command line or environment leaves this file: a row of `ps -E` or a `/proc/<pid>/environ` is matched in memory and dropped. (macOS shows no environment for Apple's own programs, /bin/sh and sleep among them,
// and none for a pi's late `process.env` change in the pi itself, only in what it starts: the T0 spike. The snapshot and cwd rules cover those.)

export const OWNER_KEY = "STRAW_BOSS_OWNER", HEAVY_KEY = "SB_HEAVY_ID";
const ID = /^[A-Za-z0-9._-]{1,64}$/;
const WORDS = new Map([OWNER_KEY, HEAVY_KEY].map((key) => [key, new RegExp(`(?:^|\\s)${key}=([^\\s]*)(?=\\s|$)`, "g")]));
/** The markers one process carries. */
export interface Marks { owner?: string; heavy?: string }

/**
 * The value of `key` among the words of one row of environment text, undefined when there is none or it is not an id. The last match wins: `ps -E` prints the argument words first and the environment
 * after them, so a word of the command line that looks like the marker never beats the real entry.
 */
const markOf = (text: string, key: string) => { const id = [...text.matchAll(WORDS.get(key)!)].at(-1)?.[1]; return id && ID.test(id) ? id : undefined; };
export const ownerOf = (text: string) => markOf(text, OWNER_KEY);
export const heavyIdOf = (text: string) => markOf(text, HEAVY_KEY);
const marksOf = (text: string): Marks | undefined => { const owner = ownerOf(text), heavy = heavyIdOf(text); return owner || heavy ? { ...(owner ? { owner } : {}), ...(heavy ? { heavy } : {}) } : undefined; };

/** Puts the marker into `env` (this process's, by default): a child started afterwards carries it. */
export function setOwner(id: string, env: NodeJS.ProcessEnv = process.env): void {
	if (!ID.test(id)) throw new Error(`not an owner id: ${JSON.stringify(id)}`);
	env[OWNER_KEY] = id;
}

/** pid → markers from the rows of `ps -E -ww -o pid=,command=`; only the pids asked for, and only the ids of each are kept. */
export function parseMarkRows(text: string, wanted: ReadonlySet<number>): Map<number, Marks> {
	const out = new Map<number, Marks>();
	for (const line of text.split("\n")) {
		const m = /^\s*(\d+)\s(.*)$/.exec(line);
		const pid = m ? Number(m[1]) : NaN;
		const marks = m && wanted.has(pid) ? marksOf(m[2]!) : undefined;
		if (marks) out.set(pid, marks);
	}
	return out;
}
const owners = (marks: Map<number, Marks>) => new Map([...marks].flatMap(([pid, m]) => (m.owner ? [[pid, m.owner] as [number, string]] : [])));
/** pid → owner id from the rows of `ps -E -ww -o pid=,command=`. */
export const parseOwnerRows = (text: string, wanted: ReadonlySet<number>) => owners(parseMarkRows(text, wanted));

const CHUNK = 100;
export interface OwnerDeps { run?: Run; platform?: NodeJS.Platform; environ?: (pid: number) => Buffer }
/** The markers each readable pid carries. A pid that is gone, not readable, or without a marker is missing from the answer. */
export async function readMarks(pids: readonly number[], { run: ask = run, platform = process.platform, environ = (pid: number) => readFileSync(`/proc/${pid}/environ`) }: OwnerDeps = {}): Promise<Map<number, Marks>> {
	const out = new Map<number, Marks>();
	if (platform === "win32") return out;
	if (platform === "linux") {
		for (const pid of pids) {
			try {
				const marks = marksOf(environ(pid).toString("utf8").split("\0").filter((word) => word.startsWith(`${OWNER_KEY}=`) || word.startsWith(`${HEAVY_KEY}=`)).map((word) => ` ${word}`).join(""));
				if (marks) out.set(pid, marks);
			} catch { /* gone, or not readable */ }
		}
		return out;
	}
	for (let i = 0; i < pids.length; i += CHUNK) {
		const chunk = pids.slice(i, i + CHUNK);
		let text = "";
		try {
			text = await ask("ps", ["-E", "-ww", "-o", "pid=,command=", "-p", chunk.join(",")]);
		} catch (error) {
			// ps exits 1 with nothing printed when none of the pids of the chunk exists any more: an empty answer for this chunk, not a failure of the others.
			if ((error as { code?: unknown }).code !== 1) throw error;
		}
		for (const [pid, marks] of parseMarkRows(text, new Set(chunk))) out.set(pid, marks);
	}
	return out;
}
/** The owner id each readable pid carries. */
export const readOwners = async (pids: readonly number[], deps: OwnerDeps = {}): Promise<Map<number, string>> => owners(await readMarks(pids, deps));
