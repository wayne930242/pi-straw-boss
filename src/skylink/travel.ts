import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { hosts, request, start } from "./client.ts";
import { folder, type IO } from "./install.ts";
import { argv, hash, id, limit, load, name, save } from "./protocol.ts";

interface Project { root: string; host: string; lockfile: string; commands: string[][]; install?: string[] }
export interface Result { code: number; sha: string; compare: boolean; local(code: number): Promise<void> }
export interface Trip { run(cap: number, signal: AbortSignal): Promise<Result | undefined> }

/** Match the actual git directory, not a session's display name, remote URL, or a basename shared by another checkout. */
export async function prepare(io: IO, program: string[], fresh: boolean): Promise<Trip | undefined> {
	try {
		const cwd = realpathSync(io.cwd ?? process.cwd());
		const projects: Project[] = load(join(io.stateDir, "config.json")).skylink.projects;
		const project = projects.find(p => p.root === cwd && p.commands.some(c => argv(c) && JSON.stringify(c) === JSON.stringify(program)));
		if (!project || !project.lockfile || (project.install !== undefined && !argv(project.install))) return;
		const host = hosts(io.stateDir).find(h => h.host === project.host);
		if (!host?.ready || !name(host.box)) return;
		const git = async (...args: string[]) => (await promisify(execFile)("git", args, {
			cwd, env: { HOME: io.env.HOME, PATH: io.env.PATH, GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
			timeout: 120000, killSignal: "SIGKILL", encoding: "utf8",
		})).stdout.trim();
		if (await git("rev-parse", "--show-prefix")) return;
		const common = realpathSync(await git("rev-parse", "--path-format=absolute", "--git-common-dir"));
		const group = hash(JSON.stringify([host.box, common])), trials = join(folder(io), group), block = join(trials, `blocked-${hash(JSON.stringify(program))}`);
		if (existsSync(block)) return;
		const sha = await git("rev-parse", "HEAD"), clean = async () => !(await git("status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none")) && await git("rev-parse", "HEAD") === sha;
		if (!/^[a-f0-9]{40}$/.test(sha) || !await clean()) return;
		const lock = await git("rev-parse", "--verify", `${sha}:${project.lockfile}`);
		const cache = hash(JSON.stringify([group, lock, project.install])).slice(0, 32);
		mkdirSync(trials, { recursive: true, mode: 0o700 });
		return { async run(cap, signal) {
			const run = id(), file = join(trials, `${run}.bundle`);
			try {
				const hello = await request(io, host, { op: "hello" }, undefined, signal);
				if (!hello.grants?.lend || hello.busy || existsSync(block)) return;
				const known = !fresh && (await request(io, host, { op: "base", cache }, undefined, signal)).base;
				const base = known && /^[a-f0-9]{40}$/.test(known) && await git("merge-base", "--is-ancestor", known, sha).then(() => true, () => false) ? known : undefined;
				if (base !== sha) {
					await git("bundle", "create", file, "HEAD", ...(base ? [`^${base}`] : []));
					if (await git("bundle", "list-heads", file) !== `${sha} HEAD` || statSync(file).size > limit) return;
				}
				if (signal.aborted || !await clean()) return;
				const compare = readdirSync(trials).filter(name).length < 10;
				const q = { run, cache, program, install: project.install, fresh, sha, cap, bytes: base === sha ? 0 : statSync(file).size };
				io.err(`skylink: ${host.host} ${run} ${sha}\n`);
				const result = await start(io, host, q, q.bytes ? file : undefined, signal);
				const code = result.code;
				if (signal.aborted || result.sha !== sha || typeof result.output !== "string" || typeof code !== "number" || !Number.isInteger(code) || code < 0 || code > 255 || !await clean()) return;
				io.out(result.output);
				io.err(`skylink: ran on ${host.host} at ${sha}, exit ${code}${compare ? "; comparing locally" : ""}\n`);
				return { code, sha, compare, async local(local) {
					if (code !== local) {
						save(block, { sha, code, local });
						io.err(`skylink: ${host.host} exit ${code}, local exit ${local}; disabled for ${JSON.stringify(program)}\n`);
					} else if (await clean()) save(join(trials, run), { sha, code });
				} };
			} catch (e) { io.err(`skylink: ${(e as Error).message}; keeping local place\n`); return; }
			finally { rmSync(file, { force: true }); }
		} };
	} catch { return; } // unmatched, unreadable, not committed: the ordinary local path
}
