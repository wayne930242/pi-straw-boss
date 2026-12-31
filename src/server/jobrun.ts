import {draining} from '../boxstart.ts';
import { serial } from "../jobs/serial.ts";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { gzip as gzipCb } from "node:zlib";
import { capDir, readBudget, readDevice } from "../capacity.ts";
import { createReservations } from "../capres.ts";
import { readJobs } from "../jobs/config.ts";
import { createProcs, type Look, type Procs } from "../jobs/proc.ts";
import type { Ref } from "../procs/proc.ts";
import { readRun, readRuns, type RunRecord, type RunState, runWork, transition } from "../jobs/ledger.ts";
import type { JobWire } from "../link/jobwire.ts";
import { TURN_REMOTE } from "../turnmark.ts";
import { mapProject } from "../pool/away.ts";
import { endClaim, endStrayClaims } from "../jobs/claim.ts";
import { newUid, postItem, scriptClaim } from "../pool/store.ts";
import { admitPoints } from "../workercap.ts";
import type { KindHandler } from "./jobsink.ts";
import { endWorkOf, takeWork } from "../work/store.ts";
import { type Git, runGit } from "./workeropen.ts";
import { serverCli } from "./version.ts";

// A box's runner of link jobs (docs/specs/2026-12-06-straw-link-later.md §1, A4): a job the holder took (holdjob.ts) waits here, queued by tier and then time, until the device's admission has room for its
// points (the worker cap's `admitPoints`, decision D3); then the box fetches its ref into a detached worktree, starts `cli.mjs job exec --id <id>` detached in a group of its own (no shell, no pi variables),
// and registers it as a pool script claim with that pid, so the device row, the supply tray, `under` and the hold count it with no capacity code of their own. Its points are counted once: the
// admission's reservation is held under the claim's own key (`pool:<uid>`, the uid minted before the admission), which the worker cap's rule retires as soon as a device row counts the claim. Each look (the minute's tick, and right after
// a job is taken or ends) checks the running ones through jobs/proc.ts, by pid and start time: an `exit.json` ends it, a process gone without one is an error, one found by its owner marker is adopted, and a
// stop (the time limit, a cancel, a revocation) reaps its group, SIGTERM then SIGKILL 10 s later. Every git, `ps` and file read here is async or a small sync write; nothing waits on a job.

export const QUEUE_MS = 120 * 60_000, HALT_AGAIN_MS = 60_000, TAIL = 64 * 1024, GIT_MS = 120_000;
const RANK = { urgent: 4, high: 3, normal: 2, low: 1 } as const, gzip = promisify(gzipCb);
type Exit = { code: number | null; signal: string | null; at: number };

export interface RunnerDeps {
	stateDir: string; now(): number; log(event: string, facts: Record<string, string | number | boolean>): void;
	/** An answer to the job's requester (jobops.ts `send`). */ send(rec: RunRecord, m: JobWire): void;
	/** The folder the team binds on this device. */ project(team: string): string | undefined;
	/** Why the sender may no longer run a job here (out of the roster, below dispatch, the box held by another), or none. */ allowed(rec: RunRecord): string | undefined;
	/** Seams for tests: git, the process lifecycle (jobs/proc.ts), the worktree folder. */
	git?: Git; procs?: Procs;
	/** The server's owner registry (procs.ts): job exec is an owner, so what it starts (heavy run, the program's own group, orphans in its worktree) is reaped when it ends. */
	owner?: { hello(h: Ref & { id: string; cwd: string }): void; bye(id: string): void };
	worktreeOf?(repo: string, id: string): string; env?: NodeJS.ProcessEnv; /** The CLI `job exec` runs from (version.ts `serverCli`). */ cli?: string;
}
/** The owner marker a job's process carries: how a record that lost its pid finds it. */
export const jobOwner = (rec: Pick<RunRecord, "id">) => `job-${rec.id.slice(0, 8)}`;
/** Who holds a job's pool claim: a script, so the pool counts it as a unit with no main. */
const scriptBy = (rec: Pick<RunRecord, "id">) => `script:${jobOwner(rec)}`;
/** The environment a job runs in: the server's, without the pi session, intercom and Herdr variables, with the requester's tier, and marked as a teammate's: its shell is of no session, and would else pass for the boss's own terminal. */
export function jobEnv(env: NodeJS.ProcessEnv, rec: RunRecord): NodeJS.ProcessEnv {
	const out: NodeJS.ProcessEnv = {};
	for (const [k, v] of Object.entries(env)) if (!/^(PI_SUBAGENT_ID|PI_INTERCOM_SESSION_ID|HERDR_|STRAW_BOSS_RUN_|STRAW_BOSS_ROLE|SB_SESSION_|SB_TOP_SESSION$)/.test(k)) out[k] = v;
	return { ...out, SB_TIER: rec.request.tier, STRAW_BOSS_OWNER: jobOwner(rec), [TURN_REMOTE]: "1" };
}
/** The result line: the last line the job's `summary` matches in the tail of its output, else its last line that is not empty. */
export function summaryOf(text: string, summary?: string): string {
	const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
	if (summary) { try { const re = new RegExp(summary); const hit = lines.filter((l) => re.test(l)).at(-1); if (hit) return hit; } catch { /* a bad regex reads as none */ } }
	return lines.at(-1) ?? "";
}

export function createJobRunner(d: RunnerDeps): KindHandler & { tick(): Promise<void>; units(team: string | undefined, share: string | undefined): { unit: string; state: string; monitors: string[] }[] } {
	const git = d.git ?? runGit, procs = d.procs ?? createProcs(), now = () => d.now();
	const worktreeOf = d.worktreeOf ?? ((repo, id) => join(homedir(), ".herdr", "worktrees", repo, `job-${id.slice(0, 8)}`));
	const refusedWhy = new Map<string, string>(), starting = new Set<string>(), halted = new Map<string, number>();
	const jobs = () => readRuns(d.stateDir).filter((r) => r.kind === "job");
	const queue = () => jobs().filter((r) => r.state === "queued").sort((a, b) => RANK[b.request.tier] - RANK[a.request.tier] || a.at - b.at);
	const move = (rec: Pick<RunRecord, "id">, from: readonly RunState[], change: Partial<RunRecord>) => transition(d.stateDir, rec.id, from, change);
	/** A queued job refused; nothing is said when it had moved on already. */
	const refuse = (rec: RunRecord, why: string) => { if (!move(rec, ["queued"], { state: "refused", endedAt: now() })) return; d.send(rec, { op: "refused", id: rec.id, why }); d.log("job-refused", { id: rec.id.slice(0, 8), name: rec.request.name, why: why.slice(0, 120) }); };
	const device = () => ((dir) => ({ room: () => readDevice(dir, Date.now()), store: createReservations(dir, Date.now) }))(capDir(join(d.stateDir, "board")));
	/** The time limit counts from when heavy run holds the slot (`slot.json`, jobs/exec.ts); until then the job may wait as long as the queue does, plus its limit. */
	const limitAt = (rec: RunRecord) => {
		let slot: number | undefined;
		try { slot = (JSON.parse(readFileSync(join(runWork(d.stateDir, rec.id), "slot.json"), "utf8")) as { at?: number }).at; } catch { /* still waiting for a slot */ }
		const limit = (rec.job?.timeoutMin ?? 60) * 60_000;
		return typeof slot === "number" ? slot + limit : (rec.startedAt ?? rec.at) + QUEUE_MS + limit;
	};
	const readExit = (rec: RunRecord): Exit | undefined => { try { return JSON.parse(readFileSync(join(runWork(d.stateDir, rec.id), "exit.json"), "utf8")) as Exit; } catch { return undefined; } };

	async function tail(rec: RunRecord): Promise<{ text: Buffer; size: number }> {
		const f = await open(join(runWork(d.stateDir, rec.id), "out.log"), "r").catch(() => undefined);
		if (!f) return { text: Buffer.alloc(0), size: 0 };
		try {
			const size = (await f.stat()).size, from = Math.max(0, size - TAIL), buf = Buffer.alloc(size - from);
			await f.read(buf, 0, buf.length, from);
			return { text: buf, size };
		} finally { await f.close(); }
	}
	async function finish(rec: RunRecord, exit: Exit | undefined): Promise<void> {
		const t = await tail(rec), text = t.text.toString("utf8");
		const outcome = rec.stopped === "timeout" ? "timeout" : rec.stopped ? "error" : !exit ? "error" : exit.code === 0 ? "pass" : exit.code === null && !exit.signal ? "error" : "fail";
		const line = rec.stopped === "cancelled" || rec.stopped === "revoked" ? `${rec.stopped}${summaryOf(text, rec.job?.summary) ? ` · ${summaryOf(text, rec.job?.summary)}` : ""}` : !exit && !rec.stopped ? "the runner ended without an exit code" : summaryOf(text, rec.job?.summary);
		const gz = await gzip(t.text), ms = Math.max(0, (exit?.at ?? now()) - (rec.startedAt ?? rec.at));
		const m: JobWire = { op: "result", id: rec.id, outcome, ...(exit?.code !== null && exit?.code !== undefined ? { exit: exit.code } : {}), ms, ...(rec.sha ? { sha: rec.sha } : {}), line, ...(t.size ? { file: { name: "out", bytes: t.text.length, sha256: createHash("sha256").update(gz).digest("hex"), gz, truncated: t.size > TAIL } } : {}) };
		const done = move(rec, ["running"], { state: "done", endedAt: now() });
		if (!done) return; // another look ended it
		halted.delete(rec.id);
		endWorkOf(d.stateDir, scriptBy(rec), !exit && !rec.stopped ? "lost" : "done", now(), !exit && !rec.stopped ? "its runner ended without an exit code" : "its job ended");
		d.owner?.bye(jobOwner(rec)); // what job exec left is the registry's to reap
		d.send(done, m);
		d.log("job-ended", { id: rec.id.slice(0, 8), name: rec.request.name, outcome, ms });
		if (rec.claim) endClaim(d.stateDir, rec.claim, now(), rec.sha, (error) => d.log("job-claim-failed", { id: rec.id.slice(0, 8), error: error.slice(0, 120) }));
		if (rec.worktree && rec.checkout && !rec.job?.keep) await git(["worktree", "remove", "--force", rec.worktree], rec.checkout, GIT_MS).catch((error: Error) => d.log("job-worktree-left", { id: rec.id.slice(0, 8), error: error.message.slice(0, 120) }));
	}
	/** Reaps a live job's group (TERM, then KILL after the grace), then looks again so its end is told; a job still there a minute later (the table could not be read) is reaped again. */
	function halt(rec: RunRecord, ref: Ref): void {
		const last = halted.get(rec.id);
		if (last !== undefined && now() - last < HALT_AGAIN_MS) return;
		halted.set(rec.id, now());
		d.log("job-stopped", { id: rec.id.slice(0, 8), why: rec.stopped ?? "" });
		void procs.stop(ref).catch((error: Error) => d.log("job-stop-failed", { id: rec.id.slice(0, 8), error: error.message.slice(0, 120) })).finally(() => void tick());
	}
	async function check(rec: RunRecord, look: Look): Promise<void> {
		const exit = readExit(rec);
		if (exit) return finish(rec, exit);
		if (look.state === "unknown") return; // the table could not be read: the next look decides
		if (look.state === "gone") return finish(rec, undefined);
		const up = (change: Partial<RunRecord>) => (rec = move(rec, ["running"], change) ?? rec);
		const found = rec.pid !== look.ref.pid || rec.started === undefined; // by its owner marker, or its start time is read only now: it becomes an owner in the registry then
		if (found || (look.ref.birth && !rec.birth)) up({ ...look.ref, starting: undefined }); // a record of an older version gets its birth here
		if (found && rec.worktree) d.owner?.hello({ ...look.ref, id: jobOwner(rec), cwd: rec.worktree });
		if (!rec.stopped && now() > limitAt(rec)) up({ stopped: "timeout" });
		const no = rec.stopped ? undefined : d.allowed(rec);
		if (no) up({ stopped: "revoked" }), d.log("job-revoked", { id: rec.id.slice(0, 8), why: no.slice(0, 120) });
		if (rec.stopped) halt(rec, look.ref); // a stop this server began, or one the last server began before it stopped
	}
	/** Starts an admitted job: the fetch, the worktree, the detached `job exec`, and the pool claim that counts its points. */
	async function begin(rec: RunRecord, reservation: string | undefined, uid: string): Promise<void> {
		const def = readJobs(d.stateDir).get(rec.request.name), drop = () => { if (reservation) try { device().store.drop(reservation); } catch { /* it expires */ } };
		if (!def) return (drop(), refuse(rec, `job ${rec.request.name} is no longer declared on this box`));
		const mapped = mapProject(d.project(rec.team), def.repo);
		if ("refusal" in mapped) return (drop(), refuse(rec, mapped.refusal));
		const checkout = mapped.project, ref = rec.request.ref!, worktree = worktreeOf(def.repo, rec.id);
		let sha: string;
		try {
			await git(["fetch", "--no-tags", "origin", ref], checkout, GIT_MS);
			sha = await git(["rev-parse", "FETCH_HEAD"], checkout, GIT_MS);
			await git(["worktree", "add", "--detach", worktree, sha], checkout, GIT_MS);
		} catch (error) {
			drop();
			d.log("job-fetch-failed", { id: rec.id.slice(0, 8), error: (error as Error).message.slice(0, 160) });
			return refuse(rec, `ref ${ref} not found on origin of ${def.repo}`);
		}
		mkdirSync(runWork(d.stateDir, rec.id), { recursive: true, mode: 0o700 });
		const job = { repo: def.repo, argv: def.argv, class: def.class, points: def.points, timeoutMin: def.timeoutMin, ...(def.summary ? { summary: def.summary.source } : {}), keep: def.keep };
		const blocked=draining(d.stateDir,now());
		if(blocked)refuse(rec,blocked);
		const running = !blocked&&move(rec, ["queued"], { state: "running", job, checkout, worktree, sha, startedAt: now() });
		if (!running) { // cancelled or revoked during the fetch: the cancel wins, nothing starts
			drop();
			if (!def.keep) await git(["worktree", "remove", "--force", worktree], checkout, GIT_MS).catch((error: Error) => d.log("job-worktree-left", { id: rec.id.slice(0, 8), error: error.message.slice(0, 120) }));
			return void d.log("job-start-dropped", { id: rec.id.slice(0, 8), why: "it moved on during the fetch" });
		}
		takeWork(d.stateDir, { owner: { kind: "job", id: scriptBy(rec) }, part: { origin: { kind: "job", device: rec.from, team: rec.team, ref: rec.id }, title: `job ${rec.request.name}` }, now: now(), cwd: checkout }); // whose work it is, before it starts; its pool claim below joins it
		const child = procs.start({ file: process.execPath, args: [d.cli ?? serverCli(), "job", "exec", "--id", rec.id], env: jobEnv(d.env ?? process.env, rec), pipes: false, owner: jobOwner(rec) }, {
			mark: () => void move(running, ["running"], { starting: now() }), pid: (pid) => void move(running, ["running"], { pid, starting: undefined }),
			started: (started, birth) => { const born = birth ? { birth } : {}, at = move(running, ["running"], { started, ...born }); if (at?.pid !== undefined) d.owner?.hello({ pid: at.pid, started, ...born, id: jobOwner(rec), cwd: worktree }); },
		});
		child.on("error", () => undefined);
		const pid = child.pid;
		if (pid === undefined) { drop(); return finish(move(running, ["running"], { starting: undefined }) ?? running, undefined); }
		const next = readRun(d.stateDir, rec.id) ?? running;
		try {
			const by = scriptBy(rec), item = postItem(d.stateDir, { project: checkout, task: { subject: `job ${rec.request.name} for ${rec.fromLabel}`, points: def.points, uid }, by, name: jobOwner(rec), now: now() });
			const got = scriptClaim(d.stateDir, item, { by, now: now(), pid, lease: now() + def.timeoutMin * 60_000 + 10 * 60_000 });
			if (!("refusal" in got)) move(next, ["running"], { claim: { key: got.key, item: item.id, n: got.n, ...(got.uid ? { uid: got.uid } : {}) } });
			if (!("refusal" in got) && got.uid !== uid) d.log("job-claim-uid", { id: rec.id.slice(0, 8), why: "the claim took another uid: its reservation expires in 10 minutes" });
			if (reservation) try { device().store.launched(reservation); } catch { /* it expires */ }
		} catch (error) { d.log("job-claim-failed", { id: rec.id.slice(0, 8), error: (error as Error).message.slice(0, 120) }); }
		d.log("job-started", { id: rec.id.slice(0, 8), name: rec.request.name, pid, sha: sha.slice(0, 12) });
	}
	/** The queue's front, while the admission has room: one job after another, each admitted before the next is read. */
	async function admitQueued(): Promise<void> {
		for (const rec of queue()) {
			if (starting.has(rec.id)) continue;
			const blocked=draining(d.stateDir,now());if(blocked){refuse(rec,blocked);continue;}
			const no = d.allowed(rec);
			if (no) { stop(rec, "revoked", no); continue; }
			if (now() - rec.at > QUEUE_MS) { refuse(rec, `not started in 120 minutes: ${refusedWhy.get(rec.id) ?? "no room on the box"}`); continue; }
			const def = readJobs(d.stateDir).get(rec.request.name), budget = readBudget(d.stateDir);
			let reservation: string | undefined;
			const uid = newUid();
			if (def && budget !== undefined) {
				const got = admitPoints(device(), budget, def.points, { session: scriptBy(rec), worker: `pool:${uid}` });
				if ("refusal" in got) { refusedWhy.set(rec.id, got.refusal); break; } // the front waits: what follows waits behind it, in order
				reservation = got.id;
			}
			starting.add(rec.id);
			try { await begin(rec, reservation, uid); } finally { starting.delete(rec.id); refusedWhy.delete(rec.id); }
		}
	}
	async function pass(): Promise<void> {
		const running = jobs().filter((r) => r.state === "running"), looks = await procs.look(running.map((r) => ({ ...(r.pid !== undefined ? { pid: r.pid } : {}), ...(r.started ? { started: r.started } : {}), birth: r.birth, owner: jobOwner(r) })));
		for (const [i, rec] of running.entries()) await check(rec, looks[i]!).catch((error: Error) => d.log("job-check-failed", { id: rec.id.slice(0, 8), error: error.message.slice(0, 160) }));
		const strays = endStrayClaims(d.stateDir, jobs(), now(), (error) => d.log("job-claim-failed", { error: error.slice(0, 120) }));
		if (strays) d.log("job-claims-ended", { count: strays });
		await admitQueued();
	}
	/** A queued job is refused; a running one is marked, and the next look (at once) reaps it after checking its identity. */
	function stop(rec: RunRecord, why: "cancelled" | "revoked", reason?: string): void {
		const fresh = readRun(d.stateDir, rec.id) ?? rec;
		if (fresh.state === "queued") return refuse(fresh, why === "cancelled" ? "cancelled by its sender" : `revoked: ${reason ?? "the sender may no longer run jobs here"}`);
		if (fresh.state !== "running" || fresh.stopped) return;
		move(fresh, ["running"], { stopped: why });
		void tick();
	}
	const tick = serial(pass, (error) => d.log("job-tick-failed", { error: error.message.slice(0, 160) }));
	return {
		names: () => [...readJobs(d.stateDir).keys()],
		admit(rec) {
			const queued = queue(); // its size was decided before the run was recorded (link/jobadmit.ts)
			move(rec, ["queued"], { wait: "room" });
			setImmediate(() => void tick());
			return { op: "queued", id: rec.id, position: Math.max(1, queued.findIndex((r) => r.id === rec.id) + 1), wait: "room" };
		},
		stop: (rec, why) => stop(rec, why),
		tick,
		/** The box's job rows for `team`'s controllers, only when the team's policy shares status, as every unit row (presence shares none). */
		units: (team, share) => share !== "status" ? [] : jobs().filter((r) => (r.state === "queued" || r.state === "running") && (team === undefined || r.team === team)).map((r) => ({ unit: `job ${r.request.name}`, state: r.state, monitors: [] })),
	};
}
