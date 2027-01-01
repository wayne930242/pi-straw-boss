import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Why } from "../contracts/ship.ts";
import { lineNames } from "../lines.ts";
import { recordRelease, releaseRecorded } from "../pool/releases.ts";
import type { Body, Result, Target } from "./events.ts";
import { openTabs, type Run, type State, type Version } from "./fold.ts";
import { baseRef, checkoutAt, contains, git, remoteOf, shaOf, umbrellaAt } from "./git.ts";
import { AGAIN_MS, FAILING_MS, refusal, soft } from "./lane.ts";
import type { Part, PartDeps } from "./parts.ts";
import { type Command, commandEnv, type Exit, wordOf } from "./run.ts";
import { BEGUN, fetchTags, READ_MS, seenIn } from "./seen.ts";
import { settingsAt } from "./settings.ts";
import { runDir } from "./store.ts";
import { type Ask, askFor, cameOf } from "./tabs.ts";
import { ahead, choose, crossed, type Failure, isFirst, isLive, place, type Place, rank, targetRuns, targetsOf, type Try, yesFor } from "./targets.ts";
import { whyLine } from "./words.ts";

// Deploys (docs/specs/2027-01-01-ship-registry.md, "Deploys"): a merged version is taken to each target, read back there, and undone where it failed. As in the lane, each step is worked out from the events and from what the processes say
// now, so a new server goes on where the old one was killed. One command at a time runs for a target, and none but a read follows one whose end nobody knows. What runs there is what `read` names; only where there is no `read` an exit says so.

/** How long a deploy may take, and all reads after it; and between two reads that belong together. */
export const DEPLOY_MS = 3600_000, BACK_MS = 10 * 60_000, EVERY_MS = 20_000;
/** How old a read may be when a deploy starts; how long CI may take; how long a target may say "not now" before somebody hears of it; how often the remote is asked for commits and tags; how often a command may break off. */
const FRESH_MS = 60_000, CI_MS = 3600_000, NOT_MS = 24 * 3600_000, FETCH_MS = 60_000, LOST = 2;
/** A deploy whose target has a resource line takes its turn there (`/boss line`), and looks once more before its command begins (seen.ts). The way back goes to the front: until then something broken runs there. */
const TURN = `exec "$SHIP_NODE" "$SHIP_CLI" turn run --line "$SHIP_TARGET" --what "ship $SHIP_REPO $SHIP_VERSION" --key "ship $SHIP_REPO" \${SHIP_BACK:+--urgent "$SHIP_BACK"} --est 5-60m --cap 60m --session "ship:$SHIP_RUN" -- /bin/sh -c '"$SHIP_NODE" "$SHIP_CLI" ship look --id "$SHIP_LIST/$SHIP_RUN" || exit
'"$SHIP_COMMAND"`;
/** A tag that is a version. */
const LABEL = /^v?(\d+(?:\.\d+)*(?:[-+][\w.+-]+)?)$/;

/** What a target takes next: a version goes only over what it contains, by what was read there last. `lacks`: there are newer versions, and none may go over that. */
export async function nextFor(s: State, target: string, t: Target): Promise<{ next?: Version; waits?: true; lacks?: Why }> {
	const { now, read, over } = place(s, target), all = ahead(s, target), own = now?.version ? s.versions.find((v) => v.version === now.version)?.commit : now?.commit; // a stable cut stands for its version
	if (!all.length) return {};
	if (read?.said !== undefined) return read.said === over ? choose(s, target, t) : { lacks: { is: "lacks", raw: read.said } };
	if (!now || !own) return choose(s, target, t);
	if (await shaOf(s.root!, own)) for (const v of all) if (await contains(s.root!, v.commit, own)) return choose(s, target, t, v.version);
	return { lacks: now.foreign ? { is: "by-hand" } : { is: "lacks", raw: (now.version ?? now.failed)! } };
}

export function createDeploys(d: PartDeps): Part {
	const { store, now } = d, st = () => store.state, root = () => st().root!, add = (...bodies: Body[]) => void store.append("sb", ...bodies), dirOf = (key: string) => join(d.tabs.worktrees, d.id, `deploy-${key}`);
	/** What this pass goes by: an event that came while git was asked has it start over, so no command starts on what is no longer so. */
	let seen = -1, fetched = -Infinity, timer: NodeJS.Timeout | undefined;
	const recorded = new Set<string>(), /** Since when the passes of a target fail. */ failing = new Map<string, number>();
	const soon = (ms: number) => { clearTimeout(timer); timer = setTimeout(() => { if (!store.closed) d.look(); }, ms); timer.unref(); };

	// ---- commands
	async function begin(kind: "deploy" | "undo" | "readback", key: string, head: string, step: string, version: string, previous = ""): Promise<void> {
		const dir = dirOf(key);
		if (kind === "readback") await fetch();
		await checkoutAt(root(), dir, head);
		const run = `r${randomBytes(6).toString("hex")}`, turn = kind !== "readback" && lineNames(d.tabs.stateDir).includes(key), p = place(st(), key), read = targetsOf(st())[key]?.read;
		const env = { ...commandEnv(d.env), SHIP_REPO: d.name, SHIP_TARGET: key, SHIP_VERSION: version, SHIP_COMMIT: head, SHIP_PREVIOUS: previous, SHIP_CLI: d.cli, SHIP_ROOT: await umbrellaAt(root(), dir), ...(turn ? { SHIP_NODE: process.execPath, SHIP_LIST: d.id, SHIP_RUN: run, SHIP_COMMAND: step, ...(kind === "undo" ? { SHIP_BACK: "the version there failed" } : {}) } : {}) };
		if (store.closed || st().n !== seen || targetRuns(st(), key).length) return;
		add({ ev: "run", run, kind, of: key, head, step });
		d.runner.start(run, { command: turn ? TURN : step, cwd: dir, limitMs: kind === "readback" ? READ_MS : DEPLOY_MS, ...(turn ? { turn: kind === "undo" ? {} : { saw: (p.read?.ok ? p.now?.commit : p.read?.said) ?? "", ...(read ? { read } : {}), version: p.now?.version ?? "" } } : {}) }, env);
	}
	async function fetch(ms = FETCH_MS): Promise<void> {
		if (now() - fetched < ms) return;
		fetched = now();
		await fetchTags(root());
	}
	/** Whether a command of the target still runs. One that ended is written down. One that never started is not started now: what was read before it may be long past. */
	async function running(key: string): Promise<boolean> {
		for (const r of targetRuns(st(), key)) {
			if (r.kind === "deploy" && st().holds[key]?.by === "boss" && queued(r)) await d.runner.stop(r.run); // his pause: one whose command has not begun begins no more
			let exit = d.runner.exit(r.run);
			if (!exit) {
				if (!existsSync(join(runDir(store.dir, r.run), "command.json"))) { add({ ev: "end", run: r.run, result: "stopped" }); continue; }
				if (await d.runner.look(r.run) !== "gone") return true;
				exit = d.runner.exit(r.run); // it may have ended between the two looks
			}
			await finish(key, r, exit);
		}
		return false;
	}
	/** Whether it takes a turn on a line and its command has not begun. Then it changed nothing there, whatever its end says. */
	const queued = (r: Run): boolean => { const at = runDir(store.dir, r.run); try { return !existsSync(join(at, BEGUN)) && (JSON.parse(readFileSync(join(at, "command.json"), "utf8")) as Command).turn !== undefined; } catch { return false; } };
	async function finish(key: string, r: Run, exit: Exit | undefined): Promise<void> {
		let result: Result = queued(r) ? (exit && !exit.stopped ? "notnow" : "stopped") : !exit || exit.stopped || (exit.code === null && !exit.late) ? "lost" : exit.late ? "red" : exit.code === 0 ? "ok" : exit.code === 75 ? "notnow" : "red", line = exit && wordOf(store.dir, r.run, result === "red" && !exit.late);
		const seen = r.kind === "readback" && result === "ok" ? await seenIn(root(), store.dir, r.run, () => fetch(0)) : {};
		if (seen.said !== undefined) [result, line] = ["red", seen.said];
		const then = seen.commit ? await runs(key, seen.commit) : [];
		add({ ev: "end", run: r.run, result, ...(typeof exit?.code === "number" ? { exit: exit.code } : {}), ...(line ? { line } : {}) }, ...then);
	}
	/** What a commit that was read says: what it stands for, and what follows from it. */
	async function runs(key: string, commit: string): Promise<Body[]> {
		const s = st(), p = place(s, key), x = p.tries;
		if (x?.undo && commit !== x.from?.commit) return []; // the broken version still answers, or something else does: neither is what was asked for
		let upto: Version | undefined;
		if (await shaOf(root(), commit)) for (const v of [...s.versions].reverse()) if (await contains(root(), commit, v.commit)) { upto = v; break; }
		const sent = x ? (x.undo ? undefined : x.version) : p.lost?.version, left = upto && upto.version !== x?.version && p.broken.includes(upto.version) ? upto : undefined; // what is left of a deploy that failed, or something put on top of it
		const own = left ? undefined : s.versions.findLast((v) => v.commit === commit)?.version ?? p.cuts[commit] ?? (upto && upto.version === sent ? sent : undefined), wreck = left?.commit === commit ? left.version : undefined;
		const holds = left ? p.upto : upto?.version, label = left || !upto ? undefined : upto.label ?? await labelOf(upto.commit, commit);
		const same = p.now?.commit === commit && p.now.version === own && p.now.failed === wreck && p.upto === holds && (left !== undefined || upto?.label === label);
		const back = !x && !p.lost && rank(holds) < rank(p.upto) ? stop(key, { is: "by-hand" }) : [];
		return [...(same ? [] : [{ ev: "running" as const, target: key, commit, ...(own ? { version: own } : wreck ? { failed: wreck } : { foreign: true as const }), ...(holds ? { upto: holds } : {}), ...(label ? { label } : {}) }]), ...back, ...(x?.undo ? failed(key, x, x.from!.version ?? commit) : [])];
	}
	/** The first tag that holds the version and is in what runs there. */
	const labelOf = async (version: string, commit: string) => (await git(root(), ["for-each-ref", "--sort=creatordate", `--contains=${version}`, `--merged=${commit}`, "--format=%(refname:strip=2)", "refs/tags"])).split("\n").find((t) => LABEL.test(t));

	// ---- stops
	const hard = (key: string) => { const h = st().holds[key]; return [h, h?.under].find((x) => x && x.by !== "boss" && !soft(x)); };
	/** sb stops it once: what stopped it first stands until somebody lets it go on, unless this says more of the same. */
	const stop = (key: string, why: Why, run?: string, more = false): Body[] => (!more && hard(key) ? [] : [{ ev: "hold", on: key, why, ...(run ? { run } : {}) }]);
	/** "Not now" is no failure; after a day somebody hears of it, and sb asks on. */
	const waits = (key: string, { since, line, run }: NonNullable<Place["notNow"]>) => { if (now() - since >= NOT_MS && !st().holds[key]) add({ ev: "hold", on: key, why: { is: "not-now", ...(line ? { raw: line } : {}) }, until: now() + AGAIN_MS, run }); };
	/** It failed, and what sb did about it is over. The stop comes first: cut off between the two lines, the failure is worked out again. */
	function failed(key: string, x: Try, undone?: string, held?: Why["is"]): Body[] {
		const s = st(), r = s.runs[x.run], red = r?.end?.result === "red", read = x.bad ?? Object.values(s.runs).findLast((y) => y.kind === "readback" && y.of === key && y.end && y.n > (r?.n ?? 0))?.run, raw = red ? r.end!.line : s.runs[read ?? ""]?.end?.line;
		const row = new Set([...place(s, key).row, x.version]), is = held ?? (row.size > 1 ? "twice" : undefined), said = raw ? { raw } : {};
		return [...(is ? stop(key, { is, ...said }, held === "undo" ? x.undo : x.run) : []), { ev: "failed", target: key, version: x.version, why: { is: red ? "deploy" : "readback", ...said }, run: x.run, ...(!red && read ? { read } : {}), ...(undone ? { undone } : {}) }];
	}

	// ---- one deploy
	async function goOn(key: string, p: Place, x: Try): Promise<void> {
		const r = st().runs[x.undo ?? x.run], end = r?.end;
		if (!end) return;
		/** True once the target was read since that command; else a read starts, or is waited for. */
		const read = async (): Promise<boolean> => {
			if (p.blind >= LOST) { add(...stop(key, { is: "lost", raw: x.read! })); return false; }
			const age = p.read ? now() - p.read.at : Infinity;
			if (age < EVERY_MS) { soon(EVERY_MS - age); return true; }
			await begin("readback", key, r.head, x.read!, x.undo ? x.from?.version ?? "" : x.version);
			return false;
		};
		if (!x.undo) {
			if (end.result === "red" || x.spent >= BACK_MS) return undo(key, x);
			if (x.read) return void await read();
			const label = await labelOf(x.commit, x.commit);
			return add({ ev: "running", target: key, commit: x.commit, version: x.version, upto: x.version, ...(label ? { label } : {}) }); // nothing but its exit says so
		}
		if (end.result === "red" || x.spent >= BACK_MS || x.broke >= LOST || (x.broke && !x.read)) return add(...failed(key, x, undefined, "undo"));
		if (end.result === "ok") return x.read ? void await read() : add({ ev: "running", target: key, commit: x.from!.commit, ...(x.from!.version ? { version: x.from!.version } : { foreign: true as const }), ...(p.upto ? { upto: p.upto } : {}) }, ...failed(key, x, x.from!.version ?? x.from!.commit));
		if (end.result === "notnow" && now() - end.at < AGAIN_MS) return p.notNow && waits(key, p.notNow);
		if (!x.read || await read()) await undo(key, x); // it broke off, or said "not now": the target was read, and is not back
	}
	/** Back to what step 1 read there, if it can be undone and anything good is known. A commit that stands for a version is asked for by that version, so its stable cut is found again. */
	async function undo(key: string, x: Try): Promise<void> {
		const s = st(), { from } = x;
		if (crossed(s, x)) return add(...failed(key, x, undefined, "alone"));
		const to = from && (s.versions.find((v) => v.version === from.version)?.commit ?? from.commit);
		if (!to || !await shaOf(root(), to)) return add(...failed(key, x, undefined, "last-good"));
		await begin("undo", key, to, x.command, from.version ?? "", x.commit);
	}
	/** The deployer's look into a failure: true while the target waits for it, as both work in one folder. */
	async function looked(key: string, f: Failure): Promise<boolean> {
		const s = st(), v = s.versions.find((y) => y.version === f.version), held = hard(key);
		if (!v) return false;
		const ask: Ask = { kind: "deployer", of: f.run, head: v.commit, step: `${f.version} on ${key}: ${whyLine("en", f.why)}` }, came = cameOf(s, ask);
		if (came === "working") return true;
		if (came === undefined) { await checkoutAt(root(), dirOf(key), v.commit); if (st().n === seen) add(askFor(ask)); return true; }
		if (came === "nobody") { if (held) return false; add(...stop(key, { is: "no-agent", ...(f.why.raw ? { raw: f.why.raw } : {}) }, f.run)); return true; }
		const { do: verb, entry, why } = came.word ?? { do: "hold" };
		if (verb === "blame" && entry) add({ ev: "blame", entry, target: key, why: why ?? "" });
		else add(...stop(key, { ...(held?.why ?? f.why), ...(why ? { text: why } : {}) }, held?.run ?? f.run, true)); // also a second `again` for one version
		return true;
	}

	// ---- one target
	async function step(key: string): Promise<void> {
		if (await running(key) || st().n !== seen) return;
		const s = st(), t = targetsOf(s)[key], p = place(s, key), h = s.holds[key], mine = h?.by !== "boss";
		if (h && ((h.why.is === "hold" && h.until !== undefined && now() >= h.until) || (mine && h.why.is === "not-now" && !p.notNow))) return add({ ev: "go", on: key });
		const tab = openTabs(s).find((r) => r.kind === "deployer" && s.runs[r.of]?.of === key);
		if (tab && p.look?.run !== tab.of) return add({ ev: "end", run: tab.run, result: "stopped" }); // somebody let it go on meanwhile, or the version answers after all
		if (p.tries) return goOn(key, p, p.tries);
		if (!t || t.ask || !s.versions.length || (p.look && await looked(key, p.look))) return;
		if (yesFor(s, key, t) || (!t.deploy && !t.read)) return;
		const free = !h || soft(h), all = ahead(s, key), behind = all.length > 0, { next, waits: later, lacks } = free && t.deploy ? await nextFor(s, key, t) : {}, r = p.read, age = r ? now() - r.at : Infinity, due = lacks ? all.at(-1) : later ? undefined : next;
		if (p.notNow && now() - p.notNow.at < AGAIN_MS && (p.notNow.kind === "readback" || !t.read || (r && !lacks))) return waits(key, p.notNow); // but what runs there is read once: it may be why a turn was not taken
		if (t.read) {
			if (p.blind >= LOST) return add(...stop(key, { is: "lost", raw: t.read }));
			// A deploy starts on a read that began after its version was merged and is at most a minute old, and never on the first that failed.
			const once = due !== undefined && r?.failed === 1;
			if (once && age < EVERY_MS) return soon(EVERY_MS - age);
			if (age >= (!t.deploy && behind && p.behind < CI_MS ? FRESH_MS : AGAIN_MS) || (due && (once || age >= FRESH_MS || r!.n < due.n))) return begin("readback", key, (s.versions.findLast((v) => !v.unchecked) ?? s.versions.at(-1)!).commit, t.read, p.now?.version ?? "");
		}
		if (!t.deploy) { // something else deploys: sb reads and tells, and its stop goes once the newest is there
			if (behind && p.behind >= CI_MS && !h) add({ ev: "hold", on: key, why: { is: "readback" }, until: now() + AGAIN_MS });
			else if (h && mine && !behind && p.read?.ok) add({ ev: "go", on: key });
			return;
		}
		if (lacks) return add(...stop(key, lacks));
		if (!next || later) return;
		if (p.lost && (p.lost.times >= LOST || !t.read)) return add(...stop(key, { is: "lost", raw: t.deploy }, p.lost.run));
		await begin("deploy", key, next.commit, t.deploy, next.version, p.now?.commit);
	}
	/** The targets on the base as it was last fetched; a file that does not read leaves those in force. */
	async function settings(): Promise<void> {
		const s = st(), tip = s.on === "on" ? await shaOf(root(), baseRef(s.base!, await remoteOf(root()) !== undefined)) : undefined, read = tip ? await settingsAt(root(), tip) : undefined;
		if (read?.ok && JSON.stringify(read.settings.targets) !== JSON.stringify(targetsOf(st()))) add({ ev: "settings", settings: read.settings });
	}
	/** A version with a number as its tag that is live somewhere: who waits for that release goes on. */
	async function released(): Promise<void> {
		const s = st();
		for (const key of Object.keys(targetsOf(s))) {
			const label = LABEL.exec(s.versions.find((v) => v.version === place(s, key).upto)?.label ?? "")?.[1], link = `release:${d.name}/${key}@${label}`;
			if (!label || recorded.has(link)) continue;
			recorded.add(link);
			if (!await releaseRecorded(d.tabs.stateDir, link)) await recordRelease(d.tabs.stateDir, { link, at: now(), from: { id: "sb", name: "sb" } });
		}
	}
	/** All that can be done for a target now. Git that keeps failing for it is told after half an hour, as for the lane, and the first pass that works ends that; one that only got to a read says nothing yet. */
	async function pass(key: string): Promise<void> {
		seen = -1;
		try {
			for (let i = 0; i < 50 && seen !== st().n; i++) { seen = st().n; await step(key); }
			if (targetRuns(st(), key).some((r) => r.kind === "readback")) return;
			failing.delete(key);
			if (st().holds[key]?.why.is === "offline") add({ ev: "go", on: key });
		} catch (error) {
			const since = failing.get(key) ?? now();
			failing.set(key, since);
			if (now() - since >= FAILING_MS && !st().holds[key]) add({ ev: "hold", on: key, why: { is: "offline", raw: refusal((error as Error).message) }, until: now() + AGAIN_MS });
			throw error;
		}
	}
	return {
		async tick(state) {
			const first = state.n, job = async (what: string, of: () => Promise<void>) => { try { await of(); } catch (error) { d.log("ship-target-failed", { repo: d.id, target: what, error: (error as Error).message.slice(0, 300) }); } };
			await job("settings", settings);
			for (const key of new Set([...Object.keys(targetsOf(st())), ...Object.keys(st().targets ?? {})])) await job(key, () => pass(key));
			await job("release", released);
			if (st().n !== first) d.look(); // the lane, or another target, may have waited for it
		},
		/** CI passes over an `alone` version as soon as a newer one is on the base. */
		mayStart(s) {
			const v = s.versions.findLast((x) => x.alone && !x.unchecked), on = v && Object.entries(targetsOf(s)).find(([k, t]) => isFirst(t) && !t.deploy && !s.holds[k] && !isLive(s, k, v.version));
			return on ? `${v.version} ships alone, and ${on[0]} does not run it yet` : undefined;
		},
	};
}
