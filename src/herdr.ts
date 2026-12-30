import { paneRows, type CoreFacts } from "./sbcore/facts.ts";
import { type HerdrRun, type HerdrApi, type HerdrCall, HerdrError, type Sleep, type Place, type Workspace, type Pane, type HerdrTab, STANDIN_AGENT, STANDIN_SOURCE } from "./herdrmodel.ts";
export * from "./herdrmodel.ts";
import { where } from "./where.ts";
import { execFileExe } from "./exe.mjs";
import { readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { herdrSocket, localEndpoint } from "./endpoint.ts";
export { herdrSocket } from "./endpoint.ts"; // session.ts reads it here, with the rest of Herdr


const TTL_MS = 10 * 60_000;
export const START_MS = 30_000;
const START_ATTEMPTS = 20;

export const herdrRun: HerdrRun = (args, timeoutMs = 5000) =>
	new Promise((resolve, reject) => {
		// `deadline`, not execFile's `timeout`: the call ends by then whatever the CLI does, and a CLI cut off is ended behind it with what it started (exe.mjs; todo #155).
		execFileExe(process.env.HERDR_BIN_PATH || "herdr", args, { deadline: timeoutMs }, (error, stdout, stderr) => {
			// `stderr` is what Herdr itself said (its error code first), apart from the command line the message repeats. `killed` and `signal` say the command was cut off (the timeout) before it ended: what it was doing is unknown.
			if (error) reject(Object.assign(new Error(`herdr ${args.join(" ")} failed: ${stderr.trim() || error.message}`), { stderr: stderr.trim(), code: (error as { code?: unknown }).code, killed: (error as { killed?: unknown }).killed === true, signal: (error as { signal?: unknown }).signal ?? undefined }));
			else resolve(stdout);
		});
	});

// Every herdr reply wraps its payload in `result`.
export async function result(run: HerdrRun, args: string[], timeoutMs?: number) {
	const output = await run(args, timeoutMs);
	try {
		return JSON.parse(output).result;
	} catch {
		throw new Error(`herdr ${args.join(" ")} returned invalid JSON: ${output.slice(0, 200)}`);
	}
}

/** The user's `towerModel` from `config.json` in the state directory, read at each tower start; anything unreadable means pi's default model. */
export function towerModel(stateDir: string, key: "towerModel" | "headModel" = "towerModel"): string | undefined {
	let model: unknown;
	try { model = (JSON.parse(readFileSync(join(stateDir, "config.json"), "utf8")) as Record<string, unknown>)[key]; } catch { /* pi's default */ }
	return typeof model === "string" && model.trim() ? model.trim() : undefined;
}
/** The head tower's model: `headModel` in `config.json`, else the tower model, else pi's default; read at each start. */
export const headModel = (stateDir: string): string | undefined => towerModel(stateDir, "headModel") ?? towerModel(stateDir);

let lastSeq = 0;
/** A `seq` Herdr takes: above the last one this process sent and in the space of Herdr's own pi integration (the clock in microseconds), since Herdr ignores a report or release whose seq is not above the last one it took. */
export const nextSeq = (now = Date.now()) => (lastSeq = Math.max(lastSeq + 1, now * 1000));
/** Reports the stand-in: working, blocked, or idle as server/standin.ts decides (never `done`, which Herdr shows by itself), with a short state as the message. No resume command and no session, so a restart of Herdr never relaunches it. */
export const reportStandin = (api: HerdrApi, paneId: string, message: string, agent: string = STANDIN_AGENT, state: "working" | "blocked" | "idle" = "idle") =>
	api("pane.report_agent", { pane_id: paneId, source: STANDIN_SOURCE, agent, state, message, seq: nextSeq() });
export const releaseStandin = (api: HerdrApi, paneId: string, agent: string = STANDIN_AGENT) => api("pane.release_agent", { pane_id: paneId, source: STANDIN_SOURCE, agent, seq: nextSeq() });

export async function place(run: HerdrRun): Promise<Place> {
	const pane = (await result(run, ["pane", "current"])).pane;
	return { paneId: pane.pane_id, tabId: pane.tab_id, workspaceId: pane.workspace_id, ...(pane.terminal_id ? { terminalId: pane.terminal_id } : {}) };
}


export const workspaces = async (run: HerdrRun): Promise<Workspace[]> => (await result(run, ["workspace", "list"])).workspaces;

/** The tabs of one workspace in Herdr's tab order. */
export const tabs = async (run: HerdrRun, workspace: string): Promise<HerdrTab[]> => (await result(run, ["tab", "list", "--workspace", workspace])).tabs;

export async function panes(run: HerdrRun, workspace?: string): Promise<Pane[] & CoreFacts> {
	return paneRows(await result(run, ["pane", "list", ...(workspace ? ["--workspace", workspace] : [])]));
}

/** The requests that only read: one that times out or whose connection closes before an answer is asked once more, after `RETRY_MS`. Anything else is sent once, since a second send could do it twice (0.77.3: at a load of 30 to 55 about half the first tries failed). */
const READS = new Set(["workspace.list", "pane.list", "tab.list", "pane.current", "pane.get", "pane.read", "pane.process_info", "pane.layout", "session.snapshot"]);
const RETRY_MS = 250;
const RETRIED = new Set(["timeout", "closed"]);
/** A reset, a broken pipe, or a refusal arrives as `error` before `close`, so it fails first as a socket_error: the same loss as a closed connection (R0773-F002). */
const retried = (error: HerdrError) => RETRIED.has(error.code) || (error.code === "socket_error" && /\b(?:ECONNRESET|EPIPE|ECONNREFUSED)\b/.test(error.message));

/** Herdr's socket API: one request on a connection of its own, and for a read (`READS`) one more try after a timeout, a closed connection, or a reset. */
export const herdrCall = (socketPath = herdrSocket()): HerdrCall => {
	const once = callOnce(socketPath);
	return async (method, params, timeoutMs) => {
		try {
			return await once(method, params, timeoutMs);
		} catch (error) {
			if (!READS.has(method) || !(error instanceof HerdrError) || !retried(error)) throw error;
			await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
			return once(method, params, timeoutMs);
		}
	};
};

// Herdr answers one request per connection with one newline-ended frame, which may arrive in pieces (split anywhere, even inside a character).
const callOnce = (socketPath: string): HerdrCall => (method, params, timeoutMs = 5000) =>
	new Promise((resolve, reject) => {
		const socket = createConnection(localEndpoint(socketPath)), text = new StringDecoder("utf8");
		let reply = "";
		const fail = (code: string, message: string) => (clearTimeout(timer), socket.destroy(), reject(new HerdrError(code, `herdr ${method} failed: ${code} ${message}`.trim())));
		// A deadline for the whole answer, not the socket's idle timeout, which every piece of a frame that never ends would renew.
		const timer = setTimeout(() => fail("timeout", `no answer within ${timeoutMs} ms`), timeoutMs);
		socket.on("connect", () => socket.write(`${JSON.stringify({ id: `straw-boss-${Date.now()}`, method, params })}\n`));
		socket.on("data", (chunk) => {
			reply += text.write(chunk);
			if (!reply.includes("\n")) return;
			clearTimeout(timer);
			socket.destroy();
			try {
				const { result, error } = JSON.parse(reply.split("\n")[0]!) as { result?: unknown; error?: { code?: string; message?: string } };
				if (error) fail(error.code ?? "herdr_error", error.message ?? "");
				else if (result === undefined) fail("bad_frame", "reply has no result");
				else resolve(result);
			} catch {
				fail("bad_frame", reply.slice(0, 200));
			}
		});
		socket.on("error", (error) => fail("socket_error", error.message));
		socket.on("close", () => fail("closed", "the connection closed before an answer"));
	});
export const herdrApi = (socketPath?: string): HerdrApi => async (method, params) => void (await herdrCall(socketPath)(method, params));

/** The read-only listings Herdr answers on its socket as the CLI would: the CLI arguments in, the socket request out. */
function listing(args: string[]): { method: string; params: Record<string, unknown> } | undefined {
	const [group, cmd, flag, id, ...more] = args;
	if (cmd !== "list" || more.length || (flag === undefined) !== (id === undefined) || (flag !== undefined && flag !== "--workspace")) return undefined;
	if (group === "workspace" && flag === undefined) return { method: "workspace.list", params: {} };
	if (group === "pane") return { method: "pane.list", params: id === undefined ? {} : { workspace_id: id } };
	if (group === "tab" && id !== undefined) return { method: "tab.list", params: { workspace_id: id } };
	return undefined;
}

/** `pane current` as the CLI asks it, for the pane the process runs in; without HERDR_PANE_ID the CLI's own answer is left to it. */
function current(args: string[], pane: string | undefined): { method: string; params: Record<string, unknown> } | undefined {
	return args.length === 2 && args[0] === "pane" && args[1] === "current" && pane ? { method: "pane.current", params: { caller_pane_id: pane } } : undefined;
}

/** `<pane|workspace> report-metadata <id> --source S [--ttl-ms N] [--token k=v]... [--clear-token k]...` as its socket request; anything else is left to the CLI. */
function metadata(args: string[]): { method: string; params: Record<string, unknown> } | undefined {
	const [kind, cmd, id, ...flags] = args;
	if ((kind !== "pane" && kind !== "workspace") || cmd !== "report-metadata" || !id || flags.length % 2) return undefined;
	const tokens: Record<string, string | null> = {};
	let source: string | undefined, ttl: number | undefined;
	for (let i = 0; i < flags.length; i += 2) {
		const [flag, value] = [flags[i]!, flags[i + 1]!], at = value.indexOf("=");
		if (flag === "--source") source = value;
		else if (flag === "--ttl-ms" && /^\d+$/.test(value)) ttl = Number(value);
		else if (flag === "--token" && at > 0) tokens[value.slice(0, at)] = value.slice(at + 1);
		else if (flag === "--clear-token") tokens[value] = null;
		else return undefined;
	}
	if (!source) return undefined;
	return { method: `${kind}.report_metadata`, params: { [kind === "pane" ? "pane_id" : "workspace_id"]: id, source, tokens, ...(ttl === undefined ? {} : { ttl_ms: ttl }) } };
}

/**
 * `run` with Herdr's listings (`pane list`, `workspace list`, `tab list --workspace`), `pane current`, and `report-metadata` answered over the socket
 * instead of by a spawned CLI: the same `{result}` text, so every caller works unchanged. A spawned CLI costs a process start on every call, which a
 * loaded machine turns into seconds, and these are the calls every session makes as it starts and on its timers. Every other command still goes to `run`.
 * A request that fails rejects with Herdr's own error (a HerdrError with its code); nothing falls back to the CLI.
 */
export const socketRun = (run: HerdrRun, call: HerdrCall, pane = where(process.env).paneId): HerdrRun => async (args, timeoutMs) => {
	const request = listing(args) ?? current(args, pane) ?? metadata(args);
	return request ? JSON.stringify({ result: await call(request.method, request.params, timeoutMs) }) : run(args, timeoutMs);
};

/** Every pane and workspace as one reading, with the tabs of one workspace when it is asked for. */
export interface World { panes: Pane[] & CoreFacts; workspaces: Workspace[]; tabs: HerdrTab[] }
export type HerdrWorld = (tabsOf?: string) => Promise<World>;
/** The world from the listings, asked together. */
export const worldOf = (run: HerdrRun): HerdrWorld => async (tabsOf) => {
	const [ps, all, tabList] = await Promise.all([panes(run), workspaces(run), tabsOf ? tabs(run, tabsOf) : []]);
	return { panes: ps, workspaces: all, tabs: tabList };
};
/**
 * The world from one `session.snapshot`: its panes, workspaces, and tabs are what the listings answer. Herdr 0.9.5 answers a request about 100 ms late
 * now and then (one in six when asked alone, and every one that comes straight after another connection, whatever the first asked), so what is
 * read on a timer takes one request instead of two or three.
 */
export const herdrWorld = (call: HerdrCall): HerdrWorld => async (tabsOf) => {
	const { snapshot } = (await call("session.snapshot", {})) as { snapshot?: { panes?: Pane[]; workspaces?: Workspace[]; tabs?: HerdrTab[] } };
	if (!Array.isArray(snapshot?.panes) || !Array.isArray(snapshot.workspaces) || !Array.isArray(snapshot.tabs)) throw new Error("herdr session.snapshot returned no panes, workspaces, or tabs");
	return { panes: paneRows({ ...snapshot, panes: snapshot.panes }), workspaces: snapshot.workspaces, tabs: tabsOf ? snapshot.tabs.filter((t) => t.workspace_id === tabsOf) : [] };
};

/** Writes display-and-discovery tokens (null clears one). Herdr takes the positional id before the options. */
export function report(run: HerdrRun, kind: "pane" | "workspace", id: string, tokens: Record<string, string | null>) {
	const flags = Object.entries(tokens).flatMap(([name, value]) => (value === null ? ["--clear-token", name] : ["--token", `${name}=${value}`]));
	const ttl = flags.includes("--token") ? ["--ttl-ms", String(TTL_MS)] : [];
	return run([kind, "report-metadata", id, "--source", "straw-boss", ...ttl, ...flags]);
}

/** Polls until `check` returns something truthy, or `ms` have passed. */
export async function waitFor<T>(sleep: Sleep, check: () => T | Promise<T>, ms: number, step = 100): Promise<Awaited<T> | undefined> {
	for (let waited = 0; waited <= ms; waited += step) {
		const value = await check();
		if (value) return value;
		await sleep(step);
	}
}

/** A new tab in `dir` that does not take focus, with `env` (NAME=value) in its panes. */
export async function createTab(run: HerdrRun, workspace: string, dir: string, env: string[], label?: string, coreResumeId?: string) {
	if (coreResumeId && !run.core) throw new HerdrError("not_sent", "Core is not configured for this session");
	const created = await result(run, ["tab", "create", ...(coreResumeId ? ["--sb-resume-id", coreResumeId] : []), "--workspace", workspace, ...(label ? ["--label", label] : []), "--cwd", dir, "--no-focus", ...env.flatMap((e) => ["--env", e])]);
	return { tabId: created.tab.tab_id as string, paneId: created.root_pane.pane_id as string };
}

/** Starts pi in the pane under a Herdr agent name. A new tab's shell may not be at its prompt yet: herdr answers agent_pane_busy until it is, and any other failure is final. */
export class StartUnproven extends Error {}
/** `proven`: asked before each retry after a busy answer; the pane may have changed hands while the start waited. */
export async function startPi(run: HerdrRun, sleep: Sleep, name: string, paneId: string, piArgs: string[], proven?: () => Promise<boolean>) {
	const start = ["agent", "start", name, "--kind", "pi", "--pane", paneId, "--timeout", String(START_MS), "--", ...piArgs];
	for (let attempt = 1; ; attempt++) {
		try {
			return await run(start, START_MS + 5000);
		} catch (error) {
			if (attempt === START_ATTEMPTS || !(error as Error).message.includes("agent_pane_busy")) throw error;
			await sleep(500);
			if (proven && !(await proven())) throw new StartUnproven(`the pane ${paneId} is no longer proven to be the one the start was made for`);
		}
	}
}
