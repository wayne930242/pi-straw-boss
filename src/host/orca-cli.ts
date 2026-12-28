import { setTimeout as delay } from "node:timers/promises";
import { Deadline } from "@weihung1017/maestro/core/deadline";
import { execFileExe, execFileSyncExe } from "../exe.mjs";
import { where } from "../where.ts";
import { handle, text, type ChatContext, type OrcaContext, type PaneContext } from "./orca-context.ts";
export type { OrcaContext } from "./orca-context.ts";

export interface OrcaChat {
	paneKey: string;
	worktreeId: string;
	worktreePath: string;
	identityKey: string;
}

export interface OrcaTerminal extends PaneContext {
	worktreePath: string;
	tabId: string;
	leafId: string;
	ptyId: string;
	incarnationId: string;
}

type Fields = Record<string, unknown>;
function fields(value: unknown): Fields {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Incomplete Orca response");
	return value as Fields;
}

const uuid = (v: unknown): v is string => text(v) && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(v);

export function orcaContext(env = process.env): OrcaContext | undefined {
	const { host } = where(env);
	return host.kind === "orca" ? host.context : undefined;
}

const listArgs = ["terminal", "list", "--limit", "1000"];
const args = (params: string[]) => [...params, "--environment", "local", "--json"];
const maxBuffer = 4 * 1024 * 1024;

// Never propagate stdout, stderr or an exec error: they can include other terminals' output or the input line.
function result(stdout: string): Fields {
	let value: unknown;
	try { value = JSON.parse(stdout); } catch { throw new Error("Invalid Orca response"); }
	const reply = fields(value);
	if (reply.ok !== true) throw new Error("Orca request failed");
	return fields(reply.result);
}

async function request(params: string[], deadline = 5_000): Promise<Fields> {
	if (deadline <= 0) throw new Error("Orca deadline expired");
	const stdout = await new Promise<string>((resolve, reject) => {
		execFileExe("orca", args(params), { deadline, maxBuffer }, (err, out) => {
			if (err) reject(new Error(`Orca ${params[0]} ${params[1]} failed`));
			else resolve(out);
		});
	});
	return result(stdout);
}

function requestNow(params: string[]): Fields {
	return result(String(execFileSyncExe("orca", args(params), { timeout: 3_000, killSignal: "SIGKILL", maxBuffer, stdio: "pipe" })));
}

const current = ["worktree", "current"];
function show(context: ChatContext): string[] {
	if (!uuid(context.sessionId)) throw new Error("Invalid Orca chat session");
	return ["agent", "show", context.sessionId];
}

// Agent metadata binds the chat to a single place. The current checkout independently supplies
// the instance selector: a path or even a repo::path id can be reused by a replacement workspace.
function chat(context: ChatContext, agent: Fields, workspace: Fields): OrcaChat {
	if (agent.kind !== "chat" || agent.orcaSessionId !== context.sessionId || agent.truncated === true || !Array.isArray(agent.places) || agent.places.length !== 1)
		throw new Error("No unique Orca chat");
	const place = fields(agent.places[0]), tree = fields(workspace.worktree), identity = fields(tree.identity);
	if (place.kind !== "chat" || place.orcaSessionId !== context.sessionId || place.agent !== "pi" || place.hostId !== "local" || !text(place.paneKey))
		throw new Error("Not a local Orca Pi chat");
	const repo = text(tree.id) && tree.id.split("::", 1)[0];
	if (!text(repo) || !text(tree.id) || tree.id !== place.worktreeId || tree.path !== context.cwd || tree.id !== `${repo}::${context.cwd}` ||
		identity.executionHostId !== "local" || !uuid(identity.instanceId) || !text(identity.key) || identity.key !== `wt2:local:${identity.instanceId}`)
		throw new Error("Orca chat does not match the local worktree");
	if (tree.address !== undefined) {
		const address = fields(tree.address);
		if (address.environment !== "local" || address.worktree !== `identity:${identity.key}`) throw new Error("Invalid Orca worktree address");
	}
	return { paneKey: place.paneKey, worktreeId: tree.id, worktreePath: context.cwd, identityKey: identity.key };
}

export function currentChat(context: ChatContext): OrcaChat {
	return chat(context, requestNow(show(context)), requestNow(current));
}

export async function readChat(context: ChatContext): Promise<OrcaChat> {
	return chat(context, await request(show(context)), await request(current));
}

// A list is also negative evidence for Maestro's cancellation and supervision. A partial page, even if
// it contains the requested handle, cannot prove uniqueness or the absence of a previously owned PTY.
function inventory(reply: Fields) {
	const scope = fields(reply.hostScope), rows = reply.terminals;
	if (reply.truncated !== false || !Array.isArray(rows) || reply.totalCount !== rows.length ||
		!Array.isArray(scope.hostIds) || !scope.hostIds.includes("local") ||
		!Array.isArray(scope.omittedHostIds) || scope.omittedHostIds.includes("local")) throw new Error("Incomplete Orca local inventory");
	const byHandle = new Map<string, Fields>();
	for (const item of rows) {
		const row = fields(item);
		if (!handle(row.handle) || byHandle.has(row.handle) || !text(row.tabId) || !text(row.worktreeId))
			throw new Error("Ambiguous Orca terminal inventory");
		byHandle.set(row.handle, row);
	}
	function live(id: string): OrcaTerminal {
		const row = byHandle.get(id);
		if (!row || row.executionHostId !== "local" || row.connected !== true || row.writable !== true || row.orphaned === true)
			throw new Error("Orca terminal is not a writable local pane");
		const { worktreeId, worktreePath, tabId, leafId, ptyId, incarnationId } = row;
		if (!text(worktreeId) || !text(worktreePath) || !text(tabId) || !text(leafId) || !text(ptyId) || !text(incarnationId))
			throw new Error("Incomplete Orca terminal identity");
		for (const other of byHandle.values()) {
			if (other !== row && (other.ptyId === ptyId || (other.tabId === tabId && other.leafId === leafId)))
				throw new Error("Ambiguous Orca terminal identity");
		}
		return { handle: id, worktreeId, worktreePath, tabId, leafId, ptyId, incarnationId };
	}
	function contains(terminal: OrcaTerminal): boolean {
		return [...byHandle.values()].some(row => row.handle === terminal.handle || row.ptyId === terminal.ptyId ||
			(row.tabId === terminal.tabId && row.leafId === terminal.leafId));
	}
	return {
		live, contains,
		count: (tab: string) => [...byHandle.values()].filter(row => row.tabId === tab).length,
		has: (id: string) => byHandle.has(id),
		pending(id: string) {
			const row = byHandle.get(id);
			return !row || row.orphaned === true || row.connected === false || row.writable === false || row.ptyId === null;
		},
		present(terminal: OrcaTerminal): boolean {
			if (!contains(terminal)) return false;
			const row = live(terminal.handle);
			if (row.incarnationId !== terminal.incarnationId || row.ptyId !== terminal.ptyId || row.tabId !== terminal.tabId ||
				row.worktreeId !== terminal.worktreeId || row.worktreePath !== terminal.worktreePath || row.leafId !== terminal.leafId)
				throw new Error("Orca terminal identity changed");
			return true;
		},
	};
}

export type OrcaInventory = ReturnType<typeof inventory>;

/** Maestro's availability check is synchronous. Launch rechecks the pinned parent asynchronously. */
export function currentTerminals(): OrcaInventory {
	return inventory(requestNow(listArgs));
}
export async function terminals(timeoutMs?: number): Promise<OrcaInventory> {
	return inventory(await request(listArgs, timeoutMs));
}

/** Retry only observations of a graph in transition, never the operation that changed it. */
export async function waitForGraph<T>(observe: (list: OrcaInventory) => T | undefined, timeoutMs = 5_000, starting = false): Promise<T> {
	const deadline = Deadline.after(timeoutMs);
	for (;;) {
		const list = await terminals(deadline.remainingMs()).catch(error => {
			// Orca can decline to list while it is spawning the new PTY.
			if (!starting) throw error;
			return undefined;
		});
		deadline.remainingMs();
		const value = list && observe(list);
		if (value !== undefined) return value;
		await delay(Math.min(200, deadline.remainingMs()));
	}
}

export async function place(parent: OrcaTerminal | OrcaChat, before: OrcaInventory, anchor?: OrcaTerminal): Promise<OrcaTerminal> {
	if ("identityKey" in parent && anchor) throw new Error("Orca chats require a new tab");
	const selector = "identityKey" in parent ? `identity:${parent.identityKey}`
		: parent.worktreeId.startsWith("folder:") ? parent.worktreeId : `id:${parent.worktreeId}`;
	const receipt = anchor
		? fields((await request(["terminal", "split", "--terminal", anchor.handle, "--direction", "horizontal"], 30_000)).split)
		: fields((await request(["terminal", "create", "--worktree", selector], 30_000)).terminal);
	const { handle: id, tabId } = receipt;
	if (!handle(id) || before.has(id) || !text(tabId) || (anchor
		? tabId !== anchor.tabId || !text(receipt.leafId)
		: before.count(tabId) || receipt.worktreeId !== parent.worktreeId || !text(receipt.ptyId)))
		throw new Error("Unverified Orca placement receipt");
	return waitForGraph(after => {
		if (after.pending(id)) return undefined;
		const child = after.live(id);
		if (("handle" in parent ? !after.present(parent) : after.count(tabId) !== 1) || before.contains(child) || child.tabId !== tabId ||
			child.worktreeId !== parent.worktreeId || child.worktreePath !== parent.worktreePath ||
			(anchor ? !after.present(anchor) || child.leafId !== receipt.leafId : child.ptyId !== receipt.ptyId) ||
			(receipt.incarnationId !== undefined && receipt.incarnationId !== child.incarnationId))
			throw new Error("Unverified Orca placement");
		return child;
	}, 5_000, true);
}

export async function send(target: OrcaTerminal, line: string): Promise<void> {
	const receipt = fields((await request(["terminal", "send", "--terminal", target.handle, "--text", line, "--enter"])).send);
	if (receipt.handle !== target.handle || receipt.accepted !== true || receipt.bytesWritten !== Buffer.byteLength(line) + 1)
		throw new Error("Orca did not confirm the complete launch line");
}

export async function close(target: OrcaTerminal): Promise<void> {
	const receipt = fields((await request(["terminal", "close", "--terminal", target.handle])).close);
	if (receipt.handle !== target.handle || receipt.ptyStopVerdict) throw new Error("Orca did not confirm terminal closure");
}
