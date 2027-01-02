import { type CarFile, endOf, type StateEntry } from "../train/cars.ts";
import type { ForwardRecord } from "./carbook.ts";
import type { TodoLife } from "./cartodos.ts";

// Where a sender's work is now (docs/specs/2026-12-23-car-settle.md, "Where the work is now", whose rows are the cases here): read from its slips in the order they were sent, whichever the integrator answered first. The todo, the pool item, the
// ticket, the waits and the notices all ask this and none works it out for itself. Pure.

/** The todo a car goes with: what the session found, else what the slip says; `none` when there is none. */
export const uidOf = (life: TodoLife): string | undefined => life.notice?.todo?.uid ?? life.file.todo;
export const cameBack = (life: TodoLife) => { const end = endOf(life.file); return end && end.state !== "landed" ? end : undefined; };
/** When the sender said that the car carries its todo. */
export const sentAt = ({ file, notice }: TodoLife) => Date.parse(notice?.todo?.since ?? file.sent ?? file.states[0]?.at ?? "");

/** One slip a session sent: a car once the integrator answered it. */
export interface Slip { from: string; project?: string; app: string; branch: string; head: string; tickets: readonly string[]; todo?: string; at: number; life?: TodoLife; /** It ended, and a start did not take back how; or a start holds it without its answer (`held`): nothing is known of it. */ unread?: true; held?: true; /** The todos of the slips of other heads it replaced before they had an answer: their work is in this one. The same head sent again corrects its todo. */ took?: readonly string[]; /** An entry of the ship registry, which says itself whose work it goes on with: its branch name says nothing. */ entry?: true }
export interface Where { is: "waits" | "rides" | "landed" | "back"; /** The slip the work is with now. */ slip: Slip; at: number }

const carried = (s: Slip) => (s.todo === "none" ? undefined : s.todo);
const sameTodo = (a: Slip, b: Slip) => carried(a) !== undefined && carried(a) === carried(b);
/** Whether the work of a todo is in this slip: it carries it, or replaced one that did. The todo itself moves only with a slip that carries it. */
export const holdsWork = (s: Slip, uid: string) => s.todo === uid || s.took?.includes(uid) === true;
/** Of one sender: the session itself, or another that has the same todo or ticket, as after a rotation. */
const ofOne = (a: Slip, b: Slip) => (a.from === b.from || sameTodo(a, b) || a.tickets.some((t) => b.tickets.includes(t))) && (!a.project || !b.project || a.project === b.project);
/** Whether `t` is the same work sent again: a later head of the branch, or the head with its branch corrected. */
export const inPlace = (t: Slip, s: Slip): boolean => t.at > s.at && t.app === s.app && ((t.branch === s.branch && !s.entry) || t.head === s.head) && ofOne(t, s);

export const slipOf = (life: TodoLife): Slip => ({ from: life.file.coordinator, project: life.project, app: life.file.app, ...life.file.car, todo: uidOf(life), at: sentAt(life), life });
/** Every slip that counts, in the order they were sent: the cars, and what the integrator still owes an answer. A slip that a later one replaced before it was answered is void. */
export function slipsOf(lives: readonly TodoLife[], forwards: readonly ForwardRecord[]): Slip[] {
	const cars = lives.map(slipOf), answered = (s: Slip) => cars.some(({ app, head, life }) => app === s.app && head === s.head && (!cameBack(life!) || Date.parse(life!.file.states.at(-1)!.at) >= s.at));
	const asked = forwards.flatMap((f) => f.slips.flatMap(({ app, branch, head, tickets, todo, over, problems }): Slip[] => (over || problems?.length ? [] : [{ from: f.from, app, branch, head, tickets, todo, at: f.at, ...(f.held ? { held: true as const } : {}) }])));
	const all = [...cars, ...asked.filter((s) => !answered(s))].sort((a, b) => a.at - b.at);
	const counts = all.filter((s) => s.life || !all.some((t) => inPlace(t, s))), gone = all.filter((s) => !counts.includes(s));
	return counts.map((s) => { const took = gone.flatMap((x) => (carried(x) !== undefined && x.head !== s.head && x.todo !== s.todo && inPlace(s, x) ? [x.todo!] : [])); return took.length ? { ...s, took } : s; });
}

/** A slip whose car may still land. */
export const flying = (s: Slip): boolean => !s.unread && !(s.life && endOf(s.life.file));
/** Where the work of one slip is, `undefined` when nothing says: a car that came back is where the next slip for it is. */
export function whereOf(s: Slip, slips: readonly Slip[]): Where | undefined {
	if (s.unread) return undefined;
	const end = s.life && endOf(s.life.file);
	if (!end) return { is: s.life ? "rides" : "waits", slip: s, at: s.at };
	const at = Date.parse(end.at), next = end.state === "landed" ? undefined : slips.find((t) => inPlace(t, s) && (t.head === s.head || sameTodo(t, s))) ?? slips.find((t) => inPlace(t, s) || (t.at > Math.max(at, s.at) && (t.head === s.head || sameTodo(t, s)) && ofOne(t, s)));
	return next ? whereOf(next, slips) : { is: end.state === "landed" ? "landed" : "back", slip: s, at };
}
/** The answers for several cars as one: what still flies speaks first, then what came back; landed only when all have. */
export function together(all: readonly (Where | undefined)[]): Where | undefined {
	const at = (is: Where["is"]) => all.filter((w) => w?.is === is).sort((a, b) => a!.at - b!.at).at(-1);
	return at("waits") ?? at("rides") ?? at("back") ?? (all.includes(undefined) ? undefined : at("landed"));
}
export const whereIs = (of: readonly Slip[], slips: readonly Slip[]): Where | undefined => together(of.map((s) => whereOf(s, slips)));
export const inFlight = (w: Where | undefined): boolean => w?.is === "waits" || w?.is === "rides";
export const endingOf = (w: Where): StateEntry => endOf(w.slip.life!.file)!;
/** Why work came back, in words. */
export const backWord = (w: Where): string => `${endingOf(w).state}: ${String(endingOf(w).reason)} (branch ${w.slip.branch}, head ${w.slip.head.slice(0, 12)})`;

/**
 * The last landing of a head, once nothing of it is left to land: `car:<sha>` is one link for every app the head rides for, so what waits on it goes on only then. `uid`: of one todo's cars. The time is after every return, since a list lets a
 * return outweigh a landing dated before it.
 */
export function headLanded(head: string, slips: readonly Slip[], uid?: string): { end: StateEntry; at: number } | undefined {
	const of = slips.filter((s) => s.head === head && (uid === undefined || s.todo === uid || flying(s))), w = whereIs(of, slips);
	return w?.is === "landed" ? { end: endingOf(w), at: Math.max(w.at, ...of.flatMap(({ life }) => { const back = life && cameBack(life); return back ? [Date.parse(back.at) + 1] : []; })) } : undefined;
}
/** The ledger's answers to a receipt that leave the car without a todo. */
export const LOST: readonly string[] = ["none", "unknown", "invalid", "refused"];
/** Where the work of a todo is that went with its cars, by its uid or (once it was handed over) by `<session>#<number>`, and the session whose list has it; nothing when the list kept the work itself. */
export function todoPlace(ref: string, slips: readonly Slip[]): { where: Where | undefined; holder: string } | undefined {
	const [session, n] = ref.split("#"), holder = ({ notice, file }: TodoLife) => notice?.todo?.holder ?? file.coordinator, went = (l: TodoLife) => l.notice?.todo?.done.received;
	const uid = n === undefined ? ref : slips.find(({ life }) => life && holder(life).startsWith(session!) && went(life)?.id === Number(n))?.todo, of = uid === undefined ? [] : slips.filter((s) => s.todo === uid);
	const cars = of.flatMap(({ life }) => life ?? []), hows = of.filter((s) => whereOf(s, slips)?.slip === s).flatMap(({ life }) => (life && went(life)?.how) ?? []);
	// A list that had it no more says nothing of another that handed it over.
	return !cars.length || (hows.length && hows.every((how) => LOST.includes(how))) ? undefined : { where: whereIs(of, slips), holder: holder(cars.at(-1)!) };
}
/** The slips a car file on disk stands for (carfate.ts). */
export const slipsOfFiles = (files: readonly CarFile[]): Slip[] => slipsOf(files.map((file) => ({ project: file.project, key: "", file })), []);
