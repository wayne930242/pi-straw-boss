import { serial } from "../jobs/serial.ts";
import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { gzip as gzipCb } from "node:zlib";
import { resolveExe } from "../exe.mjs";
import { type EvidenceTarget, readEvidence } from "../jobs/config.ts";
import { jobsDir, readRun, readRuns, type RunRecord, type RunState, runWork, transition } from "../jobs/ledger.ts";
import { createProcs, type Procs } from "../jobs/proc.ts";
import { JOB_LIMITS, type JobWire, type Outcome } from "../link/jobwire.ts";
import { blankUser } from "./carmirror.ts";
import {draining} from '../boxstart.ts';
import type { createApproval } from "./evidenceapprove.ts";
import type { EvidenceHandler } from "./jobsink.ts";

// The device that serves evidence runs an approved query (docs/specs/2026-12-06-straw-link-later.md §2 "Who runs it"): its target's program with no shell and no TTY, stdin the query (or nothing, with the
// query in `query.sql` for `{file}`), in `jobs/run/<id>/`. Stdout goes to `result.txt` up to the target's `maxBytes`, then a marker; the first 4 KiB of stderr is kept. Two run at once and the rest wait;
// they are light, so they take no heavy slot. The process is started, stopped and found again through jobs/proc.ts: a stop is SIGTERM to its group and SIGKILL 10 s later, and a query a stopped server
// left running is found by its pid and start time (or its owner marker) and reaped at the next server's first look. sb filters no SQL: the target's read-only login is the guard (D4). The result file, with a short header, goes back gzipped; past 128 KiB the head that fits
// goes and the full file stays here 7 days. `jobs/evidence.log` keeps one line per request with no query text and no rows.

export const AT_ONCE = 2, STDERR_KEPT = 4096;
const CUT = "\n[sb: cut here at the target's maxBytes; the full output was not kept]\n";
export interface EvidenceDeps {
	stateDir: string; now(): number; log(event: string, facts: Record<string, string | number | boolean>): void;
	/** An answer to the requester (jobops.ts `send`). */ send(rec: RunRecord, m: JobWire): void;
	approval: ReturnType<typeof createApproval>;
	/** Why the requester may no longer have its result (it left the team), or none. */ allowed(rec: RunRecord): string | undefined;
	/** This computer's label, for the header. */ label(): string;
	env?: NodeJS.ProcessEnv;
	/** The process lifecycle (jobs/proc.ts); a test's grace before SIGKILL. */ procs?: Procs; killAfterMs?: number;
}
/** The owner marker an evidence query's process carries. */
export const evidenceOwner = (rec: Pick<RunRecord, "id">) => `evidence-${rec.id.slice(0, 8)}`;
const kb = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`);

const gzip = promisify(gzipCb);
/** The head of `text` whose gzip fits `limit`: the whole when it fits, else a shorter head each try. Off the main loop (zlib's thread pool); a text far over the limit is cut to 16 times it first, which no SQL output compresses past. */
export async function fitGzip(text: Buffer, limit: number = JOB_LIMITS.file): Promise<{ gz: Buffer; kept: number }> {
	let kept = Math.min(text.length, limit * 16), gz = await gzip(text.subarray(0, kept));
	while (gz.length > limit && kept > 0) { kept = Math.floor(kept * (limit / gz.length) * 0.95); gz = await gzip(text.subarray(0, kept)); }
	return { gz, kept };
}

export function createEvidence(d: EvidenceDeps): EvidenceHandler & { tick(): Promise<void> } {
	const procs = new Map<string, { child: ChildProcess; timer: ReturnType<typeof setTimeout>; stopped?: "cancelled" | "revoked" | "timeout" }>(), life = d.procs ?? createProcs();
	const ending = new Set<string>(); // child closed: its slot is free, but this server still owns its result
	const halt = (child: ChildProcess) => life.stopChild(child, d.killAfterMs);
	const move = (rec: Pick<RunRecord, "id">, from: readonly RunState[], change: Partial<RunRecord>) => transition(d.stateDir, rec.id, from, change);
	const audit = (rec: RunRecord, outcome: string, bytes: number) => {
		const line = { id: rec.id, device: rec.from, session: rec.request.by, target: rec.request.name, query: createHash("sha256").update(rec.request.query ?? "").digest("hex"), approval: rec.approval ? { via: rec.approval.via, by: rec.approval.by } : null, outcome, bytes, at: rec.at, ended: d.now() };
		try { mkdirSync(jobsDir(d.stateDir), { recursive: true, mode: 0o700 }); appendFileSync(join(jobsDir(d.stateDir), "evidence.log"), `${JSON.stringify(line)}\n`, { mode: 0o600 }); } catch (error) { d.log("evidence-audit-failed", { error: (error as Error).message.slice(0, 120) }); }
	};
	const refuse = (rec: RunRecord, why: string) => { if (!move(rec, ["queued", "approval"], { state: "refused", endedAt: d.now() })) return; d.send(rec, { op: "refused", id: rec.id, why }); audit(rec, "refused", 0); };
	const end = async (rec: RunRecord, outcome: Outcome, line: string, exit?: number, file?: { body: Buffer; total: number }) => {
		let wire: JobWire = { op: "result", id: rec.id, outcome, ...(exit !== undefined ? { exit } : {}), ms: Math.max(0, d.now() - (rec.startedAt ?? rec.at)), line };
		if (file) { const fit = await fitGzip(file.body); wire = { ...wire, file: { name: rec.request.name, bytes: fit.kept, sha256: createHash("sha256").update(fit.gz).digest("hex"), gz: fit.gz, truncated: fit.kept < file.body.length } }; }
		const done = move(rec, ["running", "queued"], { state: "done", endedAt: d.now() });
		if (!done) return; // ended another way first
		const no = d.allowed(done);
		if (no) d.log("evidence-result-dropped", { id: rec.id.slice(0, 8), why: no.slice(0, 120) });
		else d.send(done, wire);
		audit(done, outcome, file?.total ?? 0);
	};
	function run(rec: RunRecord, target: EvidenceTarget): void {
		const dir = runWork(d.stateDir, rec.id), query = rec.request.query ?? "", qfile = join(dir, "query.sql");
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		if (target.stdin === "file") writeFileSync(qfile, query, { mode: 0o600 });
		const args = target.argv.map((a) => a.split("{file}").join(qfile));
		let file: string;
		try { file = resolveExe(args[0]!, { env: d.env ?? process.env }); } catch (error) { move(rec, ["queued"], { startedAt: d.now() }); return void end(rec, "error", `the target's program cannot be found: ${(error as Error).message.slice(0, 120)}`); }
		const started = move(rec, ["queued"], { state: "running", startedAt: d.now() });
		if (!started) return; // refused or cancelled meanwhile: nothing starts
		const child = life.start({ file, args: args.slice(1), cwd: dir, env: d.env ?? process.env, pipes: true, owner: evidenceOwner(rec) }, {
			mark: () => void move(rec, ["running"], { starting: d.now() }), pid: (pid) => void move(rec, ["running"], { pid, starting: undefined }), started: (started, birth) => void move(rec, ["running"], { started, ...(birth ? { birth } : {}) }),
		});
		const out: Buffer[] = [];
		let size = 0, cut = false, err = "";
		child.stdout!.on("data", (b: Buffer) => { if (cut) return; if (size + b.length > target.maxBytes) { out.push(b.subarray(0, target.maxBytes - size), Buffer.from(CUT)); size = target.maxBytes; cut = true; } else { out.push(b); size += b.length; } });
		child.stderr!.setEncoding("utf8").on("data", (t: string) => { if (err.length < STDERR_KEPT) err = (err + t).slice(0, STDERR_KEPT); });
		child.stdin!.on("error", () => undefined);
		child.stdin!.end(target.stdin === "query" ? query : "");
		const timer = setTimeout(() => { const p = procs.get(rec.id); if (p) p.stopped ??= "timeout"; halt(child); }, target.timeoutSec * 1000);
		timer.unref();
		procs.set(rec.id, { child, timer });
		const finish = async (code: number | null, error?: string): Promise<void> => {
			const p = procs.get(rec.id);
			clearTimeout(timer);
			ending.add(rec.id);
			procs.delete(rec.id);
			soon(); // a slot is free: the next approved query starts
			const now = readRun(d.stateDir, rec.id) ?? started, body = Buffer.concat(out), stopped = p?.stopped;
			const first = blankUser(err.trim().split("\n")[0] ?? "").slice(0, 160);
			if (stopped === "cancelled" || stopped === "revoked") return end(now, "error", stopped);
			if (stopped === "timeout") return end(now, "timeout", `timed out after ${target.timeoutSec}s${first ? ` · ${first}` : ""}`, code ?? undefined);
			if (error || code === null) return end(now, "error", error ? `could not run: ${error.slice(0, 120)}` : `ended by a signal${first ? ` · ${first}` : ""}`);
			if (code !== 0) return end(now, "fail", first || `exit ${code}`, code);
			const header = [`# evidence «${rec.request.name}»`, `# query sha256: ${createHash("sha256").update(query).digest("hex")}`, `# provider: ${d.label()}`, `# approved by: ${now.approval?.by ?? "?"} (${now.approval?.via ?? "?"})`, `# ran: ${new Date(now.startedAt ?? d.now()).toISOString()}`, `# exit: ${code}`, `# bytes: ${size}${cut ? " (cut at maxBytes)" : ""}`, "", ""].join("\n");
			const result = Buffer.concat([Buffer.from(header), body]);
			await writeFile(join(dir, "result.txt"), result, { mode: 0o600 });
			const lines = body.toString("utf8").split("\n").filter((l, i, all) => l !== "" || i < all.length - 1).length;
			return end(now, "pass", `${lines} lines, ${kb(size)}${cut ? " (cut at maxBytes)" : ""} · approved by ${now.approval?.by ?? "?"}`, 0, { body: result, total: result.length });
		};
		const closed = (code: number | null, error?: string) => {
			if (!procs.has(rec.id)) return; // error and close may both fire; finish takes the child synchronously
			void finish(code, error).catch((cause: Error) => d.log("evidence-end-failed", { id: rec.id.slice(0, 8), error: cause.message.slice(0, 120) })).finally(() => ending.delete(rec.id));
		};
		child.once("close", closed);
		child.once("error", (error: Error) => closed(null, error.message));
	}
	const targets = () => readEvidence(d.stateDir).targets;
	async function pass(): Promise<void> {
		d.approval.tick();
		const all = readRuns(d.stateDir).filter((r) => r.kind === "evidence");
		// A query a stopped server left running: its output went with that server, so it is reaped (when it is still that process) and ended.
		const left = all.filter((r) => r.state === "running" && !procs.has(r.id) && !ending.has(r.id)), looks = await life.look(left.map((r) => ({ ...(r.pid !== undefined ? { pid: r.pid } : {}), ...(r.started ? { started: r.started } : {}), birth: r.birth, owner: evidenceOwner(r) })));
		for (const [i, rec] of left.entries()) {
			const look = looks[i]!;
			if (look.state === "unknown") continue;
			if (look.state === "live") await life.stop(look.ref, d.killAfterMs).catch((error: Error) => d.log("evidence-stop-failed", { id: rec.id.slice(0, 8), error: error.message.slice(0, 120) }));
			await end(rec, "error", "the provider's sb server restarted while the query ran");
		}
		for (const rec of all.filter((r) => r.state === "queued" && r.approval).sort((a, b) => a.at - b.at)) {
			if (procs.size >= AT_ONCE) break;
			const no = draining(d.stateDir,d.now()) ?? d.allowed(rec), target = targets().get(rec.request.name);
			if (no) { refuse(rec, no); continue; }
			if (!target) { refuse(rec, "target no longer declared"); continue; }
			run(rec, target);
		}
	}
	const tick = serial(pass, (error) => d.log("evidence-tick-failed", { error: error.message.slice(0, 160) }));
	const soon = () => setImmediate(() => void tick());
	return {
		names: () => [...targets().keys()],
		requesters: () => readEvidence(d.stateDir).requesters,
		admit(rec) {
			const target = targets().get(rec.request.name);
			if (!target) return (move(rec, ["queued"], { state: "refused", endedAt: d.now() }), { op: "refused", id: rec.id, why: "target no longer declared" });
			const answer = d.approval.admit(rec, target);
			soon();
			return answer;
		},
		stop(rec, why) {
			const p = procs.get(rec.id);
			if (p) { p.stopped = why; halt(p.child); return; }
			const fresh = readRun(d.stateDir, rec.id);
			if (fresh?.state === "approval") d.approval.withdraw(fresh, why === "cancelled" ? "cancelled by its sender" : "revoked");
			else if (fresh?.state === "queued") refuse(fresh, why === "cancelled" ? "cancelled by its sender" : "revoked");
		},
		async decide(by, id, ok, why) { const r = await d.approval.decide(by, id, ok, why); soon(); return r; },
		tick,
	};
}
