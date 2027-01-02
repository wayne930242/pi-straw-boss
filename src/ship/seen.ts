import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decide, type Seen } from "./decision.ts";
import { contains, git, remoteOf, shaOf } from "./git.ts";
import { place, type There } from "./targets.ts";
import { type Command, type ExecIo, hexWords, runAt, wordOf } from "./run.ts";
import { readState } from "./store.ts";

// What runs at a target, by the words of its `read` (docs/specs/2027-01-01-ship-registry.md, "Deploys"): asked by the server before a deploy and after it, and once more inside a deploy's turn on a resource line, as that turn may come hours later.

/** One read may take so long. */
export const READ_MS = 120_000;
/** The file of a run folder by which a command that waited for its turn says that it begins. */
export const BEGUN = "begun";
/** New commits and tags: a target may run one that was made elsewhere. A tag that moved, or no network: what is known stays. */
export const fetchTags = async (root: string): Promise<void> => { if (await remoteOf(root)) await git(root, ["fetch", "--quiet", "--tags", "--no-write-fetch-head", "origin"]).catch(() => undefined); };
/**
 * The first word of 7 to 40 hex digits that names a commit. A whole id ends the search even if git does not know it: a later id may only name what the running commit was built on.
 */
export async function seenIn(root: string, dir: string, run: string, fetch = () => fetchTags(root)): Promise<There> {
	const words = hexWords(dir, run).slice(0, 50), find = async () => { for (const w of words) { const sha = await shaOf(root, w); if (sha?.startsWith(w)) return sha; if (w.length === 40) break; } return undefined; };
	let is = await find();
	if (words.length && !is) (await fetch(), is = await find());
	const line = wordOf(dir, run, false);
	return is ? { commit: is } : { said: `it names no commit${line ? `: ${line}` : ""}` };
}
/**
 * The stable cuts of a version in what its deploy or its undo printed: the commits on top of `head` that it names, and none that holds a version of `later`. It may print ids by the thousand, so all of them are one question to git.
 */
export async function cutsIn(root: string, dir: string, run: string, head: string, later: readonly string[], fetch = () => fetchTags(root)): Promise<string[]> {
	const words = hexWords(dir, run).filter((w) => !head.startsWith(w)).slice(-100_000), newer = new Set(later), cuts: string[] = [];
	if (!words.length) return [];
	await fetch();
	for (const row of (await git(root, ["rev-list", "--ignore-missing", "--ancestry-path", "--topo-order", "--reverse", "--parents", "--stdin", `^${head}`], { input: words.map((w) => `${w}^{commit}\n`).join("") })).split("\n")) {
		const [commit = "", ...on] = row.split(" ");
		if (on.some((c) => newer.has(c))) newer.add(commit);
		if (!newer.has(commit) && words.some((w) => commit.startsWith(w))) cuts.push(commit);
	}
	return cuts;
}

/** `cli.mjs ship look --id <registry>/<run>`, inside the turn of a deploy or an undo, right before its command. It lets a deploy begin only while the target still says what it said when the deploy was decided, and his pause does not stand; else 75, and nothing ran. A newer version merged meanwhile takes the next turn: on a busy line none would begin otherwise. */
export async function runShipLook(argv: string[], io: Pick<ExecIo, "stateDir" | "env" | "err">): Promise<number> {
	const { dir, run } = runAt(argv, "look", io.stateDir) ?? {}, c = dir && run ? (JSON.parse(readFileSync(join(dir, "runs", run, "command.json"), "utf8")) as Command) : undefined;
	if (!dir || !run || !c?.turn) return (io.err("usage: cli.mjs ship look --id REGISTRY/RUN   (a deploy inside its turn calls it; nobody else does)\n"), 2);
	const at = join(dir, "runs", run), { read, version, saw } = c.turn, before = readState(dir), key = before.runs[run]?.of;
	const not = (why: string) => (io.err(`sb: ${why}, so it does not start\n`), 75);
	if (!key) return not("the run is unknown");
	let seen: Seen = { there: place(before, key).there };
	if (read) {
		const own = `${run}/look`, log = join(at, "look");
		mkdirSync(log, { recursive: true, mode: 0o700 });
		const out = openSync(join(log, "out.log"), "w", 0o600);
		const { status } = (() => { try { return spawnSync("/bin/sh", ["-c", read], { cwd: c.cwd, env: { ...io.env, SHIP_VERSION: version, SHIP_PREVIOUS: "" }, stdio: ["ignore", out, out], timeout: READ_MS }); } finally { closeSync(out); } })();
		writeFileSync(join(log, "exit.json"), JSON.stringify({ code: status }), { mode: 0o600 }); // where it does not begin, the server takes this answer as read (deploy.ts)
		seen = status === 0 ? { there: await seenIn(before.root!, dir, own), read: { answered: true, failed: 0 } } : { ...seen, read: { answered: false, failed: status === 75 ? 0 : saw === "down" ? 2 : 1 } };
	}
	const s = readState(dir), r = s.runs[run], p = place(s, key), x = p.tries;
	if (!r || r.end || !x || (x.undo ?? x.run) !== run || r.n < (p.resumed ?? 0)) return not("the run has ended");
	const choice = await decide(s, key, seen, x.undo ? x : undefined, c.turn);
	if (readState(dir).n !== s.n || (r.kind === "undo" ? choice.is !== "undo" || choice.head !== r.head : choice.is !== "deploy" || !await contains(s.root!, choice.next.commit, r.head))) return not(`what runs on ${key} is no longer what was read before the wait, or the target is held`);
	writeFileSync(join(at, BEGUN), "", { mode: 0o600 });
	return 0;
}
