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

/** The session or program that posted it here, or that a tower posted it for. */
export const posterOf = (it: Item) => (it.dispatch?.requester.id ?? it.posted.by).replace(/^session:/, "");
/** Who a pool item comes from: the device that sent it, else whom its poster served when it posted it (`Item.work`), else the ticket it is bound to. A standing item serves its poster's sender in its first round; of the later ones only the teams stay. */
export function itemOrigin(it: Item): Origin {
	if (it.from) return { kind: it.from.give ? "give" : "item", device: it.from.device, team: it.from.team, ref: it.id };
	const device = linkDevice(posterOf(it)), ticket = ticketOf(it);
	const { team, teams, parent } = it.work ?? {}, work: Origin | undefined = it.work && it.every !== undefined && it.runs > 0 ? { kind: "unknown", ...(team ? { team } : {}), ...(teams ? { teams } : {}), ...(parent ? { parent } : {}) } : it.work;
	return device ? { kind: "message", device } : work ?? (ticket ? { kind: "ticket", ref: ticket } : { kind: "unknown" });
}
const ticketOf = (it: Item) => { const t = it.source?.id ?? it.task.metadata?.ticket; return typeof t === "string" && t ? t : undefined; };

/** Called by the claim itself (pool/store.ts), so that no way to a claim is without it: `by` is a session, one that is only reserved (`opening`), or a script. */
export function takeItem(stateDir: string, it: Item, o: { by: string; now: number; opening?: number }): void {
	if (!recording(stateDir)) return;
	const owner = { kind: o.by.startsWith("script:") ? ("script" as const) : ("session" as const), id: o.by };
	const mine = pieceFor(stateDir, o.by), own = it.posted.by === o.by || it.posted.by === `session:${o.by}`, ticket = ticketOf(it);
	const { parent, ...from }: Origin = own && !mine && !it.work ? { kind: "self" } : itemOrigin(it), origin = { ...from, ...(parent && parent !== mine?.id ? { parent } : {}) }; // its own piece handed it nothing
	takeWork(stateDir, { owner, part: { origin, title: it.task.subject, item: it.id, ...(ticket ? { ticket } : {}) }, now: o.now, ...(o.opening !== undefined ? { opening: o.opening } : {}) });
}

/** The text of an intercom message as pi keeps it in the session. */
export const mailOf = (message: unknown): { from: string; text: string } | undefined => {
	const m = message as { role?: string; customType?: string; details?: { from?: { id?: unknown }; message?: { content?: { text?: unknown } }; bodyText?: unknown } } | undefined;
	if (m?.role !== "custom" || m.customType !== "intercom_message" || typeof m.details?.from?.id !== "string") return undefined;
	const text = m.details.message?.content?.text ?? m.details.bodyText;
	return { from: m.details.from.id, text: typeof text === "string" ? text : "" };
};
/** The session whose work a message hands on: its sender, or the one the tower forwards it for. */
export const giverOf = (mail: { from: string; text: string }) => fieldsOf(mail.text)?.["fwd-from"] ?? mail.from;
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
/** The waits of each ledger read, by the file as it was, and the towers there last were. */
const ledgers = new Map<string, { sign: string; waits: KeptWait[] }>(), towers = new Map<string, string[]>();
const absent = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
/** The waits in the ledger of `folder` (`tower/<workspace>`, `head`): none without one, the last ones known when it cannot be read (`unread`). Read again only when the file changed. */
function waitsIn(stateDir: string, folder: string): { waits: KeptWait[]; unread?: true } {
	const file = join(stateDir, folder, "linkwaits.json"), hit = ledgers.get(file);
	try {
		const st = statSync(file), sign = `${st.ino}:${st.mtimeMs}:${st.size}`;
		if (hit?.sign === sign) return hit;
		const kept = JSON.parse(readFileSync(file, "utf8")) as { entries: Omit<KeptWait, "key">[] };
		const got = { sign, waits: kept.entries.flatMap((w) => (typeof w === "object" && w !== null ? [{ ...w, key: `${folder}#${w.n}` }] : [])) };
		ledgers.set(file, got);
		return got;
	} catch (error) { return absent(error) ? (ledgers.delete(file), { waits: [] }) : { waits: hit?.waits ?? [], unread: true }; }
}
function towersIn(stateDir: string): { names: string[]; unread?: true } {
	try { const names = readdirSync(join(stateDir, "tower")); towers.set(stateDir, names); return { names }; } catch (error) { return absent(error) ? { names: [] } : { names: towers.get(stateDir) ?? [], unread: true }; }
}
/** Every link wait of this machine's towers and its head, and whether the ledger of a wait (`KeptWait.key`) could not be read: what is known of it is old then, and settles nothing. */
export function waitsHere(stateDir: string): { waits: KeptWait[]; unread(key: string): boolean } {
	const all = towersIn(stateDir), bad = new Set<string>();
	const waits = [...all.names.map((x) => `tower/${x}`), "head"].flatMap((folder) => { const got = waitsIn(stateDir, folder); if (got.unread) bad.add(folder); return got.waits; });
	return { waits, unread: (key) => bad.has(key.replace(/#\d+$/, "")) || (all.unread === true && key.startsWith("tower/")) };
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
	const all = (tower === "sb-head" ? ["head"] : ws === undefined ? [] : towersIn(stateDir).names.filter((x) => x.toLowerCase() === ws).map((x) => `tower/${x}`)).flatMap((x) => waitsIn(stateDir, x).waits).filter((w) => w.n === n && w.short === f.device && cameFrom(w));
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
