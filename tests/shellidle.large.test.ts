import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, test } from "node:test";
import { readTtys, runningOn } from "../src/shellidle.ts";

// The rule for an idle terminal (src/shellidle.ts) on shells of this machine, each in a terminal python3 makes for it: what a table of readings cannot say is whether the reading itself is right on this system.

const home = mkdtempSync(join(tmpdir(), "psb-idle-"));
after(() => rmSync(home, { recursive: true, force: true }));
/** A shell in a terminal of its own: it says the shell's pid, then types what it is told. */
const PTY = String.raw`
import os, pty, sys, threading
pid, fd = pty.fork()
if pid == 0:
    os.chdir(sys.argv[2]); os.execve(sys.argv[1], ["-" + os.path.basename(sys.argv[1]), "-i"], {"HOME": sys.argv[2], "PATH": "/usr/bin:/bin", "TERM": "xterm-256color", "PS1": "$ ", "BASH_SILENCE_DEPRECATION_WARNING": "1"})
def drain():
    try:
        while os.read(fd, 65536): pass
    except OSError: pass
threading.Thread(target=drain, daemon=True).start()
print(pid, flush=True)
for line in sys.stdin: os.write(fd, line.rstrip("\n").encode().decode("unicode_escape").encode())
`;
const python = process.platform !== "win32" && spawnSync("python3", ["-c", "import pty"]).status === 0;
/** What is typed, one after the other, and what runs then: a program's name, nothing, the shell itself, or anything at all. */
const CASES: [name: string, typed: string[], runs: string | undefined][] = [
	["at its prompt", [], undefined], ["a text not sent", ["echo hello"], undefined], ["after a command", ["ls\\r"], undefined],
	["a program in front", ["sleep 780\\r"], "sleep"], ["in the background", ["sleep 781 &\\r"], "sleep"], ["stopped", ["sleep 782\\r", "\\x1a"], "sleep"], ["disowned", ["sleep 783 & disown\\r"], "sleep"],
	["an orphan of a subshell", ["(sleep 784 &)\\r"], "sleep"], ["an orphan with nohup", ["(nohup sleep 785 >/dev/null 2>&1 &)\\r"], "sleep"],
	["exec", ["exec sleep 786\\r"], "sleep"], ["a loop of the shell's own", ["while :; do :; done\\r"], "itself"], ["read", ["read x\\r"], "itself"], ["a question that takes one key, as a sourced script asks", ["ONE_KEY\\r"], "itself"], ["a loop let go, with no helper of the prompt there", ["(while :; do :; done &)\\r"], "itself"],
	["a shell in the shell", ["/bin/sh\\r"], "anything"],
];
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

for (const sh of ["/bin/zsh", "/bin/bash"].filter((file) => existsSync(file))) for (const [name, typed, runs] of CASES) test(`${sh}: ${name}`, { skip: !python && "no python3 with a pty here" }, async (t) => {
	const child = spawn("python3", ["-c", PTY, sh, home], { stdio: ["pipe", "pipe", "inherit"] }), pid = Number((await createInterface(child.stdout)[Symbol.asyncIterator]().next()).value);
	const read = () => readTtys([pid], 20_000);
	t.after(async () => {
		const r = await read(), tty = r?.procs.find((p) => p.pid === pid)?.tty;
		for (const p of r?.procs.filter((x) => x.tty === tty) ?? []) try { process.kill(p.pid, "SIGKILL"); } catch { /* it has ended */ }
		child.kill("SIGKILL");
	});
	/** Read until `ok`, twice in a row: a state that only passes by is not the one meant. */
	const settles = async (ok: (what: string | undefined) => boolean, what: string) => {
		let last: string | undefined = "never read";
		for (let good = 0, i = 0; i < 150; i++, await pause(100)) if (!ok((last = runningOn(pid, await read())))) good = 0; else if (++good === 2) return;
		assert.fail(`${what}: ${last === undefined ? "idle" : JSON.stringify(last)}`);
	};
	await settles((x) => x === undefined, "its prompt");
	for (const [i, keys] of typed.entries()) {
		child.stdin.write(`${keys.replace("ONE_KEY", sh.endsWith("zsh") ? "read -k1" : "read -n1")}\n`);
		if (i < typed.length - 1) await settles((x) => x === "sleep", "before the last key");
	}
	if (typed.length && runs === undefined) await pause(300);
	await settles((x) => (runs === "itself" ? x === sh.slice(5) : runs === "anything" ? Boolean(x) : x === runs), name);
});
