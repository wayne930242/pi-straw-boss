import { where } from "./where.ts";
import { pastTool } from './past/live.ts';
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { BOSS_MARK, BRIEF_MARK, CRASH_FLAG, cleanLabel, eventIdMark, RETURNED_FLAG } from "./eventmarks.ts";
import { panes, type Place, TOWER_LABEL, tabs, workspaces } from "./herdr.ts";
import { createHereMark } from "./heremark.ts";
import { herdrOperations, type TabFocus } from "./terminal/herdr.ts";
import { every } from "./lanface.ts";
import { localeOf } from "./locale.ts";
import { runWaitCommand, waitUi } from "./waitcmd.ts";
import { registerWaitAsk } from "./waitask.ts";
import type { DigestRow } from "./server/waitlist.ts";
import { waitBlock, waitHint } from "./towerprompt/waitblock.ts";
import { createApproval } from "./link/approval.ts";
import type { Level } from "./link/config.ts";
import type { Link } from "./link/runtime.ts";
import { HERE_ONLY } from "./link/request.ts";
import { ALLY_ESCALATE_DESCRIPTION, allyEscalateParameters } from "./link/waitcall.ts";
import { poolHelp, registerHelp, towerHelp } from './toolhelp.ts';
import { finishPromotion, type reservePromotion } from "./pool/promote.ts";
import { POOL_UNPLACEABLE_DESCRIPTION, poolUnplaceableParameters } from "./pool/tool.ts";
import type { ServerLook } from "./server-look.ts";
import { OPEN_CALL_MS } from "./trust/wait.ts";
import { towerRunsEnabled } from "./server/towerruns.ts";
import { systemLoadPerCore, underLoad } from "./server/load.ts";
import { markRun } from "./runmark.ts";
import { registerBossAuto, registerHeadSend, registerLedgerSweep, registerWorkspaceOpen } from "./runhead.ts";
import { refusedForRun } from "./runallow.ts";
import { beganOf, startOf as processStart } from "./startof.ts";
import { promptSet } from "./trainswitch.ts";
import { ALLY_ENTRY, ENTRY, type Kit } from "./state.ts";
import { MEMORY_DESCRIPTION, memoryParameters } from "./memorytool.ts";
import { createTools, FORWARD_DESCRIPTION, LINK_REQUEST_DESCRIPTION, linkRequestParameters } from "./tools.ts";
import { steerKept } from "./host/result-delivery.ts";
import { prepareMain, type MainInput } from "./host/main-model.ts";
import type { MainFacts } from "./host/main-facts.ts";

// A pi the sb server started for a tower run (docs/specs/2026-10-26-sb-backend.md, Local runs): it is a short life of its own and no part of a tab's net. At its start it claims its run over the
// control socket (`--sb-run <run id>`; a pi without the flag in a standing pane asks `pane-role`), gets the brief and a run token, registers the tower tools as clients of the server, and lives off
// the server's queue: it polls, takes one event at each idle moment as a `straw-tower` message, and ends with `tower_done`. Nothing here joins a net, publishes tokens, or runs the guard.

type Answer = { ok: boolean; error?: string; [key: string]: unknown };
export interface RunSideDeps {
	terminal?: TabFocus;
	/** Replaces the control socket: one request to the sb server, answered (a test hands the run the server of its world). */
	ask?: (request: Record<string, unknown>, deadline?: number) => Promise<Answer>;
	/** How often a run polls, how long its claim is held, how long the server may stay out of reach (no answer, or a refusal) before the run gives up, how long a trigger may take to start the turn, and how long a pi in a tower-glyph tab waits for a server. */
	pollMs?: number;
	claimWaitMs?: number;
	lostMs?: number;
	startMs?: number;
	glyphWaitMs?: number;
	/** Reads a process's start time (a test counts the reads); `startOf` by default. */
	startOf?: (pid: number) => string | undefined;
	/** The load per core: the claim's wait and `lostMs` stretch with it, as the server's own waits do (load.ts). */ loadPerCore?: () => number;
}
export const MESSAGE = "straw-tower";
const POLL_MS = 1000, CLAIM_WAIT_MS = 35_000, LOST_MS = 30_000, TURN_START_MS = 15_000, GLYPH_WAIT_MS = 30_000;
/** The boss's words in the run's session are told to the server at most this often: its silence is judged in minutes. */
const BOSS_SIGN_MS = 15_000;
/** How long the boss's last words at this pane count as his being there: the server's `bossAway` (runs.ts), the idle span a run waits for his silence. */
const BOSS_AT_PANE_MS = 10 * 60_000;
/** A run's pane tokens: the tower's standing pane and an ally run's pane. */
export const RUN_PANE_ROLES = new Set(["tower", "ally", "head"]);
/** A `/reload` makes a new instance of the extension in the same process: the claim stays with the process. */
const KEPT = Symbol.for("pi-straw-boss.run");
interface Peer { device: string; label: string; short: string; team: string; teamName: string }
/** `brief` goes into the run's system section; `live` (a head run's: headbrief.ts `buildHeadSplit`) is the part that differs from run to run, given to the model as a message so the section stays the same bytes. */
interface Claim { token: string; kind: "local" | "ally" | "head"; level?: string; peer?: Peer; run: string; workspace: string; identity: string; label: string; brief: string; live?: string; /** The server's child (runchild.ts): its approvals are the server's dialogs. */ headless?: boolean }
type Found = { role: "none" | "quit"; reason?: string };
interface Event { id: string; kind: string; text: string; from?: { id: string; name?: string }; flag?: string; door?: string; press?: boolean }
type Command = { type: "steer"; text: string } | { type: "quit" } | { type: "confirmed"; dialogId: string; allow: boolean };

const NO_SUBAGENTS = "A tower run dispatches no subagents: one would outlive the run. Open a main for the work with boss_open_main, or route it to the main that owns it.";
// The note of a tower_done made beside other calls is written before their results: on 2026-11-29 such a turn's forward failed and its tower_done ended the run as "forwarded" (`batch` below).
const ALONE = "tower_done ends the run, so it goes alone: call it in a turn with no other tool call, once you have read what your other calls answered (a send, a forward or an open can fail, and your note must say what happened). Read those results now and act on them; then call tower_done again on its own.";
/** `tower_reply`, a local and an ally run's (the server's runtools.ts `SEND_ARGS` names what each parameter is to a delivery id). */
export const towerReplyParameters = () => Type.Object({
	to: Type.String({ description: "The session's intercom name or session id." }),
	message: Type.String({ description: "The answer, terse: what the session needs to know or do." }),
	reply: Type.Optional(Type.Boolean({ description: "Whether you wait for an answer. Default false." })),
	basis: Type.Optional(Type.String({ description: "Auto mode: when this answers a blocked call_tower, the memory id (S<n>, D<n>) or the boss event id you answer from; without a valid one the return list shows basis none." })),
	forward: Type.Optional(Type.String({ description: FORWARD_DESCRIPTION })),
	slip: Type.Optional(Type.String({ description: "The [event id: …] of a car slip this session sent you that does not go: the message tells it why. It settles that slip for tower_done (a reply without it settles none), and counts only once the session itself took it." })),
	event: Type.Optional(Type.String({ description: "The [event id: …] of the message this reply answers, when it is not the one this turn began with. A reply settles that one event, never the sender's others." })),
});
const BLOCKED = "In a tower run, answer a local session with tower_reply (or tower_send to a tower): intercom would carry this run's own short-lived id, and the answer would reach a pi that has already exited.";
/** The tower tools a local run registers (the same descriptions and schemas as a resident tower's, tools.ts), each now a client of the server. */
const REGISTERED = new Set(["call_tower", "boss_server", "tower_list", "board_read", "tower_send", "boss_open_main", "boss_close_main", "boss_revive_main", "tower_topic", "tower_line"]);
/** What the head tower's run registers through the tower tools' own definitions (docs/specs/2026-11-04-head-tower.md, Tools and limits); its `tower_send` and `tower_memory` are its own below. */
const HEAD_REGISTERED = new Set(["tower_list", "board_read", "boss_server", "boss_revive_main"]);
/** What an ally run registers: no `call_tower`, `boss_server`, or `link_request`; the server refuses them by the run's kind as well. */
const ALLY_REGISTERED = new Set(["tower_list", "board_read", "tower_send", "boss_open_main", "boss_close_main"]);
/** pi-intercom's custom message: an ally run's context drops it, as a backstop to the blocked tool. */
const INTERCOM_MESSAGE = "intercom_message";
const text = (v: unknown) => (typeof v === "string" ? v : "");

/** An event opens with a code-written marker and queue ID on the first line; for intercom, the sender controls none of that line. */
export function eventText(e: Pick<Event, "id" | "kind" | "text" | "flag" | "from">): string {
	// Ally runs already get the verified header (device, team, and the ask it carries) before the peer's text.
	if (e.kind === "link") return e.text;
	const tail = `${eventIdMark(e.id)}${e.flag === "crash" ? `\n${CRASH_FLAG}` : e.flag === "returned" ? `\n${RETURNED_FLAG}` : ""}\n${e.text}`;
	if (e.kind === "boss") return `${BOSS_MARK}${tail}`;
	if (e.kind === "notice") return `[notice from the sb server]${tail}`;
	if (e.kind === "timer") return `[your wakeAfter follow-up is due]${tail}`;
	const label = (v = "") => cleanLabel(v);
	const sender = e.from ? `${label(e.from.name) ? `${label(e.from.name)} ` : ""}(${label(e.from.id)})` : "an unknown sender";
	return `[intercom from ${sender}]${tail}`;
}

export function createRunMode(kit: Kit, look: Pick<ServerLook, "ask"> | undefined, deps: RunSideDeps = {}, link?: Link) {
	const { pi, cfg, s, guiDir, tell } = kit;
	const { env } = cfg;
	const { pollMs = POLL_MS, claimWaitMs = CLAIM_WAIT_MS, lostMs = LOST_MS, startMs = TURN_START_MS, glyphWaitMs = GLYPH_WAIT_MS, startOf = processStart, loadPerCore = systemLoadPerCore } = deps;
	pi.registerFlag("sb-run", { description: "The id of the tower run this pi was started for (set by the sb server; do not pass it by hand)", type: "string" });

	let mode: "unknown" | "run" | "normal" = "unknown", claim: Claim | undefined, ctx: ExtensionContext | undefined;
	// A claim alone is not readiness: an ally still needs its sender pinned, and shutdown can be deferred.
	let toolsReady = false;
	let timer: ReturnType<typeof setInterval> | undefined, polling = false, ending = false, closing = false;
	// The turn a message was sent for has not begun, or one is under way: the run is not idle for the server until it settles.
	let inTurn = false, triggered: number | undefined, outOfReach: number | undefined;
	// The tool call ids of the model's last message: a tower_done among others is refused (ALONE). Whether it ended in an error: the polls say so, for the server reads no stream of a pi in a pane (runinfra.ts).
	let batch: string[] = [], modelFailed = false;
	// The server's event a sent message is for, and the one that started the turn under way: only an event's own message starts a turn that carries it (a steer, the boss's typing, or a notice does not).
	let startedBy: string | undefined, turnStarter: string | undefined;
	// The line the boss typed at this pane, the way an event starts a turn: set at the idle `input`, moved at `agent_start`, cleared at `agent_settled`, and numbered per run, so the server counts each typed line once (auto mode, §2).
	let typedSeq = 0, startedTyped: { text: string; seq: number; at: number } | undefined, turnTyped: typeof startedTyped;
	// A quit the server ordered while the turn runs. pi would keep `ctx.shutdown()` itself and honour it at its next idle moment with no way to take it back, so the run holds the order instead: a server that restarted meanwhile (the run claims again) never ordered it, and the run goes on.
	let quitOrdered = false;
	// Pin the section at the first turn; `briefSent` tracks the newest brief sent as a message.
	let registered = false, bossSign: number | undefined, bossTyped = false, signing: Promise<unknown> | undefined, briefSent: string | undefined, section: { text: string; fixed?: string } | undefined;
	// Where the boss's last words in this run came from: this pane (typed in this pi, or written at the pane's own tower prompt: the server marks that event `door: "pane"`) or elsewhere (the GUI's composer, another pi). `boss_wait_ask`
	// draws a card only while it is this pane (docs/specs/2026-11-16-wait-cards-flow.md, D4): a boss in the GUI has the card there, and a dialog in a terminal he does not see answers nothing. A press is his button, not his words, and moves nothing.
	let bossDoor: "pane" | "away" | undefined, bossDoorAt = 0;
	let epoch = 0;

	// Every request goes through the session's look at the server (server-look.ts), which passes the record through the owner gate before it is trusted or a secret is sent to its socket (R13-F003):
	// a run never reads the record itself. It starts nothing: a run of a server that is gone has nothing to run for.
	const ask = deps.ask ?? (async (request: Record<string, unknown>, deadline?: number): Promise<Answer> => {
		if (!look) throw new Error("this session has no look at the sb server");
		// A ledger sweep, and a headless run's approval (the boss has the gate's ten minutes), take longer than the look's 30 s.
		const tool = request.cmd === "run-tool" ? request.tool : undefined;
		const timeoutMs = tool === "boss_open_main" ? OPEN_CALL_MS : (claim?.kind === "head" && tool === "ledger_sweep") || request.cmd === "run-approve" ? 11 * 60_000 : undefined;
		return look.ask(request, { start: "never", deadline, timeoutMs });
	});
	const sleep = (ms: number) => cfg.sleep(ms);

	/** One request of a run with its token: the answer, or the reason it was refused as an error. */
	const call = async (request: Record<string, unknown>): Promise<Answer> => {
		const answer = await ask({ ...request, token: claim?.token });
		if (!answer.ok) throw Object.assign(new Error(String(answer.error ?? "the sb server refused the request")), { reply: answer });
		return answer;
	};

	// An ally run is one remote turn for its whole session (docs/specs/2026-10-26-sb-backend.md, Security: Remote turns after the split): the hooks of link/hooks.ts, registered by the session's link module, hold every
	// call to the level of its sender, which the claim fixes and the policy can only lower. The `forward` confirm to the sender's device goes through the server with the run's token, which pins the device; its answer
	// comes back as a command at the poll.
	/** Pins an ally run's turn to its sender; false for an ally claim that cannot be pinned (no peer, or no link module), which must not run unpinned with every tool. */
	const pinPeer = (): boolean => {
		if (claim?.kind !== "ally") return true;
		const peer = claim.peer;
		if (!peer || !link) return false;
		link.pinRun({ id: peer.device, short: peer.short, label: peer.label, team: peer.team, floor: (["reply", "forward", "dispatch"].includes(claim!.level ?? "") ? claim!.level : "reply") as Level }, async (op) => (await call({ cmd: "link", body: op })).answer as Answer, claim.headless ? (c) => serverConfirm(c.toolCallId, { kind: "gate", tool: c.tool, args: c.input }) : undefined);
		return true;
	};
	const approval = createApproval({ bus: pi.events, onError: () => {} });
	/**
	 * A headless run's confirm (REV-F002): RPC mode has no terminal, and no bridge carries a dialog to the hub, so the server raises the approval itself as the run's dialog (`run-approve`), from what it holds of the
	 * call, and notes its own Allow on the boss's yes. The run only learns the answer: nothing it sends can answer the dialog. An aborted call withdraws it.
	 */
	const serverConfirm = (toolCallId: string, what: Record<string, unknown>) => ({
		async confirm(_title: string, _message: string, opts?: { signal?: AbortSignal }): Promise<boolean> {
			const drop = () => void call({ cmd: "run-approve", toolCallId, drop: true }).catch(() => {});
			if (opts?.signal?.aborted) return false;
			opts?.signal?.addEventListener("abort", drop, { once: true });
			try {
				return (await call({ cmd: "run-approve", toolCallId, ...what })).approved === true;
			} catch (error) {
				tell(`Straw Boss: the approval could not be asked: ${(error as Error).message}`, "warning");
				return false;
			} finally {
				opts?.signal?.removeEventListener("abort", drop);
			}
		},
	});

	// --- claiming --------------------------------------------------------------------------------------------------------------------------------------------------

	/** The claim of the run id this pi was started with; held answers are asked again each second for `claimWaitMs`. Rejects with the server's reason. */
	async function claimRun(runId: string): Promise<Claim> {
		const cutoff = !claim && Number(env.STRAW_BOSS_CLAIM_UNTIL), end = Math.min(cfg.now() + underLoad(claimWaitMs, loadPerCore()), cutoff && Number.isFinite(cutoff) ? cutoff : Infinity), began = beganOf(process.pid, { startOf });
		let reason = "the sb server did not settle the claim in time";
		while (cfg.now() < end) {
			const answer = await ask({ cmd: "claim", runId, pane: where(env).paneId ?? "", pid: process.pid, liveBrief: true, ...began, ...(env.STRAW_BOSS_RUN_NONCE ? { nonce: env.STRAW_BOSS_RUN_NONCE } : {}) }, end); // `liveBrief`: this build takes a brief in two texts; an older server ignores the word and answers one
			if (!answer.ok) {
				reason = String(answer.error ?? "the claim was refused");
				if (!answer.retryHello) throw new Error(reason);
			} else if (!answer.wait) {
				// SAFETY: a claim answered `ok` and not `wait` carries the Claim fields (runs.ts, ClaimReply).
				return answer as unknown as Claim;
			}
			else reason = "the sb server did not settle the claim in time";
			const left = end - cfg.now();
			if (left > 0) await sleep(Math.min(left, 1000));
		}
		throw new Error(reason);
	}
	/** Whether this session was an ally run's: the run wrote the marker into it, and it outlives the server's run records. */
	function allyMarked(context: ExtensionContext): boolean {
		try { return context.sessionManager.getBranch().some((e) => e.type === "custom" && e.customType === ALLY_ENTRY); } catch { return false; }
	}
	async function paneRole(context: ExtensionContext): Promise<Found> {
		const { paneId: pane, workspaceId: workspace } = where(env);
		// Without the flag file no sb server runs towers, so no pane is one (and a session asks Herdr nothing at its start for this).
		if (!pane || !workspace || !towerRunsEnabled(guiDir)) return { role: "none" };
		const file = (() => { try { return context.sessionManager.getSessionFile() || undefined; } catch { return undefined; } })();
		// The server answers `quit` for it and for nothing else: an ally run's session is never the boss's, however old its run record is.
		const ally = allyMarked(context);
		const mine = (await panes(cfg.run, workspace).catch(() => [])).find((p) => p.pane_id === pane);
		const marked = RUN_PANE_ROLES.has(mine?.tokens?.sb_role ?? "");
		// Herdr drops the pane tokens at a restart until the server publishes them again, so a pi resumed first finds its pane unmarked: a pane in a tab with the tower label is asked about too (not a resident tower the session started itself, which carries STRAW_BOSS_ROLE=tower), and waits
		// up to 30 s for a live server and for its takeover (docs/specs/2026-10-26-sb-backend.md, Local runs, step 2).
		const glyph = !marked && mine !== undefined && (await tabs(cfg.run, workspace).catch(() => [])).some((t) => t.tab_id === mine.tab_id && t.label === TOWER_LABEL);
		const residentEnv = env.STRAW_BOSS_ROLE === "tower";
		if (!marked && !glyph && !residentEnv && !ally) return { role: "none" };
		const end = cfg.now() + (glyph ? glyphWaitMs : deps.claimWaitMs ?? 10_000);
		for (;;) {
			const answer = await ask({ cmd: "pane-role", pane, pid: process.pid, ...(residentEnv ? { residentEnv } : {}), ...(file ? { file } : {}), ...(ally ? { ally: true } : {}) }).catch(() => undefined);
			// An inherited tower environment is not a resident of an older build handing its pane over.
			if (residentEnv && (marked || answer?.standing === true)) s.isTower = false;
			// No server to ask: a marked pane's pi is what it was before; one in a tower tab keeps asking until its wait is over.
			if (!answer?.ok && (!glyph || residentEnv)) return { role: "none" };
			if (answer?.ok && answer.role !== "wait") {
				return answer.role === "quit" ? { role: "quit", reason: typeof answer.reason === "string" ? answer.reason : undefined } : { role: "none" };
			}
			if (cfg.now() >= end) return { role: "none" };
			await sleep(1000);
		}
	}

	// --- the tools ---------------------------------------------------------------------------------------------------------------------------------------------------

	/** A tower tool of the run: the server does the work as the tower identity and the run only shows what came back. */
	const tool = async (name: string, args: unknown, toolCallId?: string): Promise<{ text: string; details?: unknown }> => {
		// The event that started this turn is reported with every call (the head's relay=boss, runs.ts `bossTaken`): the server checks it, the model cannot say it.
		const answer = await call({ cmd: "run-tool", tool: name, args, ...(toolCallId ? { toolCallId } : {}), ...(turnStarter ? { turn: turnStarter } : {}), ...(turnTyped ? { typed: turnTyped.text, seq: turnTyped.seq, typedAt: turnTyped.at } : {}) });
		return { text: text(answer.text) || "(no text)", ...(answer.details !== undefined ? { details: answer.details } : {}) };
	};
	// `/boss wait` in the run's own pane (waitcmd.ts): the one /boss command a run takes, typed by the boss. It makes the requests a session makes (the hello secret, never this run's token: `tower-memory` and `boss-waits` stay refused to a run
	// token) and draws its dialogs terminal-only, under the here mark. The run's model is given no tool that presses, and an event reaches it as a message, never as typed input, so nothing a model or a peer writes can run the command.
	const bossHere = createHereMark({ ask: (request) => ask(request), pane: where(env).paneId ?? null, every: cfg.face?.every ?? every, kind: "wait" });
	// A session's request from this pane's dialogs: the boss's reply to a card names this pane as its sender, and one to this run's own tower (the head's, for the head's run) says it was written here (`door`), as the pane's prompt says of its posts.
	const paneAsk = (request: Record<string, unknown>) => ask(request.cmd === "boss-waits" && request.ask === true ? { ...request, history: true } : request.cmd === "tower-event" || request.cmd === "head-event" ? { ...request, session: env.PI_INTERCOM_SESSION_ID, pane: where(env).paneId, pid: process.pid, ...((request.cmd === "tower-event" ? request.workspace === claim?.workspace : claim?.kind === "head") ? { door: "pane" } : {}) } : request);
	async function waits(args: string, context: ExtensionContext): Promise<void> {
		if (mode !== "run" || !claim || claim.kind === "ally") return tell("An ally run takes no /boss command: the boss is not its sender, and it ends with its message.", "warning");
		await runWaitCommand(args, {
			lang: localeOf(env, guiDir), interactive: context.hasUI, own: claim.workspace, tell, ui: waitUi(pi, context), here: bossHere, now: cfg.now, workspaces: () => workspaces(cfg.run), tabs: (workspace) => tabs(cfg.run, workspace),
			ask: paneAsk,
			memory: async (workspace, json) => {
				const r = await ask({ cmd: "tower-memory", workspace, json, via: "run-pane" });
				return { ok: r.ok, ...(typeof r.error === "string" ? { error: r.error } : {}), ...(typeof r.status === "number" ? { status: r.status } : {}), ...(typeof r.body === "object" && r.body !== null ? { body: Object.fromEntries(Object.entries(r.body)) } : {}) };
			},
			focus: async (tab) => void (await (deps.terminal ?? herdrOperations(cfg)).focusTab(tab)),
		});
	}
	// The cards that wait for the boss, from the digest every poll of a local or head run carries: a widget above the editor, which is screen only and never in the model's context. Redrawn when the lines change, gone when none are left.
	let waitsShown = "";
	function showWaits(answer: Answer) {
		if (!ctx || claim?.kind === "ally") return;
		const rows = Array.isArray(answer.waits) ? (answer.waits as DigestRow[]) : [], lang = localeOf(env, guiDir);
		const lines = rows.length ? [...waitBlock(rows, lang, "/boss wait"), `  ${waitHint(lang, "/boss wait")}`] : [];
		const key = JSON.stringify(lines);
		if (key === waitsShown) return;
		waitsShown = key;
		try {
			ctx.ui.setWidget("straw-waits", lines.length ? () => ({ render: () => lines, invalidate() {} }) : undefined);
		} catch { /* the session is already gone (a stale ctx after a reload or dispose) */ }
	}
	// A local run asks the server which checkout and sender its route resolves to, before posting anything. No request text in that lookup.
	const prepared = new WeakMap<object, Awaited<ReturnType<typeof prepareMain>>>();
	async function prepareOpen(input: MainInput, context: ExtensionContext, signal?: AbortSignal) {
		const { sender, fork, adopt, pool, forward, duty, topic, project } = input;
		return prepareMain(context, input, claim!.label, async () => {
			if (claim!.kind === "ally") return { folder: context.cwd, sender: { name: claim!.peer!.label, kind: "device" } };
			const result = await tool("main-open-facts", { sender, fork, adopt, pool, forward, duty, project, repos: topic?.repos });
			return result.details as MainFacts;
		}, signal);
	}
	function registerTools() {
		if (registered) return;
		registered = true;
		// The server verifies the exact arguments the remote gate showed. Approve the picked flags too, not just the raw call.
		if (claim!.kind === "ally") link!.prepareOpen(async (args, context) => {
			const pick = await prepareOpen(args as unknown as MainInput, context, context.signal);
			prepared.set(args, pick);
			return { ...args, ...pick.launch };
		});
		// The tools a tower has keep their descriptions and schemas (tools.ts): the same registrations are made through a pi whose registerTool swaps the body for a request to the server.
		const proxy = new Proxy(pi, {
			get(target, key) {
				if (key === "registerTool") {
					return (def: Parameters<ExtensionAPI["registerTool"]>[0]) => {
						if (!(claim!.kind === "ally" ? ALLY_REGISTERED : claim!.kind === "head" ? HEAD_REGISTERED : REGISTERED).has(def.name)) return;
						target.registerTool({ ...def, execute: async (id, params, signal, _update, context) => {
							if (def.name === 'call_tower') {
								const call = params as { why?: string; message?: string };
								if (call.why === 'help') return { content: [{ type: 'text', text: towerHelp() }], details: undefined };
								if (typeof call.message !== 'string') throw new Error('call_tower needs message');
							}
							const pick = def.name === "boss_open_main" ? prepared.get(params as object) ?? await prepareOpen(params as MainInput, context, signal) : undefined;
							const done = await tool(def.name, pick ? { ...params as object, ...pick.launch } : params, id);
							return { content: [{ type: "text" as const, text: done.text + (pick?.warning ?? "") }], details: done.details };
						} });
					};
				}
				const value = Reflect.get(target, key) as unknown;
				return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
			},
		});
		const unused = () => { throw new Error("not available in a tower run"); };
		// SAFETY: only the registrations of createTools run here (their bodies are replaced above); `s.at` is what addOpenMain builds from.
		const { paneId, tabId } = where(env);
		s.at = { workspaceId: claim!.workspace, paneId: paneId ?? "", tabId: tabId ?? "" } as Place;
		const tools = createTools({ ...kit, pi: proxy }, { rides: async () => undefined, post: unused, callTower: unused, status: unused, broadcast: unused, towerList: unused, towerSend: unused, read: unused, promote: unused, digest: undefined as never, closeMain: unused, link: undefined as never, server: claim!.kind !== "ally" ? ({} as never) : undefined, towerCall: true } as never);
		tools.addNetTools();
		tools.addOpenMain();
		tools.addReviveMain();
		tools.addTowerComms();
		if (claim!.kind === "local") {
			registerHelp(pi, 'run');
			registerLinkRequest();
			pi.registerTool({
				name: "pool", label: "pool", description: "On a promotion notice only: create the ticket for its item in its project. help: usage only.",
				parameters: Type.Object({ action: Type.Union([Type.Literal('promote'), Type.Literal('help')]), item: Type.Optional(Type.String()), project: Type.Optional(Type.String()), topic: Type.Optional(Type.String()) }, { additionalProperties: false }),
				execute: async (id, params) => {
					if (params.action === 'help') return { content: [{ type: 'text', text: poolHelp('run', params.topic) }], details: undefined };
					if (!params.item || !params.project || params.topic !== undefined) throw new Error(poolHelp('run', 'promote'));
					const reserved = await tool("pool", params, id);
					const done = await finishPromotion(kit, reserved.details as ReturnType<typeof reservePromotion>);
					return { content: [{ type: "text" as const, text: done.text }], details: done.details };
				},
			});
			for (const name of ["pool_unplaceable", "pool_drop"] as const) pi.registerTool({
				name, label: name, description: name === "pool_drop" ? "Drop a pool item of this workspace's project. Give item and why." : POOL_UNPLACEABLE_DESCRIPTION,
				parameters: name === "pool_drop" ? Type.Object({ item: Type.String(), why: Type.String() }) : poolUnplaceableParameters(),
				execute: async (id, params) => {
					const done = await tool(name, params, id);
					return { content: [{ type: "text" as const, text: done.text }], details: done.details };
				},
			});
		}
		if (claim!.kind === "ally") pi.registerTool({ name: "ally_escalate", label: "ally_escalate", description: ALLY_ESCALATE_DESCRIPTION, parameters: allyEscalateParameters(), execute: async (id, params) => ((done) => ({ content: [{ type: "text" as const, text: done.text }], details: done.details }))(await tool("ally_escalate", params, id)) });
		if (claim!.kind === "head") (registerHeadSend(pi, tool), registerBossAuto(pi, tool), registerLedgerSweep(pi, tool), registerWorkspaceOpen(pi, tool));
		// `boss_wait_ask` (waitask.ts): a local run shows its tower's cards, the head's run any tower's. Registered here and not proxied to `run-tool`, because it draws a dialog: its requests are a session's (the hello secret), never this
		// run's token. An ally run has none: the boss is not its sender.
		if (claim!.kind !== "ally") registerWaitAsk(pi, {
			lang: localeOf(env, guiDir), scope: () => (claim!.kind === "head" ? { kind: "all" } : { kind: "tower", workspace: claim!.workspace }), auto: { on: () => s.autoOn?.() === true }, ask: paneAsk, here: bossHere, now: cfg.now, every: cfg.face?.every ?? every, tell,
			...(claim!.headless ? { shown: async (wait: { workspace: string; id: string } | undefined) => void (await call({ cmd: "run-wait-shown", ...(wait ? { wait } : {}) })) } : {}),
			refusal: () => (
				bossDoor !== "pane" || cfg.now() - bossDoorAt >= BOSS_AT_PANE_MS ? "The boss is not at this pane: his last words in this run came from the GUI or another session, or he has not spoken at this pane for 10 minutes. The card stays open for the GUI and /boss wait; a dialog here would wait where he does not look." : undefined),
		});
		// The memory of the tower (towermemory.ts) is a local run's, and the head's: the server refuses the tool to an ally run by its kind as well.
		if (claim!.kind !== 'ally') pastTool(kit, () => mode === 'run' && (claim?.kind === 'local' || claim?.kind === 'head') && !s.remoteOrigin && !link?.remoteScope(), true);
		if (claim!.kind !== "ally") pi.registerTool({ name: "tower_memory", label: "tower_memory", description: MEMORY_DESCRIPTION, parameters: memoryParameters(), execute: async (id, params) => ({ content: [{ type: "text", text: (await tool("tower_memory", params, id)).text }], details: undefined }) });
		if (claim!.kind !== "head") pi.registerTool({
			name: "tower_reply", label: "tower_reply",
			description: "Answer one local session (a main or a chatter) by its intercom name or session id. It goes out under the tower's header, as the tower identity, so the answer reaches the session that asked. In a run this replaces intercom send. Not for the head tower: it takes only tower_send with head: true and inReplyTo.",
			parameters: towerReplyParameters(),
			execute: async (id, params) => {
				const done = await tool("tower_reply", params, id);
				return { content: [{ type: "text", text: done.text }], details: done.details };
			},
		});
		pi.registerTool({
			name: "tower_done", label: "tower_done",
			description: "End this run. Call it alone (no other tool call in the same turn), when nothing is left for you and you have read what your other calls answered, with a handoff note for your next run (what you routed, what waits for whom, what to check): one item per line, 1 to 1,200 characters. wakeAfter (5 to 240 minutes) asks for a follow-up run at that time; a later one replaces an earlier one. Refused while events are still for you (they come to you at your next idle moment), and while a car slip you took is neither forwarded nor answered to its sender.",
			parameters: Type.Object({
				note: Type.String({ description: "The handoff note: one item per line, 1 to 1,200 characters." }),
				wakeAfter: Type.Optional(Type.Number({ description: "Minutes until a follow-up run, 5 to 240. Local runs only." })),
			}),
			execute: async (_id, params, _signal, _update, context) => {
				await signing;
				if (closing) return { content: [{ type: "text", text: "The run is already ending." }], details: { closing: true } };
				const answer = await call({ cmd: "run-done", note: params.note, ...(params.wakeAfter !== undefined ? { wakeAfter: params.wakeAfter } : {}) });
				// The boss is in this run: the server does not end it, and the model is told why (docs/how-it-works.md, The boss in a run).
				if (answer.stay === true) return { content: [{ type: "text", text: text(answer.text) || "The boss is in this session: stay and answer them; the run ends when they quit it." }], details: { stay: true } };
				closing = true;
				// Pi leaves once this result is written: the server has recorded the note and marked the run closing.
				context.shutdown();
				return { content: [{ type: "text", text: "Done: the note is kept for your next run. This run ends now." }], details: { closing: true } };
			},
		});
	}

	/**
	 * `link_request` in a local run: the boss approves it in the dialog this run publishes, as in any session; the server asks the holder what the request does (`open`), carries it out only when the hub saw
	 * this approval close with a yes for this call (`run`), and an approval the boss refuses withdraws it (`drop`). An ally run has none (the server refuses it by the run's kind).
	 */
	function registerLinkRequest() {
		pi.registerTool({
			name: "link_request", label: "link_request", description: LINK_REQUEST_DESCRIPTION, parameters: linkRequestParameters(),
			execute: async (toolCallId, params, signal, _update, context) => {
				const args = Object.fromEntries(Object.entries(params.args ?? {}).filter((e): e is [string, string] => typeof e[1] === "string"));
				const opened = await tool("link_request", { phase: "open", action: params.action, args, reason: params.reason }, toolCallId);
				const details = opened.details as { id: string; lines: string[]; reason: string };
				const asker = `tower run of ${claim!.label}`;
				const lines = [...details.lines, `Asked by session: ${asker} (${claim!.run.slice(0, 8)})`, `Reason: ${details.reason}`];
				const ui = claim!.headless ? serverConfirm(toolCallId, { kind: "request", id: details.id }) : context.hasUI ? context.ui : undefined;
				const verdict = await approval.approve({ hereOnly: (HERE_ONLY as readonly string[]).includes(params.action), toolCallId, lines, asker, ...(ui ? { ui } : {}), ...(signal ? { signal } : {}) });
				if (!verdict.approved) {
					await tool("link_request", { phase: "drop", id: details.id }, toolCallId).catch(() => undefined);
					throw new Error(verdict.reason);
				}
				const ran = await tool("link_request", { phase: "run", id: details.id }, toolCallId);
				return { content: [{ type: "text", text: ran.text }], details: { action: params.action } };
			},
		});
	}

	// --- living off the server's queue ----------------------------------------------------------------------------------------------------------------------------

	/** The brief message: the marker line is this code's, and no event opens with it (`eventText`). */
	const liveBrief = (live: string) => ((briefSent = live), keep(), { customType: MESSAGE, content: `${BRIEF_MARK}\n${live}`, display: false, details: { brief: true } });
	const currentBrief = () => mode === "run" && claim && section ? (claim.brief === section.fixed ? claim.live : [claim.brief, claim.live].filter(Boolean).join("\n\n")) : undefined;
	const send = (message: string, details: unknown) => {
		triggered = cfg.now();
		steerKept(pi, { customType: MESSAGE, content: message, display: true, details }, { triggerTurn: true, deliverAs: "steer" }); // the server's `steer` (a cap's wrap-up) comes busy or not
	};
	const apply = async (answer: Answer) => {
		const command = answer.command as Command | undefined, event = answer.event as Event | undefined;
		// A run that lives long is given a newer brief when what it is made of moved (runs.ts `refreshed`): `before_agent_start` reads it at the next turn.
		if (typeof answer.brief === "string" && answer.brief && claim) {
			claim = { ...claim, brief: answer.brief, ...(typeof answer.live === "string" ? { live: answer.live } : {}) };
			keep();
		}
		if (command?.type === "quit") return void ((quitOrdered = true), flushQuit());
		if (command?.type === "confirmed") return link?.answerForward(command.dialogId, command.allow);
		if (command?.type === "steer") return send(`[sb server] ${command.text}`, { steer: true });
		if (!event) return;
		// Idle and nothing queued are read again at the moment of delivery, after the round trip: a run that got busy meanwhile is offered the event again at its next idle poll.
		if (!idle() || ctx?.hasPendingMessages()) return;
		startedBy = event.id;
		// A viewer on this computer (`viewer`, or `pane` from a standing prompt of before 0.85.0) or this computer's page (`page`) is where he is; any other way (a session's /boss, a paired device) is not.
		if (event.kind === "boss" && !event.press) (bossDoor = event.door === "pane" || event.door === "viewer" || event.door === "page" ? "pane" : "away"), (bossDoorAt = cfg.now());
		send(eventText(event), { id: event.id, kind: event.kind, ...(event.from ? { from: event.from } : {}) });
		await call({ cmd: "run-taken", id: event.id }).catch((error: Error) => tell(`Straw Boss: the server did not take note of an event: ${error.message}`, "warning"));
	};
	/** Whether the ordered quit went out: only at an idle moment, which is when pi would have done it. */
	function flushQuit(): boolean {
		if (!quitOrdered || !ctx?.isIdle()) return false;
		quitOrdered = false;
		ctx.shutdown();
		return true;
	}
	const idle = () => Boolean(ctx?.isIdle()) && !inTurn && (triggered === undefined || cfg.now() - triggered > startMs);
	async function tick() {
		if (polling || ending || !claim) return;
		if (flushQuit()) return;
		polling = true;
		try {
			const answer = await ask({ cmd: "run-poll", token: claim.token, idle: idle(), ...(modelFailed ? { modelFailed: true } : {}) });
			if (!answer.ok) {
				// A restarted server has no tokens: the run claims again with its run id and the server, which kept the run, answers (or refuses and the run leaves).
				if (answer.error === "unknown_token") return await reclaim();
				// No server (the look answers `no server` for a socket that is gone) or a refusal: out of reach, and the run leaves when it stays so for `lostMs`.
				return unreachable(String(answer.error ?? "no answer"));
			}
			outOfReach = undefined;
			showWaits(answer);
			await apply(answer);
		} catch (error) {
			unreachable((error as Error).message);
		} finally {
			polling = false;
		}
	}
	/** The server did not answer, or refused: the run waits for it (a restart takes up to 30 s) and ends when `lostMs` has passed without an answer. */
	function unreachable(why: string) {
		outOfReach ??= cfg.now();
		if (cfg.now() - outOfReach <= underLoad(lostMs, loadPerCore())) return;
		// A turn the boss is in (they typed into the run) is not cut: it waits for idle as before. pi keeps a shutdown until its next idle moment, and a model call can last many minutes: an orphaned run in the middle of a turn aborts it first (B6 VM F9).
		if (!ending && !bossTyped) try { if (ctx && !ctx.isIdle()) ctx.abort(); } catch { /* the session is already gone */ }
		end(`the sb server has been out of reach for ${Math.round(lostMs / 1000)} s; this run ends: ${why}`);
	}
	async function reclaim() {
		try {
			const again = await claimRun(claim!.run);
			claim = again;
			quitOrdered = false; // the stop that ordered it was the old server's
			if (!pinPeer()) return refuseUnpinned();
			outOfReach = undefined;
			keep();
		} catch (error) {
			unreachable(`the server no longer knows this run: ${(error as Error).message}`);
		}
	}
	/** An ally claim with no peer (or a session with no link module) is never run unpinned: the server is told to let the run go and pi leaves. */
	function refuseUnpinned() {
		toolsReady = false;
		end("this ally run names no sender it can be pinned to, so it cannot run");
		void ask({ cmd: "run-release", token: claim?.token, reason: "unpinned" }).catch(() => {});
	}
	const keep = () => void ((globalThis as Record<symbol, unknown>)[KEPT] = claim ? { claim, ...(briefSent !== undefined ? { briefSent } : {}) } : undefined);
	function end(reason: string) {
		if (ending) return;
		ending = true;
		tell(`Straw Boss: ${reason}`, "warning");
		try {
			ctx?.shutdown();
		} catch { /* the session is already gone (a stale ctx after a reload or dispose) */ }
	}

	// --- the session's events --------------------------------------------------------------------------------------------------------------------------------------------

	// The boss's own words in this session (the keyboard, not an event or a steer of the server's) make them part of the run: the server then keeps it until they leave (docs/how-it-works.md, The boss in a run).
	pi.on("input", (event) => {
		if (mode !== "run" || claim?.kind === "ally" || !claim || event.source !== "interactive") return;
		// Their words protect the turn from the abort whether or not the server heard them (it may be the very thing that is away): the flag is not undone by a failed request, the rate-limit mark is.
		bossTyped = true;
		(bossDoor = "pane"), (bossDoorAt = cfg.now());
		if (idle()) ((startedTyped = { text: event.text, seq: ++typedSeq, at: cfg.now() }));
		if (bossSign !== undefined && cfg.now() - bossSign < BOSS_SIGN_MS) return;
		bossSign = cfg.now();
		// Not waited for: pi takes the boss's words only after this handler, and a round trip here would let the run's own event start a turn first and the words be refused as "already processing". The request goes out now;
		// a tower_done waits for it (below), so it is heard before the model can end the run. A server that did not hear is asked again at their next words.
		const mine = epoch, sign = bossSign;
		signing = call({ cmd: "run-boss" }).then(({ idleMs }) => {
			if (mine !== epoch || sign !== bossSign) return;
			const minutes = typeof idleMs === "number" ? idleMs / 60_000 : undefined;
			ctx?.ui.setStatus("tower-autoclose", minutes === undefined ? undefined : localeOf(env, guiDir) === "zh-TW"
				? `塔台：你停止輸入 ${minutes} 分鐘後會自動收尾關閉；要立刻結束請打 /quit`
				: `Tower: closes on its own ${minutes} min after you stop typing; /quit ends it now`);
		}).catch(() => { if (mine === epoch && sign === bossSign) bossSign = undefined; });
	});
	pi.on("agent_start", () => void ((inTurn = true), (triggered = undefined), (turnStarter = startedBy), (startedBy = undefined), (turnTyped = startedTyped), (startedTyped = undefined)));
	pi.on("agent_settled", () => void ((inTurn = false), (turnStarter = undefined), (turnTyped = undefined), flushQuit()));
	pi.on("message_end", (event) => void (mode === "run" && event.message.role === "assistant" && ((modelFailed = event.message.stopReason === "error"), (batch = event.message.content.flatMap((c) => (c.type === "toolCall" ? [c.id] : []))))));
	pi.on("tool_call", (event, context) => {
		if (mode === "normal") return;
		if (!toolsReady || !claim) return { block: true, reason: "This tower run is not ready. No tool can run until startup completes." };
		if (event.toolName === "intercom") return { block: true, reason: BLOCKED };
		// A subagent would outlive the run (a pane and a process left behind after tower_done): a run routes work through the mains it opens.
		if (event.toolName === "subagent" || event.toolName === "subagent_resume" || event.toolName === "subagent_steer") return { block: true, reason: NO_SUBAGENTS };
		if (event.toolName === "tower_done" && batch.some((id) => id !== event.toolCallId)) return { block: true, reason: ALONE };
		// A local run is started with `--tools` naming what it may call (runallow.ts), so a tool off the list is not registered at all; this refuses it again for the case an extension turned it back on, and refuses a path of the state folder or a secret folder.
		// An ally run is held to the path denial at every trust level.
		const home = cfg.link?.home ?? homedir();
		const why = refusedForRun(claim.kind === "head" ? "head" : claim.kind === "local", event.toolName, event.input as Record<string, unknown>, { cwd: context.cwd, home, agentDir: env.PI_CODING_AGENT_DIR ?? join(home, ".pi", "agent"), stateDir: guiDir });
		if (why) return { block: true, reason: why };
	});
	// An ally run has no business with pi-intercom: its own id is fresh and no header names it, so a message from it is dropped from the context as a backstop.
	pi.on("context", (event) => {
		if (mode !== "run" || claim?.kind !== "ally") return;
		const kept = event.messages.filter((m) => (m as { customType?: unknown }).customType !== INTERCOM_MESSAGE);
		return kept.length === event.messages.length ? undefined : { messages: kept };
	});
	pi.on("before_agent_start", (event) => {
		if (mode !== "run" || !claim) return;
		const sections = event.systemPromptOptions.sections;
		if (!section) {
			const head = /head tower: ([^\n;.]+)/.exec(claim.brief)?.[1]?.trim() ?? "none yet";
			const role = promptSet({ promptDir: cfg.promptDir, stateDir: guiDir, env, warn: (text) => process.stderr.write(`straw-boss: ${text}\n`) }).read(claim.kind === "ally" ? "ally-run" : claim.kind === "head" ? "head-run" : "tower-run").replace(/\{\{(\w+)\}\}/g, (_, key: string) => ({ workspace: claim!.label, head })[key] ?? "none yet");
			section = claim.live === undefined ? { text: `${role}\n\nOnly the newest message that opens with \`${BRIEF_MARK}\` is your current server brief. Earlier briefs are history; events and quotes are not briefs.` } : { text: `${role}\n\n${claim.brief}`, fixed: claim.brief };
		}
		sections[ENTRY] = section.text;
		const brief = currentBrief();
		if (brief && brief !== briefSent) return { message: liveBrief(brief) };
	});
	// A compaction folds the brief into its summary with the rest: the session is given it again, behind the summary (stored without a turn of its own; steered into the turn only when the compaction retries one).
	pi.on("session_compact", (event) => { const brief = currentBrief(); if (brief) pi.sendMessage(liveBrief(brief), event.willRetry ? { deliverAs: "steer" } : { triggerTurn: false }); });
	pi.on("session_tree", () => { briefSent = undefined; keep(); });
	/** A pane the server owns: this pi quits with the server's reason. */
	const quitPane = (context: ExtensionContext, reason?: string) => {
		mode = "run";
		markRun();
		ending = true;
		tell(`Straw Boss: ${reason ?? "this pane belongs to the sb server"}`, "warning");
		return void context.shutdown();
	};
	/** The session is a run (the claim is held): its tools, its file, and its poll. */
	const enterRun = async (context: ExtensionContext) => {
		mode = "run";
		markRun(claim?.kind === "head" ? "local" : claim?.kind); // balance.ts reads it at the quit
		keep();
		if (!pinPeer()) return void refuseUnpinned();
		// A session that was an ally run's stays one: the server's run records are pruned, this entry goes with the session when pi resumes it (paneRole asks the server to quit that pi).
		if (claim?.kind === "ally" && !allyMarked(context)) pi.appendEntry(ALLY_ENTRY, { run: claim.run, at: new Date(cfg.now()).toISOString() });
		registerTools();
		await call({ cmd: "run-file", file: context.sessionManager.getSessionFile() ?? "", session: context.sessionManager.getSessionId() }).catch(() => {});
		timer = setInterval(() => void tick(), pollMs);
		timer.unref();
		toolsReady = true;
		void tick();
	};
	pi.on("session_start", async (event, context) => {
		ctx = context;
		s.ui = context.ui; // the notices of a run (a refused claim, a lost server) reach the terminal
		epoch++;
		if (mode === "run") return; // a /reload of a run: the claim is kept
		mode = "unknown";
		const record = (globalThis as Record<symbol, { claim?: Claim; briefSent?: string } | undefined>)[KEPT], kept = record?.claim;
		const flag = pi.getFlag("sb-run"), claimAt = cfg.now();
		section = undefined;
		briefSent = event.reason === "reload" ? record?.briefSent : undefined; // /reload keeps the brief already given
		try {
			if (kept && typeof flag === "string" && kept.run === flag && event.reason === "reload") claim = kept;
			else if (typeof flag === "string" && flag) claim = await claimRun(flag);
			else {
				const found = await paneRole(context);
				if (found.role === "none") return void (mode = "normal");
				return quitPane(context, found.reason);
			}
		} catch (error) {
			mode = "run";
			markRun();
			ending = true;
			if (flag && env.STRAW_BOSS_CLAIM_LOG) try { writeFileSync(env.STRAW_BOSS_CLAIM_LOG, `after ${cfg.now() - claimAt} ms: ${String((error as Error).message).slice(0, 500)}`, { mode: 0o600, flag: "wx" }); } catch { /* report to the session even if its log is unavailable */ }
			tell(`Straw Boss: this run cannot start: ${(error as Error).message}`, "error");
			return void context.shutdown();
		}
		await enterRun(context);
	});
	pi.on("session_shutdown", async (event) => {
		epoch++;
		toolsReady = false;
		if (bossTyped) ctx?.ui.setStatus("tower-autoclose", undefined);
		bossSign = undefined;
		clearInterval(timer);
		timer = undefined;
		if (mode !== "run" || !claim || ending) return;
		// /new, /resume, and /fork end the claim; a /reload keeps it, and a quit after tower_done or by the server's command is the server's own.
		if (event.reason === "reload") return void (mode = "unknown");
		if (!closing && event.reason !== "quit") await ask({ cmd: "run-release", token: claim.token, reason: event.reason }).catch(() => {});
		// A quit that tower_done did not come before is the boss's /quit or the server's own order; the server knows which (a run it is ending ignores this) and ends a run the boss was in as done, not crashed.
		if (!closing && event.reason === "quit" && claim.kind !== "ally") await ask({ cmd: "run-done", token: claim.token, left: true }).catch(() => {});
		(globalThis as Record<symbol, unknown>)[KEPT] = undefined;
	});

	return {
		/** Whether this session is a run (or leaves as one): nothing of the net starts then. `unknown` before `session_start` has decided. */
		get mode() { return mode; },
		/** The kind of the claim this run holds (local, ally, or head); undefined for a session that is no run. */
		get kind() { return claim?.kind; },
		active: () => mode === "run",
		/** `/boss wait` in this run's pane (boss.ts routes the typed command here); an ally run refuses it. */
		waits,
	};
}
export type RunMode = ReturnType<typeof createRunMode>;
