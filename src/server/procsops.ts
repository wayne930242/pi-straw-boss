import { join } from "node:path";
import { homedir } from "node:os";
import type { HerdrRun } from "../herdr.ts";
import type { ReadProcesses } from "../terminal/process-facts.ts";
import { panes as herdrPanes, workspaces as herdrWorkspaces } from "../herdr.ts";
import type { HerdrEvents } from "../server-watch.ts";
import { inTestRun } from "./testguard.ts";
import { createProcs, type Procs, type ProcsDeps, ProcsRefusal, protectedSet, SLOW_TICK_MS } from "./procs.ts";
import { slotUseWatch } from "./slotuse.ts";
import { asleepTell, type AsleepDeps } from "./heavyasleep.ts";
import { heavyDirOf, heavyLook, openTable } from "../heavyslots.ts";
import { lockDirOf } from "./trainlock.ts";
import type { Reply, Request } from "./socket.ts";
import type { CostMeter } from "./costmeter.ts";

// The server's side of the owner registry (procs.ts): the control-socket commands and the wiring of the registry to Herdr's events and a timer. Kept out of main.ts.

const str = (value: unknown, max = 4096) => (typeof value === "string" && value.length > 0 && value.length <= max ? value : undefined);
const refusal = (error: unknown): Reply => ({ ok: false, error: (error as Error).message });
const phrase = (value: unknown) => String(value instanceof Error ? value.message : value).replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim().slice(0, 300);

/** A worker's pi says hello, beats, and says bye; `procs-list` and `procs-reap` are the CLI's. Undefined for a command that is not the registry's. */
export function procsReply(reg: Procs | undefined, request: Request): Promise<Reply> | undefined {
	if (typeof request.cmd !== "string" || !request.cmd.startsWith("procs-")) return undefined;
	if (!reg) return Promise.resolve({ ok: false, error: "the server is still starting" });
	switch (request.cmd) {
		case "procs-hello":
			return reg.hello({ pid: Number(request.pid), id: str(request.id, 64), started: str(request.started, 64), birth: str(request.birth, 64), subagentId: str(request.subagentId), role: request.role === "train" ? "train" : undefined, sessionFile: str(request.sessionFile), pane: str(request.pane), terminal: str(request.terminal), cwd: str(request.cwd) }).then((r) => ({ ok: true, ...r }), (error: unknown) => (error instanceof ProcsRefusal ? { ok: false, error: error.message, refused: true } : refusal(error)));
		case "procs-beat":
			return Promise.resolve({ ok: true, known: reg.beat(String(request.id)) });
		case "procs-bye":
			return Promise.resolve({ ok: true, known: reg.bye(String(request.id)) });
		case "procs-list":
			return Promise.resolve({ ok: true, owners: reg.list() });
		case "procs-reap": {
			const owner = str(request.owner, 64), checkout = str(request.checkout);
			if ((owner === undefined) === (checkout === undefined) || request.caller !== undefined) return Promise.resolve({ ok: false, error: "procs-reap needs an owner or a checkout, not both, and no caller (a pane close's reap is procs-reap-bounded)" });
			return (owner ? reg.reapOwner(owner) : reg.reapCheckout(checkout!)).then((r) => ({ ok: true, ...r }), (error: unknown) => (error instanceof ProcsRefusal ? { ok: false, error: error.message, refused: true } : refusal(error)));
		}
		case "procs-reap-bounded": {
			// A pane close's bounded checkout reap (procs.ts `reapCheckout`), which spares the caller it names. A command of its own: a server older than it answers `unknown command` and never runs the unbounded reap in its place (kit2-F003).
			const checkout = str(request.checkout), caller = request.caller as { pid?: unknown; started?: unknown; birth?: unknown } | undefined, started = str(caller?.started, 64), birth = str(caller?.birth, 64);
			if (!checkout || typeof caller?.pid !== "number" || !Number.isSafeInteger(caller.pid) || caller.pid <= 1 || !started || request.owner !== undefined) return Promise.resolve({ ok: false, error: "procs-reap-bounded needs a checkout and its caller { pid, started }" });
			return reg.reapCheckout(checkout, { caller: { pid: caller.pid, started, ...(birth ? { birth } : {}) } }).then((r) => ({ ok: true, ...r }), (error: unknown) => (error instanceof ProcsRefusal ? { ok: false, error: error.message, refused: true } : refusal(error)));
		}
		default:
			return Promise.resolve({ ok: false, error: `unknown command ${request.cmd}` });
	}
}

export interface StartProcs {
	dir: string;
	stateDir: string;
	env: NodeJS.ProcessEnv;
	pid: number;
	platform: NodeJS.Platform;
	now(): number;
	log(event: string, facts: Record<string, number | string | boolean>): void;
	run: HerdrRun;
	readProcesses?: ReadProcesses;
	events: HerdrEvents;
	/** The stall watch (stallops.ts), which samples the table of each tick. */
	watch?: ProcsDeps["watch"];
	/** The primary server's: it measures the heavy slots' use from the table of each tick too (slotuse.ts). */
	primary?: boolean;
	/** One message to a live session: a heavy slot's holder that sleeps is told so (heavyasleep.ts). */
	heavyTell?: AsleepDeps;
	/** The seams of a test (the process table, the kill sequence, the tick); the registry reads no table of this machine in a test run unless the test gives one. */
	over?: Partial<ProcsDeps> & { tickMs?: number };
	stops: (() => void)[];
	/** Times each tick for the server's cost line (costmeter.ts). */
	meter?: Pick<CostMeter, "run">;
	/** The server is leaving or restarting: no timer starts. */
	leaving(): boolean;
}

/**
 * The registry of this server: its own Herdr subscription (apart from the tower service's), the first tick, and the tick timer. A subscription that throws is one `procs` error line and the server goes on
 * (the pid-gone tick still ends owners); nothing here is fatal to the start.
 */
export function startProcs(o: StartProcs): Procs {
	const error = (e: unknown) => o.log("error", { code: "procs", text: phrase(e) });
	const quiet: Partial<ProcsDeps> = inTestRun() && !o.over?.read ? { read: async () => [], startOf: () => undefined } : {};
	const heavy = heavyDirOf(lockDirOf(o.stateDir)), slots = openTable({ dir: heavy, slots: () => ({ total: 0, inForce: 0, level: "green" }) });
	const watch = slotUseWatch({ stateDir: o.stateDir, dir: heavy, holders: () => slots.look().holders, now: o.now, every: SLOW_TICK_MS, log: o.log, on: Boolean(o.primary && !quiet.read), also: o.watch, look: () => heavyLook(o.stateDir, o.now()), tell: o.heavyTell && asleepTell(o.heavyTell) });
	const procs = createProcs({
		dir: o.dir, now: o.now, log: o.log, self: [o.pid], platform: o.platform, ...(process.getuid ? { ownUid: process.getuid() } : {}),
		protect: (table) => protectedSet(table, { run: o.run, readProcesses: o.readProcesses, stateDir: o.stateDir, agentDir: o.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"), self: o.pid }),
		panes: () => herdrPanes(o.run),
		workspaces: async () => (await herdrWorkspaces(o.run)).flatMap((w) => (w.worktree?.is_linked_worktree && w.worktree.checkout_path ? [{ workspace_id: w.workspace_id, checkout_path: w.worktree.checkout_path }] : [])),
		...(watch ? { watch } : {}), ...quiet, ...o.over,
	});
	// owners.json is written at the exit: a change that waits for its minute is not lost (S2).
	let next: ReturnType<typeof setTimeout> | undefined;
	o.stops.push(() => (clearTimeout(next), procs.flush()));
	if (o.platform === "win32") return procs;
	try {
		o.stops.push(o.events(["pane.exited", "pane.closed"], (event) => void (event ? procs.paneEvent(event) : procs.tick()).catch(error)));
	} catch (e) {
		error(e);
	}
	// The next tick is set after each one, at the rate its cost allows (10 s, or 30 s after a tick that took over a second, until 10 fast ones: S2).
	const later = () => {
		if (!o.leaving()) next = setTimeout(() => void (o.meter ? o.meter.run("procs-tick", () => procs.tick()) : procs.tick()).catch(error).finally(later), o.over?.tickMs ?? procs.tickMs());
	};
	void procs.start().catch(error).then(later);
	return procs;
}
