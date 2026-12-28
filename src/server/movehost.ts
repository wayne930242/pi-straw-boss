import { randomUUID } from "node:crypto";
import { createTab, panes, startPi, waitFor, workspaces, type HerdrRun, type Session, type Sleep } from "../herdr.ts";
import { fileRefusal, idOfName, ReviveBusy, sessionHeader, sessionNotes, takeLock } from "../revive.ts";
import { loadRecord, recordPath, type Moving, type RoleRecord } from "../roles.ts";
import { sameSession } from "../sbcore/facts.ts";
import { inCore } from "../sbcore/ids.ts";
import { tabLabel } from "../tablabel.ts";
import { processReader } from "../terminal/herdr-processes.ts";
import { assertSettingsSafe } from "../trust/settings.ts";
import { writeJson } from "./record.ts";

export interface MoveDeps {
	run: HerdrRun; stateDir: string; root: string; sleep: Sleep; now(): number;
	sessions(): Promise<Session[]>; alive(pid: number): boolean; signal(pid: number): void;
	check(id: string, pid: number): Promise<{ accepted: boolean; reason?: string } | undefined>;
}
export class MoveRefused extends Error {}
function refuse(why: string): never { throw new MoveRefused(why); }
async function look(d: MoveDeps) {
	const [ps, peers] = await Promise.all([panes(d.run), d.sessions()]);
	if (ps.coreRead !== "ok") refuse("offline");
	return { ps, peers };
}
function rival({ ps, peers }: Awaited<ReturnType<typeof look>>, file: string, id: string, except?: string) {
	return ps.some(p => p.pane_id !== except && [file, id].includes(p.agent_session?.value ?? ""))
		|| ps.coreRows?.some(r => r.pane !== except && sameSession(r, file, id))
		|| peers.some(s => s.id === id && (!except || s.herdrLocation?.paneId !== except));
}
async function checkedCwd(d: MoveDeps, file: string, workspace: string) {
	const ws = (await workspaces(d.run)).find(w => w.workspace_id === workspace);
	const cwd = sessionHeader(file)?.cwd;
	if (!ws || !cwd || fileRefusal(file, { root: d.root, checkout: ws.worktree?.checkout_path })) refuse("file");
	await assertSettingsSafe([cwd]);
	return cwd;
}

export async function moveHost(d: MoveDeps, target: string) {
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
		const cwd = await checkedCwd(d, file, r.workspace);
		const check = await d.check(id, pid);
		if (!check?.accepted) refuse(check?.reason ?? "bridge");
		const now = await look(d), p = now.ps.find(p => p.pane_id === source);
		if (rival(now, file, id, source)) refuse("twin");
		if (!p || p.terminal_id !== r.terminal || p.workspace_id !== r.workspace || p.tab_id !== r.tab || p.agent_session?.value !== file) refuse("changed");
		if (p.agent !== "pi" || p.tokens?.sb_role !== "main") refuse("main");
		const mine = now.peers.find(s => s.id === id && s.pid === pid && s.herdrLocation?.paneId === source);
		if (mine?.status !== "idle" || (p.agent_status && !["idle", "done"].includes(p.agent_status))) refuse("busy");
		const info = await processReader(d)(source);
		if (!info?.foreground_processes?.some(f => f.pid === pid) || info.shell_pid === pid) refuse("changed");
		if (inCore(source) && !now.ps.coreRows?.some(row => row.pane === source && row.on_loss === "restore" && (row.session === id || row.session === file))) refuse("file");
		const moving: Moving = { from: source, to: inCore(source) ? "herdr" : "core", at: d.now(), pid, terminal: r.terminal, tab: r.tab };
		writeJson(path, { ...r, moving });
		if (inCore(source)) await run(["pane", "close", source]);
		else d.signal(pid);
		return await resume(d, file, moving, cwd);
	} finally { unlock(); }
}
function lock(d: MoveDeps, file: string) {
	try { return takeLock(d.stateDir, file, d.now()); }
	catch (e) { if (e instanceof ReviveBusy) refuse("locked"); throw e; }
}

async function resume(d: MoveDeps, file: string, m: Moving, cwd: string) {
	const { run, sleep } = d, id = idOfName(file)!, path = recordPath(d.stateDir, file);
	const save = (patch: Partial<RoleRecord>) => {
		const r = loadRecord(path);
		if (r?.moving?.at !== m.at || r.file !== file) refuse("changed");
		writeJson(path, { ...r, ...patch });
	};
	const gone = await waitFor(sleep, async () => !d.alive(m.pid) && !(await d.sessions()).some(s => s.id === id && s.pid === m.pid), 15_000, 250);
	if (!gone) refuse("waiting");
	if (rival(await look(d), file, id)) { save({ moving: undefined }); refuse("twin"); }
	const r = loadRecord(path)!, name = sessionNotes(file).name;
	const tab = await createTab(m.to === "core" ? run : run.herdr!, r.workspace, cwd, ["STRAW_BOSS_ROLE=main"], name && tabLabel(name), m.to === "core" ? id : undefined);
	const pane = tab.paneId;
	// Keep the previous terminal as the restart proof until the new main publishes its own.
	save({ pane, tab: tab.tabId, ended: undefined });
	await startPi(run, sleep, `move-${randomUUID().slice(0, 8)}`, pane, ["--session", file]);
	const joined = await waitFor(sleep, async () => {
		const now = await look(d), p = now.ps.find(p => p.pane_id === pane);
		if (rival(now, file, id, pane)) refuse("twin");
		return p?.tokens?.sb_role === "main" && p.agent_session?.value === file && now.peers.some(s => s.id === id && s.herdrLocation?.paneId === pane) && p.terminal_id;
	}, 60_000, 500);
	if (!joined) refuse("waiting");
	save({ terminal: joined, moving: undefined, at: d.now() });
	if (!inCore(m.from)) await closeShell(run, m).catch(() => {});
	return { pane };
}

async function closeShell(run: HerdrRun, m: Moving) {
	const tab = (await panes(run)).filter(p => p.tab_id === m.tab);
	if (tab.length !== 1 || tab[0]?.pane_id !== m.from || tab[0].terminal_id !== m.terminal || tab[0].agent_session) return;
	const info = await processReader({ run })(m.from), fg = info?.foreground_processes;
	if (info?.shell_pid && fg?.length === 1 && fg[0]?.pid === info.shell_pid) await run(["pane", "close", m.from]);
}
