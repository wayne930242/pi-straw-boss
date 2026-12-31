import { where } from "./where.ts";
import { randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type ExtensionAPI, type ExtensionContext, getPackageDir, VERSION as PI_VERSION } from "@earendil-works/pi-coding-agent";
import { guiNamespace, MAX_QUEUED, QUEUED_TEXT, REGISTER } from "./bridgewire.ts";
import { answerOk, type BlockAnswer, type Doc, type Fields, fieldsOk, fitDocs, listenDocs, READER2, submitAnswer, submitForm } from "./documents.ts";
import { type Answer, type Bus, type Dialog, OWNERS, type OwnerAdapter, takesCancel, type Verdict } from "./owners.ts";
import { type Ask, type Cmd, listCommands, MAX_PREFIX, namesOk } from "./commands.ts";
import { inPi } from "./picommands.ts";
import { loaded } from "./loaded.ts";
import type { LoadedReply } from "./contracts/loaded.ts";
import { type LoadedPart, rowId, sendParts } from "./loadedwire.ts";
import { compactPoint } from "./compactpoint.ts";
import type { Compact } from "./contracts/snapshot.ts";
import type { Queued } from "./net.ts";
import { type Editor, probeEditor } from "./probe.ts";
import { bindingReport } from "./bindings.ts";
import { draftReader, writeDraft } from "./topicpending.ts";
import { dequeueKey } from "./dequeuebind.ts";
import { joined, MAX_PULL, type Pull, pulled } from "./pull.ts";
import { BACKGROUND_EVENT, type Background, trackBackground } from "./background.ts";
import { type Monitor, trackMonitors } from "./monitors.ts";
import { snapshotScan, todoOfBranch, type TodoSum } from "./todo.ts";
import type { ParkReport } from "./park.ts";
import type { ReloadSelf, SbFacts } from "./reloadself.ts";
import { hostRows } from "./host/launch-proof.ts";
import type { RestWire } from "./rest.ts";
import { trackRest } from "./restfacts.ts";

// The bridge runs in every pi session inside Herdr, subagents included. It turns the owners' dialog events (owners.ts) into one list of open
// dialogs, relays it to the one running GUI server (gui.json in the state directory names its session G), and hands the server's answers to
// the owners. Of ctx.ui it uses only notices and the editor check (getEditorText), and it never judges an answer's meaning: the owner does. Transport is pi-intercom's extension channel
// straw-boss/gui/<sha256(G) prefix>, where only G is owner-eligible: dialogs and acks go to the owner, answers come from it (ownerOnly, and
// checked here against G and the owner's epoch); when G is this session the hub (dialogs.ts) is called in-process instead.
// Per dialog: open → settling (an answer is with the owner) → open again if refused, or closed by the owner's `closed`, the end of its tool
// call, or the session's end. An answer whose verdict does not come within 2 s leaves it `unknown`: later answers get `busy` until it closes.
// The bridge follows gui.json from the session's start (a stat every 2 s), so it is on G's channel whenever a server runs: the key pad's
// Enter guard asks it what the editor would submit (`probe`, probe.ts), and it answers with a class and at most a command name, never the draft (for a command draft, and only when the probe carries a nonce, also the HMAC of the line under it: one-tap, runs.ts; and only when it carries `flags`, an operate session's, whether a command draft is a `!` shell line or a /boss command). It relays
// the documents the session shows with its dialogs (documents.ts) and hands a form answer for one of them to their owner; while a server takes them it tells pi-better-show so (`readers`), which then keeps them readable with every browser tab closed. The composer's `/` menu
// asks it (`commands`) for the session's commands that match what is typed, pi's built-ins among them when asked, and it answers with their names, sources, and descriptions.
// A close button asks it (`close`) to quit its session the way /boss close does (panefull.ts), which answers whether it will. Close all asks it
// first (`close-check`, closeall.ts) whether the session can be closed without losing work; that question never quits anything.
// It relays the session's queue too: pi tells extensions only whether messages wait (hasPendingMessages), so the bridge keeps what it saw
// typed while the agent works (`input` with a streaming behavior) and drops one when its user message starts; a queue pi emptied another
// way (Esc, the dequeue key) clears at the next check. And it relays the session's background monitors (monitors.ts) and its todo list in short (todo.ts), read
// from the branch after each tool call and turn, and after a move in the tree.
// A queue the page takes back (`pull`, pull.ts) is pi's own dequeue key (Alt+Up, Alt+Q on Windows and WSL, or the user's binding, which `begin` names: dequeuekey.ts): the server presses it between a `begin` and a `finish`, and the bridge reads the pulled
// messages off the editor, checks them against its own mirror of the queue, leaves the draft that was there, and hands over only the messages; the messages
// handed over stay kept for ten minutes, for the same take-back (its `take` id) asked again when the answer did not reach the page.
// A secret_drop is answered in the terminal only (SB-F001: intercom identities are self-reported, so a relayed secret dialog could be answered
// into an impostor's hands): the bridge never relays a secret dialog, and refuses any answer to one.

export { guiNamespace, MAX_QUEUED, QUEUED_TEXT, REGISTER };
// pi-intercom has no unregister: every host the session joins stays one of its channels, and the broker takes at most 32 per session (the tab, the viewer, and the hub's own take a few).
const VERDICT_MS = 2000, POLL_MS = 2000, /** A server gone this long has stopped; a restart or a reconnect takes less. */ LOST_MS = 60_000, KEEP_MS = 120_000, KEEP = 16, MAX_GUIS = 16, MAX_MESSAGE = 15 * 1024;
/** `finish` waits this long (in 50 ms steps) for pi to take its queue back after the key; a `begin` ticket is good for the same time and more. */
const PULL_WAIT_MS = 1500, PULL_STEP_MS = 50, TICKET_MS = 10_000;
/** What `finish` leaves alone before the hub's deadline, so an answer still arrives in time; and how long the messages handed over stay kept for the same take-back asked again. */
const PULL_MARGIN_MS = 300, TAKEN_MS = 600_000;
const clipQueued = (text: string) => (text.length > QUEUED_TEXT ? `${text.slice(0, QUEUED_TEXT - 1)}…` : text);
export type Outcome = "accepted" | "rejected" | "stale" | "busy" | "unknown";
export interface Ack { version: 1; type: "ack"; bridgeId: string; id: string; answerId: string; outcome: Outcome; reason?: string; by?: string }
/** `closed`: dialogs closed in the last 2 minutes (at most 16), so an answer that comes late hears who closed it, and a resent one that won, that it won. */
/** `documents`: what the document owner lists now; `docsCut` when they did not all fit the message (the oldest are left out first, before anything else of it). `queued`: the session's queue, oldest first. `monitors`: its background monitors. `todo`: its todo list in short. */
export interface Dialogs { version: 1; type: "dialogs"; loaded?: string; bridgeId: string; pane: string; file: string | null; dialogs: Dialog[]; secretOpen?: boolean; closed: Closed[]; documents?: Doc[]; docsCut?: true; queued?: Queued[]; monitors?: Monitor[]; background?: Background; todo?: TodoSum; /** What it knows of why it rests (restfacts.ts). */ rest?: RestWire; /** From how many tokens pi compacts, and whether it does now. */ compact?: Compact; /** The verbs this bridge answers beyond the first ones (`park`: /boss park all; `reload`: the reload pass), so a hub tells an older session apart from one that did not answer. */ can?: ("park" | "reload")[]; /** This session's sb: the version it loaded, how its runtime started, and the pass that reloaded it (reloadself.ts). */ sb?: SbFacts }
/** `allow`: the dialog was a gate or an approval and ended with an explicit yes, whoever gave it (the page, the terminal, the sender's device). */
export interface Closed { id: string; by: string; answerId?: string; allow?: true }
export interface ProbeResult extends Editor { version: 1; type: "probe-result"; bridgeId: string; probeId: string }
export interface CommandsResult { version: 1; type: "commands-result"; bridgeId: string; reqId: string; commands: Cmd[] }
export interface FormReply { version: 1; type: "form-result"; bridgeId: string; id: string; answerId: string; accepted: boolean; reason?: string }
export interface CloseResult { version: 1; type: "close-result"; bridgeId: string; reqId: string; accepted: boolean; reason?: string }
/** `reason`: why the session cannot close safely now; none when it can. */
export interface CloseCheckResult { version: 1; type: "close-check-result"; bridgeId: string; reqId: string; reason?: string }
export interface PullResult extends Pull { version: 1; type: "pull-result"; bridgeId: string; reqId: string }
/** What a park or an unpark did in this session (park.ts), for `/boss park all`. */
export interface ParkResult extends Omit<ParkReport, "op"> { version: 1; type: "park-result"; bridgeId: string; reqId: string }
/** The answer to the reload pass's ask (reloadself.ts): taken, or why not now. */
export interface ReloadResult { version: 1; type: "reload-result"; bridgeId: string; reqId: string; accepted: boolean; reason?: string }
export type ToHub = LoadedPart | { version: 1; type: "retry-turn-result"; bridgeId: string; reqId: string; local: boolean } | Dialogs | Ack | ProbeResult | FormReply | CommandsResult | CloseResult | CloseCheckResult | PullResult | ParkResult | ReloadResult;
export interface FormMessage { version: 1; type: "form"; to: string; id: string; answerId: string; fields: Fields; /** The block's Answer, for a document of contract v2 (the owner reads it, not the fields). */ answer?: BlockAnswer }
/** An answer on the wire: never a secret's `value`. */
export interface AnswerMessage extends Omit<Answer, "value"> { version: 1; type: "answer"; to: string }
/** The hub when it runs in this session: it takes what a remote bridge would publish, from this session's id. */
export interface LocalHub { receive(from: string, msg: ToHub): void }
/** What the hub calls on the bridge of its own session. */
/** A wait that auto mode ended or could not end (auto.ts): the tool whose call opened it, that call, and the dialog. */
export interface Ended { tool: string; toolCallId?: string; dialog: Dialog }
export interface Bridge { loaded?(session: string, id?: string): LoadedReply | undefined; /** Ends the open waits for auto mode (docs/specs/2026-11-09-auto-mode.md, §5): an owner that takes a cancel gets one, the rest are `stuck` and need the turn aborted. `skip` leaves a dialog alone (the boss's own command's). */ cancelWaits?(skip?: (d: Dialog) => boolean): { cancelled: Ended[]; stuck: Ended[] }; deliver(msg: AnswerMessage, reply: (ack: Ack) => void): void; sync(): void; probe(nonce?: string, flags?: boolean): Editor; commands(prefix: string, more?: Ask): Cmd[]; form(msg: FormMessage, reply: (r: FormReply) => void): void; close(keepPane: boolean, checkBeforeClose?: boolean): { accepted: boolean; reason?: string }; closeCheck(transferred?: boolean): string | undefined; /** What an `interrupt` of a stop uses (closemain.ts): whether a turn runs, what an abort does not end, and the abort. */ turn?: { running(): boolean; blockers(transferring?: boolean): string | undefined; abort(): void }; pull(step: "begin" | "finish", ref?: string, deadline?: number): Pull | Promise<Pull> }
interface Channel { snapshot(): { connected: boolean; owner?: { sessionId: string; epoch: string } }; publish(payload: unknown, options?: { audience?: "owner" | "capable" }): void }
interface Rec { adapter: OwnerAdapter; d: Dialog; state: "open" | "settling" | "unknown" | "closed"; answerId?: string; accepted?: boolean; by?: string; allow?: true; won?: string; at?: number; last?: Ack; waiting: ((ack: Ack) => void)[] }
type Event = { type: string; fromSessionId?: string; owner?: { sessionId: string; epoch: string }; payload?: Record<string, unknown> };

/** `close` quits the session (keeping its pane when `keepPane`), or says why it cannot. */
/** `park`: this session's park or unpark (park.ts), which a hub asks for `/boss park all`; a subagent has none. */
export function startBridge(pi: ExtensionAPI, { env, dir, local, close, verifyRetry, park, reload, todoChanged, rest: restDeps, platform = process.platform }: { /** pi-loop-monitor's folder, and whether the session handed its work over; none sends nothing of why it rests. */ rest?: { loopsDir: string; gone(): boolean; moving?(): boolean }; todoChanged?(): void; verifyRetry?(turn: string): boolean; env: NodeJS.ProcessEnv; dir: string; local(): LocalHub | undefined; close(keepPane: boolean): string | undefined; park?(op: ParkReport["op"]): Promise<ParkReport>; /** The session's own reload (reloadself.ts), which the reload pass asks for; a subagent has none. */ reload?: ReloadSelf; platform?: string }): Bridge {
	const bus = pi.events as Bus, bridgeId = randomUUID(), recs = new Map<string, Rec>(), calls = new Map<string, { tool: string; signal?: AbortSignal; stop?: () => void }>();
	const chans = new Map<string, Channel>(), me = () => env.PI_INTERCOM_SESSION_ID ?? "";
	let g: string | undefined, gpid = 0, seen: number | undefined, poll: ReturnType<typeof setInterval> | undefined, offs: (() => void)[] = [], warned = false;
	let file: () => string | undefined = () => undefined, tell = (_text: string) => {}, editor = (_nonce?: unknown, _flags?: unknown): Editor => ({ editor: "unknown" }), docs: Doc[] = [];
	let ticket: { id: string; before: string; expected: string; at: number; take?: string } | undefined, taken: { take: string; text: string; at: number } | undefined, ui: Pick<ExtensionContext, "hasUI" | "ui"> | undefined;
	let queued: Queued[] = [], waits = () => false, idle = () => true, abort = () => {}, todo: TodoSum | undefined, compact: Compact | undefined, branch = (): readonly unknown[] => [];
	// Changes with /new and /resume even when this bridge survives both. An old binding cannot read the next session.
	let reading: { session: string; ctx: ExtensionContext } | undefined;
	const readLoaded = (session: string, id?: string) => reading?.session === session ? loaded(pi, reading.ctx, id) : undefined;
	const open = () => [...recs.values()].filter((r) => r.state !== "closed");
	const pidAlive = (pid: number) => { try { return pid > 0 && (process.kill(pid, 0), true); } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; } };
	const alive = () => pidAlive(gpid); // a server that died without removing gui.json gets no probe answers

	let own: string[] | undefined;
	/** This pi's built-ins, by its own list; none where there is no such file (a single binary): one it does not know would go to the model. */
	const builtins = () => (own ??= (() => { try { return inPi(readFileSync(join(getPackageDir(), "dist/core/slash-commands.js"), "utf8")); } catch { return []; } })());
	const commands = (prefix: string, more?: Ask) => listCommands(pi, prefix, { builtins: more?.builtins ? builtins() : [], names: more?.names });

	// Where the dialogs go: the hub in this process while it runs here, else G's channel while G owns it.
	const target = () => (local() ? me() : g);
	const send = (to: string | undefined, msg: ToHub) => {
		if (to && to === me()) return local()?.receive(to, msg);
		const ch = to ? chans.get(to) : undefined;
		if (ch?.snapshot().connected && ch.snapshot().owner?.sessionId === to) try { ch.publish(msg, { audience: "owner" }); } catch {} // a broker that dropped meanwhile resends on `connection`
	};
	const push = (final = false) => {
		if (!target()) return;
		const dialogs = final ? [] : open().filter((r) => !r.d.secret).map((r) => ({ ...r.d, ...(takesCancel(r.adapter, r.d) ? { cancellable: true as const } : {}), ...(r.state !== "open" ? { busy: true as const } : {}) }));
		const closed = final ? [] : [...recs.values()].filter((r) => r.state === "closed" && !r.d.secret).map((r) => ({ id: r.d.id, by: r.by!, ...(r.by === "remote" && (r.won ?? r.answerId) ? { answerId: r.won ?? r.answerId } : {}), ...(r.allow ? { allow: true as const } : {}) }));
		const queue = final ? [] : queued.slice(0, MAX_QUEUED).map((q) => ({ ...q, text: clipQueued(q.text) }));
		const mons = final ? [] : (monitors?.list() ?? []);
		let msg: Dialogs = { version: 1, type: "dialogs", loaded: reading?.session, bridgeId, pane: where(env).sbPane!, file: file() ?? null, dialogs, secretOpen: !final && open().some(r => r.state === "open" && r.d.secret), closed, documents: final ? [] : docs, ...(queue.length ? { queued: queue } : {}), ...(mons.length ? { monitors: mons } : {}), ...(!final && background?.current() ? { background: background.current() } : {}), ...(todo && !final ? { todo } : {}), ...(rest && !final ? { rest: rest.wire() } : {}), ...(compact && !final ? { compact } : {}), ...(park || reload ? { can: [...(park ? ["park" as const] : []), ...(reload ? ["reload" as const] : [])] } : {}), ...(reload ? { sb: {...reload.facts(),pi:PI_VERSION} } : {}) };
		const big = () => Buffer.byteLength(JSON.stringify(msg)) > MAX_MESSAGE; // in bytes, as the broker counts
		if (big()) { // the documents give way first, the oldest before the rest: they stay on the computer, and the unit says so
			msg = { ...msg, documents: [] };
			const fit = fitDocs(docs, MAX_MESSAGE - Buffer.byteLength(JSON.stringify(msg)) - 20); // 20: `docsCut`
			msg = { ...msg, documents: fit.docs, ...(fit.cut ? { docsCut: true as const } : {}) };
		}
		if (big() && msg.rest) { // then why it rests: not known. The two times stay: without them the server would go on with the last ones it heard, and a successor could count as stopped while a reply is due
			const { started, replyUntil } = msg.rest;
			msg = { ...msg, rest: { ...(started !== undefined ? { started } : {}), ...(replyUntil !== undefined ? { replyUntil } : {}), uncertain: true } };
		}
		if (big()) msg = { ...msg, dialogs: dialogs.map(({ select, questions, ...d }) => ({ ...d, big: true as const })) }; // shown read-only: too long to show
		send(target(), msg);
	};
	/** Whether a server takes this session's documents: the hub in this process, or G on its channel. */
	const heard = () => {
		if (local()) return true;
		const at = g && g !== me() && alive() ? chans.get(g)?.snapshot() : undefined;
		return Boolean(at?.connected && at.owner?.sessionId === g);
	};
	let reader = false, lost: number | undefined;
	const announce = (present: boolean) => ((reader = present), (lost = undefined), bus.emit(READER2, { version: 2, present }));
	/** Tells pi-better-show whether the listed documents are read here. Nothing but this and the session's end stops its page server, so a server that is gone for good is told too. */
	const readers = () => {
		if (heard()) reader ? (lost = undefined) : announce(true);
		else if (reader && Date.now() - (lost ??= Date.now()) >= LOST_MS) announce(false);
	};
	// gui.json names the server's session; it is read at the session's start and then on every mtime change, checked every 2 s (unref'd).
	const follow = () => {
		background?.sweep(); // even an idle session with no next turn can lose a wake in the loop dashboard
		const at = (statSync(join(dir, "gui.json"), { throwIfNoEntry: false })?.mtimeMs ?? 0) + (statSync(join(dir, "hub.json"), { throwIfNoEntry: false })?.mtimeMs ?? 0);
		if (queued.length && !waits()) requeue([]); // pi emptied its queue without delivering (Esc, Alt+Up)
		if (compact?.running && idle()) compacts({ running: undefined }); // it failed or was stopped: pi is not idle while it compacts
		const moved = rest?.look() ?? false; // looks at the loop file, with no timer of its own
		if (at === seen) return moved && (push(), true);
		seen = at;
		// gui.json names the server when it has a GUI; hub.json when it has none (`gui: false`, or a fresh state folder where the GUI could not bind) but still keeps the hub for the gates' Allows.
		const named = (file: string) => {
			try {
				const r = JSON.parse(readFileSync(join(dir, file), "utf8")) as { pid?: number; ownerSession?: string };
				return r.ownerSession ? ([r.ownerSession, Number(r.pid) || 0] as const) : undefined;
			} catch {
				return undefined;
			}
		};
		// The first of the two whose process runs: a gui.json left by a dead server must not hide the live hub.json; with none alive, the first that exists.
		const found = [named("gui.json"), named("hub.json")].filter((x) => x !== undefined);
		[g, gpid] = found.find(([, pid]) => pidAlive(pid)) ?? found[0] ?? [undefined, 0];
		if (g && g !== me() && !chans.has(g) && alive()) join_(g); // a host whose process is gone is not joined: the survivor that takes over rewrites gui.json within moments
		push();
		return true;
	};
	const join_ = (to: string) => {
		if (chans.size >= MAX_GUIS) return void (warned || ((warned = true), tell(`Straw Boss: ${MAX_GUIS} GUI servers came and went in this session; answer its dialogs in the terminal until it restarts`)));
		let ch: Channel | undefined;
		try {
			pi.events.emit(REGISTER, { namespace: guiNamespace(to), ownerEligible: false, onReady: (c: Channel) => (ch = c), onEvent: (e: Event) => ch && onEvent(to, ch, e) });
		} catch {} // pi-intercom missing or refusing: its dialogs stay read-only
		if (ch) chans.set(to, ch);
	};
	const onEvent = (from: string, ch: Channel, e: Event) => {
		if (e.type === "owner" || e.type === "connection") return from === g && (push(), readers());
		const owner = ch.snapshot().owner, p = e.payload;
		if (p?.type === "loaded" || p?.type === "retry-turn" || p?.type === "probe" || p?.type === "commands" || p?.type === "close" || p?.type === "close-check" || p?.type === "park" || p?.type === "reload") follow(); // a probe goes only to the server gui.json names at this moment
		// Only G's own session, as the broker's current owner of this channel and the server gui.json names now, may answer, probe, or ask for a sync.
		if (e.type !== "message" || p?.version !== 1 || e.fromSessionId !== from || owner?.sessionId !== from || e.owner?.epoch !== owner.epoch) return;
		if (p.type === "sync" && from === g) push();
		if (p.type === "retry-turn" && p.to === bridgeId && from === g && alive() && typeof p.reqId === "string" && typeof p.turn === "string") send(from, { version: 1, type: "retry-turn-result", bridgeId, reqId: p.reqId, local: verifyRetry?.(p.turn) === true });
		// SAFETY: deliver and form check the fields they use before they hand anything to an owner.
		if (p.type === "form" && p.to === bridgeId && from === g) form(p as unknown as FormMessage, (r) => send(from, r));
		if (p.type === "answer" && p.to === bridgeId && from === g) deliver(p as unknown as AnswerMessage, (ack) => send(from, ack));
		if (p.type === "probe" && p.to === bridgeId && from === g && alive() && typeof p.probeId === "string" && p.probeId.length <= 64) send(from, { version: 1, type: "probe-result", bridgeId, probeId: p.probeId, ...editor(p.nonce, p.flags) });
		if (p.type === "close" && p.to === bridgeId && from === g && alive() && typeof p.reqId === "string" && p.reqId.length <= 64 && typeof p.keepPane === "boolean") send(from, { version: 1, type: "close-result", bridgeId, reqId: p.reqId, ...shut(p.keepPane, p.checkBeforeClose === true) });
		if (p.type === "close-check" && p.to === bridgeId && from === g && alive() && typeof p.reqId === "string" && p.reqId.length <= 64) send(from, { version: 1, type: "close-check-result", bridgeId, reqId: p.reqId, ...((r) => (r ? { reason: r } : {}))(closeCheck()) });
		if (p.type === "pull" && p.to === bridgeId && from === g && alive() && typeof p.reqId === "string" && p.reqId.length <= 64 && ((p.step === "begin" && (p.take === undefined || (typeof p.take === "string" && p.take.length <= 64))) || (p.step === "finish" && typeof p.ticket === "string" && p.ticket.length <= 64 && typeof p.deadline === "number" && Number.isFinite(p.deadline)))) void pull(p.step, (p.step === "begin" ? p.take : p.ticket) as string | undefined, p.deadline as number | undefined).then((r) => send(from, { version: 1, type: "pull-result", bridgeId, reqId: p.reqId as string, ...r }));
		if (p.type === "park" && park && p.to === bridgeId && from === g && alive() && typeof p.reqId === "string" && p.reqId.length <= 64 && (p.op === "park" || p.op === "unpark")) void parked(from, p.reqId, p.op);
		if (p.type === "reload" && reload && p.to === bridgeId && from === g && alive() && typeof p.reqId === "string" && p.reqId.length <= 64 && typeof p.pass === "string" && p.pass.length <= 16 && typeof p.armed === "boolean" && (p.note === undefined || (typeof p.note === "string" && p.note.length <= 2000))) void reloaded(from, p.reqId, { pass: p.pass, armed: p.armed, ...(typeof p.deadline === "number" && Number.isFinite(p.deadline) ? { deadline: p.deadline } : {}), ...(typeof p.note === "string" ? { note: p.note } : {}), ...(p.noteOnly === true ? { noteOnly: true, ...(typeof p.movePid === "number" && { movePid: p.movePid }) } : {}) });
		if (p.type === "loaded" && p.to === bridgeId && from === g && alive() && typeof p.reqId === "string" && p.reqId.length <= 64 && typeof p.session === "string" && (p.id === undefined || rowId(p.id))) {
			const reqId = p.reqId;
			sendParts(readLoaded(p.session, p.id as string | undefined), part => send(from, { version: 1, type: "loaded-result", bridgeId, reqId, ...part }));
		}
		if (p.type === "commands" && p.to === bridgeId && from === g && alive() && typeof p.reqId === "string" && p.reqId.length <= 64 && typeof p.prefix === "string" && p.prefix.length <= MAX_PREFIX) send(from, { version: 1, type: "commands-result", bridgeId, reqId: p.reqId, commands: commands(p.prefix, { builtins: p.builtins === true, ...(namesOk(p.names) && { names: p.names }) }) });
	};
	/** A park asked by the hub: its answer once every cancel or the resume request went, each list cut to 32 names. */
	const parked = async (from: string, reqId: string, op: ParkReport["op"]) => {
		const r = await park!(op).catch((error: unknown): ParkReport => ({ op, count: 0, names: [], skipped: [], failed: [String((error as Error)?.message ?? error).slice(0, 300)] }));
		const cut = (l: string[]) => l.slice(0, 32).map((x) => x.slice(0, 300));
		send(from, { version: 1, type: "park-result", bridgeId, reqId, count: r.count, names: cut(r.names), skipped: cut(r.skipped), failed: cut(r.failed) });
	};
	/** The reload pass's ask, checked in process at this moment (reloadself.ts), and its answer. */
	const reloaded = async (from: string, reqId: string, a: Parameters<ReloadSelf["ask"]>[0]) => {
		const r = await reload!.ask(a, { busy: !idle(), queued: waits(), dialog: open().length > 0, editor: text(), monitors: (monitors?.list() ?? []).filter((m) => m.status === "running").length }).catch((error: unknown) => ({ accepted: false, reason: String((error as Error)?.message ?? error).slice(0, 200) }));
		send(from, { version: 1, type: "reload-result", bridgeId, reqId, accepted: r.accepted, ...(r.reason ? { reason: r.reason.slice(0, 200) } : {}) });
	};
	/** One step of taking the queue back (pull.ts). The editor's text is read and set through ctx.ui, which a session without a UI (print mode) lacks. */
	const text = (): string | undefined => { try { const t = ui?.hasUI ? ui.ui.getEditorText() : undefined; return typeof t === "string" ? t : undefined; } catch { return undefined; } };
	const setDraft = async (next: string) => {
		const { sbPane: paneId } = where(env), pane = paneId && `pane:${paneId}`, target = file() ?? pane;
		const write = () => ui!.ui.setEditorText(next);
		if (target) await writeDraft(dir, target, write); else write();
		const cleared = !next && draftReader(dir, [file(), pane])();
		if (typeof cleared === "function" && text() === "") cleared();
	};
	const pull = async (step: "begin" | "finish", ref?: string, deadline?: number): Promise<Pull> => {
		if (step === "begin") {
			// The same take-back asked again (its answer never reached the page) gets the messages that were handed over, for a while: pi's editor no longer holds them.
			if (ref && taken?.take === ref && Date.now() - taken.at < TAKEN_MS) return { text: taken.text };
			const before = text();
			if (before === undefined) return { reason: "no_editor" };
			if (!waits()) return { pending: false };
			const key = dequeueKey({ platform, env }); // pi's own binding for it: Alt+Q on Windows and WSL, Alt+Up elsewhere, or what the user's keybindings.json says
			if (!key) return { reason: "no_key" }; // bound only to keys the server will not press: nothing is sent
			ticket = { id: randomUUID(), before, expected: joined(queued), at: Date.now(), take: ref };
			return { pending: true, ticket: ticket.id, key };
		}
		const t = ticket;
		if (!t || t.id !== ref || Date.now() - t.at > TICKET_MS) return { reason: "stale" };
		ticket = undefined;
		const limit = Math.min(Date.now() + PULL_WAIT_MS, (deadline ?? Infinity) - PULL_MARGIN_MS); // the hub gives up at the deadline: past it, nothing is cleared
		while (waits() && Date.now() < limit) await new Promise((r) => setTimeout(r, PULL_STEP_MS));
		if (waits()) return { reason: "not_taken" }; // the key did not reach pi's dequeue (the binding moved since `begin`?), or pi was busy
		if (queued.length) requeue([]); // the page's queue line goes now, not at the next 2 s check
		const now = text(), got = now === undefined ? undefined : pulled(t.before, now, t.expected);
		if (!got) return { reason: "no_editor" };
		if ("reason" in got) {
			if (got.restore !== undefined) try { await setDraft(got.restore); } catch {} // pi forgot a pasted block's content; the draft is whole again
			return { reason: got.reason };
		}
		if ("empty" in got) return got;
		if (Buffer.byteLength(JSON.stringify(got.text)) > MAX_PULL) return { reason: "too_large" }; // stays in pi's editor
		if (Date.now() > (deadline ?? Infinity) - PULL_MARGIN_MS) return { reason: "not_cleared" }; // nobody is waiting for the answer any more: it stays in the editor
		try { await setDraft(t.before); } catch { return { reason: "not_cleared" }; } // handing it over while it stays in the editor would send it twice
		if (t.take) taken = { take: t.take, text: got.text, at: Date.now() };
		return { text: got.text };
	};
	/** Auto mode's transition: the cancel goes through the very path the page's Cancel takes, so the owner decides and the dialog closes as it does for a cancel. A dialog an answer is already settling is left to close by itself. */
	const cancelWaits = (skip: (d: Dialog) => boolean = () => false) => {
		const cancelled: Ended[] = [], stuck: Ended[] = [];
		for (const r of open()) {
			if (r.state !== "open" || skip(r.d)) continue;
			const ended = { tool: (r.d.toolCallId ? calls.get(r.d.toolCallId)?.tool : undefined) ?? r.adapter.tool ?? r.d.owner, dialog: r.d, ...(r.d.toolCallId ? { toolCallId: r.d.toolCallId } : {}) };
			if (takesCancel(r.adapter, r.d) && !r.d.secret) (deliver({ version: 1, type: "answer", to: bridgeId, id: r.d.id, answerId: `auto-${randomUUID()}`, digest: r.d.digest, cancel: true }, () => {}), cancelled.push(ended));
			else stuck.push(ended);
		}
		return { cancelled, stuck };
	};
	/** Why this session cannot be closed safely: a turn or a queue, a dialog, or a monitor that a resume would not bring back. */
	const closeCheck = (transferred = false) => {
		const why = [!idle() && "a turn is running", waits() && "messages wait in its queue", blockers(transferred)].filter(Boolean);
		return why.length ? why.join(", ") : undefined;
	};
	/** A dialog or a monitor outlives an abort of the turn (an `interrupt` still refuses for them). */
	const blockers = (transferring = false) => {
		const why = [open().length > 0 && "a dialog is open", !transferring && (monitors?.list() ?? []).some((m) => m.status === "running") && "a background monitor is running"].filter(Boolean);
		return why.length ? why.join(", ") : undefined;
	};
	/** `checkBeforeClose`: recheck for a safe close (a turn started meanwhile). */
	const shut = (keepPane: boolean, checkBeforeClose = false) => {
		const why = (checkBeforeClose && closeCheck()) || close(keepPane);
		return why ? { accepted: false, reason: why } : { accepted: true };
	};
	const changed = () => {
		for (const [id, r] of recs) if (r.state === "closed" && (Date.now() - r.at! > KEEP_MS || recs.size > KEEP)) recs.delete(id);
		if (!follow()) push();
	};

	const report = {
		open(adapter: OwnerAdapter, d: Dialog) {
			const call = d.toolCallId ? calls.get(d.toolCallId) : undefined;
			if (d.toolCallId && (!call || (!adapter.gate && call.tool !== adapter.tool))) return; // only a call in flight of the owner's own tool (a gate: of any tool)
			// A twin (the wrap of ctx.ui, intercept.ts) yields to a contract owner's dialog on the same tool call, whichever opened first: the owner relays it. It is never relayed for a call whose tool has a contract owner, even when the owner's own dialog was refused or never came.
			const same = open().filter((r) => d.toolCallId && r.d.toolCallId === d.toolCallId && Boolean(r.adapter.twin) !== Boolean(adapter.twin));
			if (adapter.twin && (same.length || OWNERS.some((o) => !o.twin && o.tool !== undefined && o.tool === call?.tool))) return; // a tool with a contract owner is relayed by it or stays in the terminal: a twin would lose its notes and localOnly
			same.filter((r) => r.state === "open").forEach((r) => recs.delete(r.d.id));
			recs.set(d.id, { adapter, d, state: "open", waiting: [] });
			if (call?.signal?.aborted) adapter.cancel?.(bus, d);
			changed();
		},
		closed(id: string, by?: string, allow?: true, won?: string) {
			const r = recs.get(id);
			if (!r || r.state === "closed") return;
			[r.state, r.at, r.by] = ["closed", Date.now(), by === "cancel" && r.accepted ? "remote" : (by ?? (r.accepted ? "remote" : "local"))]; // A close by "cancel" after the owner accepted this bridge's own answer is that answer winning (sb's close path carries no answerId): a resend gets "accepted" (RC-F002).
			(allow && (r.allow = true), won && (r.won = won)); // `won`: the owner named the answer that won, so only that one is accepted (asks-r3-F001)
			changed();
		},
	};
	const ack = (r: Rec, a: Answer, outcome: Outcome, extra: { reason?: string; by?: string } = {}): Ack => ({ version: 1, type: "ack", bridgeId, id: r.d.id, answerId: a.answerId, outcome, ...extra });
	/** The answer for a closed dialog: unknown when its owner closed it unconfirmed (the page keeps its recheck, asks-r4-F001); accepted only when this bridge's answer is the one that won; else stale, with who closed it. */
	const ended = (r: Rec, a: Answer) => r.by === "unconfirmed" ? ack(r, a, "unknown") : ack(r, a, r.by === "remote" && r.answerId === a.answerId && (r.won ?? a.answerId) === a.answerId ? "accepted" : "stale", { by: r.by });
	function deliver(a: AnswerMessage, reply: (ack: Ack) => void) {
		if (typeof a.id !== "string" || typeof a.answerId !== "string" || typeof a.digest !== "string") return;
		const r = recs.get(a.id);
		if (!r) return reply({ version: 1, type: "ack", bridgeId, id: String(a.id), answerId: String(a.answerId), outcome: "stale", by: "gone" });
		if (r.state === "closed") return reply(ended(r, a));
		if (r.state !== "open") return r.answerId !== a.answerId ? reply(ack(r, a, "busy")) : r.last ? reply(r.last) : void r.waiting.push(reply);
		if (r.d.secret) return reply(ack(r, a, "rejected", { reason: "terminal_only" })); // whatever it carries, a secret is never taken from a relayed answer
		if (a.cancel !== undefined && (a.cancel !== true || !takesCancel(r.adapter, r.d) || a.choice !== undefined || a.answers !== undefined)) return reply(ack(r, a, "rejected", { reason: takesCancel(r.adapter, r.d) ? "malformed" : "not-allowed" })); // a cancel only for an owner that takes one, and carrying nothing else; the dialog stays open
		[r.state, r.answerId] = ["settling", a.answerId];
		let off: (() => void) | undefined, timer: ReturnType<typeof setTimeout> | undefined, done = false;
		const finish = (v?: Verdict) => {
			if (done) return;
			done = true;
			off?.(), clearTimeout(timer);
			let out: Ack;
			if (r.state === "closed") out = ended(r, a);
			else if (!v || v.reason === "unconfirmed") (r.state = "unknown"), (out = ack(r, a, "unknown")); // no verdict, or one the owner could not confirm (the boss question's store never answered)
			else if (v.accepted) (r.accepted = true), (out = ack(r, a, "accepted"));
			else if (v.reason === "closed") out = ack(r, a, "stale", { by: "local" }); // the owner had settled it already; its close follows
			else (r.state = "open"), (r.answerId = undefined), (out = ack(r, a, "rejected", { reason: v.reason ?? "malformed" }));
			if (r.state !== "open") r.last = out; // what a resend of the same answer gets
			[reply, ...r.waiting.splice(0)].forEach((to) => to(out));
			push();
		};
		try {
			off = r.adapter.answer(bus, r.d, { id: r.d.id, answerId: a.answerId, digest: a.digest, choice: a.choice, answers: Array.isArray(a.answers) ? a.answers : undefined, ...(a.cancel === true ? { cancel: true as const } : {}), ...(a.remote === true ? { remote: true as const } : {}) }, finish);
		} catch {
			finish({ accepted: false, reason: "malformed" }); // an answer an adapter could not even map; the owner never saw it
		}
		if (done) return off?.();
		timer = setTimeout(finish, VERDICT_MS);
		push();
	}

	/** A form answer for a listed HTML document goes to its owner, which delivers it as a Chawan submission and replays a repeated answerId. A document of contract v2 takes the block's Answer instead (`better-show:answer`), a blocks or html one only: the package refuses a text document's. */
	function form(m: FormMessage, reply: (r: FormReply) => void) {
		const out = (r: { accepted: boolean; reason?: string }) => reply({ version: 1, type: "form-result", bridgeId, id: m.id, answerId: m.answerId, ...r });
		if (typeof m.id !== "string" || typeof m.answerId !== "string" || m.answerId.length > 64 || !fieldsOk(m.fields)) return;
		const doc = docs.find((d) => d.id === m.id);
		if (doc?.v === 2) {
			if (!answerOk(m.answer)) return;
			return doc.kind === "text" ? out({ accepted: false, reason: "invalid" }) : submitAnswer(bus, m.id, m.answerId, m.answer, out);
		}
		if (doc?.kind === "html") submitForm(bus, m.id, m.answerId, m.fields, out);
		else out({ accepted: false, reason: "closed" });
	}
	let monitors: ReturnType<typeof trackMonitors> | undefined, background: ReturnType<typeof trackBackground> | undefined;
	const requeue = (next: Queued[]) => {
		if (next.length === queued.length && next.every((q, i) => q === queued[i])) return;
		queued = next;
		push();
	};
	pi.on("input", (e) => {
		if (e.streamingBehavior) requeue([...queued, { text: e.text, as: e.streamingBehavior }]);
	});
	pi.on("message_start", (e) => {
		background?.message(e.message);
		const msg = e.message as { role?: string; content?: unknown };
		if (msg.role !== "user" || !queued.length) return;
		const text = typeof msg.content === "string" ? msg.content : Array.isArray(msg.content) ? msg.content.map((b: { type?: string; text?: string }) => (b?.type === "text" ? (b.text ?? "") : "")).join("") : "";
		const i = queued.findIndex((q) => q.text === text); // another extension may have changed the text: then the oldest went
		requeue(queued.filter((_, j) => j !== Math.max(0, i)));
	});
	const scanTodos = snapshotScan(), retodo = () => {
		rest?.touched();
		const next = todoOfBranch(branch(), scanTodos);
		if (JSON.stringify(next) !== JSON.stringify(todo)) ((todo = next), todoChanged?.(), push());
	};
	let piSession = (): string | undefined => undefined, entries = (): readonly unknown[] | undefined => undefined;
	const rest = restDeps && trackRest(bus, { ...restDeps, session: () => piSession(), branch: () => entries(), snapshot: scanTodos, idle: () => idle(), kids: () => hostRows()?.size ?? 0 });
	pi.on("agent_start", () => { if (rest) (rest.began(), follow()); });
	const compacts = (next: { at?: number; running?: true | undefined }) => {
		const { at, running } = { ...compact, ...next }, now = at === undefined && !running ? undefined : { ...(at !== undefined && { at }), ...(running && { running }) };
		if (JSON.stringify(now) !== JSON.stringify(compact)) ((compact = now), push());
	};
	pi.on("turn_end", retodo);
	pi.on("session_tree", retodo);
	pi.on("session_compact", retodo);
	pi.on("model_select", (_e, ctx) => compacts({ at: compactPoint(ctx) }));
	pi.on("session_before_compact", () => compacts({ running: true }));
	for (const over of ["session_compact", "turn_end"] as const) pi.on(over as "session_compact", () => compacts({ running: undefined })); // one that failed ends with the next turn, or when the session is idle (the poll below)
	pi.on("agent_settled", () => {
		background?.settled();
		if (queued.length && !waits()) requeue([]);
		if (rest) (rest.settled(), follow());
	});
	pi.on("tool_result", e => { if (!e.isError && (e.toolName === "LoopDelete" || e.toolName === "LoopUpdate" || e.toolName === "MonitorStop")) background?.dismiss(e.toolName, e.input); });
	pi.on("session_start", (_e, ctx) => {
		offs.forEach((off) => off());
		docs = [];
		queued = [];
		waits = () => { try { return ctx.hasPendingMessages(); } catch { return false; } }; // a replaced session's context throws
		idle = () => { try { return ctx.isIdle(); } catch { return false; } };
		abort = () => { try { ctx.abort(); } catch { /* a replaced session's context throws: nothing is running there */ } };
		reading = { session: randomUUID(), ctx };
		file = () => ctx.sessionManager.getSessionFile();
		branch = () => { try { return ctx.sessionManager.getBranch(); } catch { return []; } }; // a replaced session's context throws
		entries = () => { try { return ctx.sessionManager.getBranch(); } catch { return undefined; } };
		piSession = () => { try { return ctx.sessionManager.getSessionId(); } catch { return undefined; } };
		todo = todoOfBranch(branch(), scanTodos);
		rest?.start(ctx.sessionManager.getHeader?.()?.timestamp);
		compact = ((at) => (at === undefined ? undefined : { at }))(compactPoint(ctx));
		tell = (text) => ctx.hasUI && ctx.ui.notify(text, "warning");
		editor = (nonce, flags) => probeEditor(ctx, nonce, flags, bindingReport);
		ui = ctx;
		ticket = taken = undefined;
		background = trackBackground(bus, fact => { bus.emit(BACKGROUND_EVENT, fact); push(); }, () => idle() && !waits());
		monitors = trackMonitors(bus, () => push());
		offs = [...OWNERS.map((o) => o.listen(bus, report)), listenDocs(bus, (d) => ((docs = d), changed())), () => monitors?.off(), () => background?.off()];
		seen = -1; // a new session file (/new, /resume) is told to the server at once
		follow();
		if (heard()) announce(true); // said again: the documents' owner may be a new one
		if (!poll) (poll = setInterval(() => (follow(), readers()), POLL_MS)).unref?.();
	});
	pi.on("tool_execution_start", (e, ctx) => {
		const signal = ctx.signal, entry: { tool: string; signal?: AbortSignal; stop?: () => void } = { tool: e.toolName, signal };
		const cancel = () => open().filter((r) => r.d.toolCallId === e.toolCallId).forEach((r) => r.adapter.cancel?.(bus, r.d));
		if (signal) (signal.addEventListener("abort", cancel, { once: true }), (entry.stop = () => signal.removeEventListener("abort", cancel)));
		calls.set(e.toolCallId, entry);
	});
	pi.on("tool_execution_end", (e) => {
		calls.get(e.toolCallId)?.stop?.();
		calls.delete(e.toolCallId);
		retodo(); // rpiv-todo writes its state during the call, through any tool that runs it
		open().filter((r) => r.d.toolCallId === e.toolCallId).forEach((r) => report.closed(r.d.id, r.accepted ? "remote" : "error")); // the owner failed to say so
	});
	pi.on("session_shutdown", () => {
		reading = undefined;
		docs = [];
		queued = [];
		todo = undefined;
		monitors?.clear(); // pi-loop-monitor stops a session's monitors with it
		open().forEach((r) => report.closed(r.d.id, "error"));
		push(true);
		[...calls.values()].forEach((c) => c.stop?.());
		calls.clear();
		offs.splice(0).forEach((off) => off());
		if (reader) announce(false); // after the listeners are off: the list it brings is nobody's any more
		(clearInterval(poll), (poll = undefined));
	});
	return { loaded: readLoaded, cancelWaits, deliver, sync: () => ((seen = -1), follow(), readers()), probe: (nonce, flags) => editor(nonce, flags), commands, form, close: shut, closeCheck, turn: { running: () => !idle(), blockers, abort: () => abort() }, pull };
}
