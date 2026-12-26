import { execFile } from "node:child_process";
import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { folder, type IO } from "./install.ts";
import { argv, hash, load } from "./protocol.ts";

interface Project { root: string; host: string; lockfile: string; commands: string[][]; install?: string[]; setupMs?: number }
export const reason = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0]!.slice(0, 240);
export const local = (io: IO, why: string) => { io.err(`skylink: staying local: ${why}\n`); return undefined; };

/** A checkout root, not a session's project name, remote URL or a path prefix. */
export async function projectFor(io: IO, program: string[], reset = false) {
	const cwd = realpathSync(io.cwd ?? process.cwd());
	const invoke = (dir: string, args: string[], input?: string) => new Promise<string>((done, fail) => {
		const p = execFile("git", args, { cwd: dir, env: { HOME: io.env.HOME, PATH: io.env.PATH, GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
			timeout: 120000, killSignal: "SIGKILL", encoding: "utf8", maxBuffer: 64 << 20 }, (e, text) => e ? fail(e) : done(text));
		p.stdin?.on("error", () => {}).end(input);
	});
	const git = async (...args: string[]) => (await invoke(cwd, args)).trim();
	const commonOf = async (dir: string) => {
		const [prefix, dirName] = (await invoke(dir, ["rev-parse", "--show-prefix", "--path-format=absolute", "--git-common-dir"])).split("\n");
		if (prefix || !dirName) throw new Error("run from a checkout root");
		return realpathSync(dirName);
	};
	const projects: Project[] = load(join(io.stateDir, "config.json")).skylink?.projects ?? [];
	const common = await commonOf(cwd);
	for (const project of projects) {
		if (!isAbsolute(project.root) || await commonOf(project.root).catch(() => undefined) !== common) continue;
		const commands = project.commands.filter(c => argv(c) && (JSON.stringify(c) === JSON.stringify(program) || (reset && program.length === 1 && c.join(" ") === program[0])));
		if (!commands.length) continue;
		if (commands.length !== 1) throw new Error("ambiguous command; give the exact argument list");
		const command = hash(JSON.stringify(commands[0]));
		const checkInputs = async () => {
			const entries = (await invoke(cwd, ["ls-files", "--stage", "-z"])).split("\0").filter(Boolean);
			if (entries.some(e => e.startsWith("160000 "))) throw new Error("tree contains a gitlink");
			const files = entries.map(e => e.slice(e.indexOf("\t") + 1)).join("\0") + "\0";
			const attrs = await invoke(cwd, ["check-attr", "--cached", "-z", "--stdin", "filter"], files);
			if (attrs.includes("\0filter\0lfs\0")) throw new Error("tree uses Git LFS");
		};
		return { git, common, project, command, checkInputs };
	}
	throw new Error("repository or command not listed");
}

export function records(io: IO, common: string, box: string, command: string) {
	const group = hash(JSON.stringify([box, common])), dir = join(folder(io), group), trials = join(dir, command);
	mkdirSync(trials, { recursive: true, mode: 0o700 });
	return { group, trials, block: join(dir, `blocked-${command}`) };
}
export async function resetCommand(io: IO, program: string[], boxes: { host: string; box: string }[]) {
	const { project, common, command } = await projectFor(io, program, true);
	const host = boxes.find(h => h.host === project.host);
	if (!host?.box) throw new Error("no paired host");
	const { block, trials } = records(io, common, host.box, command);
	rmSync(trials, { recursive: true, force: true }); rmSync(block, { force: true });
	io.out("skylink: reset; the next ten runs compare locally\n");
}
