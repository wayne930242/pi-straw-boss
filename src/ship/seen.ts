import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git, remoteOf, shaOf } from "./git.ts";
import { type Command, type ExecIo, hexWords, runAt, wordOf } from "./run.ts";
import { readState } from "./store.ts";

// What runs at a target, by the words of its `read` (docs/specs/2027-01-01-ship-registry.md, "Deploys"): asked by the server before a deploy and after it, and once more inside a deploy's turn on a resource line, as that turn may come hours later.

/** One read may take so long. */
export const READ_MS = 120_000;
/** The file of a run folder by which a command that waited for its turn says that it begins. */
export const BEGUN = "begun";
/** New commits and tags: a target may run one that was made elsewhere. A tag that moved, or no network: what is known stays. */
export const fetchTags = async (root: string): Promise<void> => { if (await remoteOf(root)) await git(root, ["fetch", "--quiet", "--tags", "--no-write-fetch-head", "origin"]).catch(() => undefined); };
/** `commit`: what runs there. `said`: the line that names none git knows. Neither: the read failed. */
export interface Seen { commit?: string; said?: string }
/**
 * What a read that ended well names: the running commit, by the first word of 7 to 40 hex digits that is one, or a whole id that not even a fetch brings. Else the line it printed: something runs there, and git does not know what. A date, or a part of an unknown id, is no commit.
 */
export async function seenIn(root: string, dir: string, run: string, fetch = () => fetchTags(root)): Promise<Seen> {
	const words = hexWords(dir, run), find = async () => { for (const w of words) { const sha = await shaOf(root, w); if (sha?.startsWith(w)) return { commit: sha, known: true }; if (w.length === 40) return { commit: w, known: false }; } return undefined; };
	let is = await find();
	if (words.length && !is?.known) (await fetch(), is = await find());
	const line = wordOf(dir, run, false);
	return is ? { commit: is.commit } : { said: `it names no commit${line ? `: ${line}` : ""}` };
}

/** `cli.mjs ship look --id <registry>/<run>`, inside the turn of a deploy or an undo, right before its command. It lets a deploy begin only while the target still says what it said when the deploy was decided, and his pause does not stand; else 75, and nothing ran. */
export async function runShipLook(argv: string[], io: Pick<ExecIo, "stateDir" | "env" | "err">): Promise<number> {
	const { dir, run } = runAt(argv, "look", io.stateDir) ?? {}, c = dir && run ? (JSON.parse(readFileSync(join(dir, "runs", run, "command.json"), "utf8")) as Command) : undefined;
	if (!dir || !run || !c?.turn) return (io.err("usage: cli.mjs ship look --id REGISTRY/RUN   (a deploy inside its turn calls it; nobody else does)\n"), 2);
	const at = join(dir, "runs", run), { saw, read, version } = c.turn, s = readState(dir), key = s.runs[run]?.of ?? "";
	const not = (why: string) => (io.err(`sb: ${why}, so it does not start\n`), 75);
	if (saw !== undefined && s.holds[key]?.by === "boss") return not(`${key} is paused`);
	if (saw !== undefined && read) {
		const own = `${run}/look`, log = join(at, "look");
		mkdirSync(log, { recursive: true, mode: 0o700 });
		const out = openSync(join(log, "out.log"), "w", 0o600);
		const { status } = (() => { try { return spawnSync("/bin/sh", ["-c", read], { cwd: c.cwd, env: { ...io.env, SHIP_VERSION: version, SHIP_PREVIOUS: "" }, stdio: ["ignore", out, out], timeout: READ_MS }); } finally { closeSync(out); } })();
		const is: Seen = status === 0 ? await seenIn(s.root!, dir, own) : {};
		if ((is.commit ?? is.said ?? "") !== saw) return not(`what runs on ${key} is no longer what was read before the wait`);
	}
	writeFileSync(join(at, BEGUN), "", { mode: 0o600 });
	return 0;
}
