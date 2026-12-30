import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { localeOf } from "../locale.ts";
import { movingNow } from "../dead.ts";
import { moveText } from "../sbcore/move-text.ts";
import { createTab, HerdrError, panes, startPi, waitFor, workspaces, type HerdrRun, type Session, type Sleep } from "../herdr.ts";
import { sendSignal } from "../procs/kill.ts";
import { fileRefusal, idOfName, ReviveBusy, sessionHeader, sessionNotes, sessionsDir, takeLock } from "../revive.ts";
import { loadRecord, recordPath, roleFiles, type Moving, type RoleRecord } from "../roles.ts";
import { coreHolder, sameSession } from "../sbcore/facts.ts";
import { inCore } from "../sbcore/ids.ts";
import { leftCore } from "../sbcore/moved.ts";
import { tabLabel } from "../tablabel.ts";
import { processReader } from "../terminal/herdr-processes.ts";
import { assertSettingsSafe } from "../trust/settings.ts";
import { writeJson, type Slot } from "./record.ts";
import { appendQuiet } from "./towerstore.ts";

export interface MoveDeps {
	run: HerdrRun; stateDir: string; root: string; slot?: string; sleep: Sleep; now(): number;
	sessions(): Promise<Session[]>; alive(pid: number): boolean; signal(pid: number): void;
	/** A live tower service hears of a move that ends without a main; nobody else would when the asker is the main itself. */
	served(workspace: string): boolean;
	check(id: string, pid: number): Promise<{ accepted: boolean; reason?: string } | undefined>;
	log?(event: string, facts: Record<string, string>): void;
	notice?(workspace: string, text: string, key: string): void;
}
export function moveNotice(slot: Slot, now: () => number, send: (ws: string, text: string, key: string) => boolean) {
	return (ws: string, text: string, key: string) => {
		if (!send(ws, text, key)) appendQuiet(slot, ws, { kind: "notice", text, at: new Date(now()).toISOString(), messageId: key });
	};
}
export class MoveRefused extends Error {}
function refuse(why: string): never { throw new MoveRefused(why); }
async function look(d: MoveDeps, canReturn = false): Promise<{ ps: Awaited<ReturnType<typeof panes>>; peers: Session[] }> {
	const [ps, peers] = await Promise.all([panes(d.run), d.sessions()]);
	// Only a return to Herdr with no outstanding core start can use Herdr alone.
	if (canReturn && (ps.coreRead === "never" || ps.coreRead === "stale")) return { ps: ps.filter(p => !inCore(p.pane_id)), peers };
	if (ps.coreRead !== "ok") refuse("offline");
	return { ps, peers };
}
function rival({ ps, peers }: Awaited<ReturnType<typeof look>>, file: string, id: string, except?: string) {
	return ps.some(p => p.pane_id !== except && [file, id].includes(p.agent_session?.value ?? ""))
		|| coreHolder(ps, file, id, undefined, except)
		|| peers.some(s => s.id === id && (!except || (s.herdrLocation?.paneId && s.herdrLocation.paneId !== except)));
}
async function checkedCwd(d: MoveDeps, file: string, workspace: string) {
	const ws = (await workspaces(d.run)).find(w => w.workspace_id === workspace);
	const cwd = sessionHeader(file)?.cwd;
	if (!ws || !cwd || fileRefusal(file, { root: d.root, checkout: ws.worktree?.checkout_path })) refuse("file");
	await assertSettingsSafe([cwd]);
	return cwd;
}

async function observed(d: MoveDeps, operation: "move" | "recover", attempt: () => Promise<{ pane: string; back: boolean }>) {
	const facts = { operation, move: randomUUID().slice(0, 8) };
	d.log?.("core-move-start", facts);
	try {
		const result = await attempt();
		d.log?.("core-move", { ...facts, outcome: result.back ? "back" : "moved", reason: "joined" });
		return result;
	} catch (e) {
		const reason = e instanceof MoveRefused ? e.message : "untouched";
		const outcome = reason.startsWith("waiting") ? "pending" : reason.startsWith("down_") ? "down" : reason === "unconfirmed" ? reason : "refused";
		d.log?.("core-move", { ...facts, outcome, reason });
		refuse(reason);
	}
}
export function moveHost(d: MoveDeps, target: string) {
	return observed(d, "move", () => begin(d, target));
}
async function begin(d: MoveDeps, target: string) {
	const { run, stateDir } = d;
	if (!run.core || !run.herdr) refuse("offline");
	const { peers, ps } = await look(d);
	const matches = peers.filter(s => s.id === target || s.herdrLocation?.paneId === target || s.herdrLocation?.paneId === `core:${target}` || (target.length >= 8 && s.id.startsWith(target)));
	const peer = matches[0], source = peer?.herdrLocation?.paneId, pid = peer?.pid;
	if (matches.length !== 1 || !peer || !source || !pid || pid <= 1) refuse("main");
	const file = ps.find(p => p.pane_id === source)?.agent_session?.value, id = peer.id;
	if (!file || idOfName(file) !== id) refuse("file");
	const path = recordPath(stateDir, file), unlock = lock(d, file);
	try {
		const r = loadRecord(path);
		if (!r || r.file !== file || r.role !== "main" || r.duty === "worker" || r.park || r.ended || r.handedOver || r.pane !== source || !r.terminal) refuse("main");
		if (r.moving) refuse("locked");
		if (!d.served(r.workspace)) refuse("unserved");
		const cwd = await checkedCwd(d, file, r.workspace);
		const bytes = statSync(file).size;
		const check = await d.check(id, pid);
		if (!check?.accepted) refuse(check?.reason && ["main", "busy", "editor", "question", "subagents", "monitor", "loop"].includes(check.reason) ? check.reason : "bridge");
		const now = await look(d), p = now.ps.find(p => p.pane_id === source);
		if (rival(now, file, id, source) || now.peers.some(s => s.id === id && s.pid !== pid)) refuse("twin");
		if (!p?.terminal_id || (inCore(source) && p.terminal_id !== r.terminal) || p.workspace_id !== r.workspace || p.tab_id !== r.tab || p.agent_session?.value !== file) refuse("changed");
		if (p.agent !== "pi" || p.tokens?.sb_role !== "main") refuse("main");
		const mine = now.peers.find(s => s.id === id && s.pid === pid && s.herdrLocation?.paneId === source);
		if (mine?.status?.split(" · ", 1)[0] !== "idle" || (p.agent_status && !["idle", "done"].includes(p.agent_status))) refuse("busy");
		const info = await processReader(d)(source);
		if (!info?.foreground_processes?.some(f => f.pid === pid) || info.shell_pid === pid) refuse("changed");
		if (inCore(source) && !now.ps.coreRows?.some(row => row.pane === source && row.on_loss === "restore" && (row.session === id || row.session === file))) refuse("file");
		if (JSON.stringify(loadRecord(path)) !== JSON.stringify(r)) refuse("changed");
		const moving: Moving = { stopping: true, bytes, slot: d.slot, from: source, to: inCore(source) ? "herdr" : "core", at: d.now(), pid, terminal: p.terminal_id, tab: r.tab };
		writeJson(path, { ...r, moving });
		// A lost answer to end is not proof the old pi is still running.
		try {
			if (inCore(source)) await run(["pane", "close", source]);
			else d.signal(pid);
		} catch { /* settle by the process and the broker below */ }
		return await settle(d, file, moving, r.workspace, cwd);
	} finally { unlock(); }
}
function lock(d: MoveDeps, file: string, recovery = false) {
	try { return takeLock(d.stateDir, file, d.now(), recovery ? d.alive : undefined); }
	catch (e) { if (e instanceof ReviveBusy) refuse("locked"); throw e; }
}

export function createMover(o: Omit<MoveDeps, "root" | "signal"> & { env: NodeJS.ProcessEnv }) {
	const d: MoveDeps = { ...o, root: sessionsDir(o.env), signal: pid => sendSignal(pid, "SIGTERM") };
	let timer: NodeJS.Timeout | undefined, stopped = false;
	const retry = () => {
		if (!stopped && !timer && d.run.core) timer = setTimeout(start, 30_000).unref();
	};
	function start() {
		timer = undefined;
		if (d.run.core) void recoverMoves(d).then(pending => { if (pending) retry(); }, retry);
	}
	return { start, stop() { stopped = true; clearTimeout(timer); }, async move(target: unknown) {
		if (typeof target !== "string" || !target) return { ok: false, error: "main" };
		try { return { ok: true, ...await moveHost(d, target) }; }
		catch (e) {
			if (!(e instanceof MoveRefused) || e.message.startsWith("waiting") || e.message === "unconfirmed") retry();
			return { ok: false, error: e instanceof MoveRefused ? e.message : "waiting" };
		}
	} };
}

// A restart never repeats the destructive step. If it was not sent, the original wins.
export async function recoverMoves(d: MoveDeps) {
	let pending = false;
	for (const { path, record } of await roleFiles(d.stateDir)) {
		const { moving: m, file } = record;
		if (!m || m.slot !== d.slot) continue;
		let unlock;
		try {
			unlock = lock(d, file, true);
			const r = loadRecord(path);
			if (r?.moving?.at !== m.at || r.file !== file) continue;
			const current = r.moving;
			await observed(d, "recover", () => settle(d, file, current, r.workspace));
		} catch { if (loadRecord(path)?.moving) pending = true; }
		finally { unlock?.(); }
	}
	return pending;
}

// A final failure belongs to the workspace, not just to the socket whose caller may have stopped.
async function settle(d: MoveDeps, file: string, m: Moving, workspace: string, cwd?: string) {
	const path = recordPath(d.stateDir, file), id = idOfName(file)!;
	const current = () => {
		const r = loadRecord(path);
		return r?.moving?.at === m.at && r.file === file ? r : undefined;
	};
	let reason = m.failure;
	if (!reason) try {
		if (!movingNow({ moving: m }, d.now())) refuse("expired");
		return await resume(d, file, m, cwd ?? await checkedCwd(d, file, workspace));
	} catch (e) {
		const why = e instanceof MoveRefused ? e.message : "waiting";
		if (!current()) reason = "down_changed";
		else if (why === "twin" || why === "failed" || why === "file") reason = `down_${why}`;
		else if (movingNow({ moving: m }, d.now())) {
			if (why === "expired") refuse("waiting_limit");
			refuse(d.alive(m.pid) ? "waiting_stop" : "waiting");
		} else reason = "down_expired";
	}
	if (!m.failure && reason !== "down_failed") {
		const now = await look(d).catch(() => undefined), r = current();
		const joined = now?.ps.find(p => p.tokens?.sb_role === "main" && p.agent_session?.value === file
			&& now.peers.some(s => s.id === id && s.herdrLocation?.paneId === p.pane_id));
		if (now && joined && r && joined.pane_id === r.pane && !rival(now, file, id, r.pane)) {
			writeJson(path, { ...r, terminal: joined.terminal_id, moving: undefined });
			return { pane: r.pane, back: !!m.back || r.pane === m.from };
		}
		if (reason === "down_expired") {
			if (d.alive(m.pid)) reason = "unconfirmed";
			else if (!now || rival(now, file, id) || (r?.moving?.shell && now.ps.some(p => p.pane_id === r.pane && p.terminal_id === r.moving!.shell && p.agent))) reason = "down_unknown";
		}
	}
	const key = `move-${id}-${m.at}`, folder = join(d.stateDir, "core-notices"), receipt = join(folder, key);
	try {
		const last = current();
		if (last && !m.failure) writeJson(path, { ...last, moving: { ...last.moving!, failure: reason } });
		if (d.notice && !existsSync(receipt)) {
			mkdirSync(folder, { recursive: true, mode: 0o700 });
			d.notice(workspace, `${id}: ${moveText(localeOf(process.env, d.stateDir), { error: reason })}`, key);
			writeFileSync(receipt, "", { mode: 0o600 });
		}
		const done = current();
		if (done) writeJson(path, { ...done, moving: undefined });
	} catch { refuse("unconfirmed"); }
	refuse(reason);
}

// Every shutdown appends bookkeeping of its own (claimlook.ts); only a message is a turn.
function messageAfter(file: string, bytes: number) {
	return readFileSync(file).subarray(bytes).toString("utf8").split("\n").some(line => {
		try { return ["message", "custom_message"].includes(JSON.parse(line).type); } catch { return false; }
	});
}

async function resume(d: MoveDeps, file: string, m: Moving, cwd: string) {
	const { run, sleep } = d, id = idOfName(file)!, path = recordPath(d.stateDir, file);
	const save = (patch: Partial<RoleRecord>) => {
		const r = loadRecord(path);
		if (r?.moving?.at !== m.at || r.file !== file) refuse("changed");
		writeJson(path, { ...r, ...patch });
	};
	const inTime = () => { if (d.now() < m.at || d.now() - m.at >= 240_000) refuse("expired"); };
	const gone = await waitFor(sleep, async () => {
		inTime();
		if (d.alive(m.pid) || (await d.sessions()).some(s => s.id === id && s.pid === m.pid)) return false;
		// Herdr drops agent_session on its next 300 ms look, not at process exit.
		if (!inCore(m.from)) return !(await panes(run.herdr!)).some(p => p.pane_id === m.from && p.terminal_id === m.terminal && [file, id].includes(p.agent_session?.value ?? ""));
		return !(await panes(run)).coreRows?.some(row => row.pane === m.from && row.state === "ending");
	}, 15_000, 250);
	if (!gone) {
		if (m.stopping) refuse("waiting");
		const now = await look(d);
		if (now.peers.some(s => s.id === id && s.pid === m.pid && s.herdrLocation?.paneId === m.from)
			&& now.ps.some(p => p.pane_id === m.from && p.terminal_id === m.terminal && p.agent_session?.value === file)) {
			save({ moving: undefined }); return { pane: m.from, back: true };
		}
		refuse("waiting");
	}
	if (!m.sent && m.bytes !== undefined && messageAfter(file, m.bytes)) m.cut = true;
	const r = loadRecord(path)!, name = sessionNotes(file).name;
	const inspect = () => look(d, !inCore(m.from) && (!m.sent || !!m.back));
	const alone = async (pane?: string) => {
		const now = await inspect();
		inTime();
		// A peer with no place rules out starting, but not our own launch joining.
		if (!pane && now.peers.some(s => s.id === id && !s.herdrLocation?.paneId)) refuse("waiting");
		if (rival(now, file, id, pane)) {
			// Another launch won after our last look. Withdraw only a proven copy of our own start.
			if (pane) {
				const own = inCore(pane) ? now.ps.coreRows?.some(row => row.pane === pane && sameSession(row, file, id))
					: m.shell && now.ps.some(p => p.pane_id === pane && p.terminal_id === m.shell && p.agent_session?.value === file);
				if (own) await run(["pane", "close", pane]);
				else if (now.ps.some(p => p.pane_id === pane && !p.agent_session)) refuse("waiting");
			}
			refuse("twin");
		}
		return now;
	};
	for (;;) {
		let pane = loadRecord(path)!.pane;
		if (!m.sent) {
			const first = await alone();
			if (!m.back && first.ps.coreRead !== "ok") {
				d.log?.("core-move-back", { session: id, reason: "offline" });
				m = { ...m, back: true }; save({ moving: m });
			}
			const core = m.back ? inCore(m.from) : m.to === "core";
			let unused: { paneId: string; tabId: string } | undefined;
			try {
				if (!core && inCore(m.from)) leftCore(d.stateDir, run.core!.home, m.terminal, id, file, m.at);
				const tab = await createTab(core ? run : run.herdr!, r.workspace, cwd, ["STRAW_BOSS_ROLE=main"], name && tabLabel(name), core ? id : undefined);
				unused = tab; pane = tab.paneId;
				const before = await alone(), shell = before.ps.find(p => p.pane_id === pane);
				if (core && before.ps.coreRead !== "ok") throw new HerdrError("not_sent", "core offline");
				if (!core && (!shell?.terminal_id || shell.agent_session)) refuse("changed");
				// Preserve the previous terminal for roles.held. Record the target before any start can reach it.
				m = { ...m, sent: d.now(), shell: shell?.terminal_id };
				save({ pane, tab: tab.tabId, moving: m, ended: undefined });
				inTime();
				unused = undefined;
				await startPi(run, sleep, `move-${randomUUID().slice(0, 8)}`, pane, ["--session", file], async () => {
					const retry = await alone();
					return !core && retry.ps.some(p => p.pane_id === pane && p.terminal_id === m.shell && !p.agent_session);
				});
			} catch (e) {
				if (unused) { // nothing was started in it
					await (core ? run(["pane", "close", unused.paneId]) : closeShell(run, { ...m, from: unused.paneId, tab: unused.tabId }, true)).catch(() => {});
					m = { ...m, sent: undefined, shell: undefined };
				}
				if (e instanceof MoveRefused) throw e;
				if (e instanceof HerdrError && e.code === "open_unknown") await sleep(15_000);
				else if (e instanceof HerdrError && ["not_sent", "core_error", "open_withdrawn"].includes(e.code)) m.sent = undefined;
			}
		} else {
			// The server died before learning whether start was sent. Allow the last possible request to settle.
			const left = Math.min(35_000, m.sent + 35_000 - d.now());
			if (left > 0 && !rival(await inspect(), file, id)) await sleep(left);
		}
		const joined = m.sent && await waitFor(sleep, async () => {
			const now = await alone(pane), p = now.ps.find(p => p.pane_id === pane);
			return p?.tokens?.sb_role === "main" && p.agent_session?.value === file && now.peers.some(s => s.id === id && s.herdrLocation?.paneId === pane) && p.terminal_id;
		}, 60_000, 500);
		if (joined) {
			save({ terminal: joined, moving: undefined, at: d.now() });
			if (!inCore(m.from)) await closeShell(run, m).catch(() => {});
			return { pane, back: !!m.back };
		}
		// No fallback while any pi may still have the file or a foreground launch is unaccounted for.
		const now = await inspect();
		inTime();
		if (rival(now, file, id)) refuse("waiting");
		if (m.shell && now.ps.some(p => p.pane_id === pane && p.terminal_id === m.shell)) {
			if (!await closeShell(run, { ...m, from: pane, terminal: m.shell, tab: loadRecord(path)!.tab })) refuse("waiting");
		}
		if (m.back) refuse("failed");
		d.log?.("core-move-back", { session: id, reason: m.sent ? "no_join" : "open_failed" });
		m = { ...m, sent: undefined, shell: undefined, back: true };
		save({ moving: m });
	}
}

/** `fresh`: the tab was opened a moment ago, before its terminal was read. */
async function closeShell(run: HerdrRun, m: Moving, fresh = false) {
	const tab = (await panes(run)).filter(p => p.tab_id === m.tab);
	if (tab.length !== 1 || tab[0]?.pane_id !== m.from || (!fresh && tab[0].terminal_id !== m.terminal) || tab[0].agent_session) return;
	const info = await processReader({ run })(m.from), fg = info?.foreground_processes;
	if (info?.shell_pid && fg?.length === 1 && fg[0]?.pid === info.shell_pid) {
		await run(["pane", "close", m.from]); return true;
	}
}
