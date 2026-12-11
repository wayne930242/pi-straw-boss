import { isCode, isName, isObject, isoTime, jsonBytes, SHA_RE } from "./spec.ts";

// The stacking facts of a train (docs/specs/2026-12-11-stacked-trains.md §2): `stack.json` beside its `board.json`, written by the train's guard at the same `publish` as the board, so `board.json` keeps the schema every version
// reads (SBR-F001). This module holds the file's shape and the pure reading of a base train's file; it imports nothing of board.ts, which reads the file into its `BoardRead` (train/board.ts) and must not form a cycle.
// A reader counts the file only while it is current: `updated` and `round` equal to the board's. Otherwise the train is unknown, and nothing may stack on it or beside it (§1).

export const STACK_FILE = "stack.json";
export const MAX_STACK_BYTES = 4 * 1024;
export const MAX_REMOVED_HEADS = 64;

export type StackState = "stacked" | "broken" | "recut";
/** The stacked round of a train: the base train `on`, its round and head B, the re-cut step's id once written, and how it stands. `why` says what broke it. */
export interface StackPart { on: string; round: number; head: string; recut?: number; state: StackState; tree?: "same" | "differs"; onto?: string; cleared?: boolean; why?: string }
/** A removed car's ticket and head: kept so the next `publish` can still name the head when neither the manifest nor the car book has it (§2). */
export interface RemovedCar { ticket: string; head: string }
export interface StackFile {
	v: 1; app: string; updated: string; round: number;
	/** The current round's assemble head; R after a re-cut. Absent while no assemble of the round has passed. */
	head?: string;
	ready: boolean; merged: boolean; red: boolean;
	removedHeads: string[]; removedCars?: RemovedCar[]; removedUnknown: boolean;
	stack?: StackPart;
}

const FIELDS = ["v", "app", "updated", "round", "head", "ready", "merged", "red", "removedHeads", "removedCars", "removedUnknown", "stack"];
const PART_FIELDS = ["on", "round", "head", "recut", "state", "tree", "onto", "cleared", "why"];
const whole = (v: unknown, min: number) => typeof v === "number" && Number.isInteger(v) && v >= min;
const extra = (value: Record<string, unknown>, allowed: string[], path: string) => Object.keys(value).filter((k) => value[k] !== undefined && !allowed.includes(k)).map((k) => `sb: ${path}.${k} is not a field`);

/** What a `stack.json` is refused for; the writer checks it before it writes and the reader after it reads. */
export function validateStack(value: unknown): string[] {
	if (!isObject(value)) return ["sb: stack must be an object"];
	const size = jsonBytes(value, "stack", MAX_STACK_BYTES);
	if (size.refusal) return [size.refusal];
	const out = extra(value, FIELDS, "stack");
	if (value.v !== 1) out.push("sb: stack.v must be 1");
	if (!isName(value.app)) out.push("sb: stack.app must be a path-safe name");
	if (!isoTime(value.updated)) out.push("sb: stack.updated must be an ISO time with its zone");
	if (!whole(value.round, 1)) out.push("sb: stack.round must be a whole number from 1");
	if (value.head !== undefined && !SHA_RE.test(String(value.head))) out.push("sb: stack.head must be 40 hex");
	for (const key of ["ready", "merged", "red", "removedUnknown"]) if (typeof value[key] !== "boolean") out.push(`sb: stack.${key} must be true or false`);
	if (!Array.isArray(value.removedHeads) || value.removedHeads.length > MAX_REMOVED_HEADS || !value.removedHeads.every((h) => SHA_RE.test(String(h)))) out.push(`sb: stack.removedHeads must be a list of at most ${MAX_REMOVED_HEADS} heads`);
	if (value.removedCars !== undefined && !(Array.isArray(value.removedCars) && value.removedCars.length <= MAX_REMOVED_HEADS && value.removedCars.every((c) => isObject(c) && typeof c.ticket === "string" && c.ticket.length > 0 && c.ticket.length <= 64 && SHA_RE.test(String(c.head)) && Object.keys(c).length === 2))) out.push("sb: stack.removedCars must be a list of tickets and heads");
	const part = value.stack;
	if (part !== undefined) {
		if (!isObject(part)) return [...out, "sb: stack.stack must be an object"];
		out.push(...extra(part, PART_FIELDS, "stack.stack"));
		if (!isCode(part.on)) out.push("sb: stack.stack.on must be a train code");
		if (!whole(part.round, 1)) out.push("sb: stack.stack.round must be a whole number from 1");
		if (!SHA_RE.test(String(part.head))) out.push("sb: stack.stack.head must be 40 hex");
		if (part.recut !== undefined && !whole(part.recut, 1)) out.push("sb: stack.stack.recut must be a step id");
		if (!["stacked", "broken", "recut"].includes(part.state as string)) out.push("sb: stack.stack.state must be stacked, broken or recut");
		if (part.tree !== undefined && part.tree !== "same" && part.tree !== "differs") out.push("sb: stack.stack.tree must be same or differs");
		if (part.onto !== undefined && !SHA_RE.test(String(part.onto))) out.push("sb: stack.stack.onto must be 40 hex");
		if (part.cleared !== undefined && typeof part.cleared !== "boolean") out.push("sb: stack.stack.cleared must be true or false");
		if (part.why !== undefined && !(typeof part.why === "string" && part.why.length > 0 && part.why.length <= 300)) out.push("sb: stack.stack.why must be 1 to 300 characters");
	}
	return out;
}

/** Whether a read `stack.json` speaks for the board it sits beside (§1): the same `updated` and `round`. */
export const isCurrent = (stack: StackFile | undefined, board: { updated: string; round: number }): stack is StackFile => !!stack && stack.updated === board.updated && stack.round === board.round;

/** What a stacked train needs of its base train: its current `stack.json` (absent when unknown) and how it ended, if it did. */
export interface BaseFacts { stack?: StackFile; ended?: "landed" | "none" }

/**
 * Why a stacked round on `part` is broken by its base (§4), or undefined: the base ended without landing, was red at its last reading (§9 Q2a), or its current file names another head or round. An unknown base breaks nothing:
 * a wait on it keeps waiting.
 */
export function baseBreak(base: BaseFacts | undefined, part: Pick<StackPart, "on" | "round" | "head">): string | undefined {
	if (!base) return undefined;
	if (base.ended === "none") return "ended without landing";
	const s = base.stack;
	if (!s) return undefined;
	if (s.red) return "is red (a failed ci or deploy-verify, or a rollback)";
	if (s.round !== part.round || s.head !== part.head) return `moved to ${s.head ? s.head.slice(0, 12) : "no head"} in round ${s.round}`;
	return undefined;
}

/** Whether the base has merged B (§2, "Waiting for N"): its current file shows a passed merge of B in round r, or it ended landed. */
export const baseMerged = (base: BaseFacts | undefined, part: Pick<StackPart, "round" | "head">): boolean =>
	!!base && (base.ended === "landed" || (!!base.stack && base.stack.round === part.round && base.stack.head === part.head && base.stack.merged));
