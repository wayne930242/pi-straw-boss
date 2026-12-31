import { readdirSync, readFileSync } from "node:fs";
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

/** Who a pool item comes from: the device that sent it, else the session that posted it here, else the ticket it is bound to. */
export function itemOrigin(stateDir: string, it: Item): Origin {
	if (it.from) return { kind: it.from.give ? "give" : "item", device: it.from.device, team: it.from.team, ref: it.id };
	const by = it.dispatch?.requester.id ?? it.posted.by, device = linkDevice(by);
	if (device) return { kind: "message", device };
	const from = senderOf(stateDir, by.replace(/^session:/, "")), ticket = ticketOf(it);
	return from ?? (ticket ? { kind: "ticket", ref: ticket } : { kind: "unknown" });
}
const ticketOf = (it: Item) => { const t = it.source?.id ?? it.task.metadata?.ticket; return typeof t === "string" && t ? t : undefined; };

/** Called by the claim itself (pool/store.ts), so that no way to a claim is without it: `by` is a session, one that is only reserved (`opening`), or a script. */
export function takeItem(stateDir: string, it: Item, o: { by: string; now: number; opening?: number }): void {
	if (!recording(stateDir)) return;
	const owner = { kind: o.by.startsWith("script:") ? ("script" as const) : ("session" as const), id: o.by };
	const mine = pieceFor(stateDir, o.by), own = it.posted.by === o.by || it.posted.by === `session:${o.by}`;
	// What a session or a script posts and takes itself is work it has already: its item says when that is finished, and is no second sender.
	const origin = own ? (mine ? senderNow(mine) : { kind: "self" as const }) : itemOrigin(stateDir, it), ticket = ticketOf(it);
	takeWork(stateDir, { owner, part: { origin, title: it.task.subject, item: it.id, ...(ticket ? { ticket } : {}) }, now: o.now, ...(o.opening !== undefined ? { opening: o.opening } : {}) });
}

/** The text of an intercom message as pi keeps it in the session. */
export const mailOf = (message: unknown): { from: string; text: string } | undefined => {
	const m = message as { role?: string; customType?: string; details?: { from?: { id?: unknown }; message?: { content?: { text?: unknown } }; bodyText?: unknown } } | undefined;
	if (m?.role !== "custom" || m.customType !== "intercom_message" || typeof m.details?.from?.id !== "string") return undefined;
	const text = m.details.message?.content?.text ?? m.details.bodyText;
	return { from: m.details.from.id, text: typeof text === "string" ? text : "" };
};
/** Work the tower hands on for another session (`fwd-from`) joins the piece its new main has open, as a part of its sender's. */
export function takeForward(stateDir: string, me: string, mail: { from: string; text: string }, now: number): void {
	if (!recording(stateDir)) return;
	const f = fieldsOf(mail.text), from = f?.["fwd-from"];
	if (from && /^sb-(tower|head)/.test(mail.from) && f?.kind === "tower_reply") passWork(stateDir, { from, to: me, now, join: true });
}
const alike = (list: readonly Origin[]): Origin | undefined => (new Set(list.map((o) => JSON.stringify(o))).size === 1 ? list[0] : undefined);
/** The teammate whose wait a `link_wait` tells of: the header names its number and the device's short id, and the ledger of the tower that wrote it (server/linkwaits.ts) the device, the team and the id the wait was sent under. A tower of a second Herdr server (its id carries that server's slot) has its ledger elsewhere, so its waits stay `unknown`. */
function waitOrigin(stateDir: string, tower: string, f: Record<string, string>): Origin | undefined {
	const n = Number(/^L(\d{1,6})$/.exec(f.wait ?? "")?.[1]), ws = /^sb-tower-(.+)$/.exec(tower)?.[1], dir = join(stateDir, "tower");
	if (!n || !f.device) return undefined;
	try {
		return alike((tower === "sb-head" ? [join(stateDir, "head")] : ws === undefined ? [] : readdirSync(dir).filter((x) => x.toLowerCase() === ws).map((x) => join(dir, x))).flatMap((at): Origin[] => {
			const kept = JSON.parse(readFileSync(join(at, "linkwaits.json"), "utf8")) as { entries?: { n?: number; dir?: string; short?: string; device?: string; team?: string; wait?: string }[] };
			return (kept.entries ?? []).flatMap((w): Origin[] => (w.n === n && w.dir === "in" && w.short === f.device && DEVICE.test(w.device ?? "") && w.team ? [{ kind: "message", device: w.device!, team: w.team, ...(w.wait ? { ref: w.wait } : {}) }] : []));
		}));
	} catch { return undefined; }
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
		return (f?.["fwd-from"] && senderOf(stateDir, f["fwd-from"])) || (f?.kind === "link_wait" && waitOrigin(stateDir, mail.from, f)) || { kind: "unknown" };
	}
	// The server's own notices (capacity, a line, a job that ended) are the machine's, not a person's; a teammate's request that it passes on is that teammate's.
	if (/^sb-server-/.test(mail.from)) return f?.kind === "evidence_request" ? evidenceOrigin(stateDir, mail.text) ?? { kind: "unknown" } : { kind: "self" };
	return senderOf(stateDir, mail.from) ?? { kind: "unknown" };
}
/** The messages an ally run takes: its piece, and one part for each. An answer of a session here is none: it belongs to work that has its piece already. */
export function takeRun(stateDir: string, workspace: string, run: string, items: readonly { id: string; device: string; team?: string | undefined; text: string; local?: unknown }[], now: number): void {
	for (const x of items) if (!x.local) takeWork(stateDir, { owner: { kind: "run", id: runOwner(workspace, run) }, part: { origin: { kind: "message", device: x.device, ...(x.team ? { team: x.team } : {}), ref: x.id }, title: bodyOf(x.text) }, now });
}
