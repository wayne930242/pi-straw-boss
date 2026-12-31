import { randomBytes } from "node:crypto";

// A piece of work (docs/specs/2026-12-31-remote-machines.md, section 1): what one top-level session, ally run or job does, from its start to its end, with who sent it. Pure: the shapes, what a file must look like, and when
// a piece ends. The files are store.ts.

/** The way in. `self`: a timer, a watch or a duty; `hand`: typed at the machine; `operate`: typed in a terminal view; `unknown`: no record says. */
export const ORIGINS = ["item", "give", "job", "message", "ticket", "self", "hand", "operate", "unknown"] as const;
export type OriginKind = (typeof ORIGINS)[number];
/** A thing a device sent, by its id; without `ref`, work of that device that no id names. */
export interface Sent { device: string; ref?: string }
/**
 * `ref`: the item, envelope, job or ticket id. `team`: the one it came by. `parent`: the piece that handed it on, whose sender this one has. For work that was handed on and serves more than one thing, `sent` names each of them in place of `ref`, also
 * when their senders differ, and `teams` the teams they came by in place of `team`.
 */
export interface Origin { kind: OriginKind; team?: string; teams?: string[]; device?: string; ref?: string; sent?: Sent[]; parent?: string }
/** Every team it came by. */
export const teamsOf = (o: Origin): string[] => o.teams ?? (o.team === undefined ? [] : [o.team]);
/** The team it belongs to: the first part's, whatever the look found before that part had one, else what the look found. */
export const teamOf = (p: Pick<Piece, "parts" | "team">): string | undefined => teamsOf(p.parts[0]!.origin)[0] ?? (p.team && "team" in p.team ? p.team.team : undefined);
/** Every thing that a device sent and that this work serves. */
export const sentOf = (o: Origin): Sent[] => o.sent ?? (o.device === undefined ? [] : [{ device: o.device, ...(o.ref === undefined ? {} : { ref: o.ref }) }]);
/** `item`, `ticket`: the pool item and the ticket its session holds for it (an item bound to a ticket has both, so its pickup is no second part). `wait`: the link wait it came by (`KeptWait.key`). `done`: when any of these, or a message a run took, was settled; `lost`: without having been done. */
export interface Part { title?: string; origin: Origin; at: number; item?: string; ticket?: string; wait?: string; done?: number; lost?: true }
/** Who has done it: a session, an ally run (`run:<workspace>/<run>` as `id`), a job, or a script's claim. */
export interface PieceOwner { kind: "session" | "run" | "job" | "script"; id: string; at: number; /** The process and its birth (procs/birth.ts), when the server's table names them. */ pid?: number; birth?: string }
/** Whose the piece is, as the operate check reads it (server/operatescope.ts). Kept once it has been answered. */
export type PieceTeam = { team: string } | { box: true };
export interface Helper { id: string; name: string; pane?: string; file?: string }
export interface Piece {
	v: 1; id: string; at: number;
	/** The main's name and folder, as last seen: what a piece without a titled part goes by. */
	name?: string; cwd?: string;
	parts: Part[]; owners: PieceOwner[]; team?: PieceTeam;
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
export const TITLE_BYTES = 300;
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
const listOk = (v: unknown, ok: (x: unknown) => boolean) => Array.isArray(v) && v.length > 0 && v.every((x) => ok(x));
const originOk = (o: unknown): o is Origin => object(o) && (ORIGINS as readonly unknown[]).includes(o.kind) && [o.team, o.device, o.ref, o.parent].every((x) => maybe(x, text))
	&& maybe(o.teams, (v) => listOk(v, text)) && maybe(o.sent, (v) => listOk(v, (x) => object(x) && text(x.device) && maybe(x.ref, text)));
const partOk = (p: unknown): p is Part => object(p) && originOk(p.origin) && time(p.at) && maybe(p.title, text) && maybe(p.item, text) && maybe(p.ticket, text) && maybe(p.wait, text) && maybe(p.done, time);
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
/**
 * Who the work a piece does now is from, for what it hands on: the sender of its unsettled parts; `unknown` when they have several; the newest part's when none is left. Nobody can say which of several ids the handed work belongs to, so all of them go
 * with it: none of these things is done while that work goes on. The teams stay with an unknown sender too, since they say who may read of the work;
 * a part that names none is its piece's team's.
 */
export function senderNow(p: Pick<Piece, "parts" | "team">): Origin {
	const undone = p.parts.filter((x) => x.done === undefined), from = (undone.length ? undone : p.parts.slice(-1)).map((x) => x.origin), last = from.at(-1)!;
	const all = <K extends keyof Origin>(key: K) => { const vs = new Set(from.map((o) => o[key])); return vs.size === 1 ? last[key] : undefined; };
	const its = p.team && "team" in p.team ? [p.team.team] : [], teams = [...new Set(from.flatMap((o) => { const own = teamsOf(o); return own.length ? own : its; }))], teamed = teams.length > 1 ? { teams } : teams.length ? { team: teams[0]! } : {};
	const things = [...new Map(from.flatMap(sentOf).map((x) => [`${x.device}\0${x.ref ?? ""}`, x])).values()], sent = things.some((x) => x.ref !== undefined) ? { sent: things } : {};
	if (from.some((o) => senderKey(o) !== senderKey(last))) return { kind: "unknown", ...teamed, ...sent };
	const kind = all("kind") ?? from.findLast((o) => o.kind !== "operate" && o.kind !== "ticket")!.kind, ref = all("ref"), parent = all("parent");
	return { kind, ...teamed, ...(last.device ? { device: last.device } : {}), ...(ref ? { ref } : sent), ...(parent ? { parent } : {}) };
}
/** Whether it says nothing yet of what its turn is about. */
const bare = (x: Part) => !x.title && x.item === undefined && x.ticket === undefined;
/**
 * A part joins: once, and in place of the empty self part of the turn that went to fetch it. The piece is then that part's, so whose it is has to be asked again. What the same piece hands on again is no second part, but the part it gave
 * before then serves what that piece has taken since, too.
 */
export function joined(p: Piece, part: Part): Piece {
	const o = part.origin, open = p.parts.filter((x) => x.done === undefined);
	if (part.item !== undefined ? open.some((x) => x.item === part.item) : o.ref !== undefined && o.kind !== "ticket" && open.some((x) => x.origin.ref === o.ref && x.origin.kind === o.kind)) return p;
	const given = part.item === undefined && o.parent !== undefined ? open.find((x) => x.item === undefined && x.origin.parent === o.parent) : undefined;
	if (given) return { ...p, parts: p.parts.map((x) => (x === given ? { ...x, origin: { ...senderNow({ parts: [x, part], team: p.team }), parent: o.parent! } } : x)) };
	if (part.item === undefined && part.ticket !== undefined && open.some((x) => x.ticket?.toLowerCase() === part.ticket!.toLowerCase())) return p;
	if (p.parts.length === 1 && p.parts[0]!.origin.kind === "self" && bare(p.parts[0]!) && (o.ref !== undefined || o.sent !== undefined || part.item !== undefined)) { const { team: _team, ...rest } = p; return { ...rest, parts: [part] }; }
	return { ...p, parts: [...p.parts, part] };
}
/** The piece the server's look has made of a turn before its first tool call, with nobody known, gets that turn's cause: `began` is when the turn did. */
export function caused(p: Piece, part: Part, began: number): Piece {
	const [only] = p.parts;
	if (p.at < began || p.parts.length > 1 || !bare(only!) || only!.origin.kind !== "unknown" || Object.keys(only!.origin).length > 1) return p;
	const { team: _team, ...rest } = p;
	return { ...rest, parts: [part] };
}
/** `mine`, which a successor took up before the work was handed to it, goes into that work's piece: one session has one open piece. What it holds that says nothing new (the turn that read the hand-over) is left out; an item or a ticket never is, since it says when the work is finished, nor what names a team or a thing that was sent. */
export const merged = (p: Piece, mine: Piece): Piece =>
	mine.parts.filter((x) => (x.origin.parent !== p.id || x.item !== undefined || x.ticket !== undefined) && !(bare(x) && !x.origin.sent && !teamsOf(x.origin).length && (x.origin.kind === "self" || x.origin.kind === "unknown"))).reduce(joined, p);

/** The parts that name something its session holds: they say when its last item is finished. A wait is none: what else its main does goes on after the answer. */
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
	if (p.left) return over(p.left, "its session was left, and no helper of it runs");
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
