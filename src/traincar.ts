import { randomBytes } from "node:crypto";
import { isAbsolute, join, resolve } from "node:path";
import { Type } from "typebox";
import { createReturnWatch, type ReturnWatch } from "./carwait.ts";
import { bodyOf, fieldsOf } from "./headerfields.ts";
import type { Patience } from "./server/hellopatience.ts";
import type { Reply } from "./server/socket.ts";
import { callServer, type ServerCall } from "./server-call.ts";
import { birthsFor, startOf } from "./startof.ts";
import type { Kit } from "./state.ts";
import { snapshotOfBranch } from "./todo.ts";
import { parseSlip, slipLines } from "./train/accept.ts";
import { appsStamp, hasIntegrationApp } from "./train/appsconfig.ts";
import { CAR_STATES, type CarState, type CarView, coordinatorWord, forwardsOf, isNotDeployed, type NotDeployed, noticeText, type RestartSection, type TerminalState, unconfirmedWord, validateStateFields } from "./train/cars.ts";
import { isName, isObject, type Json } from "./train/spec.ts";
import { type Manifest, rowsOfSnapshot, slipBlocks, type TrainGuard } from "./trainguard.ts";
import type { TrainId } from "./trainrole.ts";
import { integrationOff } from "./trainswitch.ts";

// `train_car` (docs/specs/2026-11-07-train-workers.md §5.5, §24; todo #125 task 5a): a train and the integrator set what became of a car, and the sb server tells its coordinator and confirms the delivery. The tool checks what only the session
// knows (its manifest, its branch, its todo list) and sends the state to the server, which checks what it can know itself and records it. The session proves itself to the server with a secret the server hands this process once and this process holds in memory only.

/** Where the secrets of the sessions this process has run are kept: on `globalThis`, so a `/reload` (a new module in the same process) finds the one it was given; never in env, argv, a file, or any text the model reads. */
/** How long a set waits for the server: a `landed` or a `received` may fetch the base for up to 10 minutes (`GIT_FETCH_DEADLINE_MS` in server/carops.ts) after an `ls-remote` of up to one. */
const CARS_SET_WAIT_MS = 15 * 60_000;
const HELD = Symbol.for("pi-straw-boss.cars.secrets");
const heldSecrets = (): Map<string, string> => ((globalThis as { [HELD]?: Map<string, string> })[HELD] ??= new Map());
/** The registration in flight per secret store and session: every client of the process (train_car's, its background check, sb_ward's) waits on the one registration, never makes a second (ward-review F011). */
const INFLIGHT = Symbol.for("pi-straw-boss.cars.registering");
const inflightOf = (held: Map<string, string>): Map<string, Promise<string>> => {
	const all = ((globalThis as { [INFLIGHT]?: WeakMap<Map<string, string>, Map<string, Promise<string>>> })[INFLIGHT] ??= new WeakMap());
	let m = all.get(held);
	if (!m) all.set(held, (m = new Map()));
	return m;
};
/** The value this process sends with each try to register, per secret store and session: made once, kept as the secrets are (also over a /reload), so a try whose answer was lost can be told from a request of anybody else (carregistration.ts). */
const REQUESTS = Symbol.for("pi-straw-boss.cars.requests");
const requestOf = (held: Map<string, string>, key: string): string => {
	const all = ((globalThis as { [REQUESTS]?: WeakMap<Map<string, string>, Map<string, string>> })[REQUESTS] ??= new WeakMap());
	const mine = all.get(held) ?? new Map<string, string>(), value = mine.get(key) ?? randomBytes(32).toString("hex");
	all.set(held, mine.set(key, value));
	return value;
};

export { callServer, type ServerCall };

export interface CarClientDeps {
	call: ServerCall;
	session(): string | undefined;
	pane(): string | undefined;
	pid?: number;
	started?(pid: number): string | undefined;
	/** The birth of a process (procs/birth.ts); not read by default when a test gives `started`. */
	birth?(pid: number): string | undefined;
	/** Where the secret is kept (a test gives its own). */
	held?: Map<string, string>;
}
export interface CarSet { state: CarState; car: Json; fields: Json }
import { clashLine, type Clash } from './train/clash.ts';
export interface SetAnswer { clash?: Clash; retained?: import("./train/risk.ts").Retained; bumped?: { tier: string; train: string }; state: CarState; at: string; file: string; coordinator: string; notice?: string; unchecked?: string; joined?: string }

/** The session's way to the server's book of cars: it registers once, holds the secret in memory, and asks for states and for the cars of a project. */
export function createCarClient(d: CarClientDeps) {
	const pid = d.pid ?? process.pid, held = d.held ?? heldSecrets();
	const keyOf = () => `${d.session() ?? ""}|${pid}`;
	const inflight = inflightOf(held);
	/** Drops the secret only while the store still holds the one the server refused: a late refusal of an old secret never erases a newer one (ward-review F011). */
	const drop = (refused: string) => void (held.get(keyOf()) === refused && held.delete(keyOf()));
	/** `refused`: the server answered and said no, so the same call later is refused too unless something changes; without it nobody answered. */
	const failure = (reply: Reply | undefined, what: string) => Object.assign(new Error(reply ? String(reply.error ?? `${what} was refused`) : "sb: the sb server did not answer (is it running?)"), { refused: reply !== undefined });
	async function ensure(): Promise<string> {
		const key = keyOf(), kept = held.get(key);
		if (kept) return kept;
		const flying = inflight.get(key);
		if (flying) return flying;
		const run = (async () => {
			const session = d.session(), pane = d.pane();
			if (!session || !pane) throw new Error("sb: this session has not joined the net yet; try again in a moment");
			const started = d.started?.(pid) ?? startOf(pid), birth = birthsFor({ startOf: d.started, birthOf: d.birth })(pid);
			const reply = await d.call({ cmd: "cars-register", session, pid, ...(started ? { started } : {}), ...(birth ? { birth } : {}), pane, request: requestOf(held, key) });
			if (!reply?.ok || typeof reply.secret !== "string") throw failure(reply, "registering");
			held.set(key, reply.secret);
			return reply.secret;
		})().finally(() => void (inflight.get(key) === run && inflight.delete(key)));
		inflight.set(key, run);
		return run;
	}
	/** `cars-read`, registering again once when a server that started again knew no secret. */
	async function readCars(what: { project?: string }): Promise<Reply> {
		for (let attempt = 0; ; attempt++) {
			const secret = await ensure();
			const reply = await d.call({ cmd: "cars-read", ...what, recorded: true, secret });
			if (reply?.ok && Array.isArray(reply.cars)) return reply;
			if (attempt === 0 && reply && /not from a registered session/.test(String(reply.error))) { drop(secret); continue; }
			throw failure(reply, "reading the cars");
		}
	}
	return {
		ensure,
		/** Registers if it has not (the extension tries early, before a shell can: see carregistration.ts). Resolves quietly when it cannot. */
		async register(): Promise<boolean> { try { await ensure(); return true; } catch { return false; } },
		registered: () => held.has(keyOf()),
		/** Drops `refused`, the secret the server said it does not know (a restart), if the store still holds it: the next `ensure` registers again. */
		forget: drop,
		async set(request: CarSet): Promise<SetAnswer> {
			for (let attempt = 0; ; attempt++) {
				const secret = await ensure();
				const reply = await d.call({ cmd: "cars-set", secret, state: request.state, car: request.car, fields: request.fields }, CARS_SET_WAIT_MS);
				if (reply?.ok) return reply as unknown as SetAnswer;
				// A server that started again knows no secret: register again, once.
				if (attempt === 0 && reply && /not from a registered session/.test(String(reply.error))) { drop(secret); continue; }
				throw failure(reply, "the state");
			}
		},
		/** Asks the server whether it still holds this process's secret, and registers again when it does not (a server that restarted knows none). True when the session is registered afterwards. */
		async verify(): Promise<boolean> {
			const secret = held.get(keyOf());
			if (!secret) return this.register();
			const reply = await d.call({ cmd: "cars-check", secret });
			if (reply?.ok) return true;
			if (!reply) return false; // no answer: the server may be starting; the secret stays
			drop(secret);
			return this.register();
		},
		/** `cars-onbase` (stacked trains §3): whether `head` is on the base of train `code` on the remote, as the server checks it from that train's open; the mirror fetch can take minutes, so it waits as a landed set does. */
		async onBase(code: string, head: string): Promise<{ on: boolean; base: string }> {
			for (let attempt = 0; ; attempt++) {
				const secret = await ensure();
				const reply = await d.call({ cmd: "cars-onbase", secret, code, head }, CARS_SET_WAIT_MS);
				if (reply?.ok && typeof reply.on === "boolean" && typeof reply.base === "string") return { on: reply.on, base: reply.base };
				if (attempt === 0 && reply && /not from a registered session/.test(String(reply.error))) { drop(secret); continue; }
				throw failure(reply, "the base check");
			}
		},
		/** The cars of a project the server shows this session (the guard's source): a train's own, the integrator's own. */
		async read(project: string): Promise<CarView[]> { return (await readCars({ project })).cars as CarView[]; },
		/** The lines of the resend list of the slips the server held before its restart that name this session (todo #189): `cars-read` with no project. */
		async restart(): Promise<RestartSection | undefined> { return (await readCars({})).restart as RestartSection | undefined; },
	};
}
export type CarClient = ReturnType<typeof createCarClient>;

// ---- the tool

export interface CarCtx { cwd?: string; sessionManager: { getBranch(): readonly unknown[] } }
export interface CarToolDeps {
	role(): "train" | "main" | undefined;
	train(): TrainId | undefined;
	manifest(ctx: CarCtx): Manifest | undefined;
	/** `read` is the train's way to a car its manifest text lacks: the cars the server holds for it. */
	client: Pick<CarClient, "set" | "read" | "restart">;
	home: string;
	/** The integrator's wait for the notice of a car it returned at receipt or ended after its train was gone (carwait.ts, #13): no step of a train waits for that notice, so the session does. */
	returns?: Pick<ReturnWatch, "add">;
}
export interface CarParams { car?: string; state: CarState | "restart"; app?: string; head?: string; project?: string; train?: string; carrier?: string; departs?: string; reason?: string; round?: number; evidence?: string; version?: string; commit?: string; notDeployed?: NotDeployed }
const FIELD_KEYS = ["train", "carrier", "departs", "reason", "round", "evidence", "version", "commit", "notDeployed"] as const;

/** The slip blocks of a forwarded message body: a `car: <app> | tickets: …` that follows the tower's own words starts a block of its own line. */
function slipsOf(body: string) {
	return slipBlocks(slipLines(body)).blocks.map(parseSlip);
}

/** The cars that match the ticket, one per app and head (the last of each), and the word that refuses more than one. */
function oneCar<T>(found: readonly T[], key: (x: T) => { app: string; head: string }, ticket: string, where: string): T | undefined {
	const cars = new Map<string, T>();
	for (const x of found) { const k = key(x); cars.delete(`${k.app}|${k.head}`); cars.set(`${k.app}|${k.head}`, x); }
	if (cars.size > 1) throw new Error(`sb: car ${ticket} is on ${cars.size} ${where} (${[...cars.values()].map((x) => `app ${key(x).app} head ${key(x).head.slice(0, 12)}`).join(", ")}): give app or head`);
	return found.at(-1);
}

const assembles = (rows: ReturnType<typeof rowsOfSnapshot>["rows"]) => rows.flatMap((r) => {
	const sb = isObject(r.metadata?.sb) ? (r.metadata!.sb as Json) : undefined;
	if (!sb || sb.kind !== "assemble" || !Number.isInteger(sb.round)) return [];
	const removed = isObject(sb.spec) && Array.isArray(sb.spec.removed) ? (sb.spec.removed as Json[]).flatMap((x) => (isObject(x) && typeof x.ticket === "string" ? [x.ticket] : [])) : [];
	return [{ round: sb.round as number, removed }];
});

export async function trainCar(deps: CarToolDeps, params: CarParams, ctx: CarCtx): Promise<{ text: string; details: unknown }> {
	const role = deps.role();
	if (!role) throw new Error("sb: train_car is for a train and for the integrator; this session is neither");
	if (params.state === "restart") {
		if (params.notDeployed !== undefined) throw new Error("sb: restart.notDeployed is not a field");
		if (params.carrier !== undefined) throw new Error("sb: restart.carrier is not a field");
		return restartList(await deps.client.restart());
	}
	const state = params.state;
	if (!(CAR_STATES as readonly string[]).includes(state)) throw new Error(`sb: state "${String(state)}" is not one of ${CAR_STATES.join(", ")}`);
	if (typeof params.car !== "string" || !params.car.trim()) throw new Error("sb: car is the car's first ticket (the first of the slip's tickets:, not its car:, which names the app)");
	const ticket = params.car.trim();
	if (role === "train" && state === "received") throw new Error("sb: a train does not set received: the integrator does, at receipt");
	if (params.head !== undefined && !/^[0-9a-f]{40}$/.test(params.head)) throw new Error("sb: head must be 40 hex, the head: of the car's slip");
	if (params.app !== undefined && !isName(params.app)) throw new Error("sb: app must be the car's app, a path-safe name (the car: of its slip)");
	const fits = (app: string | undefined, head: string | undefined) => (params.app === undefined || app === params.app) && (params.head === undefined || head === params.head);
	const fields: Json = {};
	for (const key of FIELD_KEYS) if (params[key] !== undefined) fields[key] = params[key];
	const evidencePath = (p: string) => isAbsolute(p) ? p : p === "~" || p.startsWith("~/") ? join(deps.home, p.slice(2)) : resolve(ctx.cwd ?? process.cwd(), p);
	if (typeof fields.evidence === "string") fields.evidence = evidencePath(fields.evidence);
	if (isNotDeployed(fields.notDeployed)) fields.notDeployed = { ...fields.notDeployed, evidence: evidencePath(fields.notDeployed.evidence) };
	const bad = validateStateFields(state, fields);
	if (bad.length) throw new Error(bad.join("; "));
	const entries = ctx.sessionManager.getBranch(), { rows } = rowsOfSnapshot(snapshotOfBranch(entries));

	let car: Json, coordinator: string;
	if (role === "main") {
		const project = params.project ?? rows.map((r) => (isObject(r.metadata?.sb) && (r.metadata!.sb as Json).kind === "train" ? (r.metadata!.sb as Json).project : undefined)).find((p) => typeof p === "string");
		// A successor's branch lacks its predecessor's messages. Only the server can supply a checked handover.
		if (!isName(project)) throw new Error("sb: give project (the integrator's project, a path-safe name), or create the train todo first");
		const found = forwardsOf(entries, fieldsOf, await deps.client.read(project)).flatMap((forward) => slipsOf(bodyOf(forward.text)).filter((s) => s.tickets.includes(ticket) && fits(s.fields.car, s.fields.head)).map((slip) => ({ forward, slip })));
		const hit = oneCar(found, (h) => ({ app: h.slip.fields.car ?? "?", head: h.slip.fields.head ?? "?" }), ticket, "forwarded slips");
		if (!hit) throw new Error(`sb: car ${ticket}${params.app || params.head ? " with that app and head" : ""} is on no forwarded slip of this session: a car slip reaches the integrator as the tower's forward, whose header names its sender (fwd-from)`);
		const f = hit.slip.fields, head = f.head, claimed = f.coordinator;
		if (!head || !/^[0-9a-f]{40}$/.test(head) || !f.car || !f.branch || !claimed) throw new Error(`sb: the slip of car ${ticket} needs car:, branch:, head: (40 hex) and coordinator:`);
		if (state === "received" && claimed !== hit.forward.from) throw new Error(coordinatorWord(ticket, claimed, hit.forward.from));
		coordinator = claimed;
		car = { project, app: f.car, head, tickets: hit.slip.tickets, branch: f.branch, coordinator: claimed };
	} else {
		const manifest = deps.manifest(ctx), appOf = (slip: string) => parseSlip(slip).fields.car ?? manifest?.app;
		const listed = manifest?.cars.filter((c) => c.head && (c.ticket === ticket || c.row?.tickets.includes(ticket)) && fits(appOf(c.slip), c.head)) ?? [];
		const mine = oneCar(listed, (c) => ({ app: appOf(c.slip) ?? "?", head: c.head! }), ticket, "cars of this train");
		const found = mine ? { app: appOf(mine.slip), head: mine.head!, slip: parseSlip(mine.slip), tickets: mine.row?.tickets } : await fromBook(deps, ticket, fits);
		const app = found.app, slip = found.slip;
		if (!app) throw new Error(`sb: the slip of car ${ticket} names no app (car:)`);
		const plan = assembles(rows), removes = (round: number) => plan.some((a) => a.round === round && a.removed.includes(ticket));
		if (state === "returned" && !removes(1)) throw new Error(`sb: car ${ticket} is returned from the manifest only when round 1's assemble lists it in spec.removed: create that assemble first`);
		if (state === "dropped") {
			const round = Number(fields.round);
			if (plan.some((a) => a.round <= round && a.removed.includes(ticket))) throw new Error(`sb: car ${ticket} was out of the train before round ${round}`);
			if (!removes(round + 1)) throw new Error(`sb: car ${ticket} is dropped from round ${round} when round ${round + 1}'s assemble lists it in spec.removed: create that assemble first`);
		}
		if (state === "landed" && plan.some((a) => a.removed.includes(ticket))) throw new Error(`sb: car ${ticket} was removed from the train, so it cannot land`);
		coordinator = slip.fields.coordinator ?? "";
		car = { app, head: found.head, tickets: found.tickets ?? slip.tickets, branch: slip.fields.branch ?? "" };
	}
	const answer = await deps.client.set({ state, car, fields });
	const told = answer.coordinator || coordinator;
	// A car the integrator ends (returned at receipt, or any end once its train is gone) has no step of a train waiting for its notice: this session waits, and calls the tower when the server lost it.
	const waiting = role === "main" && state !== "received" && deps.returns !== undefined;
	if (waiting) deps.returns!.add({ state: state as TerminalState, project: String(car.project), app: String(car.app), head: String(car.head), ticket, coordinator: told, at: answer.at, line: answer.notice ?? lineOf(state, ticket, String(car.head), fields) });
	const waits = waiting ? "this session waits for that and calls the tower itself if the sb server loses the notice" : `${state === "received" ? "the train todo" : state === "landed" ? "the land step" : "the assemble that removes it"} waits for that${state === "received" ? " before the manifest goes to the tower" : ""}`;
	const text = `Car ${ticket} is ${state}. sb tells its coordinator (${told}) by session id and confirms the delivery; ${waits}. You send no notice yourself.${answer.clash?.pairs.length ? `\n${clashLine(answer.clash)}` : ''}${answer.unchecked ? ` Received unchecked: ${answer.unchecked}.` : ""}${answer.joined ? ` ${answer.joined}` : ""}${answer.retained ? ` Test-only retake: keep risk.tier ${answer.retained.tier}, set risk.retained to ${answer.retained.head}, and omit bumped.` : answer.bumped ? ` Retake: set risk.tier ${answer.bumped.tier} and risk.bumped ${answer.bumped.train}.` : ""}`;
	return { text, details: { car: ticket, ...answer } };
}

/** `train_car state=restart` (todo #189): the resend list as the server gave it to this session, a list to act on and never a fact. */
function restartList(section: RestartSection | undefined): { text: string; details: unknown } {
	if (!section || section.expired) return { text: section ? `${section.note} Ask the tower for anything still open.` : "No car slip the sb server held before its restart names this session.", details: { restart: section ?? [] } };
	const lines = section.entries.map((e, i) => `${i + 1}. ${e.app} | tickets: ${e.tickets.join(", ")} | head ${e.head} | coordinator ${e.coordinator} | integrator ${e.integrator} (${e.state} ${e.at})${e.held ? ` | not taken back yet: ${e.held}` : ""}`);
	const head = `${section.entries.length + (section.omitted ?? 0)} car slips the sb server held before its restart name you, oldest first. ${section.note}`;
	return { text: [head, ...lines, ...(section.omitted ? [`(+${section.omitted} more)`] : []), "If you are their coordinator, send each slip you coordinate to the tower again in this order, but not one sb takes back itself; nothing in this list is a fact."].join("\n"), details: { restart: section } };
}

/** The notice line when the server's answer carries none: what the coordinator is sent, from the fields given. */
function lineOf(state: CarState, ticket: string, head: string, fields: Json): string {
	try { return noticeText(state, { ticket, head, ...(fields as object) }); } catch { return `${state}: your car ${ticket} (${head.slice(0, 12)})`; }
}

/**
 * A car the train's manifest text has no slip for (a manifest that named its slips by path, train 2026-11-17-q): the cars the sb server holds for this train, those the integrator received for it, by ticket and the app and head given. The server's own
 * checks at `set` stay the authority.
 */
async function fromBook(deps: CarToolDeps, ticket: string, fits: (app: string | undefined, head: string | undefined) => boolean) {
	const train = deps.train();
	if (!train) throw new Error(`sb: car ${ticket} is not in this train's manifest`);
	const all = (await deps.client.read(train.project)).filter((v) => v.file.car.tickets.includes(ticket) && v.file.states.some((s) => s.state === "received" && s.train === train.code) && fits(v.file.app, v.file.car.head));
	// History a restart of the server took back is no car it holds (todo #189).
	const view = oneCar(all.filter((v) => !v.unconfirmed), (v) => ({ app: v.file.app, head: v.file.car.head }), ticket, "cars of this train");
	if (!view) throw new Error(all.length ? unconfirmedWord(ticket) : `sb: car ${ticket} is neither in this train's manifest nor among the cars the sb server holds for train ${train.code}`);
	const f = view.file;
	return { app: f.app, head: f.car.head, tickets: f.car.tickets, slip: { fields: { car: f.app, branch: f.car.branch, head: f.car.head, coordinator: f.coordinator } as Record<string, string>, tickets: f.car.tickets } };
}

const FIRST_LOOK_MS = 3_000;

/** The tool of a train and of the integrator. Registered when the session has joined the net, unless the merge train is off; only `byHand`, who sets cars, carries its text, and any other main finds it by search (its `restart` list). `callTower` is this session's `blocked` call to its tower, for a returned car whose notice the server lost (carwait.ts). */
export function trainCarTool(kit: Kit, guard: () => TrainGuard | undefined, link: ReturnType<typeof carLink>, callTower: (text: string) => Promise<unknown>, byHand: () => boolean) {
	const { pi, s, cfg } = kit, { client } = link;
	const show = () => { if (registered && byHand() && !pi.getActiveTools().includes("train_car")) pi.setActiveTools([...pi.getActiveTools(), "train_car"]); };
	let registered = false, joined = false, stamp: string | undefined;
	// The project's apps.json (the one `hasIntegrationApp` reads: its main checkout's, or the project's above a submodule's folder; appsconfig.ts) is stat'ed at each run's start (docs/specs/2026-12-06-integration-advisor.md B.1): when it moved, `carApp` is read again, and a session whose project turned an app's
	// integration on gets the tool at that run, with no /reload. Turning it off keeps the tool, whose calls `noTrainRefusal` refuses.
	pi.on("before_agent_start", () => {
		if (registered || s.isTower || s.isTrain || s.toolSet?.cars === false) return; // with the merge train off at the session start nothing can register
		const now = appsStamp(cfg.cwd());
		if (now === stamp) return;
		stamp = now;
		if (s.toolSet) s.toolSet.carApp = hasIntegrationApp(cfg.cwd());
		if (joined) add();
	});
	const add = () => {
		// A train always has its cars; any other session only in a project whose apps.json names an app with `integration` (docs/specs/2026-11-23-lite-main.md §4). Whether the merge train is on is read at the session start
		// (`s.toolSet.cars`); `carApp` at the session start and again when apps.json moves (above).
		const set = s.toolSet;
		if (s.isTower || registered || !(set ? set.cars : link.enabled()) || !(s.isTrain || (set ? set.carApp : hasIntegrationApp(cfg.cwd())))) return;
		registered = true;
		link.keepRegistering();
		// The wait for the notices of the cars this session returned: a look soon after each return, then every 15 s while one is still awaited (also after a /reload, which finds the waits of the module before it).
		const watch = createReturnWatch({ session: () => kit.me() || undefined, read: (project) => client.read(project), callTower, now: cfg.now });
		let timer: ReturnType<typeof setTimeout> | undefined, stopped = false;
		const look = (ms: number) => {
			if (stopped || timer || !watch.size()) return;
			timer = setTimeout(() => { timer = undefined; void watch.tick().catch(() => undefined).then(() => look(CHECK_MS)); }, ms);
			timer.unref?.();
		};
		look(FIRST_LOOK_MS);
		// A reload keeps the waits (the module loaded next goes on with them); any other end of the session hands them to the tower, since nobody waits after it.
		pi.on("session_shutdown", async (event) => {
			stopped = true;
			if (timer) clearTimeout(timer);
			if (event.reason !== "reload" && watch.size()) await watch.end().catch(() => undefined);
		});
		const deps: CarToolDeps = {
			role: () => (s.isTrain ? "train" : kit.role() === "main" ? "main" : undefined), train: () => (s.isTrain ? s.train : undefined),
			manifest: (ctx) => guard()?.manifestOf(ctx as never), client, home: process.env.HOME ?? "",
			returns: { add: (wait) => { watch.add(wait); look(FIRST_LOOK_MS); } },
		};
		pi.registerTool({
			name: "train_car", label: "train_car", exposure: "deferred",
			description: "Set a car's fate. sb notifies its coordinator; never send it yourself. Integrator: received with train and departs, or returned with reason. Train (or receiving integrator once gone): returned, dropped with round, reason and evidence, or landed after every required target's deploy-verify passes this round. Disambiguate a ticket with app or head. Startup failed before work? Change no cars. Train: call_tower blocked, reply false twice: cause first, then exactly abort-before-assembly. Original integrator: only once fixed and idle, call_tower shared once with retry-before-assembly: <full old session id> on its own line before the unchanged manifest.",
			parameters: Type.Object({
				car: Type.Optional(Type.String({ description: "The first of the slip's tickets:, not its car: (the app). Every state needs it; restart does not." })),
				state: Type.String({ enum: [...CAR_STATES, "restart"], description: "The state to set, or restart: list the slips naming you that sb held before its last restart (a private resend list, not facts)." }),
				app: Type.Optional(Type.String({ description: "The slip's car:, when the ticket is on two cars." })),
				head: Type.Optional(Type.String({ description: "The slip's head: (40 hex), when the ticket is on two cars." })),
				project: Type.Optional(Type.String({ description: "Integrator only, when no train todo names the project yet." })),
				train: Type.Optional(Type.String({ description: "received: the train's code, YYYY-MM-DD-<letters>." })),
				carrier: Type.Optional(Type.String({ description: "landed, dropped: the train that actually carried this head, when not the receipt's." })),
				departs: Type.Optional(Type.String({ description: "received: the departure conditions in words." })),
				reason: Type.Optional(Type.String({ description: "Why (≤600 characters; quote refusals). landed without a release: in place of version." })),
				round: Type.Optional(Type.Number({ description: "dropped: from which round." })),
				evidence: Type.Optional(Type.String({ description: "dropped: path of the failing log or review finding." })),
				notDeployed: Type.Optional(Type.Object({ steps: Type.Array(Type.Union([Type.Integer({ minimum: 1 }), Type.String({ pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}-[a-z]{1,2}#[1-9][0-9]*$" })])), evidence: Type.String() }, { description: "No release: receiving integrator after train exit only. List all mislabeled step IDs (train#id for collisions) and the evidence file." })),
				version: Type.Optional(Type.String({ description: "landed: exact shipped version read on every target." })),
				commit: Type.Optional(Type.String({ description: "landed: 40-hex commit on the remote base containing the car head." })),
			}),
			execute: async (_id, params, _signal, _update, ctx) => {
				const out = await trainCar(deps, params as CarParams, ctx as unknown as CarCtx);
				return { content: [{ type: "text", text: out.text }], details: out.details };
			},
		});
		show();
	};
	return Object.assign(() => { joined = true; add(); }, { /** A main that became the integrator has it at once. */ show });
}

const CHECK_MS = 15_000;

/** The client of this session and the early registration: the secret is asked for as soon as the session has an id and a pane, before a shell of the model can ask, and again after a server restart (a check every 15 s finds that the server forgot it). Inert without a server link. */
export function carLink(kit: Kit, delays: readonly number[] = [500, 1000, 2000, 5000, 10_000, 30_000], patience: Patience = {}) {
	const { cfg, pi } = kit;
	const call: ServerCall = cfg.server ? callServer(cfg.env, kit.guiDir, patience) : async () => undefined; // a server that says hello late is asked again: without its answer `train_car` and the guard fail a train's step
	const client = createCarClient({ call, session: () => kit.me() || undefined, pane: () => kit.s.at?.paneId });
	let timer: ReturnType<typeof setTimeout> | undefined, stopped = false;
	return {
		client,
		enabled: () => !integrationOff(cfg.env, kit.guiDir) && cfg.server !== null && cfg.server !== undefined,
		/** Asks to register at once and again until it works, quickly at first (the secret is asked for before a shell of the model can ask), then once a minute; once it works it asks the server every 15 s whether it still knows the secret. */
		keepRegistering() {
			stopped = false;
			const attempt = (n: number, ok = false) => {
				timer = setTimeout(() => void client.verify().then((now) => { if (!stopped) attempt(now ? 0 : n + 1, now); }), ok ? CHECK_MS : (delays[Math.min(n, delays.length - 1)] ?? 60_000));
				timer.unref?.();
			};
			attempt(0);
			pi.on("session_shutdown", () => { stopped = true; if (timer) clearTimeout(timer); });
		},
	};
}
