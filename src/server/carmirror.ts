import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, parse } from "node:path";
import { type BookDeps, refusal, type SshRoute } from "./carcontext.ts";
import { routeOptions } from "./sshroute.ts";

/** git's first line of stderr that says something (ssh frames a warning in lines of `@`), else the error's message (sb's own timeout names the command and its URL), with a URL's userinfo blanked (`blankUser`, also on the remotes a moved-remote refusal names): a token used as the https username goes into no tool text or log (R0772-F002, R0773-F001). */
export const blankUser = (text: string) => text.replace(/\/\/[^/@\s'"]+@/g, "//***@");
export const firstLine = (error: unknown) => blankUser(String((error as { stderr?: unknown }).stderr || (error as Error).message).trim().split("\n").map((l) => l.replace(/^@+\s*|\s*@+$/g, "")).find(Boolean) ?? "").slice(0, 200);
/** Why git could not reach a remote, read from its first line of stderr; undefined for any other failure. Only `received` acts on it (0.77.2). A changed host key is none of these, nor is a warning about one key: ssh goes on to the next key, so what failed may be something else. */
export function reachClass(line: string): "auth" | "connection" | "repository-not-found" | undefined {
	if (/could not read (?:Username|Password)|terminal prompts disabled|Authentication failed|Access denied|Permission denied \(|returned error: 40[13]|Host key verification failed|No \S+ host key is known|Too many authentication failures/i.test(line)) return "auth";
	// A repository the remote says is not there, and no other "not found" (`ssh: command not found` is a broken server, not a gone repository; R0772-F003).
	if (/Repository not found|repository '[^']*' not found|does not appear to be a git repository|returned error: 404/i.test(line)) return "repository-not-found";
	if (/^ssh: connect to host |Could not resolve host|Connection refused|Connection timed out|timed out|Failed to connect|Network is unreachable|Could not read from remote repository|unable to access|Connection reset|Connection closed|Broken pipe/i.test(line)) return "connection";
	return undefined;
}
/** A refusal of a remote git could not reach: `reach` names the class. */
const unreached = (text: string, line: string) => Object.assign(refusal(text), { reach: reachClass(line) });
/** git's settings for the mirror: no commit-graph, multi-pack-index, or automatic gc is read or written, so nothing but the objects the fetch hashed itself decides the answer. */
const MIRROR_FLAGS = ["-c", "core.commitGraph=false", "-c", "fetch.writeCommitGraph=false", "-c", "gc.auto=0", "-c", "maintenance.auto=false", "-c", "core.multiPackIndex=false"];
/**
 * What the fetch does not trust (RR2-F001): every object is checked as it comes in, and a pack is always kept (`unpackLimit=1`), so the mirror holds no loose object and the check below can refuse any. No proxy and a certificate check, whatever the global settings say.
 */
const FETCH_FLAGS = ["-c", "transfer.fsckObjects=true", "-c", "fetch.fsckObjects=true", "-c", "fetch.unpackLimit=1", "-c", "transfer.unpackLimit=1"];
const REMOTE_FLAGS = ["-c", "http.proxy=", "-c", "http.sslVerify=true"];
/**
 * ssh for the fetch (RR2-F002): no user configuration (`-F /dev/null`: the train writes `~/.ssh/config`), the known_hosts file the server wrote itself and no other, a host key that must match, no prompt, no proxy, and only the identity files of the user (and the agent keys that match
 * them). The agent and the key files stay reachable by the train: the identity is the user's and the check needs it. `route`: what the user's configuration said of the remote's host when the remote was read (issue #29).
 */
export function sshCommand(knownHosts: string, route?: SshRoute): string {
	const nul = process.platform === "win32" ? "NUL" : "/dev/null";
	const word = (v: string) => (/^[\w./:@+=,-]+$/.test(v) ? v : `'${v.replace(/'/g, `'\\''`)}'`);
	return ["ssh", "-F", nul, "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", word(`UserKnownHostsFile=${knownHosts}`), "-o", `GlobalKnownHostsFile=${nul}`, "-o", "ProxyCommand=none", "-o", "ProxyJump=none", "-o", "IdentitiesOnly=yes", ...(route ? routeOptions(route).flatMap((v) => ["-o", word(v)]) : [])].join(" ");
}

type Kind = "dir" | "file" | "link" | "other" | "none";
const kindOf = (path: string): Kind => { try { const st = lstatSync(path); return st.isSymbolicLink() ? "link" : st.isDirectory() ? "dir" : st.isFile() ? "file" : "other"; } catch { return "none"; } };
const entries = (path: string): string[] => { try { return readdirSync(path).sort(); } catch { return []; } };
const filesUnder = (dir: string, prefix = ""): string[] => entries(dir).flatMap((n) => (kindOf(join(dir, n)) === "dir" ? filesUnder(join(dir, n), `${prefix}${n}/`) : [`${prefix}${n}`]));
/** The settings `git init --bare` writes into a config, and nothing else: a train that wrote one first (a `url.*.insteadOf`, an `include`, a `core.sshCommand`) is seen at once, with no earlier copy to compare to. */
const INIT_KEYS = new Set(["repositoryformatversion", "filemode", "bare", "logallrefupdates", "ignorecase", "precomposeunicode", "symlinks"]);
function strangeConfig(text: string): string | undefined {
	let core = false;
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line) continue;
		if (/^\[core\]$/i.test(line)) { core = true; continue; }
		const m = /^([A-Za-z]+)\s*=\s*(\S+)$/.exec(line);
		if (!core || !m || !INIT_KEYS.has(m[1]!.toLowerCase()) || (m[1]!.toLowerCase() === "repositoryformatversion" && m[2] !== "0") || (m[1]!.toLowerCase() === "bare" && m[2] !== "true")) return line.slice(0, 60);
	}
	return core ? undefined : "no [core]";
}
const PACK_FILE = /^pack-[0-9a-f]{40,64}\.(?:pack|idx|rev)$/;
interface Look1 { refs: string; config: string; head: string; packs: string }
/**
 * What the mirror the server made may hold at each stage of a check (RR2-F001): after `init` nothing but HEAD, config, the empty `objects/info` and `objects/pack`, and `refs`; after the fetch the same plus FETCH_HEAD, the one pack git wrote (its `.pack` and `.idx`), and
 * the one ref `refs/sb/base/<code>`; never an alternates file, a hooks folder, a loose object, `commondir`, `shallow`, a link, or a config or HEAD that is not byte for byte what it was. `before` is the earlier stage's look. Returns what was found wrong, and the look.
 */
function inspectMirror(dir: string, code: string, stage: "init" | "fetch" | "check", before?: Look1): { problems: string[]; look?: Look1 } {
	if (kindOf(dir) !== "dir") return { problems: ["the folder itself"] };
	const bad: string[] = [];
	const top = new Set(["HEAD", "config", "objects", "refs", ...(stage === "init" ? [] : ["FETCH_HEAD"])]);
	for (const n of entries(dir)) if (!top.has(n)) bad.push(n);
	for (const n of ["HEAD", "config"]) if (kindOf(join(dir, n)) !== "file") bad.push(n);
	const objects = join(dir, "objects");
	if (kindOf(objects) !== "dir") bad.push("objects");
	for (const n of entries(objects)) if (n !== "info" && n !== "pack") bad.push(`objects/${n}`);
	if (kindOf(join(objects, "info")) !== "dir") bad.push("objects/info");
	for (const n of entries(join(objects, "info"))) bad.push(`objects/info/${n}`);
	const packDir = join(objects, "pack");
	if (kindOf(packDir) !== "dir") bad.push("objects/pack");
	const packs = entries(packDir);
	for (const n of packs) if (!PACK_FILE.test(n) || kindOf(join(packDir, n)) !== "file") bad.push(`objects/pack/${n}`);
	const names = packs.filter((n) => n.endsWith(".pack"));
	for (const n of names) if (!packs.includes(n.replace(/\.pack$/, ".idx"))) bad.push(`objects/pack/${n} (no index)`);
	if (stage === "init" ? packs.length : names.length !== 1) bad.push(stage === "init" ? "objects/pack (not empty)" : `objects/pack (the fetch of one branch writes one pack, found ${names.length})`);
	const refs = join(dir, "refs");
	if (kindOf(refs) !== "dir") bad.push("refs");
	const refFiles = kindOf(refs) === "dir" ? filesUnder(refs) : [];
	const wanted = stage === "init" ? [] : [`sb/base/${code}`];
	for (const f of refFiles) if (!wanted.includes(f)) bad.push(`refs/${f}`);
	if (stage !== "init" && !refFiles.includes(wanted[0]!)) bad.push(`refs/${wanted[0]} (missing)`);
	if (bad.length) return { problems: bad };
	if (stage === "init") {
		const odd = strangeConfig(readFileSync(join(dir, "config"), "utf8"));
		if (odd) return { problems: [`config: ${odd}`] };
		if (!/^ref: refs\/heads\/[A-Za-z0-9._/-]+\r?\n?$/.test(readFileSync(join(dir, "HEAD"), "utf8"))) return { problems: ["HEAD"] };
	}
	const refValue = refFiles.length ? refFiles.map((f) => readFileSync(join(refs, f), "latin1")).join("|") : "";
	const look: Look1 = { refs: refValue, config: readFileSync(join(dir, "config")).toString("latin1"), head: readFileSync(join(dir, "HEAD")).toString("latin1"), packs: packs.map((n) => `${n}:${lstatSync(join(packDir, n)).size}`).join(",") };
	if (before) {
		if (look.config !== before.config) bad.push("config (changed)");
		if (look.head !== before.head) bad.push("HEAD (changed)");
		if (stage === "check" && look.refs !== before.refs) bad.push("refs (changed)");
		if (stage === "check" && look.packs !== before.packs) bad.push("objects/pack (changed)");
	}
	return { problems: bad, look };
}

/** What of the mirror's config and HEAD differs from the look taken after its init (a file that cannot be read differs). */
function mirrorMoved(dir: string, look: Look1 | undefined): string[] {
	const read = (name: string) => { try { return readFileSync(join(dir, name)).toString("latin1"); } catch { return undefined; } };
	return look ? [...(read("config") !== look.config ? ["config (changed)"] : []), ...(read("HEAD") !== look.head ? ["HEAD (changed)"] : [])] : ["config (no look)"];
}

/**
 * The base's branch of a remote, fetched for one check and removed after it: the steps the comment of `landed` gives, which the check at `received` shares. `answer` gets git in the mirror and the tip `ls-remote` read; the mirror is inspected once more after it
 * answered. `key` names the mirror's one ref, and `state` the state the refusals speak of.
 */
export async function withBase<T>(d: BookDeps, o: { project: string; url: string; base: string; key: string; state: "landed" | "received"; /** The remote in the refusals' words (`remoteWord`). */ remote: string; /** Where ssh goes for `url`, as read with it. */ route?: SshRoute }, answer: (git: (...args: string[]) => Promise<string>, tip: string) => Promise<T>): Promise<T> {
	const { project, url, base, key: code, state, remote } = o;
	let work: string | undefined, mirror = "", hosts = "";
	try {
		mkdirSync(d.dir, { recursive: true, mode: 0o700 });
		work = mkdtempSync(join(d.dir, "cars-mirror-"));
		mirror = join(work, "repo");
		mkdirSync(mirror, { mode: 0o700 });
		hosts = join(work, "known_hosts");
		writeFileSync(hosts, d.knownHosts ?? "", { flag: "wx", mode: 0o600 });
	} catch (error) {
		dropMirror(d, work);
		throw refusal(`sb: the server's mirror for project ${project} cannot be made: ${firstLine(error)}`);
	}
	const env = { GIT_SSH_COMMAND: sshCommand(hosts, o.route), GIT_ALLOW_PROTOCOL: "https:ssh" };
	const ref = `refs/heads/${base}`, mine = `refs/sb/base/${code}`;
	const tampered = (problems: string[]) => refusal(`sb: the mirror the server made for this check was written to by something else (${problems.slice(0, 4).join(", ")}); ${state} is not accepted from it. Check again`);
	try {
		// The tip, from no repository: git reads no repository configuration there.
		let listed: string;
		try { listed = await d.git(parse(d.dir).root, [...REMOTE_FLAGS, "ls-remote", "--exit-code", "--", url, ref], env); } catch (error) { const line = firstLine(error); throw unreached(`sb: git ls-remote of ${base} from ${remote} failed: ${line}`, line); }
		const tip = listed.split("\n").map((l) => l.split("\t")).find(([, name]) => name === ref)?.[0];
		if (!tip || !/^[0-9a-f]{40,64}$/.test(tip)) throw refusal(`sb: ${remote} lists no branch ${base}`);
		try { await d.git(mirror, ["init", "--bare", "-q", "--template=", "."]); } catch (error) { throw refusal(`sb: the server's mirror for project ${project} cannot be made: ${firstLine(error)}`); }
		const inMirror = (...args: string[]) => d.git(mirror, ["--git-dir", mirror, ...MIRROR_FLAGS, ...args], env);
		const fresh = inspectMirror(mirror, code, "init");
		if (fresh.problems.length) throw tampered(fresh.problems);
		try { await inMirror(...REMOTE_FLAGS, ...FETCH_FLAGS, "fetch", "--no-tags", "--no-recurse-submodules", "--", url, `+${ref}:${mine}`); } catch (error) {
			const line = firstLine(error);
			// A fetch that failed as unreachable may have been made to fail by a rewritten mirror (an `insteadOf` in its config): that is a tampered mirror, refused, not a remote out of reach (R0772-F001).
			if (reachClass(line)) { const moved = mirrorMoved(mirror, fresh.look); if (moved.length) throw tampered(moved); }
			throw unreached(`sb: git fetch of ${base} from ${remote} failed: ${line}`, line);
		}
		const fetched = inspectMirror(mirror, code, "fetch", fresh.look);
		if (fetched.problems.length) throw tampered(fetched.problems);
		const got = (await inMirror("rev-parse", "--verify", "-q", mine)).trim();
		if (got !== tip) throw refusal(`sb: the fetch brought ${got.slice(0, 12)} as the tip of ${base}, but ls-remote read ${tip.slice(0, 12)} (the branch moved between the two, or the fetch was served from another repository); ${state} is not accepted. Check again`);
		const out = await answer(inMirror, tip);
		const after = inspectMirror(mirror, code, "check", fetched.look);
		if (after.problems.length) throw tampered(after.problems);
		return out;
	} finally { dropMirror(d, work); }
}
/** Removes the mirror this server made. `rmSync` unlinks a symlink where the folder was, it never follows one out. */
function dropMirror(d: BookDeps, mirror: string | undefined): void {
	if (!mirror) return;
	// A train writing into the folder while it goes can make the removal fail (ENOTEMPTY, EBUSY): a few tries with a short wait, then `cars-mirror-left` (RR3-F003).
	let last: unknown;
	for (let i = 0; i < 5; i++) {
		try { rmSync(mirror, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 }); return; } catch (error) { last = error; }
	}
	d.log?.("cars-mirror-left", { folder: mirror, error: (last as Error).message.slice(0, 200) });
}
