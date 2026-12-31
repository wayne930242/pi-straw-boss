import { randomBytes } from "node:crypto";

// A piece of work (docs/specs/2026-12-31-remote-machines.md, section 1): what one top-level session, ally run or job does, from its start to its end, with who sent it. Pure: the shapes, what a file must look like, and when
// a piece ends. The files are store.ts.

/** The way in. `self`: a timer, a watch or a duty; `hand`: typed at the machine; `operate`: typed in a terminal view; `unknown`: no record says. */
export const ORIGINS = ["item", "give", "job", "message", "ticket", "self", "hand", "operate", "unknown"] as const;
export type OriginKind = (typeof ORIGINS)[number];
/** `ref`: the item, envelope, job or ticket id. `team`: the one it came by. `parent`: the piece that handed it on, whose sender this one has. */
export interface Origin { kind: OriginKind; team?: string; device?: string; ref?: string; parent?: string }
/** `item`, `ticket`: the pool item and the ticket its session holds for it (an item bound to a ticket has both, so its pickup is no second part). `done`: when that was settled. */
export interface Part { title?: string; origin: Origin; at: number; item?: string; ticket?: string; done?: number }
/** Who has done it: a session, an ally run (`run:<workspace>/<run>` as `id`), a job, or a script's claim. */
export interface PieceOwner { kind: "session" | "run" | "job" | "script"; id: string; at: number; /** The process and its birth (procs/birth.ts), when the server's table names them. */ pid?: number; birth?: string }
/** Whose the piece is, as the operate check reads it (server/operatescope.ts). Kept once it has been answered. */
export type PieceTeam = { team: string } | { box: true };
export interface Helper { id: string; name: string; pane?: string; file?: string }
export interface Piece {
	v: 1; id: string; at: number;
	/** The main's name and folder, as last seen: what a piece without a titled part goes by. */
	name?: string; cwd?: string;
	parts: Part[]; /** Settled parts that were dropped from the list; each one's sender is still in it. */ dropped?: number;
	owners: PieceOwner[]; team?: PieceTeam;
	/** The last sign from its session (a turn's first tool call, a part taken): no look that was taken before it ends the piece. */
	touched: number;
	/** Its session is reserved and starts until then. */ opening?: number;
	/** A main or a train: its role record goes only when it is closed on purpose (roles.ts). */ main?: true;
	/** Its helpers when last seen; once the session is gone, the piece stands with the ones that still run. */ helpers?: Helper[];
	/** The session went and does not come back; the piece waits for its helpers and jobs alone. */ left?: "done" | "lost";
	/** Its session is gone and may come back. */ away?: number;
	end?: { at: number; how: "done" | "lost"; why?: string };
}

export const PIECE_ID = /^w_[a-z2-7]{10}$/;
const B32 = "abcdefghijklmnopqrstuvwxyz234567";
export const newPieceId = () => `w_${[...randomBytes(10)].map((b) => B32[b & 31]).join("")}`;
export const TITLE_BYTES = 300, MAX_PARTS = 100;
/** One line, cut on a character at `max` bytes, with a mark. */
export function cutLine(text: string, max = TITLE_BYTES): string {
	const flat = text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ").trim();
	if (Buffer.byteLength(flat) <= max) return flat;
	let out = "", bytes = 3;
	for (const c of flat) { bytes += Buffer.byteLength(c); if (bytes > max) break; out += c; }
	return `${out}…`;
}

const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown, max = 400): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
const time = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const maybe = (v: unknown, ok: (x: unknown) => boolean) => v === undefined || ok(v);
const originOk = (o: unknown): o is Origin => object(o) && (ORIGINS as readonly unknown[]).includes(o.kind) && [o.team, o.device, o.ref, o.parent].every((x) => maybe(x, text));
const partOk = (p: unknown): p is Part => object(p) && originOk(p.origin) && time(p.at) && maybe(p.title, text) && maybe(p.item, text) && maybe(p.ticket, text) && maybe(p.done, time);
const ownerOk = (o: unknown): o is PieceOwner => object(o) && ["session", "run", "job", "script"].includes(o.kind as string) && text(o.id) && time(o.at);
/** A file's piece, or nothing: one of a later version, or out of shape, is left alone. */
export function pieceOf(raw: string, id: string): Piece | undefined {
	let p: unknown;
	try { p = JSON.parse(raw); } catch { return undefined; }
	if (!object(p) || p.v !== 1 || p.id !== id || !time(p.at) || !time(p.touched) || !Array.isArray(p.parts) || !p.parts.length || !p.parts.every(partOk) || !Array.isArray(p.owners) || !p.owners.length || !p.owners.every(ownerOk)) return undefined;
	if (p.end !== undefined && !(object(p.end) && time(p.end.at) && (p.end.how === "done" || p.end.how === "lost"))) return undefined;
	if (p.team !== undefined && !(object(p.team) && (p.team.box === true || text(p.team.team)))) return undefined;
	if (p.helpers !== undefined && !(Array.isArray(p.helpers) && p.helpers.every((h) => object(h) && text(h.id) && typeof h.name === "string"))) return undefined;
	return p as unknown as Piece;
}

/** An ally run and a link job, as owners. A job's id is that of its claim in the pool (server/jobrun.ts `scriptBy`), so that claim is no second piece. */
export const runOwner = (workspace: string, run: string) => `run:${workspace}/${run}`;
/** The owner that has it now. */
export const holder = (p: Piece): PieceOwner => p.owners.at(-1)!;
/** The sender as far as the machine can tell it: a device, the machine itself, a hand at it, or nobody known. The Mac finds the tab by `ref`. */
export const senderKey = (o: Origin) => (o.kind === "ticket" || o.kind === "self" ? "self" : o.kind === "hand" || o.kind === "unknown" ? o.kind : `device:${o.device ?? ""}`);
/** A part joins: once, and in place of the empty self part of the turn that went to fetch it. */
export function joined(p: Piece, part: Part): Piece {
	const o = part.origin, open = p.parts.filter((x) => x.done === undefined);
	if (part.item !== undefined ? open.some((x) => x.item === part.item) : o.ref !== undefined && o.kind !== "ticket" && open.some((x) => x.origin.ref === o.ref && x.origin.kind === o.kind)) return p;
	if (part.item === undefined && o.parent !== undefined && open.some((x) => x.item === undefined && x.origin.parent === o.parent)) return p;
	if (part.item === undefined && part.ticket !== undefined && open.some((x) => x.ticket?.toLowerCase() === part.ticket!.toLowerCase())) return p;
	if (p.parts.length === 1 && p.parts[0]!.origin.kind === "self" && !p.parts[0]!.title && (o.ref !== undefined || part.item !== undefined)) return { ...p, parts: [part] };
	const parts = [...p.parts, part];
	let dropped = p.dropped ?? 0;
	// A main that lives for weeks: a settled part goes when another one of the same sender is listed. The first stays, it names the row.
	while (parts.length > MAX_PARTS) {
		const i = parts.findIndex((x, n) => n > 0 && x.done !== undefined && parts.some((y, m) => m !== n && senderKey(x.origin) === senderKey(y.origin)));
		if (i < 0) break;
		parts.splice(i, 1);
		dropped++;
	}
	return { ...p, parts, ...(dropped ? { dropped } : {}) };
}

/** The parts that name something its session holds: they say when its last item is finished. */
export const held = (p: Pick<Piece, "parts">) => p.parts.filter((x) => x.item !== undefined || x.ticket !== undefined);

/** Ten quiet minutes end a piece whose session is there. */
export const QUIET_MS = 10 * 60_000;
/** How long, and in how many looks, a loss must be seen the same. */
export const LOST_MS = 60_000, LOST_LOOKS = 2;
export interface LiveFacts { working: boolean; asking: boolean; helpers: boolean; monitoring: boolean; queued: boolean; /** An item, a ticket or a todo is open. */ open: boolean; /** It had items, and each is settled. */ itemsDone: boolean; /** The last time anything of the above was so, or its file moved. */ movedAt: number }
export interface GoneFacts {
	/** dead.ts's word for a session with a role record; `none` for one that never had one. */
	state: "closed" | "invalid" | "handed" | "parked" | "quit" | "stale" | "restoring" | "dead" | "none";
	/** A `quit` that left only waiting todos: handclose.ts still decides. */ waits: boolean;
	/** `roleRefusal`: sb itself would not revive it. */ refused: boolean;
	/** The looks that said the same before this one, and when the first was. */ same?: { first: number; looks: number };
}
export interface EndFacts { now: number; recovering: boolean; /** Helpers or jobs of it still run. */ kids: boolean; live?: LiveFacts; gone?: GoneFacts }
export type Verdict = { is: "open" } | { is: "parked" } | { is: "away" } | { is: "left"; how: "done" | "lost" } | { is: "end"; how: "done" | "lost"; why: string };

/** Section 1's table. */
export function verdictOf(p: Pick<Piece, "opening" | "touched" | "left">, f: EndFacts): Verdict {
	const over = (how: "done" | "lost", why: string): Verdict => (f.kids ? { is: "left", how } : { is: "end", how, why });
	if (p.left) return over(p.left, "its last helper ended");
	if (f.live) {
		const l = f.live;
		if (l.working || l.asking || l.helpers || l.monitoring || l.queued || l.open || f.kids) return { is: "open" };
		if (l.itemsDone) return { is: "end", how: "done", why: "its last item is finished" };
		return f.now - Math.max(l.movedAt, p.touched) >= QUIET_MS ? { is: "end", how: "done", why: "quiet for 10 minutes" } : { is: "open" };
	}
	const g = f.gone;
	if (!g) return { is: "away" };
	if (g.state === "none" && p.opening !== undefined && f.now < p.opening) return { is: "open" };
	if (g.state === "parked" || g.state === "handed") return { is: "parked" };
	// Herdr brings back what it can first: nothing is lost while it does.
	if (f.recovering) return { is: "away" };
	if (g.state === "quit" && g.waits) return { is: "parked" };
	if (g.state === "closed" || g.state === "quit") return over("done", g.state === "quit" ? "its session was left" : "its session was closed");
	const lost = g.state === "stale" || g.state === "invalid" || g.state === "none" || (g.state === "dead" && g.refused);
	const twice = g.same !== undefined && g.same.looks + 1 >= LOST_LOOKS && f.now - g.same.first >= LOST_MS;
	return lost && twice ? over("lost", { stale: "its session has not moved for 24 hours", invalid: "its session file cannot be used", none: "its session is gone", dead: "nothing here brings it back" }[g.state as "stale"]) : { is: "away" };
}
