import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { draining } from '../boxstart.ts';
import { lineEntries } from "../boardline.ts";
import { carriesSlip } from "../carslip.ts";
import { type Fork, forksDir, readFork } from "../fork.ts";
import { bodyOf, fieldsOf, type Party, ROLE_WORDS, stamp } from "../header.ts";
import type { Pane, Session } from "../herdr.ts";
import { headsUpText, type LineReading, linesIn, linesSection, requestedLine } from "../lineboard.ts";
import { startOf } from "../startof.ts";
import { isManifest, trainFromRequest, trainLabel } from "../trainrole.ts";
export { isManifest };
import { ABORT, RETRY, retryLine, unusedBoard } from "../train/preflight.ts";
import type { Incoming, IntercomLike } from "./kit.ts";
import { addEntry, allEntries, type BookEntry, cutText, fenced, openHeadsUps, resourcesOf, shared, untilOf } from "./logbook.ts";
import type { Slot } from "./record.ts";
import { type LockDeps, takeLock, type Taken } from "./trainlock.ts";
import { baseId, hashOf } from "./towerseen.ts";
import { readExpects } from "./towerrunstore.ts";
import { readLedger, readQueue, type ServiceRecord } from "./towerstore.ts";
import { blindNotice, routeNotice } from "./topicroute.ts";
import { raisedWait } from "./allywait.ts";
import { type DirectCall, directLine, directRoute, directSlip, directWait, isSlipCall, type RouteDeps, type SlipDeps, type WaitDeps } from "./towerdirect.ts";
import { type DirectKind, readTowerRuns } from "./towerruns.ts";
import { directNotice, isHandedNotice, type NoticeDeps } from "./towernotice.ts";
import { cliCommand } from "./version.ts";
import { closeTrain, directTrain, openedTrain, type TrainDeps, trainEnded } from "./towertrain.ts";

// The quiet gate of a tower identity's intake (docs/specs/2026-11-28-tower-quiet.md; boss 2026-11-28 「塔台只要有辦法查帳就好」): a `call_tower` milestone is recorded in the logbook (logbook.ts) and wakes no run, unless
// it answers the tower's own request (a main a tower opened, a session this tower asked); a `shared` heads-up is recorded and wakes a run only when it overlaps an open heads-up of another session (of any workspace
// and slot) or the board of another main of the sender's workspace, else the sender is told "recorded, no clash seen". A session this tower waits on reaches it whatever its why (quiet-F003). Everything else
// (blocked, unspecified, a car slip or a train manifest under any why, a wait's fields, a peer's turn, a handover notice, a message that is no call_tower) is queued and wakes as before; a manifest that does not
// read is refused with a resend (quiet-F006). The gate classifies and records a call before the intake remembers or receipts it (quiet-F002). It reads the header the sender's code wrote, so a main of an older
// Straw Boss goes through it unchanged (its handover notice, which has no `handed-to`, by its words: quiet-F007). A heads-up is compared with every slot's open heads-ups and written in one step under the
// logbook lock, after the net reads (quiet-F010); a retry under `~r<n>` is the call its base id names, for the same tower and sender, when its words are the same (quiet-F011). Kept out of towers.ts.

/** Header fields that make a call part of a flow the tower routes (a wait on a device, the head's asks, a forward, a peer's turn, a handover notice): it is queued as before. */
const ROUTED = ["waits-on", "ask", "relay", "in-reply-to", "fwd", "origin", "remote", "handed-to"] as const;
/** Match only a landed result's prefix so a slip later on the same line remains visible. */
const LANDED_CAR = /^[ \t]*Car:(?=[ \t]+[\w.-]+[ \t]+[a-f0-9]{7,40}[ \t]+landed[ \t]+\(train_car\))/gim;
/**
 * The handover notice of a Straw Boss before `handed-to` (closemain.ts `handedNotice`, the same words since 0.99.0, which box 2 runs): a plain milestone to the code that reads only its header. Its words name the
 * session that steps down, which must be the sender's own.
 */
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Found by its fixed sentence around the sender's own session id, whatever the length of the title before it (pi's titles run past 200 characters: quiet-F014). */
const handedBefore = (body: string, from: string) =>
	new RegExp(`^\\s*Straw Boss: main [^\\n]*? \\(session ${escaped(from)}\\) handed over to its successor in tab \\S+ \\(session \\S+\\), which took the handoff\\. `).test(body);
/** What the `tower-event` log line says of a queued message (docs/specs/2026-12-02-tower-direct.md §8): its `why` and the flags `slip`, `waits` and `boss`, read from the header and the slip's shape, never its text. */
export function callFlags(text: string): Record<string, string> {
	const f = fieldsOf(text);
	if (f?.kind !== "call_tower") return {};
	const body = bodyOf(text);
	return { why: f.why ?? "none", ...(carriesSlip(body) ? { slip: "yes" } : {}), ...(f["waits-on"] ? { waits: f["waits-cancel"] === "yes" ? "cancel" : "yes" } : {}), ...(/^For the boss: /m.test(body) ? { boss: "yes" } : {}) };
}
export type Sort = { book: false } | { book: "milestone" | "heads-up"; wake: boolean; /** A withdrawn wait under the direct path, judged as any milestone: the `tower-direct` line names it. */ quiet?: true; /** A main that wrapped closes its own pane, so nobody has to close it, whoever opened it. */ wrapped?: true; /** The main answered a device's link wait (`wait=L<n>`): the device has its words, and the tower has nothing to do for it. */ answered?: true } | { book: "reject"; why: string; /** The line to the sender, when it is no manifest's. */ line?: string };

/** How the gate takes a message: `book: false` is queued as before; a milestone or heads-up is recorded, and `wake` says it answers the tower's request; `reject` is a manifest refused for a resend. */
export function sortCall(text: string, from: string, asked: { opened(id: string): boolean; expects(id: string): boolean; /** The fork record of a session id (fork.ts). */ fork?(id: string): Fork | undefined }, direct = false): Sort {
	const f = fieldsOf(text);
	// A withdrawn wait (`waits-cancel=yes`): the main ran `wait-cancel` itself, so under the direct path (towerdirect.ts) it is a milestone like any other, judged by the same rules below (RV-F002: a session this
	// tower asked, or a main a tower opened, still wakes it), and `quiet` marks it for the `tower-direct` line.
	const cancel = direct && f?.kind === "call_tower" && f.why === "milestone" && f["waits-on"] !== undefined && f["waits-cancel"] === "yes";
	const sorted = sortOne(text, from, asked, f, cancel);
	return cancel && sorted.book === "milestone" ? { ...sorted, quiet: true } : sorted;
}
function sortOne(text: string, from: string, asked: Parameters<typeof sortCall>[2], f: ReturnType<typeof fieldsOf>, cancel: boolean): Sort {
	// A fork's calls (docs/specs/2026-11-30-boss-fork.md, fork-review-F006) count only with their record and the sender the broker names: the request from the fork's source while its main is to open, the milestone
	// from that main once it imported. A header alone proves neither: a request no record backs is refused, and a milestone is judged as any other.
	const rec = f?.kind === "call_tower" && f.fork !== undefined ? asked.fork?.(f.fork) : undefined;
	if (f?.kind === "call_tower" && f.why === "fork") return rec && rec.source.id === from && ["moved", "asked", "opened"].includes(rec.step) ? { book: false } : { book: "reject", why: "no fork of this sender waits for its main", line: `sb: your fork request names ${f.fork ? `fork ${cutText(f.fork, 40)}` : "no fork"}, which no record of this computer backs as yours: nothing was recorded or opened. Call boss_fork again with the same ids.` };
	if (f?.kind !== "call_tower" || ROUTED.some((k) => f[k] !== undefined && !(cancel && k === "waits-on")) || (f.why !== "milestone" && f.why !== "shared")) return { book: false };
	const body = bodyOf(text), train = trainFromRequest(body);
	// A train manifest is the tower's to open, whatever its why label: recognised first, then read; one that does not read is refused, never a heads-up, nor a car slip for the slips sb appended to it.
	if (isManifest(body)) return "refusal" in train ? { book: "reject", why: train.refusal } : { book: false };
	// A car slip as the integrator reads one, the fields of a manifest without its `train:` line, or an older Straw Boss's handover notice: the tower's, as before.
	if (carriesSlip(body) || !("refusal" in train) || handedBefore(body, from)) return { book: false };
	// The answer of a session this tower asked (expects.json) is the tower's, whatever its why.
	if (asked.expects(from)) return { book: f.why === "milestone" ? "milestone" : "heads-up", wake: true };
	// A fork's import: the new main says it took the todos, which is no done report, so it is recorded and wakes no run, although a tower opened that main.
	if (f.why === "milestone" && rec?.id === from && rec.step === "imported") return { book: "milestone", wake: false };
	// The answer went to the device itself (linkwaits.ts `act`); what a main escalates to the boss comes as `blocked`, above.
	if (f.why === "milestone" && /^L\d{1,6}$/.test(f.wait ?? "")) return { book: "milestone", wake: false, answered: true };
	return f.why === "milestone" ? { book: "milestone", wake: f.wrapped !== "yes" && asked.opened(from), ...(f.wrapped === "yes" ? { wrapped: true as const } : {}) } : { book: "heads-up", wake: false };
}

/** `sleep` waits between looks at a busy logbook lock; `lock` is the lock's own deps (trainlock.ts), for a test. */
export interface GateDeps { slot: Slot; now(): number; log(event: string, facts: Record<string, string>): void; notice(workspace: string, text: string, key: string): boolean; /** The resource lines (lineboard.ts). */ lines?(): LineReading[]; sleep?(ms: number): Promise<void>; lock?: LockDeps }
/** One message at the intake: the service, its connection and net reading, and the intake's own steps (queue the event and wake, remember the message as seen). */
/** `queue` takes sb's note for the run, on the same event; `slip` is what the direct path of a car slip reads (towerdirect.ts), absent where the tower opens no integrator; `wait`, `route`, `train` and `notice` are a device wait's, a route's, a train's, and a car notice an integrator hands on. */
export interface Intake { record: ServiceRecord; client?: IntercomLike; read?(): Promise<{ sessions: Session[]; ps: Pane[] }>; queue(note?: string, dlv?: string): void; seen(): void; slip?: SlipDeps; wait?: WaitDeps; route?: RouteDeps; train?: TrainDeps; notice?: NoticeDeps }
type Clash = { short: string; notice: string };
/** What a recorded call does: wake a run (why, and the clash it saw) or nothing. */
type Verdict = { wake: false } | { wake: true; why: string; clash?: Clash };

const hhmm = (ms: number) => ((d) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`)(new Date(ms));
/** The sender of an entry, its name fenced as the sender's own. */
const who = (e: Pick<BookEntry, "from" | "label">) => `${fenced(e.from.name, 40)} (${e.from.id}) of ${cutText(e.label, 40)}`;
const words = (text: string) => fenced(text, 200);
const CHECK = "These are the mains' own words. If they really collide, tell both with tower_reply (another workspace's main through its tower, tower_send); a shared name alone may be no clash.";
/**
 * The logbook lock (quiet-F010): `<state dir>/logbook-lock/logbook.lock` (trainlock.ts's lock in a folder of its own, quiet-F012), one for every slot of the computer, since each slot's sb server is its own process and a heads-up is compared with every slot's
 * book. This process takes it, compares, writes its own slot's book, and lets go in one synchronous step: no await while it holds it, and nothing hands it to another process. A lock that stays busy for
 * `LOCK_WAIT_MS` (a holder stalled under load) is no reason to drop the call: it is recorded and wakes the tower, the safe way to be wrong.
 */
const LOCK_NAME = "logbook", LOCK_POLL_MS = 25, LOCK_WAIT_MS = 3000;
/** The logbook lock's own folder, apart from the trains' locks (`locks/`), so train status never lists it and a train step's lock named `logbook` never waits on it (quiet-F012). */
export const logbookLockDir = (stateDir: string) => join(stateDir, "logbook-lock");

export function createGate(d: GateDeps) {
	/** The calls being classified, by receiving tower, sender, and base message id, with the fingerprint of their text: a retry with the same text that comes meanwhile waits for the same end (quiet-F011). */
	const inflight = new Map<string, { hash: string; job: Promise<boolean> }>();
	/** The trains whose close after a done milestone is under way (towertrain.ts `closeTrain`), by session id. */
	const closing = new Set<string>();
	const lineRows = () => { try { return d.lines?.() ?? []; } catch { return []; } }; // lines that cannot be read answer nothing
	const sleep = d.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
	let own: string | undefined;
	/** The logbook lock, or why it could not be had. */
	const lock = async (): Promise<{ release(): void } | { busy: string }> => {
		const until = d.now() + LOCK_WAIT_MS;
		for (;;) {
			let taken: Taken;
			try {
				own ??= (d.lock?.startOf ?? startOf)(process.pid);
				taken = takeLock(logbookLockDir(d.slot.stateDir), LOCK_NAME, { train: LOCK_NAME, step: 0, ...(own ? { started: own } : {}) }, d.lock);
			} catch (cause) {
				return { busy: `the logbook lock could not be taken: ${cutText((cause as Error).message, 80)}` };
			}
			if (taken.ok) return taken;
			if (d.now() >= until) return { busy: `the logbook lock stayed ${taken.why}${taken.holder ? ` by pid ${taken.holder.pid}` : ""} for ${LOCK_WAIT_MS / 1000} s` };
			await sleep(LOCK_POLL_MS);
		}
	};
	/** A line to the sender under the tower identity's header: `noWake` unless the sender said it expects a reply (pi-intercom 0.18.1 holds it for the sender's next turn), or `wake` says it must act. */
	const reply = async (i: Intake, from: Session, fields: Record<string, string>, text: string, wake = fields.reply === "expected") => {
		const role = (ROLE_WORDS as readonly string[]).includes(fields.role ?? "") ? (fields.role as Party["role"]) : "session";
		const line = stamp({ from: { name: i.record.name, id: i.record.id, role: "tower", workspace: i.record.label }, kind: "tower_reply", scope: "session", to: [{ name: from.name ?? from.id, id: from.id, role, ...(fields.workspace ? { workspace: fields.workspace } : {}) }], reply: false }, text);
		const sent = await i.client?.send(from.id, { text: line, messageId: `sb-gate-${randomBytes(8).toString("hex")}`, ...(wake ? {} : { noWake: true }) });
		if (!sent?.delivered) d.log("tower-gate-reply", { workspace: i.record.workspace, to: from.id, why: sent?.reason ?? "no connection" });
	};
	/** The open heads-up of another session that this one overlaps, in any workspace of any slot. */
	const headsUpClash = (e: Omit<BookEntry, "seq">): Clash | undefined => {
		for (const o of openHeadsUps(allEntries(d.slot.stateDir, d.now()), d.now())) {
			const on = o.from.id === e.from.id ? [] : shared(e.resources ?? [], o.resources ?? []);
			if (on.length) return { short: `the heads-up of ${fenced(o.from.name, 40)} (${o.from.id.slice(0, 8)}) on ${fenced(on.slice(0, 3).join(", "), 60)}`, notice: `Heads-up clash, seen by sb: ${who(e)}: ${words(e.text)} overlaps the heads-up of ${who(o)}, open until ${hhmm(o.until ?? o.at)}: ${words(o.text)}, on ${fenced(on.slice(0, 5).join(", "), 120)}. ${CHECK}` };
		}
		return undefined;
	};
	/** The board of another live main or train of the sender's workspace (where the net places the sender, quiet-F004; the tower's when it places it nowhere) that names what the heads-up names. */
	const boardClash = (net: { sessions: Session[]; ps: Pane[] }, e: Omit<BookEntry, "seq">): Clash | undefined => {
		const ws = net.sessions.find((s) => s.id === e.from.id)?.herdrLocation?.workspace?.id ?? e.workspace;
		const mains = new Map(net.sessions.filter((s) => s.id !== e.from.id && s.herdrLocation?.workspace?.id === ws && ((r) => r === "main" || r === "train")(net.ps.find((p) => p.pane_id === s.herdrLocation?.paneId)?.tokens?.sb_role)).map((s) => [s.id, s]));
		for (const entry of lineEntries(join(d.slot.stateDir, "board"), d.now())) {
			const main = mains.get(entry.session), text = [entry.now, ...entry.items.filter((x) => !x.done).map((x) => x.t)].join(" · ");
			const on = main ? shared(e.resources ?? [], resourcesOf(text)) : [];
			if (on.length) return { short: `the board of ${fenced(main!.name ?? main!.id, 40)} (${main!.id.slice(0, 8)}) on ${fenced(on.slice(0, 3).join(", "), 60)}`, notice: `Heads-up clash, seen by sb: ${who(e)}: ${words(e.text)} overlaps the board of ${fenced(main!.name ?? main!.id, 40)} (${main!.id}), a main of the sender's workspace: ${words(text)}, on ${fenced(on.slice(0, 5).join(", "), 120)}. ${CHECK}` };
		}
		return undefined;
	};
	const netOf = (i: Intake) => (i.read ? i.read() : Promise.reject(new Error("no net reader"))).catch((cause: Error) => cause);
	/** Whether the call wakes a run, by what the net and the boards say; the open heads-ups are compared later, with the write (quiet-F010). A net that cannot be read wakes it: the safe way to be wrong. */
	const classify = async (i: Intake, from: Session, sort: Extract<Sort, { wake: boolean }>, e: Omit<BookEntry, "seq">, body: string): Promise<Verdict> => {
		if (sort.book === "milestone") {
			if (sort.wake) return { wake: true, why: "it answers the tower's request" };
			if ("wrapped" in sort || "answered" in sort) return { wake: false };
			// A milestone from a main whose pane says a tower opened it (`sb_opened_by`) answers the tower.
			const net = await netOf(i);
			if (net instanceof Error) return { wake: true, why: `the net could not be read: ${cutText(net.message, 80)}` };
			return net.ps.find((p) => p.pane_id === net.sessions.find((s) => s.id === from.id)?.herdrLocation?.paneId)?.tokens?.sb_opened_by ? { wake: true, why: "a main a tower opened" } : { wake: false };
		}
		if (sort.wake) return { wake: true, why: "a session this tower asked" };
		// A call whose first line is `line: box2` asks the tower to change something there (docs/specs/2026-12-23-baton.md, The tower).
		const at = requestedLine(body, lineRows());
		if (at) return { wake: true, why: "line", clash: { short: `it asks about the line ${at.look.line}`, notice: `A request about a resource line, yours to decide with tower_line; answer its sender. Now:\n${linesSection([at], d.now()).lines.join("\n")}` } };
		if (!e.resources?.length) return { wake: false };
		const net = await netOf(i);
		if (net instanceof Error) return { wake: true, why: `the boards could not be read: ${cutText(net.message, 80)}` };
		const board = boardClash(net, e);
		return board ? { wake: true, why: "board", clash: board } : { wake: false };
	};
	/** The sender's line after a call that woke nothing: a heads-up is answered; a milestone only when its sender expects a reply. */
	const answer = (i: Intake, from: Session, fields: Record<string, string>, e: BookEntry, lines: readonly LineReading[]) =>
		e.kind === "milestone"
			? fields.reply === "expected" ? reply(i, from, fields, "sb: recorded your milestone in the tower's logbook; a milestone wakes no tower run, so no answer comes. If you need one, call_tower again with why blocked.") : Promise.resolve()
			: reply(i, from, fields, lines.length ? headsUpText(lines, (x) => x.session === from.id || x.to === from.id, d.now(), cliCommand()) : e.resources?.length
				? `sb: recorded your heads-up for the tower (open until ${hhmm(e.until!)}); no clash seen with the open heads-ups or your workspace's boards, so no tower run woke. Go ahead.`
				: `sb: recorded your heads-up for the tower (open until ${hhmm(e.until!)}); it names nothing sb can compare (a port, branch, database, host, or deploy target), so no clash can be seen and no tower run woke. Go ahead.`);
	/**
	 * One call, classified, recorded, then queued or seen; the line to the sender goes last, so a lost one costs a line, not the call. True when the intake receipts it; false for a message whose base id this tower
	 * recorded from its sender with other words (not a retry: dropped, as the intake's dedupe drops one, towerseen.ts).
	 */
	const settle = async (i: Intake, from: Session, message: Incoming, sort: Exclude<Sort, { book: false }>, hash: string, over?: { verdict: Verdict; note?: string }): Promise<boolean> => {
		const ws = i.record.workspace, text = message.content.text, now = d.now(), fields = fieldsOf(text)!, body = bodyOf(text);
		const fail = (cause: Error) => d.log("tower-gate-error", { workspace: ws, from: from.id, error: cutText(cause.message, 200) });
		if (sort.book === "reject") {
			i.seen();
			d.log("tower-gate-refused", { workspace: ws, from: from.id, why: cutText(sort.why, 200) });
			void reply(i, from, fields, sort.line ?? `sb: your message reads as a train manifest, and it is refused: ${cutText(sort.why, 200)}. Nothing was recorded or opened: fix it and send it again with call_tower (why shared).`, true).catch(fail);
			return true;
		}
		const base = { kind: sort.book, workspace: ws, label: i.record.label, at: now, from: { id: from.id, name: cutText(from.name ?? from.id, 80) }, text: cutText(body), msg: baseId(message.id), hash, ...(fields.reply === "expected" ? { reply: true as const } : {}) };
		// A resource with a line needs no comparison: the line says who goes when. The answer names it, or the sender's place in it.
		const named = sort.book === "heads-up" ? linesIn(body, lineRows()) : [], names = new Set(named.map((r) => r.look.line));
		const draft = sort.book === "heads-up" ? { ...base, resources: resourcesOf(body).filter((r) => !names.has(r)), until: untilOf(body, now) } : base;
		const read = over?.verdict ?? (await classify(i, from, sort, draft, body)), held = sort.book === "heads-up" ? await lock() : undefined;
		let verdict: Verdict, e: BookEntry;
		try {
			// One step, with nothing awaited: the open heads-ups of every slot as they are now, then the write, so two heads-ups whose reads overlapped still see each other (quiet-F010).
			const hit = sort.book === "heads-up" ? headsUpClash(draft) : undefined;
			verdict = hit ? { wake: true, why: "heads-up", clash: hit } : !read.wake && held && "busy" in held ? { wake: true, why: held.busy } : read;
			// A retry finds the entry its first try wrote (this tower, its sender, its base id): that try's verdict stands, so an entry never says quiet for an event a run got, or the reverse.
			e = addEntry(d.slot.dir, { ...draft, ...(verdict.wake ? { woke: true as const, ...(verdict.clash ? { clash: verdict.clash.short, clashNote: verdict.clash.notice } : {}) } : {}) }, now);
		} finally {
			if (held && "release" in held) held.release();
		}
		if (e.hash !== undefined && e.hash !== hash) {
			d.log("tower-dropped", { workspace: ws, from: from.id, why: "the same message id with other content" });
			return false;
		}
		const why = verdict.wake ? verdict.why : "recorded so before";
		d.log("tower-recorded", { workspace: ws, kind: e.kind, from: from.id, seq: String(e.seq), wake: e.woke ? why : "no" });
		if (e.woke) {
			d.log("tower-gate-wake", { workspace: ws, kind: e.kind, from: from.id, seq: String(e.seq), why });
			i.queue([e.clashNote ?? e.clash, over?.note].filter(Boolean).join("\n") || undefined);
			if (named.length && why !== "line") void answer(i, from, fields, e, named).catch(fail);
			return true;
		}
		i.seen();
		d.log("tower-gate-quiet", { workspace: ws, kind: e.kind, from: from.id, seq: String(e.seq) }); // a test waits for it
		void answer(i, from, fields, e, named).catch(fail);
		return true;
	};
	/** Queue the route guidance on the call itself so the run takes both in one turn; a net that cannot be read queues the call with a notice that says so, and the run reads the topics with board_read. */
	const routed = async (i: Intake, from: Session, message: Incoming, route: string): Promise<boolean> => {
		const ws = i.record.workspace, net = await netOf(i);
		const text = net instanceof Error ? blindNotice({ id: from.id, ...(from.name ? { name: from.name } : {}) }, route, net.message) : routeNotice({ stateDir: d.slot.stateDir, net, workspace: ws, from: { id: from.id, ...(from.name ? { name: from.name } : {}) }, route });
		i.queue(text);
		d.log("tower-gate-route", { workspace: ws, from: from.id });
		return true;
	};
	/** A wait of this sender on this device that fell back to the tower and is still in the queue (RV-F001): its withdrawal goes to the run too, so the run does not forward a wait the main withdrew. */
	const waitQueued = (ws: string, sender: string, short: string | undefined) => readQueue(d.slot, ws).some((e) => e.kind === "intercom" && e.from?.id === sender && ((f) => f?.kind === "call_tower" && f["waits-on"] === short && f["waits-cancel"] !== "yes")(fieldsOf(e.text)));
	return {
		/**
		 * False when the intake queues the message as before; else the gate's work on it, which ends once the call is recorded and queued or seen, true when the intake receipts it then: a retry of a call in flight
		 * (its base id) shares that call's end when its text is the same, and is dropped, unreceipted, when it is not.
		 */
		take(i: Intake, from: Session, message: Incoming): false | Promise<boolean> {
			const ws = i.record.workspace, now = d.now();
			// A call in flight under the same base id is checked before the classification, so other words under another why cannot pass it (quiet-F013).
			const hash = hashOf(message.content.text), key = `${i.record.id}\n${from.id}\n${baseId(message.id)}`, running = inflight.get(key);
			if (running?.hash === hash) return running.job;
			if (running) {
				d.log("tower-dropped", { workspace: ws, from: from.id, why: "the same message id with other content" });
				return Promise.resolve(false);
			}
			const head = fieldsOf(message.content.text);
			// A car slip, a device wait, and a route go by code (towerdirect.ts), unless `towerRuns.direct` turns its kind off; what code cannot deliver reaches a run with sb's note.
			const call = (): DirectCall => ({ ws, from: { id: from.id, ...(from.name ? { name: from.name } : {}) }, message: { id: message.id, text: message.content.text }, reply: (text, wake) => reply(i, from, head ?? {}, text, wake), queue: (note, dlv) => i.queue(note, dlv), seen: () => i.seen(), log: d.log });
			const direct = (kind: DirectKind) => readTowerRuns(d.slot.stateDir).direct[kind];
			// A declaration is only a notice to the original integrator. Retirement itself requires the live train's matching control-channel answer.
			if (head?.kind === "call_tower" && head.why === "blocked" && head.reply === "none" && !ROUTED.some(k => head[k] !== undefined) && bodyOf(message.content.text) === ABORT && i.train && direct("train")) {
				const old = readLedger(d.slot, ws, now).find(r => r.outcome === "opened" && r.opened?.main === from.id)?.opened;
				if (old?.train && unusedBoard(d.slot.stateDir, old.train)) {
					i.seen();
					return reply(i, { id: old.sender }, { role: "main" }, `sb: ${trainLabel(old.train.code)} of project ${old.train.project} (session ${from.id}) declared ${ABORT}. Confirm the startup problem is fixed and the train is idle before retrying once: call_tower why shared, first line "${RETRY}: ${from.id}", then the unchanged original train: manifest.`, true).then(() => true);
				}
			}
			// A retry cannot fall through as a fresh manifest, even when direct train handling is off.
			if (head?.kind === "call_tower" && retryLine(bodyOf(message.content.text)) && (!i.train || !direct("train") || head.why !== "shared" || ROUTED.some(k => head[k] !== undefined) || !isManifest(bodyOf(message.content.text)))) {
				i.seen();
				return reply(i, from, head, "sb: no train opened: a pre-assembly retry requires direct train handling and a shared call with the original manifest.", true).then(() => true);
			}
			// A route call (docs/specs/2026-11-30-topic-mains.md) goes to the one main whose topic covers it (docs/specs/2026-12-02-tower-direct.md §4); else, or with the switch off, it wakes a run as a blocked one does, with sb's
			// guidance on the same event (topicroute.ts).
			if (head?.kind === "call_tower" && head.why === "route") {
				const hold = draining(d.slot.stateDir, now);
				if (hold) { i.seen(); return reply(i, from, head, `sb: no work routed: ${hold}`, true).then(() => true); }
				const job = (i.route && direct("route") ? directRoute(i.route, call(), head.route ?? "") : routed(i, from, message, head.route ?? "")).finally(() => inflight.delete(key));
				inflight.set(key, { hash, job });
				return job;
			}
			if (head?.kind === "call_tower" && head["waits-cancel"] === "yes" && head["waits-on"]) i.wait?.drop?.(from.id, head["waits-on"]);
			if (i.wait && head?.kind === "call_tower" && raisedWait(message.content.text) && direct("wait")) {
				const job = directWait(i.wait, call()).finally(() => inflight.delete(key));
				inflight.set(key, { hash, job });
				return job;
			}
			if (i.slip && head?.kind === "call_tower" && head.why === "shared" && !ROUTED.some((k) => head[k] !== undefined) && !isManifest(bodyOf(message.content.text)) && isSlipCall(bodyOf(message.content.text)) && direct("slip")) {
				const job = directSlip(i.slip, call()).finally(() => inflight.delete(key));
				inflight.set(key, { hash, job });
				return job;
			}
			// A car notice an integrator could not confirm goes to its coordinator, or the session that took its work over, by code (towernotice.ts).
			if (i.notice && head?.kind === "call_tower" && head.why === "blocked" && !ROUTED.some((k) => head[k] !== undefined) && isHandedNotice(bodyOf(message.content.text)) && direct("slip")) {
				const job = directNotice(i.notice, call()).finally(() => inflight.delete(key));
				inflight.set(key, { hash, job });
				return job;
			}
			// A train manifest from the project's integrator opens its train by code (towertrain.ts); one that does not read is refused below, as before.
			const manifest = head?.kind === "call_tower" && head.why === "shared" && !ROUTED.some((k) => head[k] !== undefined) && isManifest(bodyOf(message.content.text)) ? trainFromRequest(bodyOf(message.content.text)) : undefined;
			if (i.train && manifest && !("refusal" in manifest) && direct("train")) {
				const job = directTrain(i.train, call(), manifest).finally(() => inflight.delete(key));
				inflight.set(key, { hash, job });
				return job;
			}
			const expects = (id: string) => readExpects(d.slot, ws, now).some((x) => x.to === id);
			const train = head?.kind === "call_tower" && head.why === "milestone" && !ROUTED.some((k) => head[k] !== undefined) && i.train && direct("train") && !expects(from.id) ? openedTrain(readLedger(d.slot, ws, now), from.id) : undefined;
			const ended = train && trainEnded(d.slot.stateDir, train, now);
			// Ignore the result prefix only for an ended train that wants no answer. The logbook and queue keep the original message.
			const text = ended && head?.reply === "none" ? message.content.text.replace(LANDED_CAR, "") : message.content.text;
			const sort = sortCall(text, from.id, { opened: (id) => readLedger(d.slot, ws, now).some((r) => r.outcome === "opened" && r.opened?.main === id), expects, fork: (id) => readFork(forksDir(d.slot.stateDir), id) }, head?.["waits-cancel"] === "yes" && direct("wait") && !waitQueued(ws, from.id, head["waits-on"]));
			if (!sort.book) return false;
			// A train's done milestone: recorded, and its pane closed by code once its board says it ended; else the run judges it, with sb's note (towertrain.ts).
			if (train && sort.book === "milestone" && !sort.quiet) {
				const deps = i.train!, label = trainLabel(train.code);
				const job = settle(i, from, message, sort, hash, ended ? { verdict: { wake: false } } : { verdict: { wake: true, why: "a train's milestone whose board has not ended" }, note: "sb did not close this train: its board does not say it ended (no completed land step, no train end). Judge its milestone as before: close it with boss_close_main after its done report, and tell its integrator what it asks." })
					.then((ok) => {
						if (ok && !ended) directLine(call(), "train", "fallback", "board");
						// One close per train: a second done milestone (or its retry under another id) is recorded, and the close already under way answers for both (RV-F003), so no second close races the first into a false notice.
						if (ok && ended && !closing.has(from.id)) void (closing.add(from.id), closeTrain(deps, from.id, sleep).finally(() => closing.delete(from.id))).then((why) => {
							if (why === undefined) return directLine(call(), "train", "delivered", "closed");
							directLine(call(), "train", "fallback", `close: ${why}`);
							d.notice(ws, `sb could not close ${label} (session ${from.id}) after its done milestone: ${why}. Close it with boss_close_main, or tell its integrator.`, `train-close:${ws}:${from.id}`);
						});
						return ok;
					})
					.finally(() => inflight.delete(key));
				inflight.set(key, { hash, job });
				return job;
			}
			const job = settle(i, from, message, sort, hash).then((ok) => (sort.book === "milestone" && sort.quiet && ok && directLine(call(), "cancel", "delivered", "recorded"), ok)).finally(() => inflight.delete(key));
			inflight.set(key, { hash, job });
			return job;
		},
	};
}
export type Gate = ReturnType<typeof createGate>;
