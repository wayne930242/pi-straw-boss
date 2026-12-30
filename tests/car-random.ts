import { COORD } from "./train-car-rig.ts";
import { HOUR, type Main, main, MIN, scene, SEC, TOWER } from "./car-scene.ts";
import { dice } from "./dice.ts";
import { endOf, noticeStatus } from "../src/train/cars.ts";
import { trainSettled } from "../src/server/trainsettled.ts";
import { slipBlock } from "./train-guard-rig.ts";

// Random days of a car's sender, from the reviewer of docs/specs/2026-12-23-car-settle.md: slips, answers, ends, looks, lost answers, restarts, sleep, wraps, deaths and rotations in any order; then every car gets its end, and what must hold is
// checked. A seed always gives the same day, so a seed that fails is a repro: `node --import ./tests/setup.ts tests/car-random.ts <seed> [count] [away]` prints it. The days of `away` have a sender that dies between its slip and the look that
// would have recorded the receipt, for 8 minutes, 45 minutes, 5 hours or for good, a second main that takes the item once it may, and server starts 20 hours apart. With SB_LEDGER they run on pi-todo-ledger itself (ledger-real.ts).

type Op = [kind: string, r: number];
interface Cfg { pool: boolean; deps: boolean; heads: number; apps: number; same: boolean; todos: number; close: boolean; poolOn: boolean }
/** One slip as the sender remembers it, beside what sb makes of it. */
interface Sent { head: string; app: string; branch: string; at: number; by: string; todo?: string; then?: string; again: boolean; answered: boolean; received?: number; end?: "returned" | "dropped" | "landed"; endAt?: number; /** When a second slip named its todo. */ named?: number; reason?: string; dead?: boolean; dup?: boolean; item?: boolean }
type Session = Main & { st: "live" | "wrapped" | "dead" | "rotated" };

const HEADS = ["a", "b", "c"].map((x) => x.repeat(40)), APPS = ["web", "api"];
const WEIGHTS: Record<string, number> = { send: 8, answer: 9, end: 7, look: 12, tick: 8, pool: 3, lose: 1, restart: 1.2, sleep25: 0.5, sleep3: 0.35, wrap: 2, clear: 1, forget: 0.6, tower: 0.7, broker: 0.7, rework: 2.5, name: 1.5, die: 0.8, revive: 1.5, rotate: 0.8, fresh: 1.5, nap: 1, claim: 2 };
const AWAY: Record<string, number> = { ...WEIGHTS, vanish: 9, second: 5, days: 0.6 };
/** How long a sender that vanished is away, as looks and the time between them; the last never comes back. */
const GONE: [looks: number, ms: number, back: boolean][] = [[16, 30 * SEC, true], [45, MIN, true], [30, 10 * MIN, true], [30, 10 * MIN, false]];
export function dayOf(seed: number, away = false): { cfg: Cfg; ops: Op[] } {
	const r = dice(seed), cfg: Cfg = { pool: r() < 0.5, deps: r() < 0.35, heads: 1 + Math.floor(r() * 3), apps: r() < 0.35 ? 2 : 1, same: r() < 0.6, todos: r() < 0.3 ? 2 : 1, close: r() < 0.75, poolOn: r() < 0.9 };
	const weights = away ? AWAY : WEIGHTS, names = Object.keys(weights), sum = names.reduce((a, n) => a + weights[n]!, 0), n = 8 + Math.floor(r() * 22);
	return { cfg, ops: Array.from({ length: n }, (): Op => { let x = r() * sum; const k = names.find((m) => (x -= weights[m]!) < 0) ?? "look"; return [k, Math.floor(r() * 1e6)]; }) };
}
const pick = <X>(list: readonly X[], r: number): X | undefined => list[r % list.length];
const isOpen = (x: { status: string }) => x.status === "pending" || x.status === "in_progress";

/** One app of the head landed, and another came back with nothing of it sent since: the head has not landed until that is done again. `of`: for the cars of one todo. */
export const halfLanded = (hist: readonly Pick<Sent, "head" | "app" | "branch" | "at" | "todo" | "end">[], link: string, of?: string) => hist.some((s) => link.endsWith(s.head) && (!of || !s.todo || s.todo === of) && s.end && s.end !== "landed" && !hist.some((o) => o.at > s.at && o.app === s.app && (o.branch === s.branch || o.head === s.head) && o.end === "landed") && hist.some((o) => o.head === s.head && o.app !== s.app && o.end === "landed"));

/** Lives one day and says what does not hold at its end. */
export async function live({ cfg, ops }: ReturnType<typeof dayOf>, say: (line: string) => void = () => {}): Promise<string[]> {
	const t = await scene({ pool: cfg.poolOn }), T0 = t.w.now(), bad = new Set<string>(), hist: Sent[] = [];
	let steps = 0, sessions = 0, slept = 0;
	const add = async (id: string): Promise<Session> => Object.assign(await main(t, id), { st: "live" as const });
	let cur = await add(COORD);
	await cur.look();
	const item = cfg.pool ? t.post("T-15 the fix") : undefined;
	if (item) await cur.claim(item); else { await cur.call({ action: "create", subject: "T-15 the fix" }); await cur.call({ action: "update", id: 1, status: "in_progress" }); }
	const T1 = cur.task(1).uid, left: Session[] = [];
	let started = -Infinity, back = -Infinity, off = 0, lost = false, forGood = false, uid = T1, kin = new Set([COORD]);
	if (cfg.todos > 1) await cur.call({ action: "create", subject: "T-15 the other half" });
	if (cfg.deps) await cur.call({ action: "create", tasks: [{ subject: "use it", blockedBy: [1] }, { subject: "wait for it", metadata: { waitsOn: `car:${HEADS[0]}` } }] });
	cur.record();
	const mine = () => cur.tasks().filter((x) => /^T-15/.test(x.subject) && x.status !== "deleted"), here = () => cur.st === "live";
	const waiting = () => hist.filter((s, i) => !s.answered && !s.dead && t.w.now() - s.at < 24 * HOUR && !hist.some((o, j) => j > i && o.head === s.head && o.app === s.app)), counts = (s: Sent) => s.at > started && !hist.some((o) => o.at > s.at && o.app === s.app && o.branch === s.branch);
	const riding = () => hist.filter((s) => s.received && !s.end), carries = (s: Sent) => s.todo === uid, taken = (id: number) => void (uid = cur.task(id).uid), alive = (link: string) => [...riding(), ...waiting()].some((s) => link.endsWith(s.head));
	/** Nobody hears of an end that the book let go of while the broker or the tower was away, as when the computer slept that long: it keeps a car for three days after its end. */
	const gone = () => t.net.off || !t.live.has(TOWER), heard = () => { if (gone() && t.w.now() - off >= 72 * HOUR) slept = Math.max(slept, t.w.now() - 72 * HOUR); }, toggled = (was: boolean) => { if (!was && gone()) off = t.w.now(); };
	const did: Record<string, (r: number) => Promise<string | void> | string | void> = {
		send: async (r) => {
			const head = HEADS[r % cfg.heads]!, app = APPS[Math.floor(r / 7) % cfg.apps]!, open = mine();
			if (!here() || !open.length || hist.some((s) => s.head === head && s.app === app && s.end === "landed") || waiting().some((s) => s.head === head && s.app !== app)) return; // each app has its own answer (carbook.test.ts); left out here so that the days of the seeds that failed before stay as they were
			const mode = Math.floor(r / 31) % 6, tm = Math.floor(r / 13) % 4, todo = mode === 0 ? "none" : mode <= 2 ? `#${pick(open, Math.floor(r / 101))!.id}` : undefined, then = tm === 0 ? undefined : tm === 1 ? "none" : `step-${++steps}`, branch = cfg.same ? "fix/t-15" : `fix/${head.slice(0, 3)}`;
			t.w.tick(SEC);
			const named = /\ntodo: (\S+)/.exec(cur.send(head, { app, branch, ...(todo ? { todo } : {}), ...(then ? { then } : {}) }))?.[1], rides = riding().find((s) => s.head === head && s.app === app);
			if (rides && named && kin.has(rides.by)) { rides.todo = named; rides.named = t.w.now(); } // another sender's word does not change what a car carries
			if (rides) await t.tick(); // a slip makes the server look at once
			hist.push({ head, app, branch, at: t.w.now(), by: cur.id, again: Boolean(rides), answered: Boolean(rides), ...(rides || !named ? {} : { todo: named }), ...(then?.startsWith("step") ? { then } : {}) });
			return `send ${head[0]}/${app} todo ${named} then ${then}`;
		},
		answer: async (r) => {
			const s = pick(waiting(), r), no = Math.floor(r / 11) % 4 === 0;
			if (!s) return;
			t.w.tick(SEC); s.reason = `no-${hist.indexOf(s)}.`;
			try { await t.set(no ? "returned" : "received", s.head, s.app, no ? { reason: s.reason } : {}); } catch { s.dead = true; return "refused"; }
			await t.tick(); s.answered = true;
			if (no) (s.end = "returned", s.endAt = t.w.now()); else s.received = t.w.now();
			for (const o of hist) if (!o.answered && o.head === s.head && o.app === s.app) (o.answered = true, o.dup = true);
			return `${no ? "refuse" : "receive"} ${s.head[0]}/${s.app}`;
		},
		end: async (r) => {
			const s = pick(riding(), r), how = (["landed", "landed", "returned", "dropped"] as const)[Math.floor(r / 11) % 4]!;
			if (!s) return;
			t.w.tick(SEC); s.reason = `red-${hist.indexOf(s)}.`;
			try { await t.set(how, s.head, s.app, how === "landed" ? {} : { reason: s.reason }); } catch { return "refused"; }
			await t.tick();
			s.end = how; s.endAt = t.w.now();
			return `${how} ${s.head[0]}/${s.app}`;
		},
		name: async (r) => { // a slip of a car that rides sent again only to name its todo
			const s = pick(riding().filter((x) => x.by === cur.id), r), todo = pick(mine(), Math.floor(r / 101));
			if (!here() || !s || !todo) return;
			t.w.tick(SEC); s.todo = /\ntodo: (\S+)/.exec(cur.send(s.head, { app: s.app, branch: s.branch, todo: `#${todo.id}` }))?.[1]; s.named = t.w.now();
			await t.tick();
			return `name ${s.head[0]}/${s.app} #${todo.id}`;
		},
		rework: async () => { if (!here() || mine().some(isOpen) || !hist.some((s) => s.end && s.end !== "landed") || cur.tasks().some((x) => x.subject === "T-15 rework")) return; await cur.call({ action: "create", subject: "T-15 rework" }); await cur.call({ action: "update", id: cur.tasks().at(-1)!.id, status: "in_progress" }); return "a todo for the rework"; },
		clear: async () => { if (!here() || !cur.tasks().length || cur.tasks().some(isOpen)) return; await cur.call({ action: "clear" }); cur.record(); return "clear the list"; },
		forget: async () => { const x = here() ? cur.tasks().find((y) => y.uid === T1) : undefined; if (x?.status !== "completed") return; await cur.call({ action: "delete", id: x.id }); cur.record(); return "delete the copy"; },
		tower: () => { const was = gone(); heard(); const left = t.live.delete(TOWER); if (!left) t.live.add(TOWER); toggled(was); return left ? "tower away" : "tower back"; },
		broker: () => { const was = gone(); heard(); t.net.off = !t.net.off; toggled(was); return `broker ${t.net.off ? "away" : "back"}`; },
		look: async () => { if (here()) await cur.look(); },
		tick: async (r) => { if (r % 4 > 1 && here()) await cur.look(); await t.tick([SEC, 5 * SEC, 15 * SEC, 40 * SEC][r % 4]); },
		pool: () => t.look(),
		lose: () => { if (here()) { cur.net.lose = 1; lost = true; return "the next answer is lost"; } },
		restart: async () => { started = t.w.now(); await t.restart(); t.w.tick(2 * SEC); return "server restart"; },
		days: async () => { for (let i = 0; i < 3; i++) { await step(["restart", 0]); for (let h = 0; h < 10; h++) { if (here()) await cur.look(); await t.tick(2 * HOUR); await step(["pool", 0]); } } return "three starts, 20 hours apart"; },
		vanish: async (r) => {
			if (!here()) return;
			await step(["send", r]); await step(["die", 0]);
			const [looks, ms, comes] = GONE[Math.floor(r / 17) % 4]!, answered = Math.floor(r / 71) % looks, ended = answered + Math.floor(r / 5) % looks;
			for (let i = 0; i < looks; i++) { if (i === answered) await step(["answer", r]); if (i === ended) await step(["end", r]); await t.tick(ms); await step(["pool", 0]); }
			forGood = !comes; if (comes) await step(["revive", 0]);
			return `away for ${(looks * ms) / MIN} minutes${comes ? "" : ", for good"}`;
		},
		second: async () => { if (!item || here() || t.item(item)?.state !== "open") return; if (cur.st === "dead") left.push(cur); cur = await add(`sess-second-${++sessions}`); kin = new Set([cur.id]); const id = await cur.claim(item); taken(id); cur.record(); forGood = false; return `a second main ${cur.id} claims the item as #${id}`; },
		nap: async () => { await t.tick(45 * MIN); return "45 minutes"; },
		sleep25: () => { t.w.tick(25 * HOUR); return "asleep for 25 h"; },
		sleep3: async () => { for (let i = 0; i < 5; i++) { if (here()) await cur.look(); await t.tick(16 * SEC); } slept = t.w.now(); t.w.tick(73 * HOUR); return "asleep for 73 h"; },
		wrap: () => { if (!here() || cur.tasks().some(isOpen)) return; cur.record(); cur.wrap(); cur.st = "wrapped"; return "wrap"; },
		die: () => { if (!here()) return; cur.record(); t.live.delete(cur.id); cur.st = "dead"; return "die"; },
		revive: () => { if (cur.st !== "dead" || forGood) return; back = t.w.now(); t.live.add(cur.id); cur.st = "live"; cur.todos.restarted(); return "back"; },
		rotate: async () => {
			if (!here() || !cur.tasks().length) return;
			const old = cur, id = `sess-rot-${++sessions}`;
			old.record({ handedOver: { at: t.w.now(), to: id, rotated: true } }); t.heirs[old.id] = id;
			for (const x of old.tasks()) if (x.status !== "deleted" && x.metadata?.pool && item && t.item(item)?.claim?.uid !== x.uid && t.item(item)?.state !== "done") await old.call({ action: "delete", id: x.id }); // as the guard asks of a stale copy
			old.record({ handedOver: { at: t.w.now(), to: id, rotated: true } });
			cur = await add(id); kin.add(id);
			await cur.call({ action: "import", session: old.file }); t.live.delete(old.id); old.st = "rotated"; cur.record(); await cur.look();
			return `rotate to ${id}`;
		},
		fresh: async () => { if (cur.st !== "wrapped") return; cur = await add(`sess-new-${++sessions}`); kin = new Set([cur.id]); await cur.look(); return `a new main ${cur.id}`; },
		claim: async () => { if (!here() || !item || t.item(item)?.state !== "open") return; const id = await cur.claim(item); taken(id); cur.record(); return `claim the item again as #${id}`; },
	};
	const step = async ([kind, r]: Op) => {
		const what = await did[kind]!(r), it = item ? t.item(item) : undefined;
		// Its sender's own word can take the work out of a car again: the claim names it no more, and the car carries another todo or none.
		for (const s of riding()) if (it?.claim?.cars?.some((c) => c.endsWith(s.head))) s.item = true; else if (it?.state === "claimed" && s.todo !== uid) s.item = false;
		if (what) say(`+${((t.w.now() - T0) / HOUR).toFixed(2)}h ${what}: ${cur.tasks().map((x) => `#${x.id} ${x.status}${x.handedOver ? " ->" : ""}`).join(", ")}${it ? `; item ${it.state}` : ""}`);
		// Also over a server start, which holds the slip until it is sent again.
		for (const x of here() ? cur.tasks() : []) if (x.handedOver && waiting().some((s) => s.todo === x.uid && s.at < Date.parse(x.handedOver!.at) && !hist.some((o) => o.at > s.at && o.app === s.app && (o.branch === s.branch || o.head === s.head)))) bad.add("a todo went though a slip of it had no answer");
		if (it?.state === "open" && riding().some((s) => s.item)) bad.add("the item is offered while its car rides");
		if (it?.state === "open" && [...riding(), ...waiting().filter(counts)].some(carries)) bad.add("the item is offered while a slip of its todo waits or rides");
	};
	try {
		for (const op of ops) await step(op);
		if (cfg.close) for (let i = 0; i < 12 && (waiting().length || riding().length); i++) for (const op of [["answer", 11 + i], ["look", 0], ["tick", 2], ["end", 0], ["look", 0], ["tick", 2]] as Op[]) await step(op);
		heard(); t.live.add(TOWER); t.net.off = false;
		const rest = async (n: number, ms: number) => { for (let i = 0; i < n; i++) { if (here()) await cur.look(); await t.tick(ms); if (i % 4 === 3) await step(["pool", 0]); } };
		await rest(12, 15 * SEC); await rest(12, 5 * MIN); await rest(4, 15 * MIN); await rest(8, 15 * SEC);
		if (hist.some((s) => !s.answered)) { t.w.tick(25 * HOUR); await rest(12, 15 * SEC); await rest(4, 15 * MIN); await rest(8, 15 * SEC); }
		if (here()) cur.record();
		say(`at rest: ${cur.tasks().map((x) => `#${x.id} ${x.status} «${x.subject.slice(0, 40)}»${x.handedOver ? ` -> ${x.handedOver.to}` : ""}`).join("; ")}\n${JSON.stringify(hist)}`);

		const tasks = here() ? cur.tasks() : [], notices = t.sent.filter((s) => !s.pool), later = (s: Sent) => hist.some((o) => (o.named ?? o.at) > s.at && o !== s && o.app === s.app && (o.branch === s.branch || o.head === s.head));
		// A state is told once to each, but for a notice tried again under the same id.
		const told = new Map<string, Set<string>>();
		for (const s of notices) { const k = /^(car-[0-9a-f]{12}-\w+)-/.exec(s.id)?.[1]; if (k) { const key = `${k} ${s.to}`, ids = told.get(key) ?? new Set(); if (ids.size) bad.add(`a notice is told twice: ${k.replace(/[0-9a-f]{12}/, "")}`); told.set(key, ids.add(s.id)); } }
		if (t.sent.some((s) => s.own)) bad.add("a holder is told not to rework its own item");
		// No train waits for ever for a word: the notices of its cars are over a day later. A todo that has not moved holds it an hour at most (trainarchive.ts).
		const held = () => t.lives().flatMap(({ file, notice }) => (endOf(file) ? trainSettled([{ ticket: "T-15", life: { file, ...(notice ? { notice } : {}) } }], t.w.now()) : noticeStatus(notice, "received").kind === "pending" ? ["a receipt is told to nobody"] : []));
		if (held().length) { for (let i = 0; i < 3; i++) { t.w.tick(9 * HOUR); await rest(6, 15 * SEC); } for (const x of held()) bad.add(`a train waits for ever: ${x}`); }
		const half = (l: string, of?: string) => halfLanded(hist, l, of);
		for (const x of tasks) {
			const landed = (l: string) => { const last = new Map(hist.filter((s) => l.endsWith(s.head) && s.answered && !s.again).map((s) => [s.app, s])); return last.size > 0 && [...last.values()].every((s) => s.end === "landed"); };
			for (const l of x.status === "completed" ? (x.handedOver?.to.split(" ") ?? []) : []) if (!x.settled?.some((s) => s.link === l) && !alive(l) && !riding().some((s) => s.todo === x.uid) && !half(l)) bad.add("a todo stays held for a car that ended");
			const wait = String(x.metadata?.waitsOn ?? "");
			if (isOpen(x) && wait.startsWith("car:") && !alive(wait) && landed(wait)) bad.add("a todo waits on a car that landed");
			const cars = hist.filter((s) => s.todo === x.uid);
			if (isOpen(x) && x.uid && cars.some((s) => s.received) && cars.every((s) => s.dup || (s.end === "landed")) && cars.some((s) => s.endAt! > back - 72 * HOUR) && !cars.some((s) => half(s.head, x.uid))) bad.add("a todo is open though its cars landed");
		}
		for (const s of hist.filter((x) => !x.dup && !x.again)) {
			if (s.end === "landed" && s.then) {
				const has = (x: string | undefined) => new RegExp(`${s.then}(?!\\d)`).test(x ?? "");
				const twice = lost && new Set(hist.filter((o) => o.head === s.head && o.end === "landed").map((o) => o.app)).size > 1; // spec, "As built": the steps of one head may be in two todos
				const places = [...[...left, cur].flatMap((m) => (m.st === "wrapped" ? [] : m.tasks())).filter((x) => x.source && has(x.description)).map(() => "a todo"), ...t.items().filter((i) => has(i.task.description)).map(() => "an item"), ...notices.filter((x) => x.to === TOWER && has(x.text)).map(() => "the tower")];
				if (places.length > 1 && !(twice && places.every((x) => x === "a todo"))) bad.add(`the steps of a landing are in ${places.join(" and ")}`);
				if (s.endAt! > slept && !places.length && !notices.some((x) => has(x.text))) bad.add("the steps of a landing are lost");
			}
			if (!s.end || s.end === "landed" || later(s)) continue;
			// The book lets go of a car three days after its end, and a computer that sleeps longer than that hears nothing (spec, "Work whose holder has left").
			if (s.endAt! > slept && !t.sent.some((x) => x.text.includes(s.reason!)) && !tasks.some((x) => x.returned?.some((r) => r.reason.includes(s.reason!)))) bad.add("nobody heard of a return");
			const x = tasks.find((y) => y.uid === s.todo);
			if (x?.status === "completed" && !hist.some((o) => o.todo === s.todo && o.received && (!o.end || o.end === "landed") && (o.named ?? o.at) > s.at)) bad.add("a todo stays closed though its car came back");
		}
		if (item && t.item(item)) { // a finished one is swept after some days
			const it = t.item(item)!, back = /its car came back.*head (\w+)/.exec(it.history.at(-1)?.why ?? "")?.[1], old = back ? hist.filter((s) => s.head.startsWith(back) && s.end && s.end !== "landed").at(-1) : undefined, copy = tasks.find((x) => x.uid === it.claim?.uid);
			if (it.state === "open" && old && hist.some((s) => s.at > (old.named ?? old.at) && s.app === old.app && s.branch === old.branch && s.end === "landed")) bad.add("the item is on offer again though its rework landed");
			if (it.state === "claimed" && copy?.status === "completed" && !copy.handedOver?.to.split(" ").some((l) => alive(l) || half(l, copy.uid))) bad.add("the item stays claimed though its copy is complete");
			const cars = hist.filter((s) => (s.todo === uid || hist.some((o) => o.todo === uid && o.head === s.head && !o.dup)) && !s.dup && !s.again); // one link stands for a head in all its apps
			if (it.state === "open" && cars.length && cars.every((s) => s.end === "landed" && s.endAt! > slept)) bad.add("the item is on offer though its cars landed");
			if (it.state === "claimed" && cur.st === "dead" && !it.claim?.cars?.some(alive) && !hist.some((s) => s.todo === uid && ((s.end !== "landed" && (!s.answered || s.received)) || riding().some((o) => o.at > s.at && o.app === s.app && (o.branch === s.branch || o.head === s.head))))) bad.add("the item stays with a main that never came back");
			// A live main that tidied its copy away keeps what came back, as any claim of a live main.
			if (it.state === "claimed" && !here() && cur.st !== "dead" && !it.claim?.cars?.some(alive) && !riding().some((s) => s.todo === uid || hist.some((o) => o.todo === uid && o.at < s.at && o.app === s.app && o.branch === s.branch))) bad.add("the item stays claimed by a main that is gone");
		}
		return [...bad];
	} finally { t.w.done(); }
}

if (process.argv[1]?.endsWith("car-random.ts")) {
	const [from, n, away] = [Number(process.argv[2] ?? 1), Number(process.argv[3] ?? 1), process.argv[4] === "away"], seen = new Map<string, { n: number; seed: number; size: number }>(), began = Date.now();
	for (let seed = from; seed < from + n; seed++) {
		const day = dayOf(seed, away), found = await live(day, n === 1 ? console.log : undefined).catch((e: Error) => [`threw: ${e.message.slice(0, 200)}`]);
		for (const b of found) { const c = seen.get(b); if (!c) seen.set(b, { n: 1, seed, size: day.ops.length }); else { c.n++; if (day.ops.length < c.size) Object.assign(c, { seed, size: day.ops.length }); } }
	}
	console.log(`${n} seeds from ${from}, ${Date.now() - began} ms`);
	for (const [k, c] of seen) console.log(`${c.n} x seed ${c.seed} (${c.size} steps): ${k}`);
	process.exit(0);
}
