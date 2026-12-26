import { spawn } from "node:child_process";
import { closeSync, existsSync, lstatSync, openSync, rmdirSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { guest, prune } from "./guest.ts";
import { closed, manage, pair } from "./owner.ts";
import { name, version } from "./protocol.ts";
import { serve } from "./runner.ts";

const [op, flag, as] = process.argv.slice(2);
process.umask(0o077);
if (op === "guest") process.stdout.write(JSON.stringify(await guest()));
else if (op === "prune") prune();
else {
	const root = join(homedir(), ".skylink"), info = lstatSync(root);
	if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o022)) throw new Error("unsafe Skylink directory");
	process.chdir(root);
	if (op === "serve") {
		const { DatabaseSync } = await import("node:sqlite");
		const db = new DatabaseSync("runner.lock");
		// Only one writer can reserve the lock. EXCLUSIVE would also need all readers gone,
		// so two simultaneous candidates can both lose while upgrading their read locks.
		try { db.exec("BEGIN IMMEDIATE"); } catch (e) {
			if ((e as { errcode?: number }).errcode !== 5) throw e; // SQLITE_BUSY: another runner won
			process.exit(0);
		}
		const release = () => { if (db.isOpen) db.close(); };
		process.on("exit", release);
		serve(release);
	} else if (op === "pair" && flag && as) await pair(flag, as);
	else if (op === "grants" || op === "grant" || op === "revoke") manage(process.argv.slice(2));
	else if (op === "link" && flag === "--as" && name(as)) {
		const socket = await connect();
		socket.write(`${as} `);
		process.stdin.pipe(socket); socket.pipe(process.stdout);
		process.stdout.on("error", () => socket.destroy());
	} else if (op === "uninstall" && existsSync("box.json")) {
		const socket = await connect();
		socket.end(`${"-".repeat(32)} ${JSON.stringify({ v: version, op: "remove", stop: flag === "--stop" })}\n`);
		let text = ""; for await (const chunk of socket) text += chunk;
		const result = JSON.parse(text);
		if (result.error) throw new Error(result.error);
		process.chdir("..");
		try { rmdirSync(root); } catch (e) { const { code } = e as NodeJS.ErrnoException; if (code !== "ENOTEMPTY" && !(closed && code === "EACCES")) throw e; }
	} else throw new Error("unknown command or missing Skylink installation");
}

async function connect(): Promise<Socket> {
	for (let attempt = 0; attempt < 300; attempt++) {
		const socket = await new Promise<Socket | undefined>(done => {
			const s = createConnection("runner.sock", () => done(s));
			s.on("error", () => done(undefined));
		});
		if (socket) return socket;
		if (!attempt) {
			const log = openSync("runner.log", "a");
			try {
				spawn(process.execPath, [process.argv[1]!, "serve"], { env: { HOME: homedir(), PATH: "/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin" }, stdio: ["ignore", log, log], detached: true }).unref();
			} finally { closeSync(log); }
		}
		await delay(50);
	}
	throw new Error("runner not responding");
}
