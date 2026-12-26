import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type Check, header, name } from "./protocol.ts";

// All access to git data, dependencies, and files left by the check is by the guest, never the runner.
export async function guest() {
	const q: Check = JSON.parse(await header(process.stdin));
	const root = resolve("repositories"), cwd = join(root, q.cache), marker = join(cwd, ".git", "installed");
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
	if (q.install && !existsSync(marker)) {
		await run(q.install, cwd);
		writeFileSync(marker, "");
	}
	return { code: await run(q.program, cwd, true), sha: q.sha };
}

function run([file, ...args]: string[], cwd: string, check = false) {
	return new Promise<number>((done, fail) => {
		const child = spawn(file!, args, { cwd, stdio: ["ignore", 2, 2] });
		child.once("error", fail);
		child.once("exit", (code, signal) => code !== null && (check || !code) ? done(code) : fail(new Error(`${file}: ${signal ?? code}`)));
	});
}

export function prune() {
	if (existsSync("repositories")) for (const dir of readdirSync("repositories")) if (name(dir)) rmSync(join("repositories", dir), { recursive: true, force: true });
}
