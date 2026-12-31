import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sideLock } from "../pool/side.ts";
import { caused, cutLine, holder, joined, merged, newPieceId, type Origin, type Part, type Piece, PIECE_ID, type PieceOwner, pieceOf, senderNow } from "./piece.ts";

// The pieces of work of an unattended machine (docs/specs/2026-12-31-remote-machines.md, section 1), one file each: `<state>/work/<id>.json`. Only this module writes them, whole and renamed, under one lock.
// Recording never stops or slows the work it records: a write that fails is noted in `work/failed.log` and the caller goes on; the piece is then missing, or its sender 來源不明.
//   work/on              this computer keeps them: the server writes it while the policy says unattended, and takes it away else. Without it nothing here does anything.
//   work/gates/<session> a session whose sb opens its own pieces (workgate.ts); one without it is older, and the server's look records it
//   work/keys/<pane>     keys typed in a terminal view that no turn has taken yet (server/operatebox.ts writes it, workgate.ts takes it)

export const KEEP_MS = 7 * 24 * 3600_000, LOCK_MS = 250;
export const workDir = (stateDir: string) => join(stateDir, "work");
const onFile = (stateDir: string) => join(workDir(stateDir), "on");
/** Since when this computer keeps pieces; undefined when it keeps none. */
export function recordingSince(stateDir: string): number | undefined {
	try { const at = Number(readFileSync(onFile(stateDir), "utf8")); return Number.isFinite(at) ? at : 0; } catch { return undefined; }
}
export const recording = (stateDir: string) => existsSync(onFile(stateDir));
export function setRecording(stateDir: string, on: boolean, now: number): void {
	if (on === recording(stateDir)) return;
	if (on) put(onFile(stateDir), String(now)); else rmSync(onFile(stateDir), { force: true });
}
function put(file: string, text: string): void {
	mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
	const temp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
	try { writeFileSync(temp, text, { mode: 0o600 }); renameSync(temp, file); } catch (error) { rmSync(temp, { force: true }); throw error; }
}
function failed(stateDir: string, what: string, error: unknown): undefined {
	try {
		const file = join(workDir(stateDir), "failed.log");
		if ((() => { try { return statSync(file).size; } catch { return 0; } })() > 64 * 1024) rmSync(file, { force: true });
		appendFileSync(file, `${new Date().toISOString()} ${what}: ${String((error as Error)?.message ?? error).slice(0, 200)}\n`, { mode: 0o600 });
	} catch { /* a folder that takes no piece takes no note either */ }
	return undefined;
}
/** Runs `fn` where pieces are kept; what it throws is noted, never thrown on. */
function safely<T>(stateDir: string, what: string, fn: () => T): T | undefined {
	if (!recording(stateDir)) return undefined;
	try { return fn(); } catch (error) { return failed(stateDir, what, error); }
}
const locked = <T>(stateDir: string, fn: () => T): T => sideLock(join(workDir(stateDir), "locks"), "pieces", fn, LOCK_MS);

const cache = new Map<string, { sign: string; piece: Piece | undefined }>();
const fileOf = (stateDir: string, id: string) => join(workDir(stateDir), `${id}.json`);
function read(file: string, id: string): Piece | undefined {
	let sign: string;
	try { const st = statSync(file); sign = `${st.ino}:${st.mtimeMs}:${st.size}`; } catch { cache.delete(file); return undefined; }
	const hit = cache.get(file);
	if (hit?.sign === sign) return hit.piece;
	let piece: Piece | undefined;
	try { piece = pieceOf(readFileSync(file, "utf8"), id); } catch { return undefined; }
	cache.set(file, { sign, piece });
	return piece;
}
/** Every piece on the disk, the open and the ended, oldest first. */
export function readPieces(stateDir: string): Piece[] {
	let names: string[];
	try { names = readdirSync(workDir(stateDir)); } catch { return []; }
	return names.flatMap((n) => { const id = n.slice(0, -5), p = n.endsWith(".json") && PIECE_ID.test(id) ? read(fileOf(stateDir, id), id) : undefined; return p ? [p] : []; }).sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
}
export const readPiece = (stateDir: string, id: string) => (PIECE_ID.test(id) ? read(fileOf(stateDir, id), id) : undefined);
export const openPieces = (stateDir: string) => readPieces(stateDir).filter((p) => !p.end);
const write = (stateDir: string, p: Piece) => put(fileOf(stateDir, p.id), `${JSON.stringify(p)}\n`);

/** The open piece a session, run or job works for: at most one, and none it has left. */
export const pieceFor = (stateDir: string, id: string, among = openPieces(stateDir)): Piece | undefined => among.findLast((p) => !p.left && p.owners.some((o) => o.id === id));
/** The piece it works for, else the last it had: what a session hands on is often taken only after its own end. */
const lastPiece = (stateDir: string, id: string): Piece | undefined => pieceFor(stateDir, id) ?? readPieces(stateDir).findLast((p) => p.owners.some((o) => o.id === id));

/** The piece that everyone among `pieces` (`readPieces`) had at a time, or the first after it: whose a thing is that a session posted or asked for then, whatever it has done since. */
export function piecesAt(pieces: readonly Piece[]): (id: string, at: number) => Piece | undefined {
	const of = new Map<string, Piece[]>();
	for (const p of pieces) for (const id of new Set(p.owners.map((o) => o.id))) of.set(id, [...(of.get(id) ?? []), p]);
	return (id, at) => of.get(id)?.findLast((p) => p.at <= at) ?? of.get(id)?.[0];
}

export interface Take { owner: Pick<PieceOwner, "kind" | "id">; part: Omit<Part, "at">; now: number; name?: string; cwd?: string; /** Its session is reserved and starts until then. */ opening?: number; /** Only when it has no piece: a hand-on and a turn add no part to an open one. */ fresh?: true; /** When the turn that takes it began. */ began?: number; /** The session is a main or a train. */ main?: boolean }
/** The work `owner` takes: a new piece, or a part of the one it has open. */
export const takeWork = (stateDir: string, t: Take): Piece | undefined => safely(stateDir, "take", () => locked(stateDir, () => {
	const mine = pieceFor(stateDir, t.owner.id), part: Part = { ...t.part, ...(t.part.title ? { title: cutLine(t.part.title) } : {}), at: t.now };
	if (!part.title) delete part.title;
	const extra = { ...(t.name ? { name: cutLine(t.name) } : {}), ...(t.cwd ? { cwd: t.cwd } : {}), ...(t.main ? { main: true as const } : {}) };
	const next: Piece = mine ? { ...(!t.fresh ? joined(mine, part) : t.began !== undefined ? caused(mine, part, t.began) : mine), ...extra, touched: Math.max(mine.touched, t.now) }
		: { v: 1, id: newPieceId(), at: t.now, ...extra, parts: [part], owners: [{ ...t.owner, at: t.now }], touched: t.now, ...(t.opening !== undefined ? { opening: t.opening } : {}) };
	write(stateDir, next);
	return next;
}));
/** One change of an open piece, read fresh under the lock. */
export const changePiece = (stateDir: string, id: string, change: (p: Piece) => Piece | undefined): Piece | undefined => safely(stateDir, "change", () => locked(stateDir, () => {
	const was = readPiece(stateDir, id), next = was && !was.end ? change(was) : undefined;
	if (next && JSON.stringify(next) !== JSON.stringify(was)) write(stateDir, next);
	return next;
}));
/** Ends it, unless its session gave a sign after `seen`, the look that judged it. `settled`: the messages, by their ids, that a run had finished with, whatever became of the others it took. */
export const endPiece = (stateDir: string, id: string, how: "done" | "lost", now: number, why?: string, seen = Infinity, settled?: ReadonlySet<string>) =>
	changePiece(stateDir, id, (p) => (p.touched > seen ? undefined : { ...p, ...(settled ? { parts: p.parts.map((x) => (x.origin.ref !== undefined && settled.has(x.origin.ref) ? { ...x, done: now } : x)) } : {}), end: { at: now, how, ...(why ? { why } : {}) } }));
/** Ends the piece of a run, a job or a session by its id. */
export function endWorkOf(stateDir: string, owner: string, how: "done" | "lost", now: number, why?: string, settled?: ReadonlySet<string>): void {
	if (!recording(stateDir)) return;
	const p = pieceFor(stateDir, owner);
	if (p) endPiece(stateDir, p.id, how, now, why, Infinity, settled);
}
/** Work that never began (its main could not be opened) is no piece: only what a reserved session holds, and only while it has not started. */
export const dropWork = (stateDir: string, owner: string) => void safely(stateDir, "drop", () => locked(stateDir, () => {
	const p = pieceFor(stateDir, owner);
	if (p?.opening !== undefined && holder(p).id === owner && p.owners.length === 1) rmSync(fileOf(stateDir, p.id), { force: true });
}));
/** A part that came to nothing (a refused ticket, a hand-off nobody took) goes; a piece that has no other goes with it, unless its session works already: then it did so by itself. */
export const undoPart = (stateDir: string, owner: string, is: (p: Part) => boolean) => void safely(stateDir, "undo", () => locked(stateDir, () => {
	const p = pieceFor(stateDir, owner), gone = p?.parts.find((x) => x.done === undefined && is(x));
	if (!p || !gone) return;
	if (p.parts.length > 1) return write(stateDir, { ...p, parts: p.parts.filter((x) => x !== gone) });
	if (p.at === gone.at && p.touched === gone.at) return rmSync(fileOf(stateDir, p.id), { force: true });
	const { team: _team, ...rest } = p; // it was the part's; whose the piece is now has to be asked again
	write(stateDir, { ...rest, parts: [{ origin: { kind: "self" }, at: gone.at }] });
}));
/** The successor of `from` goes on with its piece. What it took up before the hand-over was written (its first tool call can come earlier) joins that piece, since a session has one open piece at most. */
export const handOnWork = (stateDir: string, from: string, to: string, now: number) => void safely(stateDir, "hand on", () => locked(stateDir, () => {
	const open = openPieces(stateDir), p = from === to ? undefined : pieceFor(stateDir, from, open);
	if (!p || holder(p).id === to) return;
	const mine = pieceFor(stateDir, to, open), { away: _away, ...x } = mine && mine.id !== p.id ? merged(p, mine) : p;
	write(stateDir, { ...x, owners: [...x.owners.filter((o) => o.id !== to), { kind: "session", id: to, at: now }], touched: Math.max(x.touched, mine?.touched ?? 0, now) });
	if (mine && mine.id !== p.id) rmSync(fileOf(stateDir, mine.id), { force: true });
}));
/** The session was left for good (`/quit`, `/new`, `/resume`, `/fork`), and it has no role record that would say so: its piece ends as done, once its last helper has ended. */
export const leaveWork = (stateDir: string, session: string) => void safely(stateDir, "leave", () => {
	const p = pieceFor(stateDir, session);
	if (p && !p.main && holder(p).id === session) changePiece(stateDir, p.id, (x) => ({ ...x, left: "done" }));
});
/**
 * `to` takes up the work of the closed `from` (an adopt), in a piece of its own with that one's sender. If that one is open still, the server's look joins them by the lineage (`handOnWork`). A session that sb revives after its piece has ended takes its own
 * work up again so (`to` is `from`); one whose piece is open goes on with it.
 */
export function adoptWork(stateDir: string, from: string, to: string, now: number, name?: string): void {
	const last = safely(stateDir, "adopt", () => lastPiece(stateDir, from));
	const title = last && (last.parts.findLast((x) => x.done === undefined) ?? last.parts.at(-1)!).title;
	passWork(stateDir, { from, to, now, ...(name ? { name } : {}), ...(title ? { title } : {}) });
}
/** The sender of what a session does now, or did last, for what it hands on; with `at`, of what it did then. */
export const senderOf = (stateDir: string, id: string, at?: number): Origin | undefined => (recording(stateDir) ? handedBy(at === undefined ? lastPiece(stateDir, id) : piecesAt(readPieces(stateDir))(id, at)) : undefined);
export const handedBy = (p: Piece | undefined): Origin | undefined => p && { ...senderNow(p), parent: p.id };
/**
 * `from` gives work to the main `to`: a piece of its own, or with `join` a part of the one it has open, with the sender of what the giver does now or did last; without one, `or`, else nobody knows. What joins says something new: neither what
 * nobody knows the sender of, nor what the giver has only from the taker (a run that answers a main's own question).
 */
export function passWork(stateDir: string, o: { from: string; to: string; now: number; title?: string; name?: string; cwd?: string; join?: true; or?: Origin }): void {
	if (!recording(stateDir)) return;
	const giver = safely(stateDir, "pass on", () => lastPiece(stateDir, o.from)), taker = safely(stateDir, "pass on", () => pieceFor(stateDir, o.to));
	if (taker && (!o.join || taker.id === giver?.id || giver?.parts.every((x) => x.origin.parent === taker.id))) return;
	if (o.join && !giver && !o.or) return;
	const origin: Origin = giver ? { ...senderNow(giver), parent: giver.id } : o.or ?? { kind: "unknown" };
	takeWork(stateDir, { owner: { kind: "session", id: o.to }, part: { origin, ...(o.title ? { title: o.title } : {}) }, now: o.now, ...(o.join ? {} : { main: true }), ...(o.name ? { name: o.name } : {}), ...(o.cwd ? { cwd: o.cwd } : {}) });
}

/** Ended pieces go after 7 days, with notes nobody took. An open piece never loses its file. */
export function pruneWork(stateDir: string, now: number): void {
	safely(stateDir, "prune", () => {
		for (const p of readPieces(stateDir)) if (p.end && now - p.end.at > KEEP_MS) { rmSync(fileOf(stateDir, p.id), { force: true }); cache.delete(fileOf(stateDir, p.id)); }
		for (const dir of ["gates", "keys"]) for (const n of (() => { try { return readdirSync(join(workDir(stateDir), dir)); } catch { return []; } })()) {
			const file = join(workDir(stateDir), dir, n);
			try { if (now - statSync(file).mtimeMs > 30 * 24 * 3600_000) rmSync(file, { force: true }); } catch { /* taken meanwhile */ }
		}
	});
}

const safeName = (s: string) => /^[A-Za-z0-9][A-Za-z0-9._:-]{0,120}$/.test(s);
export const noteGate = (stateDir: string, session: string) => void safely(stateDir, "gate", () => safeName(session) && put(join(workDir(stateDir), "gates", session), ""));
export const hasGate = (stateDir: string, session: string) => safeName(session) && existsSync(join(workDir(stateDir), "gates", session));

export const KEYS_MS = 20_000;
interface Keys { device: string; at: number; mixed?: true }
const keysFile = (stateDir: string, pane: string) => join(workDir(stateDir), "keys", pane.replaceAll(":", "_"));
const keysIn = (file: string): Keys | undefined => { try { const k = JSON.parse(readFileSync(file, "utf8")) as Keys; return typeof k?.device === "string" && typeof k.at === "number" ? k : undefined; } catch { return undefined; } };
/** `device` is about to type in `pane` through a terminal view. Two devices whose keys wait there together are neither's. The answer takes this note back while nothing took or changed it. */
export const noteKeys = (stateDir: string, pane: string, device: string, now: number): (() => void) => safely(stateDir, "keys", () => {
	if (!safeName(pane)) return undefined;
	const file = keysFile(stateDir, pane), was = keysIn(file);
	put(file, JSON.stringify({ device, at: now, ...(was && now - was.at <= KEYS_MS && (was.mixed || was.device !== device) ? { mixed: true } : {}) }));
	const mine = readFileSync(file, "utf8");
	return () => void safely(stateDir, "keys", () => { if (existsSync(file) && readFileSync(file, "utf8") === mine) { if (was) put(file, JSON.stringify(was)); else rmSync(file, { force: true }); } });
}) ?? (() => undefined);
/** The keys typed event `at` answers to, taken once: his within 20 seconds; an older note says only that nobody can tell. */
export function takeKeys(stateDir: string, pane: string | undefined, at: number): Origin {
	const taken = pane && safeName(pane) ? safely(stateDir, "keys", () => {
		const file = keysFile(stateDir, pane), mine = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.taken`;
		try { renameSync(file, mine); } catch { return undefined; }
		const k = keysIn(mine);
		rmSync(mine, { force: true });
		return k ?? "unreadable";
	}) : undefined;
	if (!taken) return { kind: "hand" };
	return taken === "unreadable" || taken.mixed || at - taken.at > KEYS_MS || at < taken.at - 1000 ? { kind: "unknown" } : { kind: "operate", device: taken.device };
}
