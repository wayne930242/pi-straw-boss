import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Why } from "../contracts/ship.ts";
import { serial } from "../jobs/serial.ts";
import type { Body, RunKind, Settings } from "./events.ts";
import { aboard, broken, type Entry, type Hold, type Join, joining, landing, lastOf, mayTry, mergeRuns, openRuns, type Round, type Run, secondRun, type State, stepRuns, type Version, waiting } from "./fold.ts";
import { changedIn, checkoutAt, checkoutOfBranch, commitMerge, contains, git, landingOf, mergeTrees, onlyRelease, pins, pushBase, pushCopy, readBase, remoteOf, shaOf, statusOf, treeOf, umbrellaAt, unpin, baseRef } from "./git.ts";
import type { Out, Part, Repair } from "./parts.ts";
import { commandEnv, type Exit, type Runner, wordOf } from "./run.ts";
import { brokeSettings, settingsAt } from "./settings.ts";
import { runDir, type Store } from "./store.ts";
import { joinerThere } from "./tabs.ts";
import { type Lang, whyLine } from "./words.ts";

// The lane of one repository (docs/specs/2027-01-01-ship-registry.md, "The lane"): it joins what waits, has it tested, moves the base and reads it back. One pass at a time, and each step is worked out from the events and from
// what git and the processes say now, never from what this server remembers; so a new server goes on where the old one was killed. What is on the base has passed: `land` alone moves it, and only a round whose gate and read are green.

export const AGAIN_MS = 15 * 60_000, TELL_MS = 2 * 3600_000, GATE_MS = 3 * 3600_000;
/** How long git may fail before somebody hears of it, and how often a red base is looked at. */
export const FAILING_MS = 30 * 60_000;
const BASE_MS = 5 * 60_000, MOVES = 3;
export interface LaneDeps {
	id: string; name: string; store: Store; runner: Runner; parts: readonly Part[];
	/** `~/.herdr/worktrees`. */ worktrees: string;
	/** sb's own cli.mjs. */ cli: string;
	env: NodeJS.ProcessEnv; lang(): Lang; now(): number; log(event: string, facts: Record<string, string | number | boolean>): void;
}
/** A hold that is only told: the lane tries on by itself. */
export const soft = (h: Hold | undefined): boolean => h?.until !== undefined && h.why.is !== "hold";
/** The entries by who gets on first. */
export const inOrder = (s: State): Entry[] => waiting(s).sort((a, b) => Number(Boolean(b.urgent)) - Number(Boolean(a.urgent)) || a.place - b.place);
export const guarded = (s: State, e: Entry, gate: readonly string[]): boolean => gate.slice(0, -1).every((step) => lastOf(stepRuns(s, e.id, e.head, step)) === "ok");
/** What an earlier command ends as: whether its step passed, has to run, or is waited for. */
type Due = "ok" | "red" | "run" | "wait" | "lost";

export function createLane(d: LaneDeps) {
	const { store, runner, now } = d, st = () => store.state, add = (...bodies: Body[]) => void store.append("sb", ...bodies);
	const dirOf = (kind: RunKind) => join(d.worktrees, d.id, kind === "guard" ? "guard" : "ship");
	const root = () => st().root!, remote = () => (far ??= remoteOf(root()).then((x) => x !== undefined)), tipNow = async () => readBase(root(), st().base!, await remote());
	/** Whether there is a remote, asked once in each pass. */
	let far: Promise<boolean> | undefined;
	/** A command of the lane runs; a guard step has a folder of its own. */
	const busy = () => openRuns(st()).some((r) => r.kind !== "guard");
	/** What only this process knows, all of it a saving: since when git fails, what this pass waits for, what is tidied, when the red base was looked at. */
	let failing: number | undefined, waits = new Set<Why["is"]>(), tidied = -1, copied: string | undefined, cleared: string | undefined, basedAt = 0;
	/** Pins whose entry is not known, and when they were found first. */
	let strange = new Map<string, number>();

	// ---- commands
	async function launch(r: Run) {
		const dir = dirOf(r.kind), j = st().join;
		await checkoutAt(root(), dir, r.head);
		const env = { ...commandEnv(d.env), SHIP_REPO: d.name, SHIP_COMMIT: r.head, SHIP_CLI: d.cli, SHIP_ROOT: await umbrellaAt(root(), dir), ...(j && r.of === j.id ? { SHIP_VERSION: j.version, SHIP_BRANCH: `ship/${j.version}` } : {}) };
		if (store.closed) throw new Error("this server is leaving"); // the next one starts it
		runner.start(r.run, { command: r.step, cwd: dir, limitMs: GATE_MS, ...(r.kind === "merge" ? {} : { heavy: `ship ${d.name}: ${r.kind}` }) }, env);
	}
	const begin = async (kind: RunKind, of: string, head: string, step: string, on?: "base") => {
		if (kind !== "guard" && joinerThere(store, now())) return; // its tab closes first: both work in one folder
		const run = `r${randomBytes(6).toString("hex")}`;
		add({ ev: "run", run, kind, of, head, step, ...(on ? { on } : {}) });
		return launch(st().runs[run]!);
	};
	const wanted = (s: State, r: Run): boolean => {
		if (r.kind === "guard") return s.entries[r.of]?.state === "ready";
		if (r.of === "base") return !s.join && s.holds.lane?.why.is === "base-red";
		const round = s.join?.id === r.of ? s.join.rounds.at(-1) : undefined;
		return round !== undefined && (r.on === "base" ? round.base : round.head) === r.head && (r.kind === "merge" || round.entries.every((id) => s.entries[id]?.state === "ready")); // once one got off, nothing of that round counts
	};
	const finish = async (r: Run, exit: Exit) => {
		const mine = wanted(st(), r), changed = exit.code === 0 && r.kind !== "merge" ? await changedIn(dirOf(r.kind), r.head) : [];
		const result = exit.stopped || (exit.code === null && !exit.late) ? (mine ? "lost" : "stopped") : exit.late || changed.length ? "red" : exit.code === 0 ? "ok" : exit.code === 75 ? "notnow" : "red";
		const line = changed.length ? `it changed tracked files: ${changed.slice(0, 5).join(", ")}${changed.length > 5 ? ` (+${changed.length - 5})` : ""}` : wordOf(store.dir, r.run, result === "red" && !exit.late);
		add({ ev: "end", run: r.run, result, ...(exit.code !== null ? { exit: exit.code } : {}), ...(line ? { line } : {}) });
	};
	/** What became of the commands that run: ended, gone without a word, never started, or no longer wanted. */
	async function settle() {
		for (const r of openRuns(st())) {
			if (!wanted(st(), r)) await runner.stop(r.run);
			let exit = runner.exit(r.run);
			if (!exit) {
				if (!existsSync(join(runDir(store.dir, r.run), "command.json"))) { if (wanted(st(), r)) await launch(r); else add({ ev: "end", run: r.run, result: "stopped" }); continue; }
				if (await runner.look(r.run) !== "gone") continue;
				exit = runner.exit(r.run); // it may have ended between the two looks
			}
			if (exit) await finish(r, exit);
			else add({ ev: "end", run: r.run, result: wanted(st(), r) ? "lost" : "stopped" });
		}
	}
	const due = (runs: readonly Run[]): Due => {
		const last = runs.at(-1)?.end;
		if (!last) return runs.length ? "wait" : "run";
		if (last.result === "ok" || last.result === "red") return last.result;
		if (last.result === "notnow") return now() - last.at >= AGAIN_MS ? "run" : (saysNot(runs), "wait");
		if (last.result === "stopped") return "run";
		const before = runs.at(-2);
		return before?.end?.result === "lost" && before.n > (st().went ?? 0) ? "lost" : "run";
	};
	/** Since when it says "not now" and nothing else. */
	const notNow = (runs: readonly Run[]) => runs.slice(runs.findLastIndex((r) => r.end?.result !== "notnow") + 1);
	const saysNot = (runs: readonly Run[]) => { const chain = notNow(runs); waitOn({ is: "not-now", ...lineOf(chain.at(-1)) }, chain[0]!.end!.at, chain.at(-1)!.run); };
	const lineOf = (r: Run | undefined) => (r?.end?.line ? { raw: r.end.line } : {});

	// ---- stops
	/** Something that may pass by itself: after two hours somebody is told, and the lane tries on. */
	const waitOn = (why: Why, since: number, run?: string, after = TELL_MS) => {
		waits.add(why.is);
		const held = st().holds.lane;
		if (now() - since < after) return;
		if (!held) add({ ev: "hold", on: "lane", why, until: now() + AGAIN_MS, ...(run ? { run } : {}) });
		else if (broken(held) && st().runs[run ?? ""]?.kind !== "guard") notIn(held, aboard(st()).map((e) => ({ place: e.place, entry: e.id, line: whyLine(d.lang(), { is: why.is }) })));
	};
	/** The stop for the base once more, where somebody else is not in yet or for another reason. */
	const notIn = (hold: Hold, tried: NonNullable<Why["tried"]>) => { if (tried.length && JSON.stringify(hold.why.tried) !== JSON.stringify(tried)) add({ ev: "hold", on: "lane", why: { ...hold.why, tried }, ...(hold.run ? { run: hold.run } : {}) }); };
	/** A "not now" that is over: its step ended otherwise since, or nobody asks for it any more. While it waits or runs again the stop stands, whatever else runs. */
	const answeredSince = (h: Hold | undefined): boolean => {
		if (h?.why.is !== "not-now") return false;
		const s = st(), said = s.runs[h.run ?? ""], last = said && Object.values(s.runs).findLast((r) => r.of === said.of && r.step === said.step && r.kind === said.kind && r.on === said.on);
		return !last || !wanted(s, last) || last.end?.result === "ok" || last.end?.result === "red";
	};
	/** The lane stops, and the join with it: what goes on afterwards is a new one. His own hold stays his. */
	const halt = (why: Why, run?: string, met?: string) => { const j = st().join; add(...stop(why, run), ...(j ? [leaves(j, why, met)] : [])); };
	const leaves = (j: Join, why: Why, met = why.text ?? why.raw): Body => ({ ev: "left", join: j.id, why: why.is, ...(met && broken({ why }) ? { line: met } : {}) });
	const stop = (why: Why, run?: string): Body[] => ([st().holds.lane, st().holds.lane?.under].some((h) => h?.why.is === why.is) ? [] : [{ ev: "hold", on: "lane", why, ...(run ? { run } : {}) }]);

	// ---- before the join
	/** The settings on the base as it was last fetched. A wrong file leaves the last good ones in force; with none yet nothing is joined until it reads well. */
	async function settings(tip?: string): Promise<Settings | undefined> {
		const at = tip ?? await shaOf(root(), baseRef(st().base!, await remote())), read = at ? await settingsAt(root(), at) : undefined, held = st().holds.settings;
		if (read?.ok) return (held && tip ? add({ ev: "go", on: "settings" }) : undefined, read.settings);
		if (tip && read && !held) add({ ev: "hold", on: "settings", why: { is: "settings", raw: read.why } });
		return st().settings;
	}
	const newJoin = () => `j${randomBytes(6).toString("hex")}`;
	/** All but the last gate step run on each entry alone, in a worktree of their own, one at a time. One that is red and lies on the base already cannot get off: it is merged, and the base has to be read. */
	async function guards(known: Settings): Promise<void> {
		const { gate } = known;
		if (st().on === "off" || openRuns(st()).some((r) => r.kind === "guard")) return;
		const merging = landing(st()); // the base may hold it already: the join ends by what that says
		for (const e of inOrder(st())) for (const step of gate.slice(0, -1)) {
			const runs = stepRuns(st(), e.id, e.head, step), is = due(runs);
			if (is === "ok") continue;
			if (is === "run") { await begin("guard", e.id, e.head, step); return; }
			if (is === "red") {
				const tip = await tipNow(), there = (await lying(tip)).some((x) => x.id === e.id);
				if (!there) add({ ev: "back", entry: e.id, why: { is: "guard", ...lineOf(runs.at(-1)) }, run: runs.at(-1)!.run });
				else if (!merging) return byHand(known, tip);
			}
			if (is === "lost" && (!st().holds.lane || soft(st().holds.lane)) && !merging) halt({ is: "lost", raw: step }, runs.at(-1)!.run);
			break;
		}
	}
	/** What lies on the base already is merged, by the join that is open or by one that ends in the same write: so nobody who waits can come between. */
	async function byHand(known: Settings, tip: string): Promise<void> {
		const open = st().join, j: Join = open ?? { id: newJoin(), version: `v${st().merged + 1}`, base: tip, entries: [], settings: known, at: now(), rounds: [] }, came = await arrived(j, tip);
		const mine = came.flatMap((x) => (x.ev === "merged" && x.join === j.id ? x.entries : []));
		add(...(open || !mine.length ? [] : [{ ev: "join" as const, join: j.id, version: j.version, base: tip, entries: mine, settings: known }]), ...came);
	}
	const board = (s: State, gate: readonly string[], fits: (e: Entry) => boolean = () => true): Entry[] => {
		const on: Entry[] = [];
		for (const e of inOrder(s)) if (fits(e) && guarded(s, e, gate) && !d.parts.some((p) => p.mayBoard?.(e, on, s))) on.push(e);
		return on;
	};
	/** Who gets on now. While the base has to be repaired: the urgent ones and the repairs of what was blamed, and no set twice on one tip. First all of them, as two repairs may need each other; then each by itself, so that one that is at fault
	 * keeps no other out. */
	const next = (s: State, gate: readonly string[], tip?: string): Entry[] => {
		if (!broken(s.holds.lane)) return board(s, gate);
		const may = inOrder(s).filter((e) => mayTry(s, e)), name = (ids: readonly string[]) => [...ids].sort().join(), done = new Set(s.tried && s.tried.tip === tip ? s.tried.sets.map((x) => name(x.entries)) : []);
		return [may.filter((e) => !e.alone), ...may.map((e) => [e])].map((of) => board(s, gate, (e) => of.includes(e))).find((on) => on.length && !done.has(name(on.map((e) => e.id)))) ?? [];
	};
	/** Why one that may repair the base does not get on at all; empty while its check still runs. */
	const barred = (s: State, e: Entry, gate: readonly string[]): string | undefined => {
		const why = d.parts.map((p) => p.mayBoard?.(e, [], s)).find(Boolean), runs = gate.slice(0, -1).map((step) => stepRuns(s, e.id, e.head, step)).find((x) => lastOf(x) !== "ok");
		if (why || !runs) return why;
		if (due(runs) === "lost") return whyLine(d.lang(), { is: "lost", raw: runs[0]!.step });
		return now() - (notNow(runs)[0]?.end!.at ?? now()) >= TELL_MS ? whyLine(d.lang(), { is: "not-now" }) : "";
	};
	/** Nothing is left to try on this tip: who leads hears once which ones tried or cannot, and what each still met. */
	const stays = (hold: Hold, tip: string, gate: readonly string[]) => {
		const s = st(), sets = s.tried?.tip === tip ? s.tried.sets.filter((x) => x.since) : [], all = waiting(s).map((e) => ({ e, bar: mayTry(s, e) ? barred(s, e, gate) : undefined }));
		const tried = all.flatMap(({ e, bar }) => { const mine = sets.filter((x) => x.entries.includes(e.id)), met = bar ? { line: bar } : mine.findLast((x) => x.entries.length === 1) ?? mine.at(-1); return met ? [{ place: e.place, entry: e.id, ...(met.line ? { line: met.line } : {}) }] : []; });
		if (!all.some(({ bar }) => bar === "")) notIn(hold, tried);
	};
	async function start(known: Settings | undefined) {
		const s = st(), hold = s.holds.lane, red = broken(hold), untested = !red && s.versions.at(-1)?.unchecked;
		if (hold?.why.is === "hold" && hold.until !== undefined && now() >= hold.until) return add({ ev: "go", on: "lane" }); // his time holds on a list that is off, too
		if (s.on !== "on") return left(known);
		if ((hold && !soft(hold) && !red) || d.parts.some((p) => p.mayStart?.(s)) || busy()) return;
		if (red) await baseAgain(hold!);
		if (st().n !== s.n) return;
		if (!untested && !(red ? waiting(s).some((e) => mayTry(s, e)) : known ? next(s, known.gate).length : waiting(s).length)) return;
		const tip = await tipNow(), fresh = await settings(tip);
		if (!fresh || (st().holds.lane && st().holds.lane !== hold)) return;
		// After another tree the tip itself is next, without entries: green and read, it is a version of its own.
		const on = untested ? [] : next(st(), fresh.gate, tip);
		if (red && !on.length) stays(hold!, tip, fresh.gate);
		if (untested || on.length) add({ ev: "join", join: newJoin(), version: `v${st().merged + 1}`, base: tip, entries: on.map((e) => e.id), settings: fresh });
	}
	/** Ship is off: what `off` found on the base is merged, and what lies there no more goes home with the rest. */
	async function left(known: Settings | undefined) {
		if (!waiting(st()).length) return;
		if (known) await byHand(known, await tipNow());
		if (st().on === "off" && waiting(st()).length) add({ ev: "off", why: "not on the base" });
	}
	/** The lane stopped for a base that has to be repaired: once it moved, and for a red one the step passes on it, it goes on. */
	async function baseAgain(hold: Hold) {
		const step = st().runs[hold.run ?? ""], fresh = now() - basedAt >= BASE_MS, tip = fresh ? await tipNow() : await shaOf(root(), baseRef(st().base!, await remote()));
		if (fresh) basedAt = now();
		if (!step || !tip || await contains(root(), step.head, tip) || st().holds.lane !== hold) return; // git took its time: his pause may lie over it by now
		if (hold.why.is === "another-tree") return add({ ev: "go", on: "lane" });
		const is = due(stepRuns(st(), "base", tip, step.step, "base"));
		if (is === "ok") add({ ev: "go", on: "lane" });
		else if (is === "run") await begin("gate", "base", tip, step.step, "base");
	}

	// ---- one join
	async function newRound(j: Join, moved = false): Promise<void> {
		const before = j.rounds, on = aboard(st()), tip = moved ? await tipNow() : before.at(-1)?.base ?? j.base; // from what is known to what follows from it, so that a later pass makes the same heads while a joiner works; a base that moved is seen before the push
		if (moved && before.slice(-MOVES).length === MOVES && before.slice(1 - MOVES).every((r) => r.moved)) return halt({ is: "moved", raw: await git(root(), ["log", "-1", "--format=%an: %s", tip]) });
		const resolved: string[] = [], fix = (head: string, tree: string) => add({ ev: "round", join: j.id, round: before.length + 1, base: tip, head, tree, entries: on.map((e) => e.id), resolved, ...(moved ? { moved: true as const } : {}) });
		const there = await arrived(j, tip);
		if (there.length) return add(...there);
		if (!j.entries.length) return fix(tip, await treeOf(root(), tip));
		let head = tip, tree = "";
		for (const e of on) {
			const both = await mergeTrees(root(), head, e.head);
			tree = both.tree;
			if (both.conflicts) {
				const came = await repair({ is: "conflict", join: j, entry: e, head });
				if (came === "working") return;
				if (came === "nobody") return off({ off: [{ entry: e.id, why: { is: "conflict", raw: both.conflicts.slice(0, 5).join(", ") } }] });
				if (!("head" in came)) return off(came);
				tree = await treeOf(root(), came.head); // the files alone are the joiner's: the commit is sb's own, of the heads it knows
				resolved.push(e.id);
			}
			const wrong = await brokeSettings(root(), head, tree); // as it is joined: a fault its branch only inherited is gone by then
			if (wrong) return off({ off: [{ entry: e.id, why: { is: "settings", raw: wrong } }] });
			head = await commitMerge(root(), tree, [head, e.head], `Merge ${e.branch} (${j.version})\n\n${e.title}`, j.at);
		}
		fix(head, tree);
	}
	const repair = async (trouble: Parameters<NonNullable<Part["repair"]>>[0]): Promise<Repair> => { if (busy()) return "working"; for (const p of d.parts) if (p.repair) return p.repair(trouble, st()); return "nobody"; };
	/** Who is at fault gets off. What is on the base already cannot: that stops the lane. All of it is one write, so a server killed after it leaves nobody who waits as if nothing was found. */
	async function off({ off: outs = [], blame = [], stop: why, run }: Out): Promise<void> {
		const j = st().join!, tip = await tipNow(), there = new Set((await lying(tip)).map((e) => e.id)), came = aboard(st()).some((e) => there.has(e.id)) ? await arrived(j, tip) : []; // somebody put them on the base meanwhile: that is read by itself next, whatever was found here
		const s = st(), stops = why && (!came.length || blame.length) ? why : undefined;
		if (s.join?.id !== j.id) return;
		const blames = blame.filter((x) => { const was = s.entries[x.entry]; return was?.blamed === undefined || was.why?.text !== x.why.text; }); // its owner knows, and hears only what is new
		add(...blames.map((x) => ({ ev: "blame" as const, ...x })), ...(stops ? stop(stops, run) : []), ...outs.filter((x) => !there.has(x.entry)).map((x) => ({ ev: "back" as const, ...x })), ...(came.length ? came : stops ? [leaves(j, stops)] : []));
	}
	const read = async (j: Join, r: Round) => { for (const p of d.parts) if (p.read) return p.read(j, r, st()); return { stop: { is: "no-agent" as const } }; };
	async function advance(j: Join, known: Settings | undefined): Promise<void> {
		const s = st(), on = aboard(s), r = j.rounds.at(-1);
		if (r && lastOf(mergeRuns(s, j.id, r.head)) === "open") return; // whatever is said or moves meanwhile: a `merge` that runs is neither ended nor doubled
		if (j.entries.length && !on.length) return add({ ev: "left", join: j.id, why: "empty" });
		// An urgent one takes the lane before the gate is green, never after, and not while he has it paused: nothing would start in its place.
		if (known && s.on === "on" && (!s.holds.lane || soft(s.holds.lane)) && !landing(s) && on.length && !on.some((e) => e.urgent) && board(s, known.gate).some((e) => e.urgent)) return add({ ev: "left", join: j.id, why: "urgent" });
		if (!r || r.entries.join() !== on.map((e) => e.id).join()) return newRound(j);
		if (copied !== r.head && await remote()) { await pushCopy(root(), j.version, r.head); copied = r.head; }
		const seen = await read(j, r);
		if (typeof seen === "object") return off(seen);
		for (const step of j.settings.gate) {
			const runs = stepRuns(st(), j.id, r.head, step), is = due(runs);
			if (is === "ok") continue;
			if (is === "red") return red(j, r, step, runs);
			if (is === "lost") return halt({ is: "lost", raw: step }, runs.at(-1)!.run);
			if (is === "run" && !busy()) await begin("gate", j.id, r.head, step);
			return;
		}
		if (seen === "read") await land(j, r);
	}
	/** A red gate: the base is asked first, then the entry once more, and only then it gets off. */
	async function red(j: Join, r: Round, step: string, runs: readonly Run[]) {
		const last = runs.at(-1)!, once = () => (busy() ? undefined : begin("gate", j.id, r.head, step));
		if (!j.entries.length) return secondRun(st(), j) ? halt({ is: "base-red", ...lineOf(last) }, last.run) : once();
		const base = stepRuns(st(), j.id, r.base, step, "base"), is = due(base);
		if (is === "wait") return;
		if (is === "run") return busy() ? undefined : begin("gate", j.id, r.base, step, "base");
		if (is !== "ok") return halt(is === "lost" ? { is, raw: step } : { is: "base-red", ...lineOf(base.at(-1)) }, base.at(-1)!.run, last.end?.line);
		if (r.entries.length === 1) return secondRun(st(), j) ? off({ off: [{ entry: r.entries[0]!, why: { is: "red", ...lineOf(last), ...(runs.filter((x) => x.end?.result === "red").length > 1 ? { twice: true as const } : {}) }, run: last.run }] }) : once();
		const came = await repair({ is: "red", join: j, round: r, step, run: last.run });
		if (came === "nobody") halt({ is: "no-agent", ...lineOf(last) }, last.run);
		else if (came !== "working") return "head" in came ? once() : off(came);
	}

	// ---- the base
	/** The round is green and read: the base is moved, never by force, and read back. Whatever a push or `merge` said, the base decides. */
	async function land(j: Join, r: Round): Promise<void> {
		const far = await remote(), tip = await tipNow();
		if (await contains(root(), tip, r.head)) return add(...await arrived(j, tip, true));
		if (tip !== r.base && !(r.entries.length && await contains(root(), tip, r.base) && await onlyRelease(root(), r.base, tip))) return newRound(j, true);
		if (j.settings.merge) {
			const runs = mergeRuns(st(), j.id, r.head), is = due(runs);
			if (is === "wait") return;
			if (is === "run") return begin("merge", j.id, r.head, j.settings.merge);
			return halt(is === "lost" ? { is, raw: j.settings.merge } : { is: "merge-failed", ...lineOf(runs.at(-1)) }, runs.at(-1)!.run);
		}
		let commit = r.head;
		if (tip !== r.base) { // only release files moved: the round keeps its gate and its read
			const both = await mergeTrees(root(), tip, r.head);
			if (both.conflicts || !await onlyRelease(root(), r.tree, both.tree)) return newRound(j, true);
			commit = await commitMerge(root(), both.tree, [tip, r.head], `Merge ${j.version}`);
		}
		const open = far ? undefined : await checkoutOfBranch(root(), st().base!);
		if (open && (await statusOf(open)).changed.length) return waitOn({ is: "dirty" }, Math.max(r.at, ...openedGate(j).map((x) => x.end?.at ?? 0)));
		try { await pushBase(root(), st().base!, far, commit, tip); } catch (error) {
			if (await tipNow() !== tip) return land(j, r); // it landed all the same, or somebody was faster
			return halt({ is: "refused", raw: refusal((error as { said?: string }).said ?? (error as Error).message) });
		}
		const after = await tipNow();
		if (!await contains(root(), after, r.head)) throw new Error("the base does not hold what was pushed");
		add(...await arrived(j, after, true));
	}
	const openedGate = (j: Join) => Object.values(st().runs).filter((x) => x.of === j.id && x.kind === "gate");
	/** Who waits or is aboard and lies on a commit already: in its history, or squashed or picked by somebody, so that to merge it changes nothing. */
	async function lying(at: string): Promise<Entry[]> {
		const there = new Set(await pins(root(), at)), tree = await treeOf(root(), at), on: Entry[] = [];
		for (const e of Object.values(st().entries)) if (e.state === "ready") {
			const both = there.has(e.id) ? undefined : await mergeTrees(root(), at, e.head);
			if (!both || (!both.conflicts && both.tree === tree)) on.push(e);
		}
		return on.sort((a, b) => a.place - b.place);
	}
	/** What waits or is aboard and lies on this tip already, put there by sb, by `merge` or by somebody's own hand. The join's own head is its version, with all that came with it; it counts as checked only where it `passed` and the tree is the one that did.
	 * Else each goes to the checked version that carried it, and the others together are a version that nobody tested. */
	async function arrived(j: Join, tip: string, passed = false): Promise<Body[]> {
		const s = st(), r = j.rounds.at(-1);
		const version = (commit: string, tree: string, entries: string[], checked = false): Body => ({ ev: "merged", version: j.version, join: j.id, commit, tree, entries, ...(checked ? {} : { unchecked: true as const }), ...(j.settings.gate.length ? {} : { noTests: true as const }), ...(checked && secondRun(s, j)?.end?.result === "ok" ? { greenAfterRerun: true as const } : {}) });
		if (r && (passed || r.head !== r.base) && await contains(root(), tip, r.head)) {
			const commit = r.head === r.base ? r.head : await landingOf(root(), r.base, tip, r.head), tree = await treeOf(root(), commit);
			return [version(commit, tree, [...new Set([...r.entries, ...(await lying(commit)).map((e) => e.id)])], passed && (tree === r.tree || await onlyRelease(root(), r.tree, tree)))];
		}
		const carried: Body[] = [], hand: string[] = [];
		for (const e of await lying(tip)) {
			if (s.on === "off" && s.join && !joining(s, e.id)) continue; // the join that is open ends first, and its version holds this one too; else `left` takes it
			let by: Version | undefined;
			for (const v of s.versions) if (!by && !v.unchecked && await contains(root(), v.commit, e.head)) by = v;
			if (by) carried.push({ ev: "merged", version: by.version, join: by.join, commit: by.commit, tree: by.tree, entries: [e.id] }); else hand.push(e.id);
		}
		return hand.length ? [...carried, version(tip, await treeOf(root(), tip), hand)] : carried;
	}

	// ---- the pass
	/** sb's own copies and pins go with what they were for. */
	async function tidy() {
		const s = st();
		if (tidied === s.n && !strange.size) return;
		if (s.last && cleared !== s.last.join && s.join?.version !== s.last.version) {
			if (await remote()) await pushCopy(root(), s.last.version, undefined);
			[cleared, copied] = [s.last.join, undefined];
		}
		const found = new Map<string, number>();
		for (const id of await pins(root())) {
			const e = st().entries[id], since = strange.get(id) ?? now();
			if (e ? e.state !== "ready" : now() - since >= AGAIN_MS) await unpin(root(), id);
			else if (!e) found.set(id, since); // it may be being registered; after that time it is one whose server was killed before it wrote the entry
		}
		strange = found;
		tidied = s.n;
	}
	async function work() {
		waits = new Set();
		try {
			for (let n = -1, turns = 0; n !== st().n && turns < 200; turns++) {
				n = st().n;
				await settle();
				if (answeredSince(st().holds.lane)) add({ ev: "go", on: "lane" });
				const known = await settings();
				if (known) await guards(known);
				const j = st().join;
				if (!j) await tidy().catch(() => undefined); // what the last join left goes before the next one begins; where it cannot, the pass says so at its end
				await (j ? advance(j, known) : start(known));
			}
			failing = undefined;
			const h = st().holds.lane;
			if (soft(h) && h!.why.is !== "not-now" && !waits.has(h!.why.is)) add({ ev: "go", on: "lane" });
			await tidy();
		} catch (error) {
			const said = refusal((error as Error).message);
			d.log("ship-failed", { repo: d.id, error: said });
			waitOn({ is: "offline", raw: said }, (failing ??= now()), undefined, FAILING_MS);
		}
	}
	async function pass() {
		far = undefined;
		if (!st().root || (st().on !== "on" && st().on !== "off")) return;
		if (!st().unknown) await work();
		for (const p of d.parts) if (!st().unknown || p.tells) try { await p.tick?.(st(), now()); } catch (error) { d.log("ship-part-failed", { repo: d.id, error: (error as Error).message.slice(0, 300) }); }
	}
	return { remote, /** What waits and lies on the base already. */ there: async () => (await lying(await tipNow())).map((e) => e.id), look: serial(pass, (error) => d.log("ship-failed", { repo: d.id, error: error.message.slice(0, 300) })) };
}
export type Lane = ReturnType<typeof createLane>;
/** What git said against a push, in one line. */
export const refusal = (said: string): string => (said.split("\n").map((l) => l.replace(/^(remote|error|fatal):\s*/, "").trim()).find((l) => l && !/^(To|hint:|Everything)/.test(l)) ?? said).slice(0, 300);
