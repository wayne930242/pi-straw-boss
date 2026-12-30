import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { hosts, request, start, UnconfirmedStop } from "./client.ts";
import type { IO } from "./install.ts";
import { argv, hash, id, limit, name, save, setupDefault } from "./protocol.ts";
import { local, projectFor, reason, records } from "./project.ts";

export interface Result { code: number; sha: string; compare: boolean; local(code: number): Promise<void> }
export interface Trip { host: string; run(cap: number, signal: AbortSignal): Promise<Result | undefined> }

/** Match the actual git directory, not a session's display name, remote URL, or a basename shared by another checkout. */
export async function prepare(io: IO, program: string[], fresh: boolean): Promise<Trip | undefined> {
	try {
		const { project, git, common, command, checkInputs } = await projectFor(io, program);
		if (!project.lockfile || (project.install !== undefined && !argv(project.install))) return local(io, "invalid lockfile or install command");
		const host = hosts(io.stateDir).find(h => h.host === project.host);
		if (!host?.ready || !name(host.box)) return local(io, "host not paired or trial not complete");
		const { group, trials, block } = records(io, common, host.box, command);
		if (existsSync(block)) return local(io, "disabled after a mismatch; use skylink reset COMMAND");
		await checkInputs();
		const sha = await git("rev-parse", "HEAD"), clean = async () => !(await git("status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none")) && await git("rev-parse", "HEAD") === sha;
		if (!/^[a-f0-9]{40}$/.test(sha) || !await clean()) return local(io, "checkout dirty or unsupported commit");
		const lock = await git("rev-parse", "--verify", `${sha}:${project.lockfile}`);
		const cache = hash(JSON.stringify([group, lock, project.install])).slice(0, 32);
		return { host: host.host, async run(cap, signal) {
			const run = id(), file = join(trials, `${run}.bundle`);
			try {
				const hello = await request(io, host, { op: "hello" }, undefined, signal);
				if (!hello.grants?.lend || hello.busy || existsSync(block)) return local(io, hello.busy ?? "lending or command disabled");
				const known = !fresh && (await request(io, host, { op: "base", cache }, undefined, signal)).base;
				const base = known && /^[a-f0-9]{40}$/.test(known) && await git("merge-base", "--is-ancestor", known, sha).then(() => true, () => false) ? known : undefined;
				if (base !== sha) {
					await git("bundle", "create", file, "HEAD", ...(base ? [`^${base}`] : []));
					if (await git("bundle", "list-heads", file) !== `${sha} HEAD` || statSync(file).size > limit) return local(io, "bundle changed or exceeds 512 MiB");
				}
				if (signal.aborted || !await clean()) return local(io, "cancelled or checkout changed");
				const compare = readdirSync(trials).filter(name).length < 10;
				const q = { run, cache, program, install: project.install, fresh, sha, cap, setupMs: project.setupMs ?? setupDefault, bytes: base === sha ? 0 : statSync(file).size };
				io.err(`skylink: ${host.host} ${run} ${sha}\n`);
				const result = await start(io, host, q, q.bytes ? file : undefined, signal);
				const code = result.code;
				if (signal.aborted || result.sha !== sha || typeof result.output !== "string" || typeof code !== "number" || !Number.isInteger(code) || code < 0 || code > 255) return local(io, "cancelled or invalid result");
				io.out(result.output);
				io.err(`skylink: ran on ${host.host} at ${sha}, exit ${code}${compare ? "; comparing locally" : ""}\n`);
				return { code, sha, compare, async local(local) {
					if (code !== local) {
						save(block, { sha, code, local });
						io.err(`skylink: ${host.host} exit ${code}, local exit ${local}; disabled for ${JSON.stringify(program)}\n`);
					} else if (await clean()) save(join(trials, run), { sha, code });
				} };
			} catch (e) {
				if (e instanceof UnconfirmedStop) throw e;
				return local(io, reason(e));
			} finally { try { rmSync(file, { force: true }); } catch (e) { io.err(`skylink: cleanup: ${reason(e)}\n`); } }
		} };
	} catch (e) { return local(io, reason(e)); }
}
