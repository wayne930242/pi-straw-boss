import {draining} from '../boxstart.ts';
import { heldHere } from "../hold.ts";
import { loadWire, readRun, readRuns, type RunRecord, storeWire, writeRun } from "../jobs/ledger.ts";
import type { LinkHolder } from "../link/holder.ts";
import { policyOf } from "../link/jobadmit.ts";
import type { JobIn, JobKind, JobPolicy, JobSink, JobWire } from "../link/jobwire.ts";
import { restrictLabel } from "../link/text.ts";

// The runner's side of the job wire (docs/specs/2026-12-06-straw-link-later.md §0): the holder's sink. It tells the decision on a `run` (link/jobadmit.ts) what this device declares and what its ledger
// holds, records a `run` the decision let through and hands it to the handler of its kind (jobrun.ts for a job, evidencerun.ts for evidence), and sends what a handler answers later. Only I/O: every
// rule of who may ask is in `admit`.

type Answer = { ok: boolean; error?: string; [key: string]: unknown };
/** What a kind's handler does on the device that runs it: its names, a run that passed the checks (written, queued), a stop, and its look at the queue. */
export interface KindHandler {
	names(): string[];
	admit(rec: RunRecord): JobWire;
	stop(rec: RunRecord, why: "cancelled" | "revoked"): void;
	tick?(): Promise<void>;
}
/** Evidence adds who may ask, and the standing main's decision. */
export interface EvidenceHandler extends KindHandler { requesters(): "team" | string[]; decide(by: string, id: string, ok: boolean, why: string): Promise<Answer> }
export interface Handlers { job?: KindHandler; evidence?: EvidenceHandler }
export interface SinkDeps {
	stateDir: string; now(): number; log(event: string, facts: Record<string, string | number | boolean>): void;
	holder(): Pick<LinkHolder, "sendJob"> | undefined;
	/** Whether this computer is attended (no unattended policy). */ attended(): boolean;
	/** The runner's handlers: `job` on a box (jobrun.ts), `evidence` on the device that serves it (evidencerun.ts). Absent: that kind is refused as not declared. */
	handlers?: Handlers;
	/** A runner's answer for a request of this computer (the requester's side, jobask.ts). */
	answered(m: JobIn): void;
}

export function createSink(d: SinkDeps) {
	const handler = (kind: JobKind): KindHandler | undefined => d.handlers?.[kind];
	let withheldSaid: string | undefined;
	/** An answer to a requester, sent once the holder's lock is let go: a requester gone from the team drops it, logged. */
	const send = (rec: RunRecord, m: JobWire) => {
		const holder = d.holder(), fresh = readRun(d.stateDir, rec.id);
		if (fresh) writeRun(d.stateDir, { ...fresh, last: storeWire(m) });
		if (!holder) return void d.log("job-answer-unsent", { id: rec.id.slice(0, 8), op: m.op, why: "no holder" });
		void holder.sendJob(rec.team, rec.from, m).catch((error: Error) => d.log("job-answer-unsent", { id: rec.id.slice(0, 8), op: m.op, why: error.message.slice(0, 120) }));
	};
	const sink: JobSink = {
		policy(): JobPolicy {
			const ev = d.handlers?.evidence, held = heldHere(d.stateDir, d.now())?.device;
			const { policy, withheld } = policyOf({ attended: d.attended(), jobs: handler("job")?.names() ?? [], ...(ev ? { evidence: { targets: ev.names(), requesters: ev.requesters() } } : {}), ...(held ? { heldBy: held } : {}) });
			if (withheld !== withheldSaid) { withheldSaid = withheld; if (withheld) d.log("evidence-withheld", { why: withheld }); }
			return policy;
		},
		ledger(from, id) {
			const existing = readRun(d.stateDir, id), all = readRuns(d.stateDir), mine = all.filter((r) => r.from === from && r.kind === "evidence");
			return {
				...(existing ? { existing: { from: existing.from, ...(existing.last ? { last: loadWire(existing.last) } : {}) } } : {}),
				queued: all.filter((r) => r.kind === "job" && r.state === "queued").length,
				open: mine.filter((r) => r.state !== "done" && r.state !== "refused").length, hour: mine.filter((r) => d.now() - r.at < 3600_000).length,
			};
		},
		take(m) {
			const w = m.message as Extract<JobWire, { op: "run" }>, h = handler(w.kind);
			const blocked=w.kind==='job'&&draining(d.stateDir,d.now());if(blocked)return {op:'refused',id:w.id,why:blocked};
			if (!h) return { op: "refused", id: w.id, why: `this device runs no ${w.kind}` };
			const { id: _i, op: _o, ...request } = w;
			const rec: RunRecord = { v: 1, id: w.id, kind: w.kind, team: m.team, from: m.from, fromLabel: restrictLabel(m.fromLabel), request, sentAt: m.sentAt, at: d.now(), state: "queued" };
			writeRun(d.stateDir, rec);
			const reply = h.admit(rec), now = readRun(d.stateDir, rec.id);
			if (now) writeRun(d.stateDir, { ...now, last: storeWire(reply) });
			return reply;
		},
		cancel(m) {
			const rec = readRun(d.stateDir, m.message.id);
			if (!rec || rec.from !== m.from || rec.state === "done" || rec.state === "refused") return undefined;
			handler(rec.kind)?.stop(rec, "cancelled");
			return undefined; // the handler answers with the run's end (`refused` or `result: error: cancelled`)
		},
		answered: (m) => d.answered(m),
		dropped: (team, device, m) => d.log("job-answer-dropped", { team: team.slice(0, 6), device: device.slice(0, 6), op: m.op }),
	};
	return { sink, send, handler };
}
