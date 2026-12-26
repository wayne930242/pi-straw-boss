import { spawn } from "node:child_process";
import { execFileSyncExe, resolveExe } from "../exe.mjs";
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { packageRoot } from "../server/version.ts";
import { hash, id } from "./protocol.ts";

export interface IO { stateDir: string; env: NodeJS.ProcessEnv; err(s: string): void; out(s: string): void; cwd?: string; /** A test's standalone artifact. */ releaseFile?: string }
export interface Host { host: string; closed: boolean; box: string; ready: boolean }
export const folder = (io: IO) => join(io.stateDir, "skylink");
export const key = (io: IO) => join(folder(io), "identity");
const release = "24.22.1", program = '"$HOME/.skylink/current/bin/node" "$HOME/.skylink/current/skylink.mjs"';
const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

export function ssh(io: IO, args: string[], opts: { tty?: boolean; file?: string; prefix?: string; signal?: AbortSignal; timeout?: number } = {}) {
	return new Promise<string>((done, fail) => {
		const sshPath = resolveExe("ssh", { env: io.env });
		const p = spawn(sshPath, [opts.tty ? "-tt" : "-T", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=10", "-o", "ServerAliveCountMax=2", "-o", "ForwardAgent=no", "-o", "ClearAllForwardings=yes", ...args], {
			env: io.env, stdio: opts.tty ? "inherit" : ["pipe", "pipe", "pipe"], timeout: opts.timeout ?? 150000, killSignal: "SIGKILL", signal: opts.signal,
		});
		let output = "";
		p.stdout?.setEncoding("utf8").on("data", text => { output += text; });
		p.stderr?.setEncoding("utf8").on("data", io.err);
		p.stdin?.on("error", () => {});
		p.once("error", fail);
		const input = opts.file ? createReadStream(opts.file) : undefined;
		if (opts.prefix) p.stdin!.write(opts.prefix);
		if (input) input.on("error", e => { p.kill(); fail(e); }).pipe(p.stdin!); else p.stdin?.end();
		p.once("close", code => { input?.destroy(); if (code === 0) done(output); else fail(new Error(`ssh ended with ${code}`)); });
	});
}
const owner = (h: Host, command: string) => [h.host, `${h.closed ? "sudo -n -Hu skylink " : ""}/bin/sh -c ${quote(`set -eu; cd "$HOME"; ${command}`)}`];
export async function uninstall(io: IO, h: Host, stop: boolean) {
	await ssh(io, owner(h, `if test -f .skylink/current/skylink.mjs; then ${program} uninstall${stop ? " --stop" : ""}; fi`));
	// The runner can purge guest data, never write root's grants. Only this ordinary owner login clears them.
	if (h.closed) await ssh(io, [h.host, "sudo /usr/local/sbin/skylink-grant --clear"], { tty: true });
}

export async function install(io: IO, h: Host) {
	mkdirSync(folder(io), { recursive: true, mode: 0o700 });
	const probe = await ssh(io, owner(h, `command -v git >/dev/null || { echo 'git is required' >&2; exit 1; }
case $(uname) in Linux) getconf GNU_LIBC_VERSION >/dev/null || { echo 'glibc required' >&2; exit 1; };; Darwin) :;; *) echo 'need Linux or macOS' >&2; exit 1;; esac
test ! -L .skylink || { echo 'refusing symlink install' >&2; exit 1; }
printf '%s %s ' "$(uname)" "$(uname -m)"
if test -x .skylink/current/bin/node && test -f .skylink/current/skylink.mjs; then echo installed; else
 df -Pk . | awk 'END {if ($4<19531250 || $4<$2/10) exit 1}' || { echo 'low disk' >&2; exit 1; }; echo new; fi`));
	const [, system, cpu, state] = /^(Linux|Darwin) (x86_64|aarch64|arm64) (new|installed)$/.exec(probe.trim()) ?? [];
	if (!system) throw new Error("expected macOS or glibc Linux on x64 or arm64");
	if (state === "new") await sendRelease(io, h, `${system.toLowerCase()}-${cpu === "x86_64" ? "x64" : "arm64"}`);
	if (!existsSync(key(io))) execFileSyncExe("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "skylink", "-f", key(io)], { env: io.env, stdio: "ignore", timeout: 10000, killSignal: "SIGKILL" });
	const pub = readFileSync(`${key(io)}.pub`, "utf8").split(" ")[1]!;
	if (!/^AAAA[\w+/]{64}$/.test(pub)) throw new Error("bad public key");
	await ssh(io, owner(h, `${program} pair ${pub} ${h.closed ? "closed" : "ordinary"}`), { tty: true });
	if (h.closed) await ssh(io, [h.host, `sudo /usr/local/sbin/skylink-grant ${hash(pub).slice(0, 32)} ${pub} "\${SSH_CONNECTION%% *}"`], { tty: true });
}

async function sendRelease(io: IO, h: Host, target: string) {
	const base = `https://nodejs.org/dist/v${release}/`, archive = `node-v${release}-${target}.tar.gz`;
	const download = async (name: string) => {
		const r = await fetch(base + name, { redirect: "error", signal: AbortSignal.timeout(90000) });
		if (!r.ok) throw new Error(`Node download: ${r.status}`);
		return Buffer.from(await r.arrayBuffer());
	};
	const sums = (await download("SHASUMS256.txt")).toString(), bytes = await download(archive);
	if (!sums.split("\n").includes(`${hash(bytes)}  ${archive}`)) throw new Error("Node checksum mismatch");
	const dir = mkdtempSync(join(folder(io), "release-")), tmp = `.skylink/incoming-${id()}`;
	try {
		writeFileSync(join(dir, "node.tgz"), bytes);
		writeFileSync(join(dir, "skylink.mjs"), readFileSync(io.releaseFile ?? join(packageRoot(), "dist/server/skylink.mjs")));
		const file = join(dir, "release.tar");
		execFileSyncExe("tar", ["-cf", file, "node.tgz", "skylink.mjs"], { env: io.env, cwd: dir, timeout: 30000, killSignal: "SIGKILL" });
		await ssh(io, owner(h, `umask 077; mkdir -p .skylink; mkdir ${tmp}; trap 'rm -rf ${tmp}' EXIT
cat > ${tmp}/release.tar
if command -v sha256sum >/dev/null; then sum=$(sha256sum ${tmp}/release.tar); else sum=$(shasum -a 256 ${tmp}/release.tar); fi
test "\${sum%% *}" = ${hash(readFileSync(file))}
umask 022; chmod 0755 ${tmp}
tar -xf ${tmp}/release.tar -C ${tmp}; tar -xzf ${tmp}/node.tgz -C ${tmp} --strip-components=1
chmod 0644 ${tmp}/skylink.mjs
rm ${tmp}/node.tgz ${tmp}/release.tar; test "$(${tmp}/bin/node -v)" = v${release}
${tmp}/bin/node -e 'try { require("node:fs").renameSync("${tmp}", ".skylink/current") } catch(e) { if(e.code !== "ENOTEMPTY" && e.code !== "EEXIST") throw e }'`), { file });
	} finally { rmSync(dir, { recursive: true, force: true }); }
}
