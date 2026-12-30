import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, renameSync, unlinkSync } from "node:fs";
import { basename, join } from "node:path";
import type { CarFile, LaterFields, NoticeRecord } from "../train/cars.ts";
import { isObject } from "../train/spec.ts";
import { writePrivate } from "../trainboard.ts";

// The saved copy of the server's book of cars (todo #189): `carbook/book.json` in the server's own folder (mode 700, the file 600), written whole by rename. It keeps what a restart would lose (the slips the tower forwarded and the cars' states and
// notices) as a private resend list, never the trust: a process of the same user can write the file and read the key, so the book takes nothing from it as a fact (carkeep.ts says what comes back, and how). The seal (an
// HMAC-SHA-256 under `carbook/seal.key`) only tells a copy this server wrote whole from one that was cut short, mixed up or edited by hand; such a copy, one of another version, one over the cap, or a path that is no regular file is refused
// whole and set aside beside it (`book.refused-<time>.json`), never written over, and the book starts empty. A read that fails (no permission, no free descriptor, a disk error) says nothing of the content: both files stay where they are, nothing
// is saved, and the book reads them again until it can (CR-F003). One byte cap holds for the write and the read, and both files are opened without blocking (a FIFO there never holds the start).

/** A slip as a resend list names it: its app, tickets and head (its coordinator is the forward's sender). */
export interface SavedSlip { app: string; tickets: string[]; head: string; branch?: string; todo?: string } // Copies through 0.130.0 did not save the branch, those through 0.187.0 not the todo.
/** A forward as it is saved: the stamp's two fields (the event and the session that sent it to the tower), the sessions it went to, when, and its slips. */
export interface SavedForward { fwd: string; from: string; to: string[]; at: number; slips: SavedSlip[] }
/** One life of a car: its key in the book (`<file name>` or `<file name>#<n>`), its car file and its notice record. */
export interface SavedLife { project: string; key: string; /** As 0.186.0 reads it; `later` is the rest (train/cars.ts `plainCar`). */ file: CarFile; later?: LaterFields; notice?: NoticeRecord; /** Only new, explicitly tracked terminal notices may resume after a restart. */ terminalNotice?: true; /** The slip block it was received from (todo #256); copies through 0.138.0 keep none. */ slip?: string }
export interface SavedBook { v: 3; savedAt: string; forwards: SavedForward[]; cars: SavedLife[] }
/** What the load found: the content under a matching seal, why the file is refused, or why it (or its key) could not be read, which refuses nothing; none of them when there is no file. */
export interface Loaded { book?: unknown; refused?: string; unread?: string }
export interface BookStore { /** `tries`: how often a read that fails is tried, a moment apart. After an `unread` answer nothing is saved until a later load reads the file. */ load(tries?: number): Loaded; /** Moves a copy the book refused out of the way of the next save; its new path, or undefined when it is there no more. */ setAside(): string | undefined; save(book: SavedBook, retained?: ReadonlySet<string>): void; /** The most bytes the file may hold, read and written. */ readonly maxBytes: number }

/** The cap of the copy: the save keeps the newest records under it (carkeep.ts `savedOf`) and the load refuses a file over it. */
export const MAX_BOOK_BYTES = 16 * 1024 * 1024;
const FOLDER = "carbook", LABEL = "sb-carbook v3\n", KEY_RE = /^[0-9a-f]{64}$/, KEY_BYTES = 128;
export const bookPath = (dir: string) => join(dir, FOLDER, "book.json");
export const keyPath = (dir: string) => join(dir, FOLDER, "seal.key");
const macOf = (key: string, text: string) => createHmac("sha256", key).update(LABEL).update(text).digest("hex");
const codeOf = (error: unknown) => String((error as { code?: unknown }).code ?? (error as Error).message).slice(0, 80);

/**
 * At most `max` bytes of a regular file, or `over` when it holds more; undefined when there is none. The open follows no link and never blocks (a FIFO opens at once), and the descriptor it opened is the one checked to be a regular file and read
 * (F005). Throws what the open or read throws.
 */
function readBounded(path: string, max: number): Buffer | "over" | "not a file" | undefined {
	let fd: number;
	try { fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)); } catch (error) {
		if ((error as { code?: unknown }).code === "ENOENT") return undefined;
		if (lstatSync(path, { throwIfNoEntry: false })?.isFile() === false) return "not a file"; // a link or a socket opens with an error of its own
		throw error;
	}
	try {
		const st = fstatSync(fd);
		if (!st.isFile()) return "not a file";
		if (st.size > max) return "over";
		const buf = Buffer.alloc(max + 1);
		let got = 0, n: number;
		while (got <= max && (n = readSync(fd, buf, got, max + 1 - got, null)) > 0) got += n;
		return got > max ? "over" : buf.subarray(0, got);
	} finally { closeSync(fd); }
}
/** The key, when its file is a regular file of at most `KEY_BYTES` that holds one; undefined otherwise. Throws when it cannot be read: a new key in its place would make the saved book worthless. */
function readKey(dir: string): string | undefined {
	let got: ReturnType<typeof readBounded>;
	try { got = readBounded(keyPath(dir), KEY_BYTES); } catch (error) { throw new Error(`seal.key cannot be read (${codeOf(error)})`); }
	if (!Buffer.isBuffer(got)) return undefined;
	const key = got.toString("utf8").trim();
	return KEY_RE.test(key) ? key : undefined;
}
const TRY_GAP_MS = 100;
const pause = (ms: number) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** The store of the server whose folder is `dir`. `load` never throws; `save` throws when the copy would be over the cap or cannot be written (the book logs it and keeps its memory). */
export function carStore(dir: string, maxBytes = MAX_BOOK_BYTES): BookStore {
	// Only unlink generated copies from this store, after a successful replacement of the sealed book.
	const copies = (book: unknown) => new Set(isObject(book) && Array.isArray(book.cars) ? book.cars.flatMap(row => {
		const path = isObject(row) && isObject(row.later) && row.later.handoff;
		if (typeof path !== 'string') return [];
		const name = basename(path);
		return path === join(dir, FOLDER, name) && /-[a-f0-9]{12}\.json-[a-f0-9-]{36}\.md$/.test(name) ? [path] : [];
	}) : []);
	let previous = new Set<string>(), inTheWay = false, unread: string | undefined;
	const setAside = (): string | undefined => {
		inTheWay = true;
		const at = new Date().toISOString().replace(/[:.]/g, "-");
		for (let n = 1; ; n++) {
			const to = join(dir, FOLDER, `book.refused-${at}${n > 1 ? `-${n}` : ""}.json`);
			if (lstatSync(to, { throwIfNoEntry: false })) continue;
			let gone = false;
			try { renameSync(bookPath(dir), to); } catch (error) { if (codeOf(error) !== "ENOENT") throw error; gone = true; }
			inTheWay = false;
			return gone ? undefined : to;
		}
	};
	const read = (): Loaded => {
		let got: ReturnType<typeof readBounded>, key: string | undefined;
		try { got = readBounded(bookPath(dir), maxBytes); } catch (error) { return { unread: `book.json cannot be read (${codeOf(error)})` }; }
		if (got === undefined) return {};
		if (got === "not a file") return { refused: "it is not a regular file" };
		if (got === "over") return { refused: `it holds more than ${maxBytes} bytes` };
		let outer: unknown;
		try { outer = JSON.parse(got.toString("utf8")); } catch { return { refused: "it is not JSON (corrupt)" }; }
		if (!isObject(outer) || outer.v !== 3 || typeof outer.mac !== "string" || typeof outer.book !== "string") return { refused: "it is not a saved car book of this version (corrupt)" };
		try { key = readKey(dir); } catch (error) { return { unread: (error as Error).message }; }
		if (!key) return { refused: "it has no seal key beside it" };
		const want = macOf(key, outer.book);
		if (!KEY_RE.test(outer.mac) || !timingSafeEqual(Buffer.from(outer.mac), Buffer.from(want))) return { refused: "its seal does not match its content (it was cut short or changed by something other than this server)" };
		try { const book: unknown = JSON.parse(outer.book); previous = copies(book); return { book }; } catch { return { refused: "its sealed content is not JSON (corrupt)" }; }
	};
	return {
		maxBytes,
		setAside,
		load(tries = 1): Loaded {
			let got = read();
			for (let n = 1; got.unread !== undefined && n < tries; n++) { pause(TRY_GAP_MS); got = read(); }
			unread = got.unread;
			return got;
		},
		save(book: SavedBook, retained?: ReadonlySet<string>): void {
			if (unread !== undefined) throw new Error(`sb: ${unread}, so nothing is saved over the car book until it can be`);
			let key = readKey(dir);
			const text = JSON.stringify(book), sealed = (k: string) => `${JSON.stringify({ v: 3, mac: macOf(k, text), book: text })}\n`, size = Buffer.byteLength(sealed(key ?? "0".repeat(64)));
			// Never a copy the next start would refuse: the caller keeps under the cap (`savedOf`), and this is the last word.
			// A refused copy that could not be moved at the start is still the only one: moved now, or nothing is written.
			if (inTheWay) setAside();
			if (size > maxBytes) throw new Error(`sb: the saved car book would be ${size} bytes, more than ${maxBytes}; the copy before it is kept`);
			if (!key) {
				key = randomBytes(32).toString("hex");
				writePrivate(keyPath(dir), `${key}\n`, dir);
			}
			writePrivate(bookPath(dir), sealed(key), dir);
			const keep = copies(book);
			for (const path of previous) if (!keep.has(path)) {
				// The byte cap may have omitted a record the live book still holds.
				if (retained?.has(path)) { keep.add(path); continue; }
				try { unlinkSync(path); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') keep.add(path); }
			}
			previous = keep;
		},
	};
}
