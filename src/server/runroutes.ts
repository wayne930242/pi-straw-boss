import type { Log } from "./log.ts";
import type { Active, Notice, RunsOptions, Svc, Timers } from "./runtypes.ts";
import type { ModelError, ModelErrorClass } from "./modelerror.ts";
import { createModelBreaker } from "./modelbreaker.ts";
import { createFallbackLedger, overCeiling, pinOf } from "./towerfallback.ts";
import type { InfraCause } from "./runinfra.ts";
import type { ModelCall } from "./runkids.ts";

// Which model a tower or head run starts with (docs/how-it-works.md, The model breaker): its own (`towerModel`, `headModel`) while the model breaker lets runs start on that
// provider, else the fallback (`towerFallback`) within its limits, else none: the service waits, its events stay queued, and its card says until when. Runs of teammates'
// devices (ally runs) are not routed: they keep the tower model and their own backoff.
//
// Which provider a reference is on is never read off its text: `openai/gpt-5.5` may be OpenAI's, or an id a gateway lists. Only Pi knows, and a run says so (`heard`). The tower's own model is therefore started
// as it is written, and the breaker counts under the provider this workspace's runs reported for it, or under the reference itself until one did: what Pi makes of a reference may differ between projects.
// Only the fallback is pinned, on the provider it is written with.

type Blocked = NonNullable<Notice["blocked"]>;
const WHY: Record<ModelErrorClass, string> = { usage: "a usage limit", auth: "the login failed or expired", other: "the provider failed" };
const BLOCKED: Record<Blocked, string> = { limit: "its runs for this hour or day are used up", usage: "the Claude usage reading is at the ceiling, missing or stale", held: "its own provider is held too", same: "it is on the same provider", unknown: "Pi has not said which provider the tower's own model is on, so it may be the same one", format: "write it as provider/model-id, so that Pi can use no other provider for it", ledger: "its quota history could not be read or saved" };
const clock = (at: number) => new Date(at).toTimeString().slice(0, 5);
/** The tower card's notice of a hold (the GUI words it by its fields, gui/towermodel.ts). */
export const heldText = (provider: string, kind: ModelErrorClass, fails: number, until: number, fallback?: string, blocked?: Blocked) =>
	`Runs on ${provider} are held: ${fails} in a row failed at their first model call (${WHY[kind]}). The queue is kept; the next try is at ${clock(until)}. A new message from the boss, or /boss tower retry, tries now.${fallback && blocked ? ` The fallback model ${fallback} is not used now: ${BLOCKED[blocked]}.` : ""}`;
export const fallbackText = (fallback: string, provider: string, until: number) => `Runs use the fallback model ${fallback} while ${provider} is held (until ${clock(until)}).`;

export interface RoutesCore {
	o: RunsOptions;
	t: Timers;
	now(): number;
	log: Log;
	services: Map<string, Svc>;
	noticeOf(svc: Svc, n: Omit<Notice, "at">): void;
	isHeadSvc(svc: Svc): boolean;
	bossWasIn(a: Active): boolean;
	poke(svc: Svc): void;
	error(code: string, text: string): void;
}

/**
 * The breaker's key of a reference no run of the workspace reported the provider of: marked, so that it is never taken for a provider id (none has a colon). A written reference is one key for every workspace;
 * Pi's default model, which each project may set, is one for each.
 */
const REFERENCE = "model:", DEFAULT = "default:";
const isReference = (key: string) => key.startsWith(REFERENCE) || key.startsWith(DEFAULT);
/** What the card calls it (gui/towermodel.ts translates the default model's name). */
const nameOf = (key: string) => (key.startsWith(DEFAULT) ? "Pi's default model" : key.startsWith(REFERENCE) ? key.slice(REFERENCE.length) : key);

export function createRunRoutes(c: RoutesCore) {
	const { o, now, log } = c;
	const breaker = createModelBreaker({ now, threshold: () => o.breakAfter?.() ?? 0, timers: () => ({ hold: c.t.modelHold, recheck: c.t.modelRecheck }), stamp: () => o.stamp?.() });
	const ledger = createFallbackLedger(o.fallbackLedger, now);
	let looked = 0;
	/** What the head's notice calls it: a default model with its workspace. */
	const fullName = (key: string) => (key.startsWith(DEFAULT) ? `${nameOf(key)} in workspace ${c.services.get(key.slice(DEFAULT.length))?.ref.record().label ?? key.slice(DEFAULT.length)}` : nameOf(key));
	/** Every service looks again: a hold began, ended or moved. A service still held is held again at its wake; `ended`: the cards' notices of that key's hold go. */
	const pokeAll = (ended?: string) => {
		for (const svc of c.services.values()) {
			if (ended && (svc.modelHold?.key ?? ended) === ended) svc.notices = svc.notices.filter((n) => n.id !== "model" || n.provider !== nameOf(ended));
			svc.modelHold = undefined;
			c.poke(svc);
		}
	};
	const health = (state: "held" | "recovered", key: string, text: string, since: number) => {
		log.line(state === "held" ? "model-hold" : "model-recovered", { provider: nameOf(key) });
		void o.modelHealth?.(state, text, `model-health:${key}:${since}:${state}`).catch((cause: Error) => c.error("model-health", cause.message));
	};
	const hold = (svc: Svc, key: string, kind: ModelErrorClass, fails: number, until: number, fallback?: string, blocked?: Blocked) => {
		const provider = nameOf(key);
		svc.modelHold = { until, key };
		c.noticeOf(svc, { id: "model", level: "warning", kind: "start", text: heldText(provider, kind, fails, until, fallback, blocked), retryAt: until, cause: kind, n: fails, provider, ...(fallback && blocked ? { fallback, blocked } : {}) });
		log.line("run-model-held", { workspace: svc.ref.workspace, provider, kind, retryAt: until, ...(blocked ? { fallback: blocked } : {}) });
	};
	const primaryOf = (svc: Svc) => (c.isHeadSvc(svc) && o.headModel ? o.headModel() : o.model());
	/** The provider the latest run of each reference reported in each service's workspace ("" for Pi's default model). Memory only, as the breaker is. */
	const reported = new WeakMap<Svc, Map<string, string>>();
	const keyOf = (svc: Svc, model = "") => reported.get(svc)?.get(model) ?? (model ? REFERENCE + model : DEFAULT + svc.ref.workspace);
	const learn = (svc: Svc, model = "", provider: string) => void (reported.get(svc) ?? (reported.set(svc, new Map()), reported.get(svc)!)).set(model, provider);
	const holdOf = (key: string) => breaker.holds().find((h) => h.provider === key)?.hold;
	const recovered = (key: string, since: number) => health("recovered", key, `Tower and head runs on ${fullName(key)} work again: a run's model call got through.`, since);
	/** The service waits for no hold: its card's notice goes, and its next wake decides again (`take`). */
	const clear = (svc: Svc) => ((svc.modelHold = undefined), (svc.notices = svc.notices.filter((n) => n.id !== "model")));
	const passed = (key: string) => {
		const since = holdOf(key)?.since;
		if (!breaker.ok(key).recovered) return;
		recovered(key, since ?? now());
		pokeAll(key);
	};
	/**
	 * The run's last model call: what its last poll said, or its child's stream when that is newer or the poll said nothing. A run in a pane has its polls alone; an older run extension says no class or provider,
	 * and those come off the stream too.
	 */
	const lastCall = (a: Active): ModelCall => {
		const kid = a.headless ? o.kids?.modelCall(a.rec.id) : undefined;
		if (a.modelFailed === undefined || (kid && !kid.polled)) return kid ?? { failed: false };
		const error = a.modelFailed ? a.modelError ?? kid?.error : undefined, provider = a.modelProvider ?? kid?.provider;
		return { failed: a.modelFailed, ...(error ? { error } : {}), ...(provider ? { provider } : {}) };
	};
	/**
	 * The run said which provider Pi used: it is counted there from now on, with what was counted under the reference. A run that said nothing follows a probe of its own that another run's word moved. A pinned
	 * fallback teaches nothing of the reference unpinned.
	 */
	const heard = (a: Active, provider?: string) => {
		const r = a.route;
		if (!r) return;
		// Its first word is what the reference resolved to; one that differs later is a model switched inside the run.
		if (provider && !r.pin && !r.told) learn(a.svc, r.model, provider);
		const was = r.key, late = !r.told, probed = breaker.probing(a.rec.id);
		if (provider) (r.key = provider), (r.told = true);
		else if (probed) r.key = probed;
		if (r.key === was || !provider) return;
		if (isReference(was)) {
			const since = holdOf(was)?.since;
			if (breaker.merge(was, r.key)) {
				if (since !== undefined && !holdOf(r.key)) recovered(was, since); // the provider had answered since
				pokeAll(was);
			}
		}
		if (probed && probed !== r.key && breaker.release(probed, a.rec.id)) pokeAll();
		if (r.ok && late) passed(r.key); // its call got through before it said where
	};
	/** A call of the run reached the server: its model works. A hold of its provider ends (one notice). */
	const reached = (a: Active) => {
		if (!a.route || a.route.ok) return;
		heard(a, lastCall(a).provider);
		a.route.ok = true;
		passed(a.route.key);
	};
	return {
		on: breaker.on,
		lastCall,
		heard,
		/**
		 * The model a run of `svc` starts with now, taking the probe of a provider whose hold ended and a place of the fallback's count; undefined while it may start on none: the
		 * service waits (`modelHold`, the wake) and its card says so. Called at the start of a wake, before anything else is taken for the run.
		 */
		take(a: Active): boolean {
			const { svc, rec: { id: run } } = a;
			const head = c.isHeadSvc(svc), primary = primaryOf(svc), key = keyOf(svc, primary), g = breaker.gate(key, run);
			if (g.open) {
				a.route = { ...(primary ? { model: primary } : {}), key };
				clear(svc);
				return true;
			}
			const fb = o.fallback?.(), model = fb && (head ? fb.headModel ?? fb.model : fb.model);
			let until = g.until, blocked: Blocked | undefined;
			if (fb && model) {
				const fp = pinOf(model);
				if (!fp) blocked = "format";
				else if (isReference(key)) blocked = "unknown"; // it may be the provider that is held: the wait is safe, a guess is not
				else if (fp === key) blocked = "same";
				else {
					const fg = breaker.gate(fp), free = ledger.freeAt(fb.perHour, fb.perDay);
					if (!fg.open) (blocked = "held"), (until = Math.min(until, fg.until));
					else if (!ledger.trusted()) blocked = "ledger";
					else if (free > now()) (blocked = "limit"), (until = Math.min(until, free));
					else if (overCeiling(fb.usageCeiling, o.usage?.(), now())) blocked = "usage";
					else if (!ledger.add(run)) blocked = "ledger";
					else {
						a.route = { model, key: fp, pin: fp };
						breaker.gate(fp, run); // takes the probe when its own hold has ended
						svc.modelHold = undefined;
						c.noticeOf(svc, { id: "model", level: "info", kind: "start", text: fallbackText(model, key, g.until), retryAt: g.until, cause: g.hold.kind, n: g.hold.fails, provider: key, fallback: model });
						log.line("run-fallback", { workspace: svc.ref.workspace, run, provider: key, model, n: ledger.count() });
						return true;
					}
				}
			}
			hold(svc, key, g.hold.kind, g.hold.fails, until, model, blocked);
			return false;
		},
		/** A run that never started pi (its settings check or seat refused it): its probe and its place in the fallback's count go back. */
		drop(a: Active) {
			if (!a.route) return;
			heard(a); // its probe may have moved
			const { pin, key } = a.route;
			a.route = undefined;
			if (pin) a.svc.notices = a.svc.notices.filter((n) => n.id !== "model" || n.level !== "info");
			const released = breaker.release(key, a.rec.id), refunded = pin && ledger.drop(a.rec.id);
			if (released || refunded) pokeAll();
		},
		reached,
		/**
		 * The end of a routed run, before its events are settled: a failure at its model call counts against its provider (`cause` model), a run that reached the server counted
		 * already, any other end gives back a probe it held. True when the breaker holds the provider now and so owns this failure: no backoff, no crash, the events kept.
		 */
		ended(a: Active, cause: InfraCause | undefined, error: ModelError | undefined): boolean {
			if (!a.route || a.rec.kind !== "local") return false;
			const { key } = a.route, provider = fullName(key);
			if (cause === "model") {
				const r = breaker.failed(key, a.rec.id, error ?? { kind: "other" });
				if (!r.held || !r.hold) return false;
				log.line("run-model-hold", { workspace: a.rec.workspace, run: a.rec.id, provider: nameOf(key), kind: r.hold.kind, n: r.hold.fails, retryAt: r.hold.until });
				if (r.tripped) {
					const m = o.fallback?.()?.model, fp = pinOf(m), fb = fp && fp !== key && !isReference(key) ? m : undefined;
					health("held", key, `Tower and head runs on ${provider} are held: ${r.hold.fails} in a row failed at their first model call (${WHY[r.hold.kind]}). Their events stay queued; runs on it try again at ${clock(r.hold.until)}${fb ? `, and use ${fb} meanwhile within its limits` : ""}.`, r.hold.since);
				}
				pokeAll();
				return true;
			}
			if ((a.reached ?? 0) > 0) reached(a);
			else if (breaker.release(key, a.rec.id)) pokeAll();
			return false;
		},
		/** Whether the run ends now: the breaker is on, it is a tower or head run the boss is not in, it is idle, and its model call failed before any call of it reached the server. */
		fastFail(a: Active, idle: boolean, failed: boolean): boolean {
			return breaker.on() && idle && failed && a.rec.kind === "local" && a.reached === 0 && !a.localToolUsed && a.boss === undefined && !c.bossWasIn(a) && a.terminating === undefined && a.closing === undefined;
		},
		/** The boss wrote to the tower, or pressed Retry: a hold of the provider its runs use now ends, whatever it waited for goes, and its next wake decides again: the run it starts is the probe. */
		lift(svc: Svc) {
			const waited = svc.modelHold !== undefined;
			if (breaker.lift(keyOf(svc, primaryOf(svc))) || waited) log.line("model-lift", { workspace: svc.ref.workspace });
			clear(svc);
		},
		/**
		 * At a held service's wake: it waits no longer when the breaker is off, its model has changed to one of another provider, or that provider is held no more. And at most every 10 s, a login hold whose stamp
		 * moved ends now, and every service looks again.
		 */
		refresh(svc: Svc) {
			const key = keyOf(svc, primaryOf(svc));
			if (!breaker.on() || svc.modelHold?.key !== key || breaker.gate(key).open) clear(svc);
			if (now() - looked < 10_000) return;
			looked = now();
			if (breaker.lapsed()) pokeAll();
		},
		holds: () => breaker.holds(),
	};
}
export type RunRoutes = ReturnType<typeof createRunRoutes>;
