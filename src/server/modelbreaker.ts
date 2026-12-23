import { modelErrorOf, type ModelError, type ModelErrorClass } from "./modelerror.ts";

// The model breaker (docs/how-it-works.md, The model breaker). A provider that refuses every call (a usage limit, an expired login) fails each tower and head run at its first model call, and
// pool notices, intercoms and returned events wake the next run for ever, each tower backing off on its own. The breaker counts such failures per provider across every tower and the head, and
// after `threshold` in a row holds new runs on that provider: no run starts on it until the hold ends, and then one run probes it. A run whose call reaches the server shows the provider works
// again. Memory only: a server restart starts the count over. A key here is a provider id, or a model reference no run has reported the provider of yet (runroutes.ts).

export interface BreakerTimers {
	/** A usage limit with no reset in its text holds this long (twice as long after a probe failed); any other failure half as long, doubled after each failed probe up to twice it. */
	hold: number;
	/** A failed login is looked at again this often (and sooner when pi's auth.json or sb's config.json changed: at a held service's next look, runstart.ts). */
	recheck: number;
}
export interface Hold {
	/** When the provider was first held: a probe that fails holds it again under the same start. */
	since: number;
	until: number;
	kind: ModelErrorClass;
	/** How many holds in a row: the first, then one more for each probe that failed. */
	holds: number;
	/** The failures in a row that led to it, the probes' included. */
	fails: number;
	/** `stamp()` when the hold began: a different stamp ends it early. */
	stamp?: string;
	/** The run that probes the provider now. */
	probe?: string;
}
export type Gate = { open: true; probe?: true } | { open: false; until: number; hold: Hold };

/** When a hold of the `holds`th time in a row for this failure ends. */
export function holdUntil(e: ModelError, holds: number, now: number, t: BreakerTimers): number {
	if (e.kind === "auth") return now + t.recheck;
	if (e.kind === "usage") return modelErrorOf(e, now)?.resetAt ?? now + t.hold * (holds > 1 ? 2 : 1);
	return now + Math.min(t.hold * 2, (t.hold / 2) * 2 ** (holds - 1));
}

export interface BreakerOptions {
	now(): number;
	/** Failures in a row that hold a provider; 0 turns the breaker off (every gate open, nothing counted). */
	threshold(): number;
	timers(): BreakerTimers;
	/** What a login or a config change moves (pi's auth.json and sb's config.json, by their stat): read when a hold begins and when a gate is asked. */
	stamp(): string | undefined;
}

export function createModelBreaker(o: BreakerOptions) {
	/** `fails`: when each failure since the last call that got through came; `ok`: when that call did. */
	const providers = new Map<string, { fails: number[]; ok: number; hold?: Hold }>();
	const entry = (p: string) => providers.get(p) ?? (providers.set(p, { fails: [], ok: 0 }), providers.get(p)!);
	/** The hold ends now when the stamp moved since it began (a new login, a config edit), unless a probe is out. */
	const lapse = (h: Hold, now: number) => {
		if (!h.probe && h.until > now && h.stamp !== undefined && o.stamp() !== h.stamp) return void (h.until = now);
	};
	/** While a probe is out, the others look again this soon (the probe's end wakes them anyway). */
	const probeWait = () => Math.min(60_000, o.timers().hold);
	return {
		on: () => o.threshold() > 0,
		/** Whether a run may start on the provider now; with `run`, a hold that has ended gives that run the probe (the others wait for its end). */
		gate(provider: string, run?: string): Gate {
			const h = o.threshold() > 0 ? providers.get(provider)?.hold : undefined;
			if (!h) return { open: true };
			const now = o.now();
			lapse(h, now);
			if (h.probe) return { open: false, until: Math.max(h.until, now + probeWait()), hold: h };
			if (now < h.until) return { open: false, until: h.until, hold: h };
			if (run) h.probe = run;
			return { open: true, probe: true };
		},
		/**
		 * A run on the provider failed at its model call before any call of it reached the server (runinfra.ts `model`): one more in a row. At the threshold the provider is held
		 * (`tripped`: the one notice of this hold); the probe's failure holds it again, longer, without a second notice. `held`: the provider is held now, so the breaker owns this
		 * failure and it neither backs the tower off nor counts as a crash.
		 */
		failed(provider: string, run: string, e: ModelError): { held: boolean; tripped: boolean; hold?: Hold } {
			if (o.threshold() <= 0) return { held: false, tripped: false };
			const p = entry(provider), now = o.now(), h = p.hold;
			p.fails.push(now);
			if (h && (h.probe === run || (!h.probe && now >= h.until))) {
				p.hold = { since: h.since, until: holdUntil(e, h.holds + 1, now, o.timers()), kind: e.kind, holds: h.holds + 1, fails: p.fails.length, ...stampOf(e.kind) };
				return { held: true, tripped: false, hold: p.hold };
			}
			if (h) return (h.fails = p.fails.length), { held: true, tripped: false, hold: h };
			if (p.fails.length < o.threshold()) return { held: false, tripped: false };
			p.hold = { since: now, until: holdUntil(e, 1, now, o.timers()), kind: e.kind, holds: 1, fails: p.fails.length, ...stampOf(e.kind) };
			return { held: true, tripped: true, hold: p.hold };
		},
		/** A call of a run on the provider reached the server: its model answers. The count starts over and a hold ends (`recovered`: once per hold). */
		ok(provider: string): { recovered: boolean } {
			const p = entry(provider);
			(p.fails = []), (p.ok = o.now());
			const recovered = p.hold !== undefined;
			p.hold = undefined;
			return { recovered };
		},
		/**
		 * A run said which provider the reference `from` is on: what was counted there is the provider's. Failures from before the last call that got through on either are over, and so is a hold
		 * all of whose failures are; of two holds the one that ends later stands, and a probe goes along. True when `from` had a hold.
		 */
		merge(from: string, to: string): boolean {
			const f = providers.get(from);
			if (!f) return false;
			providers.delete(from);
			const t = entry(to), ok = Math.max(t.ok, f.ok);
			(t.fails = [...t.fails, ...f.fails].filter((at) => at >= ok)), (t.ok = ok);
			if (!f.hold) return false;
			if (f.fails.every((at) => at < ok)) return true;
			if (!t.hold || f.hold.until > t.hold.until) t.hold = { ...f.hold, ...(t.hold?.probe ? { probe: t.hold.probe } : {}), since: Math.min(f.hold.since, t.hold?.since ?? Infinity) };
			return true;
		},
		/** The key whose probe the run has: another run's word may have moved it (`merge`). */
		probing: (run: string): string | undefined => [...providers].find(([, p]) => p.hold?.probe === run)?.[0],
		/** A run that had the probe ended with nothing said of its model (it never claimed, it idled): the next start probes. True when it had it. */
		release(provider: string, run: string): boolean {
			const h = providers.get(provider)?.hold;
			if (h?.probe !== run) return false;
			h.probe = undefined;
			return true;
		},
		/** The boss's word or Retry: the hold ends now, and the next start probes. True when one was held. */
		lift(provider: string): boolean {
			const h = providers.get(provider)?.hold;
			if (!h || h.probe || h.until <= o.now()) return false;
			h.until = o.now();
			return true;
		},
		/** Whether a hold ended early because the stamp moved (asked at each wake and, throttled, at each event). */
		lapsed(): boolean {
			let moved = false;
			const now = o.now();
			for (const p of providers.values()) if (p.hold && p.hold.until > now) (lapse(p.hold, now), (moved ||= p.hold.until <= now));
			return moved;
		},
		holds: () => [...providers].flatMap(([provider, p]) => (p.hold ? [{ provider, hold: p.hold }] : [])),
	};
	function stampOf(kind: ModelErrorClass): { stamp?: string } {
		const s = kind === "auth" ? o.stamp() : undefined;
		return s === undefined ? {} : { stamp: s };
	}
}
export type ModelBreaker = ReturnType<typeof createModelBreaker>;
