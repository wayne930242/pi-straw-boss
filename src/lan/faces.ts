import { randomBytes } from "node:crypto";

// The overlay-open mark of `/boss gui lan` (docs/specs/2026-10-30-sb-gui-lan.md, "Approval on this computer", *Not from a paired device*, D9). While any face of the overlay (warning, certificate, pairing, pending, reset) is open in a session,
// the overlay holds a mark on its pane here, at the server, and the routes that write into a pane (`input`, `keys`, `dequeue`) look at it right before each write: a paired device may then send Escape only. The state comes from the
// extension that owns the overlay, not from the screen (AGENTS.md, Design). The mark is a lease (5 s, renewed by the overlay's 1 s poll), so a pi that crashed or hung leaves a mark for at most 5 s; renewing or dropping one needs its
// face id (16 random bytes), so a process that names another pane can only add a mark there, never clear one.
//
// The server keeps, per pane, the time of the last write a paired device made that was not Escape. A face's answer (an approval, the risk accepted, a reset) is refused when such a write came less than `SETTLE_MS` before the face opened
// or after: a key that passed its check before the mark was set can still be read by the overlay once it mounts.

/** How long a mark lives without a renewal. */
export const LEASE_MS = 5000;
/** The grace before a face's open in which a paired device's write still taints the face's answers (the confirm of `link_request` waits the same 1.5 s). */
export const SETTLE_MS = 1500;
/** Faces kept at once; a flood of opens past it drops the oldest lapsed one first, else is refused. */
const MAX_FACES = 64;
/** Panes remembered for their last paired write. */
const MAX_PANES = 512;
const PANE = /^[A-Za-z0-9:_.-]{1,64}$/;

/**
 * What a marked screen is, as the session that opened it says: the overlay of `/boss gui lan`, a wait card's dialog (one key answers it), the sheet of open questions (autosheet.ts: a key marks, and only its confirmation sends), or another question
 * of sb's own (a confirm, a choice, a token). A session of an older version says none.
 */
export const FACE_KINDS = ["lan", "wait", "sheet", "ask"] as const;
export type FaceKind = (typeof FACE_KINDS)[number];
/** The mark on a pane; no `kind` for an older session's. */
export interface Mark { kind?: FaceKind }
interface Face extends Mark { id: string; pane: string | null; opened: number; until: number }

/** Whether the keys of the caller pass a mark: his paired device's to the sheet, whose confirmation stands between a key and an answer. An operate session is a teammate's device, so none of its keys do. */
export const keysPass = (mark: Mark, operate?: boolean): boolean => mark.kind === "sheet" && !operate;
const GENERAL = "A screen is open in this session that is answered at the computer. Only Escape can be sent to it from here.";
const SCREEN: Record<FaceKind, string> = {
	lan: "The /boss gui lan screen is open in this session, and it is answered at the computer. Only Escape can be sent to it from here.",
	wait: "A wait card is open in this session. Answer it on the page, or at the computer when it asks for a secret. Only Escape can be sent to it from here.",
	sheet: "The list of open questions is on this session's screen. Answer it with the keys of the terminal view; a message cannot go in meanwhile.",
	ask: "sb asks something in this session's terminal, and it is answered at the computer. Only Escape can be sent to it from here.",
};
/** Why a paired device's write is refused, by what is open; `screen` lets the page say it in its own language. An operate session hears the general sentence: it answers none of these anywhere. */
export const screenOpen = ({ kind }: Mark, operate?: boolean): { reason: string; screen?: FaceKind } => (kind && !operate ? { reason: SCREEN[kind], screen: kind } : { reason: GENERAL });

/** Why a face's answer is not taken: the face is not live (never was, lapsed, or closed), or a paired device wrote into its pane as it opened. */
export type FaceVerdict = { ok: true } | { ok: false; error: "unknown_face" | "typed_into" };

export function createFaces(now: () => number = Date.now) {
	const faces = new Map<string, Face>(), wrote = new Map<string, number>();
	const sweep = () => {
		const t = now();
		for (const [id, face] of faces) if (face.until <= t) faces.delete(id);
	};
	const live = (id: unknown): Face | undefined => {
		if (typeof id !== "string") return undefined;
		const face = faces.get(id);
		if (!face) return undefined;
		if (face.until <= now()) return void faces.delete(id);
		return face;
	};
	return {
		/** A face opens in `pane` (null: a pi outside Herdr, which has no pane the GUI can type into): its id, or undefined when the pane is not a pane id or there are too many faces. A `kind` this version does not know is none. */
		open(pane: unknown, kind?: unknown): string | undefined {
			if (pane !== null && (typeof pane !== "string" || !PANE.test(pane))) return undefined;
			sweep();
			if (faces.size >= MAX_FACES) return undefined;
			const id = randomBytes(16).toString("hex"), t = now(), known = FACE_KINDS.find((k) => k === kind);
			faces.set(id, { id, pane, opened: t, until: t + LEASE_MS, ...(known ? { kind: known } : {}) });
			return id;
		},
		/** The overlay's poll: false when the face is unknown (the server restarted, or the lease lapsed), and the overlay then opens a new one. */
		renew(id: unknown): boolean {
			const face = live(id);
			if (!face) return false;
			face.until = now() + LEASE_MS;
			return true;
		},
		close(id: unknown): boolean {
			const face = live(id);
			return face ? faces.delete(face.id) : false;
		},
		/** The mark on `pane`, if any live face holds one: a paired device's write there is Escape only, but for what `keysPass` lets through. Of several faces one that lets nothing through counts, the last opened first. Called right before each write. */
		mark(pane: string | undefined): Mark | undefined {
			if (!pane) return undefined;
			sweep();
			const on = [...faces.values()].filter((face) => face.pane === pane), face = on.findLast((x) => !keysPass(x)) ?? on.at(-1);
			return face && (face.kind ? { kind: face.kind } : {});
		},
		/** Whether any live face holds a mark on `pane`. */
		marked(pane: string | undefined): boolean {
			return this.mark(pane) !== undefined;
		},
		/** Whether any face at all is live (for deciding whether a pending request needs a session notice). */
		any(): boolean {
			sweep();
			return faces.size > 0;
		},
		/** A paired device is about to write something other than Escape into `pane` (noted right before the Herdr call). */
		wrote(pane: string | undefined) {
			if (!pane) return;
			wrote.delete(pane);
			wrote.set(pane, now());
			for (const old of wrote.keys()) if (wrote.size > MAX_PANES) wrote.delete(old);
		},
		/** Whether a face's answer is taken: the face is live, and no paired device wrote into its pane since `SETTLE_MS` before it opened. */
		accepts(id: unknown): FaceVerdict {
			const face = live(id);
			if (!face) return { ok: false, error: "unknown_face" };
			const at = face.pane === null ? undefined : wrote.get(face.pane);
			return at !== undefined && at >= face.opened - SETTLE_MS ? { ok: false, error: "typed_into" } : { ok: true };
		},
	};
}
export type Faces = ReturnType<typeof createFaces>;
/** What the writing routes need of the marks. */
export type Overlay = Pick<Faces, "mark" | "wrote">;
