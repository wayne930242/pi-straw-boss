import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { folder, type Host, install, type IO, key, ssh, uninstall } from "./install.ts";
import { hash, id, load, name, type Reply, save, setupDefault, version } from "./protocol.ts";
import { setTimeout as sleep } from "node:timers/promises";
import { awakeStep, LATE_MS } from "../server/awake.ts";
import { resetCommand } from "./project.ts";

const valid = (s: string) => /^[a-zA-Z0-9_][\w.@:-]*$/.test(s);
const path = (io: IO, host: string) => join(folder(io), `${hash(host)}.host`);
export function hosts(stateDir: string): Host[] {
	const dir = join(stateDir, "skylink");
	return existsSync(dir) ? readdirSync(dir).filter(s => s.endsWith(".host")).map(s => load(join(dir, s))) : [];
}

class Refused extends Error {}
/** No result and no acknowledgement of the stop: a local retry could overlap the host. */
export class UnconfirmedStop extends Error {}
export async function request(io: IO, h: Host, q: object, file?: string, signal?: AbortSignal, timeout?: number): Promise<Reply> {
	if (!valid(h.host)) throw new Refused("bad host");
	const text = await ssh(io, ["-o", "ControlPath=none", "-o", "BatchMode=yes", "-o", "IdentityAgent=none", "-o", "IdentitiesOnly=yes", "-o", "PreferredAuthentications=publickey", "-i", key(io), ...(h.closed ? ["-l", "skylink"] : []), h.host, "false"], {
		prefix: JSON.stringify({ ...q, v: version, box: h.box }) + "\n", file, signal, timeout,
	});
	if (!text.trim()) throw new Error("connection closed");
	const reply: Reply = JSON.parse(text);
	if (reply.v !== version || !name(reply.box) || (h.box && h.box !== reply.box)) throw new Refused("installation changed; add again");
	if (reply.error) throw new Refused(reply.error);
	return reply;
}

/** Only start once. A lost reply, even the first one, can only lead to follow or stop. */
export async function start(io: IO, h: Host, q: { run: string; cap: number; setupMs?: number }, file?: string, signal?: AbortSignal) {
	const stamp = () => ({ wall: Date.now(), mono: performance.now() });
	const runtime = q.cap + (q.setupMs ?? setupDefault), limit = new AbortController();
	const active = signal ? AbortSignal.any([signal, limit.signal]) : limit.signal;
	let last = stamp(), awake = 0, woke = false, reconnect: number | undefined;
	const tick = () => {
		const now = stamp();
		if (now.wall - last.wall > 1000 + LATE_MS) woke = true;
		awake += awakeStep(last, now, 1000); last = now;
		if (awake >= runtime + 300000) limit.abort();
	};
	const timer = setInterval(tick, 1000);
	try {
		for (let tries = 0; ; tries++) {
			tick(); woke = false;
			// A series of long connections can reset the outage budget, never the lifetime of the run.
			if (limit.signal.aborted) return await request(io, h, { op: "follow", run: q.run }, undefined, signal, 12000);
			const began = awake;
			try {
				return await request(io, h, tries ? { op: "follow", run: q.run } : { op: "start", ...q }, tries ? undefined : file, active, runtime + 30000);
			} catch (e) {
				tick();
				if (tries && awake - began >= 30000) { reconnect = undefined; tries = 0; } // a new outage, still follow the same run
				reconnect ??= awake;
				if (e instanceof Refused || signal?.aborted) throw e;
				if (limit.signal.aborted) continue;
				if (!woke && awake - reconnect >= 300000) throw e;
				io.err(`skylink: reconnecting to ${h.host} for ${q.run}\n`);
				if (!woke) await sleep(Math.min(250 * 2 ** tries, 10000), undefined, { signal });
			}
		}
	} catch (e) {
		if (!(e instanceof Refused)) {
			try { await request(io, h, { op: "stop", run: q.run }, undefined, undefined, 12000); }
			catch { throw new UnconfirmedStop(`could not confirm ${h.host} stopped ${q.run}; not repeating it locally. There is no result: check ${h.host} before you run it again. Your place stands for 15 minutes`); }
		}
		throw e;
	} finally { clearInterval(timer); }
}

export async function runSkylink([op, host, flag, ...rest]: string[], io: IO) {
	if (op === "reset" && host) {
		try { await resetCommand(io, [host, ...(flag !== undefined ? [flag] : []), ...rest], hosts(io.stateDir)); return 0; }
		catch (e) { io.err(`skylink: ${(e as Error).message}\n`); return 1; }
	}
	if (rest.length || (host && !valid(host)) || !(
		(op === "add" && host && (!flag || flag === "--closed")) || (op === "remove" && host && (!flag || flag === "--stop")) || (op === "status" && !flag)
	)) return (io.err("usage: skylink add HOST [--closed] | status [HOST] | remove HOST [--stop] | reset COMMAND [ARG...]\n"), 2);
	try {
		if (op === "add") {
			const h = { host: host!, closed: !!flag, box: "", ready: false };
			await install(io, h);
			save(path(io, h.host), h);
			const hello = await request(io, h, { op: "hello" });
			h.box = hello.box; save(path(io, h.host), h);
			if (hello.grants?.lend) {
				const trial = { trial: true, run: id(), cache: id(), program: ["git", "--version"], bytes: 0, cap: 30000, sha: "0".repeat(40) };
				if ((await start(io, h, trial)).code !== 0) throw new Error("trial failed");
			}
			h.ready = !!hello.grants?.lend; save(path(io, h.host), h);
			io.out(`${JSON.stringify({ ...h, grants: hello.grants })}\n`);
		} else {
			const list = hosts(io.stateDir).filter(h => !host || host === h.host);
			if (host && !list.length) throw new Error("no such host");
			if (op === "remove") {
				await uninstall(io, list[0]!, !!flag);
				rmSync(path(io, host!));
			} else {
				const rows = await Promise.all(list.map(async h => {
					try { const hello = await request(io, h, { op: "hello" }); return { ...h, ...hello, ready: h.ready && !!hello.grants?.lend }; }
					catch (e) { return { ...h, ready: false, error: (e as Error).message }; }
				}));
				io.out(`${JSON.stringify(rows)}\n`);
			}
		}
		return 0;
	} catch (e) { io.err(`skylink: ${(e as Error).message}\n`); return 1; }
}
