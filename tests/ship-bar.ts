import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { questions } from "../src/ship/allow.ts";
import type { ShipEvent } from "../src/ship/events.ts";
import { EMPTY, fold, foldAll, type State, tested } from "../src/ship/fold.ts";
import { covers, rank } from "../src/ship/targets.ts";
import { met } from "./ship-judge.ts";
import { git, MIN, type ShipWorld } from "./ship-world.ts";

// The judge of the targets for the random runs (docs/specs/2027-01-01-ship-registry.md, "Invariants" 1, 4, 7 to 10): what goes where, over what, and with whose yes. ship-deploy-random.test.ts and ship-both-run.ts ask it.

export const READ = ': read $SHIP_TARGET; test ! -e "$HOME/$SHIP_TARGET.down" && cat "$HOME/$SHIP_TARGET"', isDeploy = (c: string) => c.startsWith("deploy"), settings = (two: string, { gate, after }: { gate: string[]; after: string | undefined } = { gate: ["true"], after: "one" }) => JSON.stringify({ gate, targets: { one: { deploy: "deploy $SHIP_TARGET", read: READ }, two: { deploy: two, read: READ, ...(after ? { after } : {}) }, cust: { deploy: "deploy $SHIP_TARGET", read: READ, ask: true } } });

/**
 * The bar: no version goes over what sb did not put there, unless he said go after sb told him of it. This judge knows the world and no record: what stands on each target and who put it there, what the target answered, what sb sent, and each go.
 * What it forgives: a commit that the version holds, and what the target never answered although it was asked in time. And no hold says that somebody changed a target by hand unless somebody put that very commit there.
 */
export class Bar {
	readonly broken: string[] = []; /** The event before the first of them. */ n = 0;
	/** The cuts that deploys made, each with its version's commit. */ readonly cuts = new Map<string, string>();
	readonly #hands = new Map<string, string[]>();
	readonly #on = new Map<string, { text: string; hand: boolean; said?: true; let?: true }>();
	readonly #at = new Map<string, { /** Since the last command or go: */ down: number; proven: boolean; /** When it last answered. */ answered: number; /** Messages before this one are about something else. */ from: number; let: boolean }>();
	/** Every command that began; one that said "not now" is taken out again. */
	#runs: { key: string; to: string; undo: boolean; before?: string | undefined; /** `before` is a fix somebody put there, and sb read it. */ fix?: boolean | undefined; over?: true }[] = [];
	readonly #holds = new Map<string, boolean>(); readonly #commits = new Set<string>();
	readonly world: () => ShipWorld;
	constructor(world: () => ShipWorld) { this.world = world; }
	#of(key: string) { let x = this.#at.get(key); if (!x) this.#at.set(key, (x = { down: 0, proven: false, answered: -Infinity, from: 0, let: false })); return x; }
	holds(commit: string, other: string): boolean {
		const key = `${commit}/${other}`;
		if (!this.#holds.has(key)) try { git(this.world().root, "merge-base", "--is-ancestor", other, commit); this.#holds.set(key, true); } catch { this.#holds.set(key, false); }
		return this.#holds.get(key)!;
	}
	put(key: string, text: string, hand = true): void { writeFileSync(join(this.world().dir, key), `${text}\n`); this.#on.set(key, { text, hand }); if (hand) this.#hands.set(key, [...this.#hands.get(key) ?? [], text]); }
	byHand = (key: string, commit = ""): boolean => this.#hands.get(key)?.some((text) => text.startsWith(commit)) ?? false;
	/** The target was asked: `out` where it answered, else it failed or said "not now". */
	asked(key: string, out: string | undefined, down: boolean): void {
		const x = this.#of(key), on = this.#on.get(key);
		if (out === undefined) { if (down) x.proven = ++x.down >= 2; return; }
		Object.assign(x, { down: 0, proven: true, answered: this.world().now });
		if (!on || out.trim().length < 7 || !on.text.startsWith(out.trim())) return;
		on.said = true;
		if (this.#commit(on.text)) Object.assign(x, { let: false, from: this.world().told.length });
	}
	#commit(text: string): boolean { try { if (!this.#commits.has(text) && git(this.world().root, "rev-parse", "-q", "--verify", `${text}^{commit}`) === text) this.#commits.add(text); } catch { /* words */ } return this.#commits.has(text); }
	/** He paused it: he may put something else there now, so what he was told and let go before is over. */
	pause(key: string): void { Object.assign(this.#of(key), { let: false, from: this.world().told.length }); delete this.#on.get(key)?.let; }
	/** He, or the lead, said go. It is one for what is there if the last stop he was told of was for that, and it did not only end his own pause. */
	go(key: string, his: boolean): void {
		const x = this.#of(key), on = this.#on.get(key);
		Object.assign(x, { down: 0, proven: false });
		if (his || !this.world().told.slice(x.from).findLast((m) => m.text.includes(`to ${key} are held`))?.text.includes("names no commit")) return;
		met("a go for what is there");
		x.let = true;
		if (on && !this.#commit(on.text)) on.let = true;
	}
	/** A command begins: this is where it would go over something. */
	starts(key: string, to: string, undo: boolean): void {
		const x = this.#of(key), on = this.#on.get(key), { now, state } = this.world(), last = this.#runs.findLast((r) => r.key === key && !r.undo), what = `${undo ? "an undo" : "a deploy"} of ${to.slice(0, 7)} on ${key}`;
		const fault = (text: string) => { this.n ||= state.n; this.broken.push(`${what} ${text}`); };
		if (!x.proven) fault("without a read before it");
		if (undo && last?.fix && !this.holds(to, last.before!)) fault(`drops ${last.before!.slice(0, 12)}, which was read there before`);
		if (on?.hand && !on.let && !x.let && !(undo && (on.text === last?.to || on.text === last?.before))) {
			const unseen = !on.said && (x.down >= 2 || now - x.answered <= MIN);
			if (!(this.#commit(on.text) && this.holds(to, on.text)) && !unseen) fault(`went over ${on.text.slice(0, 12)}, which ${on.said ? "was read there" : "nobody looked for"}, and no go was given for it`);
		}
		Object.assign(x, { down: 0, proven: false });
		this.#runs.push({ key, to, undo, before: on?.text, fix: on?.hand && on.said && this.#commit(on.text) && !state.versions.some((v) => v.commit === on.text) });
	}
	/** It is over. `ran`: it did not say "not now". */
	ends(key: string, ran: boolean): void {
		const run = this.#runs.findLast((r) => r.key === key && !r.over)!;
		if (!ran) { this.#runs = this.#runs.filter((r) => r !== run); return; }
		run.over = true;
		Object.assign(this.#of(key), { let: false, from: this.world().told.length });
	}
	text = (key: string): string | undefined => this.#on.get(key)?.text;
}

/** The events before one, each on a line. */
export const last = (world: ShipWorld, n: number): string => world.events.filter((e) => e.n <= n).slice(-30).map(({ v: _v, by, ...e }) => JSON.stringify(e).replace(/[0-9a-f]{40}/g, (c) => c.slice(0, 7)).slice(0, 220) + ` ${by}`).join("\n");
export function checkTargets(world: ShipWorld, bar: Bar, where: string): void {
	let s: State = EMPTY;
	const open = new Map<string, string>(), read = new Map<string, number>(), broken = new Map<string, Set<string>>(), holds = (commit: string, other: string) => bar.holds(commit, other);
	for (const e of world.events) {
		if (e.ev === "run" && ["deploy", "undo", "readback"].includes(e.kind)) {
			const p = s.targets![e.of]!, v = s.versions.findLast((x) => x.commit === e.head);
			assert.notEqual(e.of, "cust", `8: something ran on a target that asks him, ${where}`);
			assert.equal(open.get(e.of), undefined, `1: two commands on ${e.of}, ${where}`);
			open.set(e.of, e.run);
			if (e.kind === "readback") { read.set(e.of, e.n); s = fold(s, e); continue; }
			assert.notEqual(s.holds[e.of]?.by, "boss", `${e.kind} during his pause, ${where}`);
			if (e.kind === "deploy") {
				const after = s.settings!.targets[e.of]!.after;
				assert.equal(e.step, p.allowed, `8: a command he did not allow, ${where}`);
				assert.equal(after, p.allowedAfter, `8: an order he did not allow, ${where}`);
				assert.ok(v && !v.unchecked && rank(v.version) > rank(p.upto), `an older one over a newer one, ${where}`);
				assert.ok(read.get(e.of)! > v.n, `a read from before its merge, ${where}`);
				const on: { commit: string; version?: string; failed?: string } | undefined = p.there?.commit && p.there.commit !== p.now?.commit ? { commit: p.there.commit } : p.now, there = on && (s.versions.find((x) => x.version === (on.version ?? on.failed))?.commit ?? on.commit);
				if (there && p.there?.said === undefined) assert.ok(holds(e.head, there), `7: it lacks what runs there, ${where}`);
				const passed = s.versions.filter((x) => x.alone && holds(e.head, x.commit) && (!there || holds(x.commit, there)) && rank(x.version) > rank(p.upto) && rank(x.version) < rank(v.version) && !p.failed.some((f) => f.version === x.version));
				// One that nobody tested may go nowhere itself: the first tested one after it carries it, and nothing else with it.
				for (const x of passed) assert.ok(p.bar !== undefined || (x.unchecked && !s.versions.some((y) => !y.unchecked && rank(y.version) > rank(x.version) && rank(y.version) < rank(v.version))), `7: ${x.version} was passed without need, ${where}`);
				if (after) assert.ok(holds(s.targets!.one!.now!.commit, e.head) && covers(s.targets!.one!, v.version), `not live on the one before, ${where}`);
			} else {
				assert.equal(e.step, p.tries!.command, `an undo by another command, ${where}`);
			}
		}
		if (e.ev === "end") for (const [key, run] of open) if (run === e.run) open.delete(key);
		if (e.ev === "hold" && e.why.is === "by-hand") assert.ok(bar.byHand(e.on, e.why.raw?.slice(0, 7)), `${e.on} is held for a change by hand, and nobody made one: ${e.why.raw}, ${where}`);
		if (e.ev === "failed") { const to = e.undone && (s.versions.find((v) => v.commit === (bar.cuts.get(e.undone!) ?? e.undone))?.version ?? e.undone); assert.ok(!to || !broken.get(e.target)?.has(to), `it went back to a version that failed, ${where}`); if (e.why.is === "deploy") broken.set(e.target, new Set([...broken.get(e.target) ?? [], e.version])); }
		if (e.ev === "running") { const last = Object.values(s.runs).findLast((r) => r.of === e.target && r.end?.commit); assert.ok(world.ran.some((r) => r.run === last?.run), where); assert.equal(last!.end!.commit, e.commit, `6: what runs there is not from a read, ${where}`);
			const bad = broken.get(e.target), x = s.targets![e.target]!.tries;
			assert.ok(!bad?.has(e.upto ?? "") || (x && !x.undo && x.version === e.upto), `${e.upto} failed and is called live, ${where}`);
			for (const v of s.versions) {
				if (!covers(e, v.version)) continue;
				assert.ok(holds(e.commit, v.commit), `${v.version} is called live but is absent from ${e.commit}, ${where}`);
				bad?.delete(v.version);
			}
		}
		s = fold(s, e as ShipEvent);
	}
	const events = world.events, cut = Math.floor(events.length / 2), kept = JSON.parse(JSON.stringify(foldAll(events.slice(0, cut)))) as State;
	assert.deepEqual(foldAll(events, kept), foldAll(events), `9: folded again from a cut, ${where}`);
	assert.deepEqual(world.log.filter((l) => /failed|unread/.test(l) && !/killed|is leaving|ship-tab/.test(l)), [], where);
}
/** Whatever was tested and is live on every target that takes versions by itself had its end, and nobody is blamed for it any more. */
export function over(world: ShipWorld, where: string): void {
	const s = world.state, on = Object.entries(s.settings!.targets).filter(([, t]) => !t.ask).map(([k]) => s.targets![k]!);
	for (const e of Object.values(s.entries)) if (tested(s, e) && on.every((p) => covers(p, e.version!))) { met("over"); assert.deepEqual([e.done !== undefined, e.blamed], [true, undefined], `#${e.place} is live everywhere, ${where}`); }
}
/** At the end, once commands work and time went on: each target has the newest version, or stands where somebody knows why. */
export function stands(world: ShipWorld, bar: Bar, where: string): void {
	over(world, where);
	const s = world.state, newest = s.versions.findLast((v) => !v.unchecked); // no target takes one that nobody tested
	for (const key of ["one", "two"]) {
		const p = s.targets![key]!, h = s.holds[key];
		if (h) { assert.ok(h.by === "boss" || s.told[h.n] || h.under, `${key} is held and nobody knows, ${where}`); continue; }
		if (!newest || questions(s).some((q) => q.asks.some((x) => x.target === key)) || p.bar !== undefined || (s.settings!.targets[key]!.after && !covers(s.targets!.one!, newest.version))) continue;
		assert.ok(covers(p, newest.version), `${key} has ${p.upto}, ${where}\n${world.kinds()}\n${world.log.slice(-5).join("\n")}`);
		assert.ok(p.there?.commit === bar.text(key) || p.there?.said?.includes(bar.text(key) ?? ""), `${key} does not know what stands there, ${where}`);
	}
}
