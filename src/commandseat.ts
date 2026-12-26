import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { fingerprint, received, sending } from "./commandmail.ts";
import { asBoss } from "./autoscope.ts";
import type { Session } from "./herdr.ts";
import { DELIVERY_UNKNOWN } from './server/confirmsend.ts';
import { localeOf } from './locale.ts';
import { commandOwner, commandRecord } from "./seat.ts";
import type { Kit } from "./state.ts";
import type { Reach } from "./reach.ts";

/** After a mark in the seat's `turn`: the quote is only part of what he wrote. */
export const PART = "+";
/** Where a sentence or a line of his can begin. A list number ends nothing, so "1. yes" stays with its number, and "..." is a pause, not an end. */
const BEGINS = /(?:^|[\n！？]|(?<!。)。|[!?]\s|(?<!\.)\.\s)\s*$/u;
const LIST = /^\s*(?:[a-z]|[ivxlcdm]+|[a-z]?\d+)\.\s*$/iu;
const CLOSER = /^(?:[。！？!?」』”"'’)）】\]》｣]|~~)/u;
function boundary(before: string, piece: string, after: string) {
	if (!BEGINS.test(before)) return false;
	const line = before.slice(before.lastIndexOf('\n') + 1);
	if (LIST.test(line) || /\b(?:e\.g|i\.e|vs)\.\s*$/iu.test(line)) return false;
	if ((line.match(/"/g)?.length ?? 0) % 2 || /[「『“【《｢][^」』”】》｣]*$/u.test(line)) return false;
	if (/^[^\S\n]*(?:\n|$)/.test(after)) return true;
	if (CLOSER.test(after)) return false;
	return /[。！？]$/u.test(piece) || /[.!?]$/u.test(piece) && /^\s/u.test(after);
}
/** Whether what follows `before` stands under a heading ("do none of these:"), up to the next blank line. */
function headed(before: string): boolean {
	const lines = before.split("\n").slice(0, -1).map((x) => x.trim());
	for (let i = lines.length - 1; i >= 0; i--) {
		if (/[:：]$/u.test(lines[i]!)) return true;
		if (!lines[i] && !/[:：]$/u.test(lines[i - 1] ?? "")) return false;
	}
	return false;
}
/** Whether `text` is one or more whole sentences or lines of `message`: `whole` is the message itself. A shorter piece can say the opposite of what he wrote. */
export function quoted(message: string, text: string): 'whole' | 'part' | undefined {
	const t = text.trim();
	if (!t) return undefined;
	if (message.trim() === t) return 'whole';
	for (let i = message.indexOf(t); i >= 0; i = message.indexOf(t, i + 1)) {
		const before = message.slice(0, i), after = message.slice(i + t.length);
		if (headed(before) && !/^(?:~?\/|https?:)\S+$/.test(t)) continue; // a path under "file:" says the same alone
		if (boundary(before, t, after)) return 'part';
	}
	return undefined;
}

/** The id in seat.json is the grant, not an entry on a session branch: returning to an old branch can never restore a surrendered seat. */
export function createCommandSeat({ pi, cfg, s, guiDir, me, tell }: Kit, changed: () => void) {
	const seat = commandRecord(guiDir);
	let release: (() => void) | undefined, rotating = false, asking = false;
	const typedHere = new Map<string, number>();
	const typed = async ({ text, at }: { text: string; at?: number }) => {
		if (release && text) typedHere.set(text, at ?? cfg.now());
		else if (at !== undefined && !s.remoteOrigin) {
			// The submitting editor witnessed the line while we held the seat. It only became a message now.
			const owner = commandOwner(guiDir, cfg.now());
			if (!owner || owner === me()) return;
			const mark = sending(guiDir, me(), { id: owner }, text, at, true);
			if (await forward(owner, text, 'command-in', mark.dlv)) mark.sent();
		}
	};
	// While pi is busy, more than one head message can arrive in the same turn.
	const inbox = new Map<string, number>();
	const held = () => !!release;
	const clear = () => {
		if (release && typedHere.size) {
			const { turn: _turn, ...r } = seat.read();
			seat.write(r);
		}
		typedHere.clear();
		inbox.clear();
	};
	let post: Reach["post"] | undefined;
	const forward = async (to: string, text: string, scope: string, dlv: string) => {
		const result = await post?.(to, text, 'call_peer', scope, false, undefined, undefined, { dlv });
		if (result?.status !== 'sent' && result?.code !== DELIVERY_UNKNOWN) {
			const failed = localeOf(cfg.env, guiDir) === 'zh-TW' ? `未能轉交給 ${to}` : `Not delivered to ${to}`;
			tell(`${failed}: ${JSON.stringify(text)}`, 'warning'); return false;
		}
		const status = result.status === 'sent' ? `Passed to ${to}` : `Delivery to ${to} is unconfirmed`;
		pi.sendMessage({ customType: 'sb-command-passed', content: `${status}; do not act on this line: ${JSON.stringify(text)}`, display: false }, { deliverAs: 'steer' });
		if (result.status !== 'sent') tell(`${status}: ${JSON.stringify(text)}`, 'warning');
		return true;
	};
	const receive = async (message: unknown) => {
		try {
			const incoming = received(guiDir, me(), message, cfg.now(), pi.getSessionName() || s.ownName || "", (text, at) => {
				// The successor may already be working when its predecessor commits the pass.
				if (!release) resume();
				if (!release) return false;
				inbox.set(text, at);
				return true;
			});
			if (!incoming) return;
			await forward(incoming.forward, incoming.text, incoming.scope, incoming.dlv);
		} catch (error) { tell(`Cannot record command delivery: ${String(error)}`, "warning"); }
	};
	pi.on("message_start", e => receive(e.message));
	pi.on("agent_settled", clear);
	pi.on("session_tree", clear);
	const leave = () => { release?.(); release = undefined; clear(); };
	const eligible = () => s.isMain && !s.stopped && !s.closing && !s.isTower && !s.isTrain && !s.openedBy?.startsWith("link:") && (!s.duty || s.duty === "coordinator" || s.duty === "standing");
	const pass = (to: string) => {
		if (!release) return;
		const at = cfg.now();
		seat.write({ at, parkRounds: true, heir: to, until: at + 60_000 });
		leave();
		if (!rotating) changed();
	};
	const take = (restore: boolean) => {
		const id = me();
		if (!id || !eligible()) throw new Error("Only a local coordinator or standing main can hold the command center");
		const lock = seat.lock(id);
		if (!lock.ok) throw new Error(`Command center unavailable${lock.holder ? `: session ${lock.holder.train}` : ""}`);
		try {
			const record = seat.read(), at = cfg.now();
			if (restore && (record.heir ?? record.holder) !== id) return;
			if (record.heir && record.heir !== id && at < (record.until ?? 0)) throw new Error(`The command center is passing to ${record.heir}`);
			seat.write({ at, parkRounds: true, holder: id });
			release = lock.release;
		} finally { if (!release) lock.release(); }
		changed();
	};
	const resume = () => {
		if (rotating) return;
		if (!eligible()) return leave();
		if (release || s.saved.successor) return;
		const record = seat.read();
		if ((record.heir ?? record.holder) === me()) try { take(true); } catch (error) { tell(`Cannot restore the command center: ${(error as Error).message}`, "warning"); }
	};
	pi.on("session_shutdown", e => {
		if (rotating) return; // newSession.setup is the first point where pi knows the new id
		try { if (release && e.reason === "reload") pass(seat.read().holder!); } finally { leave(); }
	});
	// A successor can start its first turn before the predecessor has committed the handover.
	for (const event of ["before_agent_start", "agent_settled", "tool_result"] as const) pi.on(event as "agent_settled", () => { if (!release && (s.saved.handoverFrom || event === "before_agent_start")) resume(); });
	return {
		held, resume, pass, typed,
		forwardWith(send: Reach["post"]) { post = send; },
		start(text: { text: string; at?: number } | undefined, message: unknown) {
			clear();
			if (text) return typed(text);
			return receive(message);
		},
		quote(text: string, local = false) {
			const witnessed = (messages: Map<string, number>) => [...messages].reverse().flatMap(([line, at]) => ((kind) => (kind ? [{ at, part: kind === "part" }] : []))(quoted(line, text)))[0];
			const found = witnessed(typedHere) ?? (local ? undefined : witnessed(inbox));
			if (!release || !found || s.remoteOrigin) throw new Error("Quote the boss's verbatim words typed in this pane this turn, whole sentences or lines only: a cut one can say the opposite");
			if (local) {
				const now = seat.read(), mark = fingerprint(text) + (found.part ? PART : ""), marks = now.turn?.split(" ") ?? [];
				if (!marks.includes(mark)) seat.write({ ...now, turn: [...marks, mark].join(" ") }); // two calls of one turn each keep theirs
			}
			return found;
		},
		rotation() {
			if (!release) return;
			rotating = true;
			return { pass, finish(torn: boolean) { rotating = false; if (torn) leave(); else resume(); } };
		},
		async change(want: boolean, reason: string, signal: AbortSignal | undefined, ctx: ExtensionContext | undefined, remote: () => boolean, read: () => Promise<{ sessions: Session[] }>) {
			const id = me(), check = () => {
				if (remote()) throw new Error("A teammate's turn cannot change the command center");
				if (!eligible() || id !== me() || s.saved.successor || s.handing || rotating) throw new Error("Only a local coordinator or standing main can change the command center before handover");
			};
			check();
			if (asking) throw new Error("The boss is already asked about the command center");
			const owner = commandOwner(guiDir, cfg.now());
			if (owner && owner !== id) {
				const name = (await read()).sessions.find(x => x.id === owner)?.name;
				throw new Error(`The command center is held by ${name || owner} (session ${owner})`);
			}
			if (want === held()) return;
			if (!ctx?.hasUI) throw new Error("No screen here to confirm the command center");
			asking = true;
			const late = AbortSignal.timeout(cfg.leadAskMs ?? 600_000), stop = signal ? AbortSignal.any([signal, late]) : late;
			try {
				const name = pi.getSessionName() || s.ownName || id.slice(0, 8);
				const yes = await asBoss(() => ctx.ui.confirm(want ? `Make ${name} the command center?` : `Have ${name} give up the command center?`, `${reason}\n\n${want ? "This main takes your words for other tabs and can show their wait cards. It gets no new permission." : "The head tower will take your messages until you appoint another main."}`, { signal: stop }));
				check();
				if (!yes || stop.aborted) throw new Error("No confirmation from the boss: nothing changed.");
				if (want) take(false);
				else if (release) { seat.write({ at: cfg.now() }); leave(); changed(); }
			} finally { asking = false; }
		},
	};
}
export type CommandSeat = ReturnType<typeof createCommandSeat>;
