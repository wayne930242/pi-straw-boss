import { statSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { AUTO_FILE, type AutoState, autoOnForTrust, readAuto } from "./autostate.ts";
import { underBoss } from "./autoscope.ts";
import { type AgentKind, CALL_TOWER_LINE, cancelledText, nightOf, offNotice, onNotice, refusedText, SHOW_DOC_LINE, typedHint, wordsNotice } from "./autotext.ts";
import type { Bridge, Ended } from "./bridge.ts";
import type { Declined } from "./declined.ts";
import type { Ask } from "./host.ts";
import { bossQuestion } from "./owners.ts";
import type { Kit } from "./state.ts";
import type { Night } from "./server/autoround.ts";
import { secretShaped } from "./server/waitcard.ts";

// The session's part of auto mode (docs/specs/2026-11-09-auto-mode.md, §3 and §4): it follows `auto.json`, refuses every call that would wait for the boss, answers a dialog opened inside a tool call as Escape, and tells the
// agent why in words the code writes. It is registered before the child return, so it holds in mains, members, trains, and subagents. The state changes only through the server (automode.ts):
// this module reads the file, and acts on a change only after the server says the write is its own (§1, task 3).

/** The tools whose call waits for the boss: pi-code's `question` (drawn with ui.custom), rpiv's ask_user_question, pi-robot-hand's two, Straw Link's approval, and sb's own card dialog (waitask.ts, which also ends an open one when auto mode starts). */
const WAITING = new Set(["ask_user_question", "question", "robot_hand", "secret_drop", "link_request", "boss_wait_ask"]);
/** pi-mcp-adapter's `mcp` waits for a browser login only for these actions. */
const MCP_LOGIN = new Set(["auth-start", "auth-complete"]);
const POLL_MS = 2000;
/** A session that has yet to hear his words, since the server could not say in time whether it may, asks again at each of this many looks (a minute); after that once in as many, for as long as auto mode is on. */
const ASK_AGAIN = 30;
/** `boss_wait_ask` with his words only writes them down (waitask.ts `settleCards`): it draws nothing and waits for nobody. */
const settles = (tool: string, input: unknown) => tool === "boss_wait_ask" && typeof (input as { quote?: unknown } | undefined)?.quote === "string";
const waits = (tool: string, input: unknown) => (WAITING.has(tool) && !settles(tool, input)) || (tool === "mcp" && typeof input === "object" && input !== null && MCP_LOGIN.has(String((input as { action?: unknown }).action)));
const GIST_MAX = 120;
const text = (v: unknown): string => (typeof v === "string" ? v : "");
/** A gist of what was asked, at most 120 characters, withheld when it looks like a secret (§5): a question's header, a command's first line, a secret's label. Never an answer. */
export function gistOf(tool: string, input: unknown): string {
	const i = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
	const first = Array.isArray(i.questions) ? (i.questions[0] as Record<string, unknown> | undefined) : undefined;
	const raw = tool === "ask_user_question" || tool === "question" ? text(first?.header) || text(first?.question) || text(i.question) : text(i.label) || text(i.command) || text(i.message) || text(i.title) || text(i.action);
	const line = raw.split("\n")[0]!.replace(/\s+/g, " ").trim().slice(0, GIST_MAX);
	return line && secretShaped(line) ? "(withheld)" : line;
}
export interface Note { tool: string; kind: "refused" | "cancelled" | "escaped" | "trust"; gist: string }

export type Auto = ReturnType<typeof createAuto>;
export interface AutoDeps {
	ask?: Ask;
	running?: () => boolean;
	/** The session's bridge: it ends the open waits at the transition (bridge.ts `cancelWaits`) and aborts the turn when one cannot be ended. */
	bridge?: Pick<Bridge, "cancelWaits" | "turn">;
	/** Esc before a decline (declined.ts): a cancel sb made is never the boss's. */
	declined?: Declined;
	/** An ally run is told nothing of auto mode (D5). */
	silent?: () => boolean;
}
export function createAuto({ pi, cfg, s, guiDir, me }: Kit, d: AutoDeps = {}) {
	let key = "", current: AutoState | undefined, warned = false, hinted = false;
	let ctx: ExtensionContext | undefined, timer: ReturnType<typeof setInterval> | undefined, confirmedRev = -1, lastOn: boolean | undefined, checking = false;
	/** Whether this session has yet to hear his words of the confirmed rev's night, and its looks since. */
	let owed = false, looks = 0;
	let tracker: { unrelayed(): number } | undefined, queued: string[] | undefined, hadTurn = false;
	/** Calls auto mode cancelled: their result is replaced by id, and the Esc rule leaves them alone. */
	const cancelledIds = new Map<string, string>(), bossDialogs = new Set<string>();
	let running = d.running ?? (() => false);
	/** Calls whose dialog was answered as Escape without drawing: their result gains the refusal. */
	const escaped = new Map<string, string>();
	/** Reads the file again when it moved (a stat, then a read). An unreadable file keeps the last good state the session read (§1). */
	const refresh = () => {
		try {
			const stat = statSync(join(guiDir, AUTO_FILE), { throwIfNoEntry: false }), next = stat ? `${stat.mtimeMs}:${stat.size}` : "none";
			if (next === key) return;
			key = next;
			if (!stat) return void (current = undefined);
			const seen = readAuto(guiDir);
			if (seen.kind === "ok") current = seen.state;
			else if (!warned) (warned = true, s.ui?.notify("Straw Boss: auto.json is unreadable; auto mode stays as this session last read it", "warning"));
		} catch { /* a stat that fails keeps what was read */ }
	};
	const on = () => (refresh(), current?.on === true);
	const kind = (): AgentKind => (cfg.env.PI_SUBAGENT_ID ? "subagent" : running() ? "run" : s.isTrain ? "train" : "main");
	/** Tells the server what auto mode refused or cancelled here, for the return list; a note that fails is dropped. */
	const note = (n: Note) => void d.ask?.({ cmd: "auto-note", session: me(), at: new Date(cfg.now()).toISOString(), ...n }, { start: "never" }).catch(() => undefined);

	pi.on("tool_call", (event) => {
		try {
			if (!on() || !waits(event.toolName, event.input)) return;
			note({ tool: event.toolName, kind: "refused", gist: gistOf(event.toolName, event.input) });
			return { block: true, reason: refusedText(current?.since, event.toolName, kind(), event.input) };
		} catch {
			// A guard that throws refuses the call while auto mode is on, and lets it be while it is off (pi blocks a call whose hook throws).
			return current?.on ? { block: true, reason: refusedText(current.since, event.toolName, kind(), event.input) } : undefined;
		}
	});
	pi.on("tool_result", (event) => {
		// A call sb cancelled never reads as the boss's Esc: the result is replaced, by the call's id. A `call_tower` boss question that went to the tower keeps its own result, which says so (bossask.ts).
		const cancelledTool = cancelledIds.get(event.toolCallId), sentBoss = event.toolName === "call_tower" && (event.details as { boss?: unknown } | undefined)?.boss === "tower";
		if (cancelledTool !== undefined && (cancelledIds.delete(event.toolCallId), !sentBoss)) return { content: [{ type: "text" as const, text: cancelledText(current?.since, cancelledTool, kind()) }] };
		const dialog = sentBoss ? undefined : escaped.get(event.toolCallId);
		escaped.delete(event.toolCallId);
		let line: string | undefined;
		if (dialog) line = refusedText(current?.since, dialog, kind());
		else if (on() && event.toolName === "show_doc") line = SHOW_DOC_LINE;
		else if (on() && event.toolName === "call_tower" && (event.input as { why?: unknown } | undefined)?.why === "blocked") line = CALL_TOWER_LINE;
		return line ? { content: [...event.content, { type: "text" as const, text: line }] } : undefined;
	});
	// The boss's first typed input while auto mode is on: how to end it (D2), once per session.
	pi.on("input", (event, ctx) => {
		if (hinted || event.source !== "interactive" || !on()) return;
		hinted = true;
		if (ctx.hasUI) ctx.ui.notify(typedHint(current?.since), "info");
	});

	// --- the transition (§1, §5) ------------------------------------------------------------------------------------------------------------------------------------------------------------------------

	const idle = () => { try { return ctx?.isIdle() !== false; } catch { return true; } };
	const send = (text: string, trigger: boolean) => void pi.sendMessage({ customType: "straw-auto", content: text, display: true }, trigger ? { triggerTurn: true } : { deliverAs: idle() ? "nextTurn" : "steer" });
		/** What the wait was about, for the return list: a question's header, a command's first line, a secret's label; a secret-shaped gist is withheld. */
	const gistOfDialog = (e: Ended): string => {
		const dlg = e.dialog, raw = dlg.questions?.[0]?.header ?? dlg.questions?.[0]?.question ?? dlg.secret?.label ?? dlg.select?.title ?? "";
		const line = raw.split("\n")[0]!.replace(/\s+/g, " ").trim().slice(0, GIST_MAX);
		return line && secretShaped(line) ? "(withheld)" : line;
	};
	/** A confirmed `on`: the open waits end (an owner that takes a cancel gets it; for the rest the turn is aborted), each with sb's text; a first `on` also tells the session once, unless it is a subagent or an ally run. */
	function cancelOpen(st: AutoState, first: boolean, night?: Night) {
		const unrelayed = tracker?.unrelayed() ?? 0, ended = d.bridge?.cancelWaits?.((dlg) => bossDialogs.has(dlg.id)) ?? { cancelled: [], stuck: [] };
		// `call_tower`'s boss question (bossask.ts) is cancelled too, but says nothing here: it sends itself to the tower and its result says so.
		const own = (e: Ended) => e.dialog.owner !== bossQuestion.name;
		for (const e of [...ended.cancelled, ...ended.stuck].filter(own)) {
			if (e.toolCallId) (cancelledIds.set(e.toolCallId, e.tool), d.declined?.sbCancelled(e.toolCallId));
			note({ tool: e.tool, kind: "cancelled", gist: gistOfDialog(e) });
		}
		const cancels = [...new Set([...ended.cancelled, ...ended.stuck].filter(own).map((e) => cancelledText(st.since, e.tool, kind())))];
		// A subagent learns of auto mode only from the calls it refused or cancelled (their results say so): its brief is its task, and the notice alone once took the place of that task (2026-12-08).
		const texts = first && !d.silent?.() && kind() !== "subagent" ? [...cancels, onNotice(st.since, kind(), night)] : cancels;
		// An owner that took the cancel closes the ui.custom it drew (rpiv, robot_hand 0.8.0), which the wrap counts as a dialog nobody relays: those do not need the turn aborted (AMC-F001).
		const open = Math.max(0, unrelayed - ended.cancelled.length);
		if (!ended.stuck.length && !open) return void (texts.length && told(night ?? {}, texts.join("\n")));
		// A wait that cannot be ended (secret_drop and a robot_hand before 0.8.0 take no cancel, nor does a dialog nobody relays) goes with the turn: abort it, and once pi has settled, a message starts the next turn with sb's text (AM-F004).
		if (d.bridge?.turn?.running()) (queued = texts.length ? texts : [cancelledText(st.since, "dialog", kind())], d.bridge.turn.abort());
		// With no turn running, a message starts one only to carry what sb ended; the notice alone waits for the next turn (§4). A turn it started would take the place of a prompt pi is about to send: pi sends a
		// session's launch prompt only after every session_start handler returned (@pify/memory's consent confirm, a dialog nobody relays, holds it), and its prompt() refuses one while a run is active.
		else if (cancels.length) send(texts.join("\n"), true);
		else if (texts.length) told(night ?? {}, texts.join("\n"));
	}
	/** A word of the night. The session that has to set the target anew is woken for it, since nobody else is and the old one would stand; as `offTold`, never before its first turn. */
	const told = (night: Night, text: string) => { if (!d.silent?.()) send(text, night.retarget === true && hadTurn && idle()); };
	/**
	 * The end of auto mode: the boss is back (boss 2026-12-09: 「好像有人還不知道我回來了」). An idle main or train that has had a turn here is woken by it, so one holding questions for the boss asks them now; a busy
	 * one is steered. Before its first turn none is woken: pi may still hold its launch prompt (see `cancelOpen`), whose place a started turn would take. A tower run and a subagent are told with their next turn, an
	 * ally run not at all.
	 */
	function offTold() {
		if (d.silent?.()) return;
		const k = kind();
		send(offNotice(new Date(cfg.now()).toISOString(), k), (k === "main" || k === "train") && hadTurn && idle());
	}
	/** Whether the session's branch holds a turn of its model's. */
	const hadAssistant = (c: ExtensionContext) => {
		try { return c.sessionManager.getBranch().some((e) => e.type === "message" && e.message.role === "assistant"); } catch { return false; }
	};
	/** Asks the server whether the file's write is its own; acts once per confirmed rev. A server that does not answer is waited for (the next poll). */
	async function poll() {
		if (checking) return;
		checking = true;
		try {
			refresh();
			const st = current;
			if (!st || (st.rev === confirmedRev && (!owed || (++looks > ASK_AGAIN && looks % ASK_AGAIN)))) return;
			const answer = await d.ask?.({ cmd: "auto-check", session: me(), rev: st.rev, hash: st.hash }, { start: "never" });
			if (!answer?.ok || answer.own !== true || current?.rev !== st.rev) return;
			const said = nightOf(answer.night), night = said?.none ? undefined : said, late = night !== undefined && night.words === undefined && kind() !== "subagent" && !d.silent?.();
			// A reply with no word of the night, as from a server that has only just started, is no answer to a session that waits for his words.
			owed = late || (owed && said === undefined && st.rev === confirmedRev);
			if (st.rev === confirmedRev) {
				if (night && !late && kind() !== "subagent") told(night, wordsNotice(night));
				return;
			}
			confirmedRev = st.rev;
			looks = 0;
			const was = lastOn;
			lastOn = st.on;
			if (st.on) cancelOpen(st, was !== true, night);
			else if (was === true) offTold();
		} catch { /* the next poll tries again */ } finally {
			checking = false;
		}
	}
	/** Registered by the entry point after the train signs (their session_start handler must come first, panefull.ts). */
	function attach() {
		pi.on("session_start", (event, context) => {
			ctx = context;
			// A /reload or an in-session /resume builds this again while the session may sit idle with no agent_start to come: its turns are read from its branch (RV2-F001). Never at a
			// startup, `pi -c` included: a startup dialog may still hold its launch prompt, whose place a started turn would take (0.154.1).
			if (event.reason === "reload" || event.reason === "resume") hadTurn ||= hadAssistant(context);
			refresh();
			clearInterval(timer);
			timer = setInterval(() => void poll(), cfg.adoptMs || POLL_MS);
			timer.unref?.();
			void poll();
		});
		pi.on("session_shutdown", () => (clearInterval(timer), (timer = undefined)));
		pi.on("agent_start", () => void (hadTurn = true));
		pi.on("agent_settled", () => {
			const texts = queued;
			queued = undefined;
			if (texts) send(texts.join("\n"), true);
		});
	}

	return {
		attach, poll, track: (t: { unrelayed(): number }) => void (tracker = t), boss: (id: string) => void (bossDialogs.add(id), bossDialogs.size > 64 && bossDialogs.delete(bossDialogs.values().next().value as string)),
		on, since: () => current?.since, kind, refresh, note,
		state: () => current,
		/** For the entry point: the session is a tower run when this says so. */
		running: (fn: () => boolean) => void (running = fn),
		/** The wrap of ctx.ui asks, for a dialog opened now: whether it is answered as Escape without drawing (inside a tool call, outside the boss's own commands). The calls in flight are marked, so their results say why. */
		escape(flying: ReadonlyMap<string, string>): boolean {
			if (!on() || !flying.size || underBoss()) return false;
			for (const [id, tool] of flying) escaped.set(id, `a dialog inside ${tool}`);
			note({ tool: [...flying.values()][0]!, kind: "escaped", gist: "" });
			return true;
		},
		/** The trust question reads the files itself (pi asks it before any session starts; AM-F010, AM2-F009). */
		trust: { on: () => autoOnForTrust(guiDir), note: (gist: string) => note({ tool: "trust", kind: "trust", gist }) },
	};
}
