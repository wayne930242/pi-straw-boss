import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { capTasksOf } from "../src/capacity.ts";
import { endCarry, owesCarry } from "../src/carry.ts";
import { createCarTodos } from "../src/cartodo.ts";
import { keepCars, registerPoolFence } from "../src/pool/fence.ts";
import { holdsFor } from "../src/pool/lineage.ts";
import { claimItem, poolKey, postItem, readItem, readItems } from "../src/pool/store.ts";
import { strayWord } from "../src/pool/stray.ts";
import { recordPath } from "../src/roles.ts";
import { CarBook } from "../src/server/carbook.ts";
import { diskFate } from "../src/server/carfate.ts";
import { CarNotices, type Intercom } from "../src/server/carnotices.ts";
import { rehydrator } from "../src/server/carrehydrate.ts";
import { postSteps, ridingItem, stepsListed } from "../src/server/carsteps.ts";
import { CarTodos } from "../src/server/cartodos.ts";
import { linkEnds } from "../src/server/linkends.ts";
import { endedSlip } from '../src/server/trainyard.ts';
import { createPoolWatch } from "../src/server/poolwatch.ts";
import { rideOf, slipTodos } from "../src/sliptodo.ts";
import { snapshotScan } from "../src/todo.ts";
import { endOf } from "../src/train/cars.ts";
import { attachLedger, type Task } from "./ledger-fake.ts";
import { attachReal, realLedger } from "./ledger-real.ts";
import { carWorld, COORD, INTEG } from "./train-car-rig.ts";
import { slipBlock } from "./train-guard-rig.ts";

// A car's whole way with sb's real code on both sides (docs/specs/2026-12-23-car-settle.md): the book, its notices, the todo moves, the pool and its look on the server; the todo list, the fence and the slips in the sessions. Only git, the
// broker and the ledger are fakes, and the ledger is held to the real one (ledger-contract.test.ts).

export const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN, TOWER = "sb-tower-wa";
export interface Said { to: string; text: string; id: string; at: number; pool?: true; /** It is told to leave alone an item that it holds. */ own?: true; /** It wakes nobody. */ note?: true }
const trainCode = (n: number) => `2026-11-${String(7 + Math.floor(n / 26)).padStart(2, "0")}-${String.fromCharCode(97 + (n % 26))}`;

export async function scene(o: { pool?: boolean; duty?: { lead?: string; noCheckout?: boolean; head?: string } } = {}) {
	const w = carWorld({ store: true }), sent: Said[] = [], wrapped = new Set<string>(), live = new Set([COORD, INTEG, TOWER]), heirs: Record<string, string> = {}, net = { off: false };
	w.deps.git = async () => "";
	const intercom = { listSessions: async () => [...live].map((id) => ({ id })), send: async (to: string, m: { text: string; messageId: string; noWake?: boolean }) => (live.has(to) ? (sent.push({ to, text: m.text.replace(/^\[[^\n]*?\] /, ""), id: m.messageId, at: w.now(), ...(m.noWake ? { note: true as const } : {}), ...(/do not rework/.test(m.text) && readItems(w.stateDir, key).some((it) => it.state === "claimed" && it.claim && m.text.includes(it.id) && holdsFor(w.stateDir, it.claim.by, to)) ? { own: true as const } : {}) }), { id: "m", delivered: true, delivery: "socket_delivered" }) : { id: "m", delivered: false, reason: "not live" }) } as unknown as Intercom;
	const project = join(w.root, "project"), key = (mkdirSync(project, { recursive: true }), poolKey(project).key);
	const successor = (id: string) => { while (heirs[id]) id = heirs[id]!; return id; };
	const say = (to: string, text: string) => (sent.push({ to, text, id: "", at: w.now(), pool: true }), true);
	const start = (book: CarBook) => {
		w.cars.book = book;
		w.cars.handovers = async () => new Map(Object.entries(heirs));
		w.cars.ended = (session, slip) => endedSlip(w.stateDir, book, session, slip);
		Object.assign((book as unknown as { landing: object }).landing, { unlanded: async () => ({}), endsReceived: async () => {}, landed: async () => {} });
		Object.assign(book, { deploymentFor: () => ({ targets: [] }) });
		const todos = (w.cars.todos = new CarTodos({ book, now: w.now, successor, departures: () => book.departures(), over: linkEnds(w.stateDir, () => book.waitCars(), w.now), stray: (uid, session, copy) => strayWord(w.stateDir, uid, session, w.now(), copy) }));
		const watch = createPoolWatch({ stateDir: w.stateDir, now: w.now, log: () => {}, tell: async (to, text) => live.has(to) && say(to, text), tellTower: async (_w, text) => say(TOWER, text), tellHead: async () => true, cwdOf: () => project, live: () => live, waitCars: () => book.waitCars(), slips: () => book.slips(), fate: (l) => book.fate(l) ?? diskFate(w.stateDir, l), todoFate: (r) => book.todoFate(r), settles: (s) => todos.settles(s), waitDelivery: async () => ({ live, tell: async (to, text) => say(to, text), tower: async (_w, text) => say(TOWER, text) }) });
		book.onState(() => void watch.kick()); // as capops.ts has it
		return {
			todos, back: rehydrator({ book, now: w.now, sessions: async () => [...live], successor: async (id) => successor(id), integrator: async () => INTEG, checkout: async () => project, check: () => [] }), whole: false,
			notices: new CarNotices({ book, todos, successor, now: w.now, ...(o.duty && { stateDir: w.stateDir, head: () => o.duty?.head, duty: async () => o.duty?.noCheckout ? undefined : ({ checkout: project, lead: o.duty?.lead }) }), intercom: () => (net.off ? undefined : intercom), tower: workspace => workspace === o.duty?.head ? workspace : TOWER, wrap: { ended: async (id) => wrapped.has(id), logDir: w.dir }, item: (file) => ridingItem(w.stateDir, file, book.slips()), listed: (file, steps) => stepsListed(w.stateDir, file, steps), post: async (file, entry, steps) => o.pool !== false && postSteps(w.stateDir, project, file, entry, steps, `session:${file.coordinator}`, w.now()) }),
			watch,
		};
	};
	let server = start(w.book), forwards = 0, trains = 0;
	w.tick(MIN);
	return {
		w, sent, wrapped, live, heirs, net, project, key, intercom,
		get todos() { return server.todos; }, lives: () => w.cars.book.todoRead().lives, item: (id: string) => readItem(w.stateDir, key, id)!, items: () => readItems(w.stateDir, key),
		post: (subject: string) => postItem(w.stateDir, { project, task: { subject }, by: "boss", now: w.now() }).id,
		slip: (text: string, from = COORD) => w.cars.book.noteForward({ fwd: (++forwards).toString(16).padStart(16, "0"), from, to: [INTEG], text }),
		/** The integrator's word on a car: its receipt, or its end. */
		set: async (state: "received" | "returned" | "dropped" | "landed", head: string, app = "web", fields: Record<string, unknown> = {}) => {
			const red = join(w.root, "red");
			if (state === "dropped") w.freeze(red);
			await w.integ.set({ car: { project: "acme", head, app }, state, fields: { ...(state === "received" ? { train: trainCode(trains++), departs: "next" } : state === "landed" ? { version: "1.68.0", commit: "9".repeat(40) } : { reason: "gate red", ...(state === "dropped" ? { round: 1, evidence: red } : {}) }), ...fields } });
		},
		tick: async (ms = 0) => { w.tick(ms); if (!server.whole) server.whole = await server.back.tick(); await server.notices.tick(); },
		look: () => server.watch.tick([], []),
		restart: async () => { w.cars.book.flush(); const book = new CarBook(w.deps as never); await book.restored; server = start(book); },
	};
}
export type Scene = Awaited<ReturnType<typeof scene>>;

/** A main with its todo list, its half of the car's todo and its pool fence. */
export async function main(t: Scene, id = COORD) {
	const { w } = t, bus = new Map<string, Set<(d: unknown) => void>>(), entries: object[] = [], tools = new Map();
	const on = (c: string, fn: (d: unknown) => void) => { bus.set(c, (bus.get(c) ?? new Set()).add(fn)); return () => void bus.get(c)!.delete(fn); }, emit = (c: string, d: unknown) => { for (const fn of bus.get(c) ?? []) fn(d); };
	const events = { on, emit };
	const agent = { id, on, emit, tools, entries: { push: (e: object) => entries.push({ type: "custom", ...e }) } } as never;
	const real = realLedger ? await attachReal(agent, join(w.root, "journals"), t.project) : undefined, branch = real?.branch ?? (() => entries);
	if (!real) attachLedger(agent, join(w.root, "moves"));
	registerPoolFence({ pi: { events }, cfg: { now: w.now, cwd: () => t.project }, guiDir: w.stateDir, me: () => id } as never);
	const file = real?.file ?? join(w.root, "journals", `2026-11-07T00-00-00-000Z_${id}.jsonl`), scan = snapshotScan(), snapshot = () => scan(branch() as never), msgs: string[] = [];
	mkdirSync(dirname(file), { recursive: true });
	const call = async (params: object): Promise<void> => { const r = await tools.get("todo").execute("c", params, undefined, undefined, { cwd: t.project }); if (r.isError) throw new Error(r.content[0].text); if ("session" in params) endCarry(w.stateDir, id); };
	const net = { lose: 0 };
	const todos = createCarTodos({ me: () => id, snapshot, importing: () => owesCarry(w.stateDir, id, w.now()), stray: (uid) => strayWord(w.stateDir, uid, id, w.now()), say: () => {}, call: (r) => (r.cmd === "cars-moved" && net.lose-- > 0 ? Promise.resolve(undefined) : w.call(r)) as never, pi: { events, sendMessage: (m: { content: string }) => void msgs.push(m.content) } as never });
	const tasks = () => ((snapshot() as { tasks?: Task[] } | undefined)?.tasks ?? []), task = (n: number) => tasks().find((x) => x.id === n)!;
	/** Its file and its role record, as a session that is there, or ended without a wrap, has them. */
	const record = (over: object = {}) => {
		if (!real) writeFileSync(file, entries.map((e) => `${JSON.stringify(e)}\n`).join(""));
		mkdirSync(dirname(recordPath(w.stateDir, file)), { recursive: true });
		writeFileSync(recordPath(w.stateDir, file), JSON.stringify({ role: "main", pane: "wA:p1", tab: "wA:t1", workspace: "wA", file, at: w.now(), ...over }));
	};
	t.live.add(id); record();
	return {
		id, file, call, tasks, task, msgs, record, todos, net,
		look: async () => { await todos.answered((await w.call({ cmd: "cars-rows", session: id, ...todos.question() })) as never); },
		send: (head: string, x: { app?: string; todo?: string; then?: string; handoff?: string; branch?: string } = {}): string => {
			const rides = new Set(t.lives().filter((l) => l.file.coordinator === id && !["returned", "dropped"].includes(endOf(l.file)?.state ?? "")).map((l) => rideOf(l.file.app, l.file.car.head)));
			const text = [slipBlock({ head, coordinator: id, ...(x.app ? { car: x.app } : {}), ...(x.branch ? { branch: x.branch } : {}) }), ...(x.todo ? [`todo: ${x.todo}`] : []), ...(x.then ? [`then: ${x.then}`] : []), ...(x.handoff ? [`handoff: ${x.handoff}`] : [])].join("\n");
			w.tick(SEC);
			const { message } = slipTodos(text, capTasksOf(snapshot() as never), id, rides);
			t.slip(message, id);
			return message;
		},
		claim: async (item: string): Promise<number> => {
			const got = claimItem(w.stateDir, t.key, item, { by: id, now: w.now(), uids: new Set(tasks().flatMap((x) => x.uid ?? [])) });
			if ("refusal" in got) throw new Error(got.refusal);
			await call({ action: "import", path: got.file, append: true });
			const n = tasks().at(-1)!.id;
			await call({ action: "update", id: n, status: "in_progress" });
			return n;
		},
		/** As `boss_wrap` leaves it: its claims name their cars, and its role record is gone. */
		wrap: () => { keepCars(w.stateDir, id, branch()); t.wrapped.add(id); t.live.delete(id); rmSync(recordPath(w.stateDir, file), { force: true }); },
	};
}
export type Main = Awaited<ReturnType<typeof main>>;
/** A few looks of every session, the notices and the pool. */
export async function settleDown(t: Scene, mains: readonly Main[], rounds = 6, step = 15 * SEC) { for (let i = 0; i < rounds; i++) { for (const m of mains) await m.look(); await t.tick(step); await t.look(); } }
