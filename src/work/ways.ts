import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { bodyOf, fieldsOf } from "../headerfields.ts";
import { readRuns } from "../jobs/ledger.ts";
import type { Item } from "../pool/rule.ts";
import { holder, type Origin, runOwner, senderNow } from "./piece.ts";
import { openPieces, passWork, pieceFor, recording, senderOf, takeWork } from "./store.ts";

// The ways work comes in, each with what the code holds of its sender (docs/specs/2026-12-31-remote-machines.md, "Where the sender comes from"). A way whose sender nobody recorded is `unknown`, never a guess.

const DEVICE = /^[a-z2-7]{26}$/;
/** The device a `link:<device>` names, the prefix possibly doubled. */
export const linkDevice = (id: string | undefined) => (id?.startsWith("link:") ? id.replace(/^(link:)+/, "") : undefined);

/** Who a pool item comes from: the device that sent it, else the session that posted it here, else the ticket it is bound to. `sender`: who a session here worked for at a time. */
export function itemOrigin(it: Item, sender: (session: string, at: number) => Origin | undefined): Origin {
	if (it.from) return { kind: it.from.give ? "give" : "item", device: it.from.device, team: it.from.team, ref: it.id };
	const by = it.dispatch?.requester.id ?? it.posted.by, device = linkDevice(by);
	if (device) return { kind: "message", device };
	const from = sender(by.replace(/^session:/, ""), it.posted.at), ticket = ticketOf(it);
	return from ?? (ticket ? { kind: "ticket", ref: ticket } : { kind: "unknown" });
}
const ticketOf = (it: Item) => { const t = it.source?.id ?? it.task.metadata?.ticket; return typeof t === "string" && t ? t : undefined; };

/** Called by the claim itself (pool/store.ts), so that no way to a claim is without it: `by` is a session, one that is only reserved (`opening`), or a script. */
export function takeItem(stateDir: string, it: Item, o: { by: string; now: number; opening?: number }): void {
	if (!recording(stateDir)) return;
	const owner = { kind: o.by.startsWith("script:") ? ("script" as const) : ("session" as const), id: o.by };
	const mine = pieceFor(stateDir, o.by), own = it.posted.by === o.by || it.posted.by === `session:${o.by}`;
	// What a session or a script posts and takes itself is work it has already: its item says when that is finished, and is no second sender.
	const origin = own ? (mine ? senderNow(mine) : { kind: "self" as const }) : itemOrigin(it, (id, at) => senderOf(stateDir, id, at)), ticket = ticketOf(it);
	takeWork(stateDir, { owner, part: { origin, title: it.task.subject, item: it.id, ...(ticket ? { ticket } : {}) }, now: o.now, ...(o.opening !== undefined ? { opening: o.opening } : {}) });
}

/** The text of an intercom message as pi keeps it in the session. */
export const mailOf = (message: unknown): { from: string; text: string } | undefined => {
	const m = message as { role?: string; customType?: string; details?: { from?: { id?: unknown }; message?: { content?: { text?: unknown } }; bodyText?: unknown } } | undefined;
	if (m?.role !== "custom" || m.customType !== "intercom_message" || typeof m.details?.from?.id !== "string") return undefined;
	const text = m.details.message?.content?.text ?? m.details.bodyText;
	return { from: m.details.from.id, text: typeof text === "string" ? text : "" };
};
/** Work the tower hands on for another session (`fwd-from`), or a message that an ally run escalated to this one, joins the piece it has open, as a part of its sender's. A notice asks for no work. */
export function takeForward(stateDir: string, me: string, mail: { from: string; text: string }, now: number): void {
	if (!recording(stateDir) || !/^sb-(tower|head)/.test(mail.from)) return;
	const f = fieldsOf(mail.text), from = f?.["fwd-from"], told = f?.kind === "link_wait" ? toldWait(stateDir, mail.from, f) : undefined;
	if (from && f?.kind === "tower_reply") passWork(stateDir, { from, to: me, now, join: true });
	if (told?.work && told.kind !== "notice") takeWork(stateDir, { owner: { kind: "session", id: me }, part: { origin: told.work, title: told.what, ...(told.key ? { wait: told.key } : {}) }, now });
}
/** What tells a main how its own question or wait stands: the boss's answer, the teammate's, or the server's word on it. */
const ANSWERS = new Set(["link_reply", "link_wait_state", "wait_card", "wait_returned"]);
/** The work a turn goes on with that such an answer began: what the main did when it asked, also when its piece went quiet and ended while it waited. */
export function answerOrigin(stateDir: string, me: string, message: unknown): Origin | undefined {
	const mail = mailOf(message), m = message as { role?: string; content?: unknown; details?: { replyFor?: unknown } } | undefined;
	const text = mail ? (/^sb-(tower|head|server)/.test(mail.from) ? mail.text : "") : m?.role === "custom" && m.details?.replyFor === me && typeof m.content === "string" ? m.content : "";
	return ANSWERS.has(fieldsOf(text)?.kind ?? "") ? senderOf(stateDir, me) : undefined;
}
const alike = (list: readonly Origin[]): Origin | undefined => (new Set(list.map((o) => JSON.stringify(o))).size === 1 ? list[0] : undefined);
/** A link wait as its tower's ledger keeps it (server/linkwaits.ts), as far as it says whose work it is. */
export interface KeptWait { /** Its ledger's folder and its number: what a part that came by it names it by. */ key: string; n?: number; dir?: string; kind?: string; state?: string; at?: number; short?: string; device?: string; team?: string; wait?: string; what?: string; since?: number; raiser?: { id?: string }; work?: Origin }
/** The waits of each ledger read, by the file as it was. */
const ledgers = new Map<string, { sign: string; waits: KeptWait[] | undefined }>();
/** The waits in the ledger of `folder` (`tower/<workspace>`, `head`): none without one, undefined when it cannot be read. Read again only when the file changed. */
function waitsIn(stateDir: string, folder: string): KeptWait[] | undefined {
	const file = join(stateDir, folder, "linkwaits.json"), st = ((): ReturnType<typeof statSync> => { try { return statSync(file, { throwIfNoEntry: false }); } catch { return undefined; } })();
	if (!st) return (ledgers.delete(file), []);
	const sign = `${st.ino}:${st.mtimeMs}:${st.size}`, hit = ledgers.get(file);
	if (hit?.sign === sign) return hit.waits;
	let waits: KeptWait[] | undefined;
	try {
		const kept = JSON.parse(readFileSync(file, "utf8")) as { entries?: Omit<KeptWait, "key">[] };
		waits = Array.isArray(kept?.entries) ? kept.entries.flatMap((w) => (typeof w === "object" && w !== null ? [{ ...w, key: `${folder}#${w.n}` }] : [])) : undefined;
	} catch { /* said by `undefined` */ }
	ledgers.set(file, { sign, waits });
	return waits;
}
const towersIn = (stateDir: string): string[] => { try { return readdirSync(join(stateDir, "tower")); } catch { return []; } };
/** Every link wait of this machine's towers and its head, and the ledgers that could not be read. */
export function waitsHere(stateDir: string): { waits: KeptWait[]; unread: Set<string> } {
	const unread = new Set<string>();
	const waits = [...towersIn(stateDir).map((x) => `tower/${x}`), "head"].flatMap((folder) => waitsIn(stateDir, folder) ?? (unread.add(folder), []));
	return { waits, unread };
}
/** The teammate a wait came from. */
export const cameFrom = (w: KeptWait): Origin | undefined => (w.dir === "in" && DEVICE.test(w.device ?? "") && w.team ? { kind: "message", device: w.device!, team: w.team, ...(w.wait ? { ref: w.wait } : {}) } : undefined);
/**
 * The wait a `link_wait` tells of: the header names its number and the device's short id, and the ledger of the tower that wrote it the device, the team and the id the wait was sent under, or the work of the ally run that escalated it. A tower of
 * a second Herdr server (its id carries that server's slot) has its ledger elsewhere, so its waits stay `unknown`.
 */
function toldWait(stateDir: string, tower: string, f: Record<string, string>): { origin: Origin; kind: string; what: string; work?: Origin; key?: string } | undefined {
	const n = Number(/^L(\d{1,6})$/.exec(f.wait ?? "")?.[1]), ws = /^sb-tower-(.+)$/.exec(tower)?.[1];
	if (!n || !f.device) return undefined;
	const all = (tower === "sb-head" ? ["head"] : ws === undefined ? [] : towersIn(stateDir).filter((x) => x.toLowerCase() === ws).map((x) => `tower/${x}`)).flatMap((x) => waitsIn(stateDir, x) ?? []).filter((w) => w.n === n && w.short === f.device && cameFrom(w));
	const origin = alike(all.map((w) => w.work ?? cameFrom(w)!)), first = all[0];
	return origin && { origin, kind: first!.kind ?? "", what: first!.what ?? "", ...(first!.work ? { work: origin } : {}), ...(all.length === 1 ? { key: first!.key } : {}) };
}
/** The teammate whose query an `evidence_request` asks a standing main to decide on: the ledger's run of the id its text names (server/evidenceapprove.ts). */
function evidenceOrigin(stateDir: string, text: string): Origin | undefined {
	const id = /^evidence_request ([0-9a-f]{8}) /.exec(bodyOf(text).trimStart())?.[1];
	try { return id ? alike(readRuns(stateDir).flatMap((r): Origin[] => (r.id.startsWith(id) ? [{ kind: "job", device: r.from, team: r.team, ref: r.id }] : []))) : undefined; } catch { return undefined; }
}
/** Who a turn that a message began works for: the sender of the piece that wrote it; for a tower's, the one it writes for. */
export function mailOrigin(stateDir: string, mail: { from: string; text: string }): Origin {
	const f = fieldsOf(mail.text), device = /^remote:(.+)$/.exec(f?.origin ?? "")?.[1];
	if (/^sb-(tower|head)/.test(mail.from)) {
		if (device && DEVICE.test(device)) {
			const run = openPieces(stateDir).findLast((p) => holder(p).kind === "run" && p.parts.some((x) => x.origin.device === device));
			return run ? { ...senderNow(run), parent: run.id } : { kind: "message", device };
		}
		return (f?.["fwd-from"] && senderOf(stateDir, f["fwd-from"])) || (f?.kind === "link_wait" && toldWait(stateDir, mail.from, f)?.origin) || { kind: "unknown" };
	}
	// The server's own notices (capacity, a line, a job that ended) are the machine's, not a person's; a teammate's request that it passes on is that teammate's.
	if (/^sb-server-/.test(mail.from)) return f?.kind === "evidence_request" ? evidenceOrigin(stateDir, mail.text) ?? { kind: "unknown" } : { kind: "self" };
	return senderOf(stateDir, mail.from) ?? { kind: "unknown" };
}
/** The messages an ally run takes: its piece, and one part for each. An answer of a session here is from the sender of that session's work, so what the run makes of it is known to serve the same things; of a session without a record it says nothing. */
export function takeRun(stateDir: string, workspace: string, run: string, items: readonly { id: string; device: string; team?: string | undefined; text: string; local?: { id: string } | undefined }[], now: number): void {
	for (const x of items) {
		const origin: Origin | undefined = x.local ? senderOf(stateDir, x.local.id) : { kind: "message", device: x.device, ...(x.team ? { team: x.team } : {}), ref: x.id };
		if (origin) takeWork(stateDir, { owner: { kind: "run", id: runOwner(workspace, run) }, part: { origin, title: bodyOf(x.text) }, now });
	}
}
