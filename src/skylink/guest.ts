import { spawn } from "node:child_process";
import { execFileSyncExe, resolveExe } from "../exe.mjs";
import { existsSync, mkdirSync, readdirSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { type Check, header, load, name, save } from "./protocol.ts";

// All access to git data, dependencies, and files left by the check is by the guest, never the runner.
export async function guest() {
	const q: Check = JSON.parse(await header(process.stdin));
	const root = resolve("repositories"), cwd = join(root, q.cache), marker = join(cwd, ".git", "skylink-install.json");
	if (q.trial) {
		await run(["git", "--version"], process.cwd());
		return { code: 0 };
	}
	if (q.fresh) rmSync(cwd, { recursive: true, force: true });
	mkdirSync(cwd, { recursive: true });
	const git = (...args: string[]) => run(["git", "-c", "core.hooksPath=/dev/null", ...args], cwd);
	await git("init", "-q");
	if (q.bytes) {
		const file = join(cwd, ".git", `${q.run}.bundle`);
		try {
			for await (const chunk of process.stdin) writeFileSync(file, chunk, { flag: "a" });
			await git("fetch", "-q", "--no-tags", file, "HEAD");
		} finally { rmSync(file, { force: true }); }
	}
	await git("checkout", "-qf", "--detach", q.sha);
	await git("clean", "-ffd");
	// Keep individual install outputs, not entire ignored directories where a later build may add files.
	const listIgnored = ["ls-files", "--others", "--ignored", "--exclude-standard", "-z"];
	const ignored = () => execFileSyncExe("git", listIgnored, { cwd, maxBuffer: 128 << 20, timeout: 120000, killSignal: "SIGKILL" }).toString().split("\0").filter(Boolean);
	const warm = existsSync(marker), keep = new Set<string>(warm ? load(marker) : []);
	for (const path of ignored()) if (!keep.has(path)) {
		rmSync(join(cwd, path), { recursive: true, force: true });
		for (let d = dirname(join(cwd, path)); d !== cwd; d = dirname(d)) {
			try { rmdirSync(d); } catch { break; }
		}
	}
	if (!warm) {
		if (q.install) await run(q.install, cwd);
		save(marker, ignored());
	}
	process.stdout.write("running\n"); // stdout is the runner's protocol. The program gets stderr only.
	return { code: await run(q.program, cwd, true), sha: q.sha };
}

function run([file, ...args]: string[], cwd: string, check = false) {
	return new Promise<number>((done, fail) => {
		const exe = resolveExe(/[\\/]/.test(file!) ? resolve(cwd, file!) : file!);
		const child = spawn(exe, args, { cwd, stdio: ["ignore", 2, 2] });
		child.once("error", fail);
		child.once("exit", (code, signal) => code !== null && (check || !code) ? done(code) : fail(new Error(`${file}: ${signal ?? code}`)));
	});
}

export function prune() {
	if (existsSync("repositories")) for (const dir of readdirSync("repositories")) if (name(dir)) rmSync(join("repositories", dir), { recursive: true, force: true });
}
