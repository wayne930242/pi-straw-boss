import { randomBytes } from "node:crypto";
import type { Setter } from "../train/cars.ts";
import { FORWARD_KEEP_MS as KEEP_MS } from "./carkeep.ts";
import { type BookDeps, type Look, type TrainRecord, refusal } from "./carcontext.ts";
import { iso } from "./phrase.ts";
import { sameBegan } from "../procs/proc.ts";
import { sameLater } from "../startof.ts";

interface Registration { session: string; pid: number; started: string; birth?: string | undefined; pane: string; at: number; /** The value the process made for its request (traincar.ts): only it can ask for this registration again. */ request?: string | undefined }
const text = (v: unknown, max: number): v is string => typeof v === "string" && v.trim() !== "" && v.length <= max;

const REQUEST = /^[0-9a-f]{64}$/;

type TrainOf = (project: string, code: string) => TrainRecord | undefined;

export class CarRegistration {
	private readonly regs = new Map<string, Registration>();
	private readonly bySession = new Map<string, string>();
	private readonly d: BookDeps;
	private readonly since: number;
	private readonly trainOf: TrainOf;

	constructor(d: BookDeps, since: number, trainOf: TrainOf) { this.d = d; this.since = since; this.trainOf = trainOf; }

	/**
	 * Hands the pi process its secret, once. The session must be live, in a pane Herdr knows, and `pid` one of that pane's foreground processes with the birth (Linux, procs/birth.ts) or the start time the server reads for it. A registration whose process still runs in the pane is not replaced
	 * (by that process or by another); a pi that started again (a new pid) replaces the old one. A repeat with the `request` value of the registration, from its pid and pane, is the pi whose answer was lost (a server that lagged past the
	 * client's wait, train 2026-12-31-iq): it gets the same registration, never a new one, and without that value the refusal stands. This proves nothing about who asks (the caller can name all of it); see the trust model in carbook.ts.
	 */
	async register(req: { session: unknown; pid: unknown; started?: unknown; birth?: unknown; pane: unknown; request?: unknown }): Promise<{ secret: string }> {
		const session = req.session, pid = req.pid, pane = req.pane;
		if (!text(session, 128) || !Number.isSafeInteger(pid) || (pid as number) <= 1 || !text(pane, 64)) throw refusal("sb: cars-register needs the session id, the pid of the pi and its pane");
		if (!text(req.started, 128)) throw refusal("sb: cars-register needs the start time of the pi process (started)");
		const started = req.started, request = typeof req.request === "string" && REQUEST.test(req.request) ? req.request : undefined, said = text(req.birth, 64) ? req.birth : undefined;
		const look = await this.d.look(session);
		if (!look) throw refusal(`sb: session ${session} is not live on the net, so it cannot register`);
		if (look.pane !== pane) throw refusal(`sb: session ${session} does not run in pane ${pane}`);
		if (!look.foreground.includes(pid as number)) throw refusal(`sb: pid ${pid} is not a foreground process of pane ${pane}; only the pi of the pane registers`);
		const real = await this.d.startOf(pid as number);
		if (real === undefined) throw refusal(`sb: the start time of pid ${pid} cannot be read, so it cannot register`);
		const birth = this.d.birthOf?.(pid as number);
		if (sameBegan({ started, birth: said }, { started: real, birth }) === false) throw refusal(said && birth ? `sb: pid ${pid} is not the process that asks (its birth is ${birth}, not ${said})` : `sb: pid ${pid} started at ${real}, not ${started}`);
		const again = (): { secret: string } | undefined => {
			const secret = this.bySession.get(session), reg = secret ? this.regs.get(secret) : undefined;
			return reg && request && reg.request === request && reg.pid === pid && reg.pane === pane && sameBegan(reg, { started: real, birth }) !== false ? { secret: secret! } : undefined;
		};
		const repeat = again();
		if (repeat) return repeat;
		const known = this.bySession.get(session), old = known ? this.regs.get(known) : undefined;
		const oldRuns = Boolean(old && look.foreground.includes(old.pid) && (await sameLater(old, { startedLater: async (n) => this.d.startOf(n), birthOf: this.d.birthOf ?? (() => undefined) })));
		const meanwhile = again();
		if (meanwhile) return meanwhile;
		// The read of the old start time is the one wait between the check and the replace: a registration of the same session that landed meanwhile is not overwritten.
		if (this.bySession.get(session) !== known) throw refusal(`sb: session ${session} registered meanwhile; try again`);
		if (old && oldRuns) throw refusal(`sb: session ${session} is already registered to a live process (pid ${old.pid}); a registration is not replaced while that process runs`);
		if (known) this.regs.delete(known);
		const secret = this.d.secret?.() ?? randomBytes(32).toString("hex");
		this.regs.set(secret, { session, pid: pid as number, started: real, birth, pane, at: this.d.now(), request });
		this.bySession.set(session, secret);
		this.d.log?.("cars-register", { session: session.slice(0, 40), pid: pid as number, pane });
		return { secret };
	}
	/** Whether the server holds this secret (a pi asks, to register again after a restart). */
	check(secret: unknown): boolean { return typeof secret === "string" && this.regs.has(secret); }
	/** Whether a session has registered in this server's life: a train that has, runs (carjoin.ts `forming`). */
	registered(session: string): boolean { return this.bySession.has(session); }

	/**
	 * The session a secret is, when it is the registration of a live process of a main or a train (`who`), else why not: a ward's add, list and stop ask it (watchesops.ts, docs/how-it-works.md#ward-a-plain-pane). Defense in depth, not proof,
	 * as above: a process of the same user can read another's memory.
	 */
	async sessionOf(secret: unknown): Promise<{ session: string; role: "main" | "train"; workspace?: string } | string> {
		if (!this.check(secret)) return "sb: this request is not from a registered session: use the main's own pi session";
		try { const { setter } = await this.who(secret); return { session: setter.session, role: setter.role as "main" | "train", workspace: setter.workspace }; } catch (error) { return (error as Error).message; }
	}
	/** Who a secret is: the registration, checked against what Herdr and the broker say now. */
	async who(secret: unknown): Promise<{ reg: Registration; setter: Setter; look: Look; train?: { project: string; code: string } }> {
		const unregistered = "sb: this request is not from a registered session: a car state is set from the pi session itself with the train_car tool";
		if (typeof secret !== "string") throw refusal(unregistered);
		const reg = this.regs.get(secret);
		if (!reg) throw refusal(unregistered);
		let look = await this.d.look(reg.session);
		// During a broker reconnect a live pi can be missing from the list. An empty process-info is also inconclusive. Re-read once, never on evidence of a different pane or process.
		if (!look || (look.pane === reg.pane && !look.foreground.length)) look = await this.d.look(reg.session);
		const deny = (leg: string, message: string) => {
			this.d.log?.("cars-identity-refused", { session: reg.session.slice(0, 40), pid: reg.pid, pane: reg.pane, seenPane: look?.pane ?? "none", foreground: look?.foreground.slice(0, 12).join(",") || "none", leg });
			return refusal(`sb: ${message}`);
		};
		const changed = `session ${reg.session} is not the process that registered (it ended or moved)`;
		if (!look) throw deny("not-located", `cannot locate registered session ${reg.session} on the net in a Herdr pane; try again in a minute`);
		if (look.pane !== reg.pane) throw deny("pane", changed);
		if (!look.foreground.length) throw deny("no-foreground", `cannot verify the foreground of pane ${reg.pane} for session ${reg.session}; try again in a minute`);
		if (!look.foreground.includes(reg.pid)) throw deny("pid", changed);
		const birth = reg.birth && this.d.birthOf?.(reg.pid), started = birth ? undefined : (await this.d.startOf(reg.pid)) ?? await this.d.pendingStart?.(reg.pid);
		if (this.regs.get(secret) !== reg) throw refusal(unregistered);
		if (!birth && started === undefined) throw deny("no-start", `cannot verify when pid ${reg.pid} started; try again in a minute`);
		if (!sameBegan(reg, { started, birth })) throw deny("start", changed);
		const role = look.role === "train" ? "train" : look.role === "main" ? "main" : undefined;
		if (!role) throw refusal(`sb: session ${look.name} is neither a train nor a main (its role is ${look.role ?? "none"})`);
		if (role === "train" && !look.train) throw refusal(`sb: session ${look.name} is a train with no train token`);
		// A pane token is Herdr state any process of the user can write: the train is the session this server opened for that code, not the one whose pane says so.
		if (role === "train" && this.trainOf(look.train!.project, look.train!.code)?.session !== reg.session) throw refusal(`sb: this server did not open train ${look.train!.code} of project ${look.train!.project} for session ${reg.session}${this.d.store && this.d.now() - this.since < KEEP_MS ? `. The sb server started at ${iso(this.since)} and holds no train's open from before that: it takes this train back, with this session and no new tab, once its integrator asks the tower to open train ${look.train!.code} again on the same manifest (the same base and cars) while this session runs in this pane; tell the tower (call_tower why=blocked) quoting this refusal. A train taken back is checked against the base and remote its open read, as its ledger row keeps them` : ""}`);
		return { reg, setter: { role, name: look.name, session: reg.session, ...(look.workspace ? { workspace: look.workspace } : {}) }, look, ...(look.train ? { train: look.train } : {}) };
	}
}
