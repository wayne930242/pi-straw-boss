import { newMainTab } from "./sbcore/newmain.ts";
import { requestedRestore } from "./sbcore/recovery.ts";
import { inCore } from "./sbcore/ids.ts";
import { coreHolder } from "./sbcore/facts.ts";
import { randomUUID } from "node:crypto";
import { putAway } from "./waitparking.ts";
import { deliverPark } from './parkdelivery.ts';
import { writerAlive } from "./server/traingate.ts";
import { readTrain } from "./train/archive.ts";
import { boardState } from "./train/board.ts";
import { createTab, HerdrError, type Pane, panes, report, type HerdrRun, type Session, type Sleep, startPi, workspaces } from "./herdr.ts";
import { integratorOf } from "./integrator.ts";
import { processReader } from "./terminal/herdr-processes.ts";
import { mainFlags, recordedLaunch } from "./host/main-launch.ts";
import { readTopic, topicsDir } from "./topic.ts";
import type { MainKind } from "./duty.ts";
import { assertSettingsSafe } from "./trust/settings.ts";
import { isRoleLabel, TRAIN, trainFromToken, trainLabel, trainToken } from "./trainrole.ts";
import { waitPastTrust } from "./trust/wait.ts";
import { tabLabel } from "./tablabel.ts";
import { heldHere, holderName } from "./hold.ts";
import { reopenClosed } from "./closeout.ts";
import { heldLine } from "./moments.ts";
import { instructions } from './transfer/text.ts';
import { forkPanes, forksDir, readFork } from "./fork.ts";
import { MAIN_WAIT_MS, OpenLimitError } from "./openlimits.ts";
import type { OpenerEnv, Revived, ReviveRequest } from "./opener.ts";
import { herdrOperations } from "./terminal/herdr.ts";
import type { TerminalOperations } from "./terminal/operations.ts";
import { adoptWork } from "./work/store.ts";
import { type DeadRow, deathKey, failedIn, gatherDead, keyOf, MAX_REVIVES, ownMail, pick, readLedger, REVIVABLE, REVIVE_TOKEN, ReviveBusy, ReviveRefused, reviveHandoff, revivedIn, roleRefusal, sessionHeader, sessionNotes, sessionsDir, takeLock, updateLedger } from "./revive.ts";

// The two openings a tower's and a main's own: the revive of a dead main or train (docs/specs/2026-11-23-tower-revive.md §4), which the opener runs on its queue (opener.ts `revive`), and a main's
// successor (§8, tools.ts `boss_handover`). Both make a tab the way an open does (createTab, the one-time claim, startPi, the wait for the pi's role) and close it when they fail.

/**
 * The panes whose pi is live, as the caps, the integrator twin, and the train code count them (RVR-F001): pi runs there and the broker lists a session at it. A pi that died leaves its sb tokens on its pane until their
 * TTL runs out (up to 10 min, herdr.ts), which is just when its death is raised, so a pane is counted by its live pi and never by its tokens alone; and the dead session's own old pane is never its rival.
 */
export const livePanes = (ps: Pane[], sessions: Session[], own?: string): Pane[] => ps.filter((p) => p.pane_id !== own && p.agent === "pi" && sessions.some((s) => s.herdrLocation?.paneId === p.pane_id));

/** The tab label of a revived session: its train's, or its own name's. */
const reviveLabel = (r: DeadRow) => (r.train ? trainLabel(r.train.code) : r.name ? tabLabel(r.name) : undefined);

/** Revives and successors start from disk, never from today's picker or a live session's current thinking level. */
function restartFlags(stateDir: string, session: string, kind?: MainKind): string[] {
	if (kind === "integrator" || kind === "worker") return [];
	const saved = readTopic(topicsDir(stateDir), session)?.pick;
	return saved ? mainFlags(recordedLaunch(saved)) : [];
}

/**
 * The revive of a dead main or train (docs/specs/2026-11-23-tower-revive.md §4): the same session file in a new tab of this workspace, as the same sb identity. It shares the open's queue, so an open and a revive never count the
 * caps at once; a refusal opens nothing and is kept in the session's ledger with its reason.
 */
export async function reviveMain(env: OpenerEnv, req: ReviveRequest): Promise<Revived> {
	const undo: { fn?: () => void } = {};
	try {
		return await revive(env, req, undo);
	} catch (error) {
		undo.fn?.(); // a reopen that fails takes `taken` back, so the tower can try again or adopt
		throw error;
	}
}
async function revive(env: OpenerEnv, { session, reason, origin, parkAt, report:box, result }: ReviveRequest, undo: { fn?: () => void }): Promise<Revived> {
	const { run, sleep, terminal = herdrOperations(run) } = env;
	if (!env.stateDir) throw new ReviveRefused("this tower keeps no state folder, so it reads no role record");
	const why = reason.trim();
	if (!why || why.length > 300 || /[\r\n]/.test(why)) throw new ReviveRefused("reason is one line of 1 to 300 characters: why this session is revived");
	const workspace = (await workspaces(run)).find((w) => w.workspace_id === env.workspaceId);
	if (!workspace) throw new Error(`Workspace ${env.workspaceId} is not open any more`);
	const dir = workspace.worktree?.checkout_path ?? env.cwd, root = env.sessionsRoot ?? sessionsDir();
	const look = async () => {
		const [everywhere, sessions] = await Promise.all([panes(run), env.sessions()]);
		const rows = await gatherDead({ stateDir: env.stateDir!, run, now: Date.now(), sessions: async () => sessions, root, checkout: dir, recovering: env.recovering?.() ?? false, panes: everywhere, sessionList: sessions, allNotes: true });
		return { everywhere, sessions, rows };
	};
	let first = await look(), row: DeadRow, key: string | undefined;
	try {
		row = pick(first.rows, session);
	} catch (error) {
		// A main closed for good with unfinished subagent runs (docs/specs/2026-12-01-straggler-rescue.md §5, Reopen): its role record comes back from its close-out record, and it is revived as a quit main.
		if (parkAt !== undefined || box || result) throw error;
		const reopened = error instanceof ReviveRefused ? reopenClosed(env.stateDir, session, workspace.workspace_id, first.everywhere, first.sessions, env.tower().id, { label: workspace.label, existing: new Set((await workspaces(run)).map((w) => w.workspace_id)) }) : undefined;
		if (!reopened) throw error;
		[undo.fn, key] = [reopened.undo, reopened.key];
		first = await look();
		row = pick(first.rows, session);
	}
	// Only the record's own workspace's tower revives it: another tower would open it far from its tab, and two towers would race.
	if (row.record.workspace !== workspace.workspace_id) throw new ReviveRefused(`it is a session of workspace ${row.record.workspace}; that workspace's tower revives it`);
	if (row.record.role === TRAIN && !row.train) throw new ReviveRefused("its record names no train");
	const parking = parkAt !== undefined;
	const samePark = (r: DeadRow) => parking ? ((p) => p?.park.session === session && p.ended.at === parkAt && !!p.park.wake)(putAway(r.record)) : !putAway(r.record);
	const revivable = (r: DeadRow) => parking ? r.verdict.state === "parked" : REVIVABLE.includes(r.verdict.state);
	if (!parking && row.verdict.state === "parked") throw new ReviveRefused('A parked main resumes from its own wake on the board, not as a crash');
	const unsure = (r: DeadRow | undefined) => { if (parking && r?.waitingCore) throw new ReviveBusy(r.verdict.reason); }; // no attempt was made: the next look asks again
	unsure(row);
	if (!revivable(row)) throw new ReviveRefused(`it is ${row.verdict.state}: ${row.verdict.reason}`);
	if (!samePark(row)) throw new ReviveRefused('its pause changed before it was reopened');
	// No run decided this one, so it holds for the death the sweep saw and no other state (§12).
	const sameDeath = (r: DeadRow) => !result || (r.verdict.state === "dead" && r.key === result.key && !r.record.wrapped && r.stands === true);
	const changed = "it changed since the sweep found it dead";
	if (!sameDeath(row)) throw new ReviveRefused(changed);
	const rivals = livePanes(first.everywhere, first.sessions, row.record.pane);
	if(box&&(row.key!==box.key||row.record.role!== 'main'||row.verdict.state!=='dead'&&row.verdict.state!=='restoring'))throw new ReviveRefused('The report changed before revive');
	const refusal = roleRefusal(row, { reportDelegate:box?.delegate, integrationOff: env.integrationOff?.() ?? false, live: rivals, sessions: first.sessions });
	if (refusal) throw new ReviveRefused(refusal);
	const unlock = takeLock(env.stateDir, row.file, Date.now());
	try {
		const now = Date.now(), ledger = readLedger(env.stateDir, row.file, row.session);
		key ??= deathKey(row.file) ?? ""; // a reopened main's death is its close-out's
		const tried = ledger.attempts.find((a) => a.key === key && a.outcome !== "refused" && (!box||a.outcome==='revived'));
		if (!parking && tried) throw new ReviveRefused(`this death was already tried at ${new Date(tried.at).toISOString()} (${tried.outcome}${tried.error ? `: ${tried.error}` : ""}); a tower tries each death once, and the boss decides a retry`);
		const failed = failedIn(ledger, now).at(-1);
		if (!parking && !box && failed) throw new ReviveRefused(`a revive of it failed at ${new Date(failed.at).toISOString()} (${failed.error ?? "no reason kept"}); a tower does not try it again for 24 h, and the boss decides a retry`);
		const recent = revivedIn(ledger, now);
		if (!parking && recent.length >= MAX_REVIVES) throw new ReviveRefused(`it was revived ${recent.length} times in the last 24 h (the limit is ${MAX_REVIVES}): it keeps dying, so the boss looks at it first`);
		// A train has its own checks (§4, P4): its board says it is still under way, its writer is gone, and no pane carries its code; the open's "a code is used once" is set aside on this path, and on the opener's take-back of a train whose session still runs (train/takeback.ts).
		const train = row.train;
		if (train) {
			const read = readTrain(env.stateDir, train.project, train.code);
			if (!read?.ok) throw new ReviveRefused(`the trainboard of ${trainLabel(train.code)} of project ${train.project} cannot be read${read && !read.ok ? `: ${read.reason}` : ""}`);
			if (read.end || boardState(read.board, { now, alive: false, ...(read.end ? { end: read.end } : {}) }) === "ended") throw new ReviveRefused(`${trainLabel(train.code)} of project ${train.project} has ended (its board says so); a new train takes a new code`);
			if (read.board.writer.session !== row.session) throw new ReviveRefused(`the trainboard of ${trainLabel(train.code)} was written by session ${read.board.writer.session.slice(0, 8)}, not this one`);
			if (writerAlive(read.board.writer)) throw new ReviveRefused(`the writer of ${trainLabel(train.code)}'s board (pid ${read.board.writer.pid}) is still running`);
			if (rivals.some((p) => trainFromToken(p.tokens?.sb_train)?.code === train.code && trainFromToken(p.tokens?.sb_train)?.project === train.project)) throw new ReviveRefused(`a live pane carries ${trainLabel(train.code)} of project ${train.project}`);
			if (env.integrationOff?.()) throw new ReviveRefused("a train is not revived: integration is off on this computer");
		}
		// The cap of an opened main (§5): a tower-opened main takes its place back, so a sender that has another opened main now refuses it; a workspace has no limit (2026-12-04). A boss-opened main counts toward none.
		const here = rivals.filter((p) => p.workspace_id === workspace.workspace_id);
		// A fork's main takes no place (2026-12-04): its record names its session, the one revived here or a rival's.
		const forked = forkPanes(env.stateDir, first.sessions);
		if (!parking && !box && !train && row.openedBy && !integratorOf(row.openedBy) && !readFork(forksDir(env.stateDir), row.session)) {
			const ofSender = here.filter((p) => !forked.has(p.pane_id) && p.tokens?.sb_opened_by === row.openedBy && p.tokens!.sb_role !== TRAIN && !(p.tokens!.sb_role === undefined && p.tokens!.sb_train)).length;
			if (ofSender) throw new ReviveRefused(`its sender ${row.openedBy.slice(0, 40)} already has an opened main running in workspace ${workspace.label} (a sender gets one at a time): close one first`);
		}
		const cwd = sessionHeader(row.file)?.cwd ?? dir;
		await assertSettingsSafe([cwd]);
		// The second look, just before the start: a Herdr restore or a hand `pi --session` that came meanwhile wins.
		const again = (await look()).rows.find((r) => r.file === row.file);
		if (again && !sameDeath(again)) throw new ReviveRefused(changed);
		unsure(again);
		if (!again || !samePark(again) || !revivable(again)) throw new ReviveRefused(`it is ${again?.verdict.state ?? "gone"} now${again ? `: ${again.verdict.reason}` : ""}`);
		if (again.record.pane !== row.record.pane) throw new ReviveRefused("the recorded pane changed");
		const restore = inCore(again.record.pane) && again.stuck;
		const { tabId, paneId } = restore ? { tabId: row.record.tab, paneId: row.record.pane }
			: await createTab(inCore(row.record.pane) ? run : run.herdr ?? run, workspace.workspace_id, cwd,
				[`STRAW_BOSS_ROLE=${train ? TRAIN : "main"}`], reviveLabel(row), inCore(row.record.pane) ? row.session : undefined);
		const attempt = (outcome: "revived" | "failed", more: { error?: string; tab?: string; pane?: string } = {}) => updateLedger(env.stateDir!, row.file, Date.now(), (l) => void l.attempts.push({ at: Date.now(), key: key!, by: env.tower().id, outcome, reason: why, ...more }));
		const receipt = restore ? requestedRestore(env.stateDir, paneId) : undefined;
		try {
			if (restore) await run(["pane", "restore", paneId, row.session, row.file]).catch(error => {
				if (error instanceof HerdrError && error.code === "not_sent") throw new ReviveRefused(error.message);
				throw error;
			});
			else {
				await report(run, "pane", paneId, { sb_open_main: "1", [REVIVE_TOKEN]: keyOf(row.file), ...(row.openedBy ? { sb_opened_by: row.openedBy } : {}), ...(train ? { sb_train: trainToken(train) } : {}), ...(!train && row.record.duty && !sessionNotes(row.file).duty ? { sb_open_duty: row.record.duty } : {}) });
				// pi restores the session's own name under --session, so no --name is given.
				const flags = train ? [] : restartFlags(env.stateDir, row.session, row.kind);
				await startPi(run, sleep, `revive-${randomUUID().slice(0, 8)}`, paneId, [...flags, "--session", row.file]);
			}
			let launch: string | undefined;
			const wanted = train ? TRAIN : "main";
			const main = await waitPastTrust(sleep, async () => {
				const pane = (await panes(run, workspace.workspace_id)).find(p => p.pane_id === paneId);
				if (pane?.tokens?.sb_role !== wanted) return undefined;
				launch = pane.terminal_id;
				const mine = (await env.sessions()).find((s) => s.herdrLocation?.paneId === paneId);
				if (mine && mine.id !== row.session) throw new Error(`the pi in pane ${paneId} joined as session ${mine.id.slice(0, 8)}, not ${row.session.slice(0, 8)}: it is no revive of that session`);
				return mine;
			}, MAIN_WAIT_MS, 500, env.trustDir ? { dir: env.trustDir, pane: paneId } : undefined);
			if (!main) throw new Error(`The pi in pane ${paneId} did not come back as the ${wanted} of session ${row.session.slice(0, 8)} within ${MAIN_WAIT_MS / 1000} s`);
			// Two pis on one session file: a restore or a hand start raced this one, and the other pi wins.
			const ps = await panes(run), twins = ps.filter(p => p.pane_id !== paneId && p.agent_session?.value === row.file).map(p => p.pane_id);
			const held = coreHolder(ps, row.file, row.session, undefined, paneId);
			if (held && !twins.includes(held)) twins.push(held);
			if (twins.length) {
				const other = twins.join(", ");
				if (restore) try { await terminal.closePane(paneId); }
				catch { throw new ReviveRefused(`Could not confirm the close of ${paneId}; both may run this session file in ${paneId} and ${other}. Check both panes now.`); }
				throw new ReviveRefused(`another pane (${other}) runs this session file now; the revived pi was closed, and that one keeps it`);
			}
			adoptWork(env.stateDir, row.session, main.id, Date.now()); // before a word reaches it: work that had ended without it goes on
			if (parking) await deliverPark(env.stateDir, row, env.send, Date.now);
			else {
				const missed = ownMail(readLedger(env.stateDir, row.file, row.session).missed);
				const sent = await env.send(main.id, reviveHandoff({ row, tower: env.tower(), tab: tabId, workspace: workspace.label, reason: why, waits: env.waitsOf?.(row.session) ?? [], missed, now: Date.now(), ...(origin ? { origin } : {}), ...(result ? { result: result.text } : {}), ...((h) => (h ? { held: heldLine(holderName(h)) } : {}))(heldHere(env.stateDir!, Date.now())) }));
				if (sent.status !== "sent") throw new Error(`The revived ${wanted} ${main.name ?? main.id} did not take the handoff: ${sent.status} ${sent.code ?? ""} ${sent.detail ?? ""}`.trim());
				receipt?.(launch);
				updateLedger(env.stateDir, row.file, Date.now(), l => { l.missed = l.missed.filter(m => !missed.some(old => m.at === old.at && m.from === old.from && m.text === old.text)); });
				attempt("revived", { tab: tabId, pane: paneId });
			}
			if (parking) receipt?.(launch);
			const closedOld = await closeOldTab(env, row, paneId).catch(() => undefined);
			return { tab: tabId, pane: paneId, main: main.id, file: row.file, ...(row.name ? { name: row.name } : {}), ...(row.kind ? { kind: row.kind } : {}), ...(train ? { train } : {}), ...(row.openedBy ? { openedBy: row.openedBy } : {}), ...(closedOld ? { closedOld } : {}) };
		} catch (error) {
			if (!restore) await terminal.closePane(paneId).catch(() => {}); // the pane it made, never the tab: a split the boss made there meanwhile stays (Herdr closes an emptied tab)
			if (!parking && !(error instanceof ReviveRefused)) attempt("failed", { error: (error as Error).message.slice(0, 300) });
			throw error;
		} finally { receipt?.(); }
	} finally {
		unlock();
	}
}
/**
 * D3: the old tab is closed only when the tower opened it (the record names an opener) and its one pane is the dead pane, sitting at a bare shell: `process-info` lists the shell alone in the foreground. Anything else stays for the boss.
 * It closes by its pane, never by a tab close: Herdr takes the tab its last pane leaves, and a pane split into it since the look stays (boss 2026-11-27).
 */
async function closeOldTab(env: OpenerEnv, row: DeadRow, newPane: string): Promise<string | undefined> {
	if (!row.openedBy || row.record.tab === undefined) return undefined;
	const inTab = (await panes(env.run, row.record.workspace)).filter((p) => p.tab_id === row.record.tab);
	if (inTab.length !== 1 || inTab[0]!.pane_id !== row.record.pane || inTab[0]!.pane_id === newPane) return undefined;
	const info = await processReader({ run: (args) => env.run(args) })(row.record.pane), fg = info?.foreground_processes ?? [];
	if (!(fg.length === 1 && typeof info?.shell_pid === "number" && fg[0]!.pid === info.shell_pid)) return undefined;
	await (env.terminal ?? herdrOperations(env)).closePane(row.record.pane);
	return row.record.tab;
}
/** What a main's own handover needs (docs/specs/2026-11-23-tower-revive.md §8): the same safe start as an open, in the main's own workspace. */
export interface SuccessorEnv {
	stateDir: string;
	terminal?: Pick<TerminalOperations, "closePane">;
	run: HerdrRun;
	sleep: Sleep;
	workspaceId: string;
	cwd: string;
	sessions(): Promise<Session[]>;
	send(to: string, message: string): Promise<{ status: string; code?: string; detail?: string }>;
	trustDir?: string;
	/** Hands the old main's topic to its successor (topicmain.ts `inherit`), once it joined and before the handoff reaches it, so its first turn is held to the topic the tower recorded and derives none; a throw stops the handover. */
	inherit?(main: string): void;
	/** Told the successor's id as soon as it joined, before anything is handed to it: the todo carry and the heir mark (carry.ts) are written then; a throw stops the handover. */
	heir?(main: string, tab: string, pane: string): void;
}
export interface SuccessorRequest { unanswered?: string; retained?:{loop:boolean;monitor:boolean}; switchModel?:string; checkSwitch?():void; monitors?: boolean; waits?: string; from: { id: string; name: string }; handoff: string; todosPath?: string; fromFile?: string; carry?: boolean; reason: string; duty?: MainKind; /** The project whose lead seat goes with the handover (lead.ts). */ lead?: string; openedBy?: string; /** The boss wrote to the main that hands over (state.ts). */ bossWrote?: true }
export interface Successor { tab: string; pane: string; main: string; name: string }

/** The successor's first prompt: the handoff file to read, and who handed over. Facts only; the session-rotation rule says the rest. */
export const successorPrompt = (r: SuccessorRequest) => [
	`Straw Boss: main ${r.from.name} (session ${r.from.id}) opened this tab for you with boss_handover and handed its work over to you; its reason: ${r.reason}.`,
	...instructions(r, 'handover'),
	...(r.lead ? [`The lead seat of project ${r.lead} passes to you with this handover; the boss is not asked again, and you take no step for it.`] : []),
	r.duty === "releaser" ? "Take over as coordinator first. Tell the old main with call_peer (to: caller) to give up release duty. Claim boss_duty releaser before any release work; if occupied, stop and report the hold." : `Your kind is already ${r.duty ?? "coordinator"} and your name is the old main's. Then tell ${r.from.name} with call_peer (to: caller) that you took over; it gives up its role after that.`,
	...(r.unanswered ? [`The boss's unanswered message follows verbatim. Part of it may be done already: check the handoff, then answer it first:\n${r.unanswered}`] : []),
].join("\n");

/**
 * Opens a main's successor: a new tab in its workspace with `STRAW_BOSS_ROLE=main`, the one-time claim, the old main's opener and kind, and pi started under the old main's name; once the new pi is the tab's main it gets the handoff
 * path as its first prompt. A failure closes the tab it made. The caller holds the one-successor rule.
 */
export async function openSuccessor(env: SuccessorEnv, r: SuccessorRequest): Promise<Successor> {
	const { run, sleep, terminal = herdrOperations(run) } = env;
	if (isRoleLabel(tabLabel(r.from.name).trim())) throw new OpenLimitError("this main's name is the label of a tower's or a train's tab; rename it first");
	await assertSettingsSafe([env.cwd]);
	const tab = await newMainTab(run, env.workspaceId, env.cwd, tabLabel(r.from.name), env.stateDir);
	try {
		const tokens = { sb_handover_from: r.from.id, ...(r.openedBy ? { sb_opened_by: r.openedBy } : {}), ...(r.bossWrote ? { sb_boss_wrote: "1" } : {}), ...(r.duty ? { sb_open_duty: r.duty === "releaser" ? "coordinator" : r.duty } : {}) };
		await tab.start(sleep, `next-${randomUUID().slice(0, 8)}`, ["--name", r.from.name, ...(r.switchModel ? mainFlags({model:r.switchModel}) : restartFlags(env.stateDir, r.from.id, r.duty))], tokens, () => r.checkSwitch?.());
		const { tabId, paneId } = tab;
		const main = await waitPastTrust(sleep, async () => {
			const tokens = (await panes(run, env.workspaceId)).find((p) => p.pane_id === paneId)?.tokens;
			return tokens?.sb_role === "main" ? (await env.sessions()).find((s) => s.herdrLocation?.paneId === paneId && s.id !== r.from.id) : undefined;
		}, MAIN_WAIT_MS, 500, env.trustDir ? { dir: env.trustDir, pane: paneId } : undefined);
		if (!main) throw new Error(`The pi in pane ${paneId} did not become the main agent of its tab within ${MAIN_WAIT_MS / 1000} s`);
		r.checkSwitch?.();
		env.heir?.(main.id, tabId, paneId);
		// A topic that cannot be written for the successor stops the handover (review F002): a successor without the tower's record would guess its own.
		try { env.inherit?.(main.id); } catch (error) { throw new Error(`Your topic could not be handed to the successor (${(error as Error).message}), so the handover stopped and its pane was closed; nothing was handed over. Try again, or tell the tower.`); }
		const sent = await env.send(main.id, [successorPrompt(r), tab.notice].filter(Boolean).join("\n"));
		if (sent.status !== "sent") throw new Error(`The successor ${main.name ?? main.id} did not take the handoff: ${sent.status} ${sent.code ?? ""} ${sent.detail ?? ""}`.trim());
		return { tab: tabId, pane: paneId, main: main.id, name: r.from.name };
	} catch (error) {
		await tab.discard(error, sleep, terminal);
		throw error;
	}
}
