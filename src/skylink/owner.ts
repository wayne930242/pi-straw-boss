import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { type Grants, hash, id, load, name, save } from "./protocol.ts";

export const closed = userInfo().username === "skylink";
const file = closed ? "/etc/skylink/permissions.json" : "permissions.json";
export function grants(as: string): Grants {
	try {
		if (closed) for (const p of ["/etc/skylink", file]) {
			const s = lstatSync(p);
			if (s.uid !== 0 || s.mode & 0o022 || !(p === file ? s.isFile() : s.isDirectory())) throw new Error("unsafe grants");
		}
		const g = load(file)[as];
		return { connect: g?.connect === true, lend: g?.lend === true, duty: g?.duty === true };
	} catch { return { connect: false, lend: false, duty: false }; }
}

export function manage([op, as, permission, ...extra]: string[]) {
	if (closed) throw new Error("use the root-owned skylink-grant helper on a shared host");
	const map = load(file);
	if (op === "grants" && !as) return console.log(JSON.stringify(map));
	if (!name(as) || !Object.hasOwn(map, as) || (permission !== "connect" && permission !== "lend" && permission !== "duty") || extra.length || (op !== "grant" && op !== "revoke")) {
		throw new Error("usage: skylink grants | grant|revoke PAIRED_ID connect|lend|duty");
	}
	if (op === "grant" && permission === "lend") console.error("Checks can run any code as you, read your files and change these grants.");
	map[as] = { ...grants(as), [permission]: op === "grant" };
	save(file, map); console.log(JSON.stringify(map[as]));
}

// Only the owner's ordinary SSH login can enter here. The forced command does not inspect SSH_ORIGINAL_COMMAND.
export async function pair(key: string, mode: string) {
	if ((mode === "closed") !== closed || !/^AAAA[\w+/]{64}$/.test(key)) throw new Error("wrong account or key");
	const as = hash(key).slice(0, 32);
	if (!existsSync("box.json")) save("box.json", id());
	if (!closed) {
		writeFileSync("current/bin/skylink", '#!/usr/bin/env bash\nset -euo pipefail\nexec "$HOME/.skylink/current/bin/node" "$HOME/.skylink/current/skylink.mjs" "$@"\n', { mode: 0o700 });
		const input = createInterface({ input: process.stdin }), answers = input[Symbol.asyncIterator]();
		const ask = async (q: string) => { process.stderr.write(`${q} [y/N] `); return /^y(es)?$/i.test((await answers.next()).value ?? ""); };
		try {
			const connect = await ask(`Allow ${as} to connect?`);
			const lend = await ask("Allow checks? They can run any code as you, read your files and change these grants.");
			const duty = await ask("Allow remote duty (reserved; grants nothing yet)?");
			save(file, { ...(existsSync(file) ? load(file) : {}), [as]: { connect, lend, duty } });
		} finally { input.close(); }
	}
	const line = `restrict,command=\".skylink/current/bin/node .skylink/current/skylink.mjs link --as ${as}\" ssh-ed25519 ${key} skylink:${as}`;
	keys(line, as);
}

export function keys(line?: string, as?: string) {
	if (closed) return; // on a shared host root's skylink-grant owns the key file
	const dir = join(homedir(), ".ssh"), path = join(dir, "authorized_keys");
	if (!existsSync(path) && !line) return;
	const created = existsSync("keys.json") ? load("keys.json") : { dir: !existsSync(dir), file: !existsSync(path) };
	if (line && !existsSync("keys.json")) save("keys.json", created);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	if (existsSync(path) && !lstatSync(path).isFile()) throw new Error("authorized_keys must be a regular file");
	const old = existsSync(path) ? readFileSync(path, "utf8") : "";
	const kept = old.split(/(?<=\n)/).filter(row => {
		const match = /^restrict,command="\.skylink\/current\/bin\/node \.skylink\/current\/skylink\.mjs link --as ([a-f0-9]{32})" ssh-ed25519 [\w+/]+ skylink:\1$/.exec(row.trimEnd());
		return !match || (as && match[1] !== as);
	}).join("");
	if (!line && !kept && created.file) {
		unlinkSync(path);
		if (created.dir) try { rmdirSync(dir); } catch { /* other keys have since arrived */ }
		return;
	}
	const tmp = `${path}.${id()}`;
	writeFileSync(tmp, kept + (line ? `${kept && !kept.endsWith("\n") ? "\n" : ""}${line}\n` : ""), { flag: "wx", mode: 0o600 });
	renameSync(tmp, path);
}
