import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isWorkOf, namesOther } from "./carline.ts";
import type { Move, MoveReport } from "./server/cartodos.ts";
import type { ServerCall } from "./server-call.ts";
import { linksIn, ridingLinks, sameLink } from "./todo/handed.ts";

// The session's half of a car's todo (docs/specs/2026-12-23-car-settle.md): the moves the server says are due (server/cartodos.ts) are made in this session's own ledger through its events (pi-todo-ledger CONTRACT.md, "Hand a todo over"), and
// told back. The ledger is always asked before sb writes a line of its own to the session: only an untouched file shows the ledger that another pi has taken the session over. Everything here can be repeated.

export const CAR_TODOS = "straw-boss-car-todos";
/** Looks (15 s apart) without a ledger that can do this before the person at the session is told, and looks a move is asked for while the ledger cannot write. */
export const ABSENT_LOOKS = 3, BLOCKED_LOOKS = 8;

type Row = { id: number; uid?: string }; type Cleared = Row & { waitsOn?: string; until?: string };
interface Reply { ok: boolean; changed?: boolean; id?: number; status?: string; released?: Row[]; cleared?: Cleared[]; code?: string; refusal?: string; movedTo?: string }
interface Task { id: number; uid?: string; subject: string; description?: string; status: string; ticket?: string; waitsOn: string[]; /** The links it was handed over to that have not landed. */ rides: string[]; blockedBy: number[]; /** The copy of a pool item: its date may be an approval's, so it holds beside the links. */ claimed?: true; train?: { project: string; code: string } }
interface Due { moves: Move[]; landed: { link: string; line: string; at: string; none?: true }[] }

export interface CarTodosDeps {
	pi: Pick<ExtensionAPI, "events" | "sendMessage">;
	me(): string;
	/** The latest todo snapshot of this session's branch. */
	snapshot(): unknown;
	call: ServerCall;
	/** Whether the list this session takes over is still to be imported (carry.ts). */
	importing(): boolean;
	/** What became of the pool item of a todo that is open again, when it is this session's no more (pool/stray.ts). */
	stray?(uid: string): string | undefined;
	/** Whether the wake that has just reopened this session named these links as landed (parkwatch.ts): their landing is then no second wake. */
	woke?(links: readonly string[]): boolean;
	/** Tells the person at the session, without a line in its file. */
	say(text: string): void;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
export function tasksOf(snapshot: unknown): Task[] {
	const tasks = isObject(snapshot) && Array.isArray(snapshot.tasks) ? snapshot.tasks : [];
	return tasks.flatMap((t): Task[] => (isObject(t) && Number.isSafeInteger(t.id) && typeof t.subject === "string" ? [{
		id: t.id as number, subject: t.subject, status: String(t.status), ...(typeof t.uid === "string" ? { uid: t.uid } : {}),
		...(typeof t.description === "string" ? { description: t.description } : {}), ...(isObject(t.metadata) && typeof t.metadata.ticket === "string" ? { ticket: t.metadata.ticket } : {}), waitsOn: isObject(t.metadata) ? linksIn(t.metadata.waitsOn) : [], rides: ridingLinks(t), blockedBy: Array.isArray(t.blockedBy) ? t.blockedBy.filter(Number.isSafeInteger) : [], ...(isObject(t.metadata) && isObject(t.metadata.pool) && { claimed: true as const }), ...trainOf(t.metadata),
	}] : []));
}
/** The train an integrator's `train` todo departs. */
function trainOf(metadata: unknown): Pick<Task, "train"> {
	const sb = isObject(metadata) && isObject(metadata.sb) ? metadata.sb : undefined;
	return sb?.kind === "train" && typeof sb.project === "string" && typeof sb.train === "string" ? { train: { project: sb.project, code: sb.train } } : {};
}
const isOpen = (t: Task) => t.status === "pending" || t.status === "in_progress";
/** The links whose landing means something to this todo: those it waits on, and those it was handed over to. */
const linksOf = (t: Task) => (isOpen(t) ? t.waitsOn : t.rides);
/** The todo a car went with when its slip named none: the open one that waits on the car; of several, or of one that has not begun, only the one that names a ticket of the car, since other work may wait for the same landing. */
export function waitingOn(tasks: readonly Task[], link: string, tickets: readonly string[]): Task | undefined {
	const waiting = tasks.filter((t) => isOpen(t) && t.uid && t.waitsOn.some((l) => sameLink(l, link)));
	const named = waiting.filter((t) => isWorkOf(t, tickets)), [only, ...more] = waiting;
	return named.length === 1 ? named[0] : only && !more.length && only.status === "in_progress" && only.ticket === undefined && !namesOther(only.subject, tickets) ? only : undefined;
}

export function createCarTodos(d: CarTodosDeps) {
	let absent = 0, oldSaid = false, blockedSaid = false;
	const blocked = new Map<string, number>();
	const emit = async (event: string, fields: Record<string, unknown>): Promise<Reply | undefined> => {
		const request: Record<string, unknown> = { v: 1, sessionId: d.me(), ...fields };
		d.pi.events.emit(event, request);
		return request.out === undefined ? undefined : await (request.out as Promise<Reply>);
	};
	/** Whether a ledger that can do this is here: it refuses a request without a link as malformed, which writes nothing, and an older one does not answer. Until one does, the session does not offer to move its todos and is told of its cars as before. */
	const able = (): boolean => {
		const request: Record<string, unknown> = { v: 1, sessionId: d.me() };
		d.pi.events.emit("todo:settle", request);
		absent = request.out === undefined ? absent + 1 : 0;
		return absent === 0;
	};
	/** One write asked of the ledger. `undefined` when none answers, or when it cannot write now: the same is asked at a later look, a bounded number of times until the session starts again. */
	async function ask(key: string, event: string, fields: Record<string, unknown>): Promise<Reply | undefined> {
		if ((blocked.get(key) ?? 0) >= BLOCKED_LOOKS) return undefined;
		const reply = await emit(event, fields);
		if (!reply) return undefined;
		if (reply.code !== "blocked") { blocked.delete(key); return reply; }
		const n = (blocked.get(key) ?? 0) + 1;
		blocked.set(key, n);
		if (n >= BLOCKED_LOOKS && !blockedSaid) (blockedSaid = true, d.say(`sb: the todo list cannot take what became of a car (${String(reply.refusal).slice(0, 200)}). sb tries again when this session starts again.`));
		return undefined;
	}

	/** Makes what is due, and says it once for the whole look: a wake when other work can go on, a note for the next turn when a todo moved after its notice was told, else nothing. */
	async function run({ moves, landed }: Due): Promise<void> {
		const tasks = () => tasksOf(d.snapshot()), waited = new Map(tasks().map((t) => [t.id, t.waitsOn])), free = new Map<number, string>(), notes: string[] = [];
		const released = (rows: readonly Row[] | undefined, line: string, own?: string) => { for (const r of rows ?? []) if (!own || r.uid !== own) free.set(r.id, line); };
		/** What waited for this link or its date, whichever came first: the ledger keeps a todo with a date ahead waiting, so the session clears it. */
		const early = (rows: readonly Cleared[] | undefined, line: string, own?: string) => {
			const list = tasks(), open = new Set(list.filter((t) => isOpen(t) || t.rides.length).map((t) => t.id));
			for (const r of rows ?? []) if (!r.waitsOn && r.until && (!own || r.uid !== own) && !free.has(r.id) && list.some((t) => t.id === r.id && !t.claimed && !t.blockedBy.some((id) => open.has(id)))) free.set(r.id, `${line}, before its date (${r.until}): clear its until first`);
		};
		for (const move of moves) {
			const { find } = move, list = tasks(), found = !find ? undefined : "train" in find ? list.find((t) => (isOpen(t) || t.rides.includes(`train:${find.train}`)) && t.train?.project === find.project && t.train.code === find.train) : waitingOn(list, find.link, find.tickets), item = find ? found?.uid : move.item;
			const tell = (said: MoveReport) => d.call({ cmd: "cars-moved", session: d.me(), move: move.id, said });
			// A todo made before the import would be in its way: the ledger imports only into an empty list, and asks no guard for these writes.
			if (move.event === "todo:follow-up" && d.importing()) continue;
			if (find && !item) { await tell({ none: true }); continue; }
			// A successor that has not taken the list over yet cannot say anything of the todo.
			if (item && !move.own && !list.some((t) => t.uid === item)) continue;
			const reply = await ask(move.id, move.event, { ...move.fields, ...(item ? { item } : {}) });
			if (!reply) continue;
			const line = String(move.fields.line ?? "");
			if (reply.ok) {
				released(reply.released, line, item);
				early(reply.cleared, line, item);
				if (move.late && reply.changed && reply.id !== undefined) notes.push(move.event === "todo:hand-over" ? `#${reply.id} is handed over (${line})` : move.event === "todo:reopen" ? ((stray) => `#${reply.id} is open again (${String(move.fields.reason).slice(0, 200)})${stray ? `, but ${stray}` : ""}`)(item && d.stray?.(item)) : "");
				// A return older than the present hand-over opens nothing: the notice must not say so.
				const id = move.event === "todo:reopen" && reply.status === "completed" ? undefined : reply.id;
				await tell({ ok: true, ...(id !== undefined ? { id } : {}), ...(item ? { uid: item } : {}), ...(found && move.event === "todo:hand-over" ? { text: [found.subject, found.description].filter(Boolean).join("\n") } : {}) });
				continue;
			}
			// The todo is on another list or on none, but others here may wait for the same landing.
			if (move.event === "todo:settle" && (reply.code === "moved" || reply.code === "unknown")) released((await ask(`${move.id} here`, move.event, move.fields))?.released, line);
			await tell(reply.code === "moved" && reply.movedTo ? { moved: reply.movedTo } : { final: reply.code ?? "refused" });
		}
		for (const { link, line, at, none } of landed) {
			// A train that landed nothing ends the todo that went with it. A wait for what it carried stays, and the server tells it (server/waitwatch.ts).
			if (!tasks().some((t) => (none ? t.rides : linksOf(t)).some((l) => sameLink(l, link)))) continue; // a move above has cleared it
			const reply = await ask(`${link} ${at}`, "todo:settle", { link, line, at });
			if (!reply?.ok) continue;
			const said = link.startsWith("car:") ? `${link.slice(0, 13)} ${line}` : line;
			released(reply.released, said);
			early(reply.cleared, said);
		}
		say(free, notes.filter(Boolean), tasks(), [...free.keys()].every((id) => ((links) => !!links?.length && !!d.woke?.(links))(waited.get(id))));
	}
	function say(free: ReadonlyMap<number, string>, notes: readonly string[], tasks: readonly Task[], woken: boolean): void {
		const ready = [...free].flatMap(([id, line]) => { const t = tasks.find((x) => x.id === id && isOpen(x)); return t ? [`#${id} «${t.subject.slice(0, 80)}» can go on: ${line}`] : []; });
		if (!ready.length && !notes.length) return;
		const content = [...ready, ...notes].map((l) => `sb: ${l}.`).join("\n") + (ready.length ? "\nDo them. One that only waited for the landing is complete with it as evidence." : "");
		d.pi.sendMessage({ customType: CAR_TODOS, content, display: true, details: { ready: [...free.keys()], notes: notes.length } }, ready.length && !woken ? { triggerTurn: true, deliverAs: "followUp" } : { triggerTurn: false, deliverAs: "nextTurn" });
	}

	return {
		/** What the session's question for its cars carries: that it moves its own todos, and the cars and trains they wait on or went with. */
		question(): Record<string, unknown> {
			return able() ? { todos: true, links: [...new Set(tasksOf(d.snapshot()).flatMap((t) => linksOf(t).filter((l) => /^(?:car|train):/.test(l))))].slice(0, 200) } : {};
		},
		async answered(reply: Record<string, unknown>): Promise<void> {
			const moves = Array.isArray(reply.moves) ? (reply.moves as Move[]) : [], landed = Array.isArray(reply.landed) ? (reply.landed as Due["landed"]) : [];
			if (absent >= ABSENT_LOOKS && !oldSaid && Array.isArray(reply.cars) && reply.cars.length) (oldSaid = true, d.say("sb: this session's todo list does not follow its cars (that needs a newer pi-todo-ledger): close a car's todo yourself, as before."));
			if (moves.length || landed.length) await run({ moves, landed });
		},
		/** A new start of the session: what was given up is tried again. */
		restarted(): void { absent = 0; oldSaid = false; blockedSaid = false; blocked.clear(); },
	};
}
export type SessionCarTodos = ReturnType<typeof createCarTodos>;
