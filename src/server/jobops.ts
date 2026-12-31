import type { Deliver } from "./jobdeliver.ts";
import { type Answer, type AskDeps, type Caller, createAsk, type JobHolder } from "./jobask.ts";
import { createSink, type Handlers } from "./jobsink.ts";

// The sb server's job wire (docs/specs/2026-12-06-straw-link-later.md §0), both sides of it: the requester's (jobask.ts: link_job's actions and the answers told to the session that asked) and the
// runner's (jobsink.ts: the holder's sink and the handlers of each kind). Who may ask is decided in link/jobadmit.ts. This module only joins them and routes the standing main's approve and decline.

export { took, resultLine, NO_ANSWER_MS, LIST_WAIT_MS, LIST_KEEP_MS, type Caller, type JobHolder } from "./jobask.ts";
export type { EvidenceHandler, KindHandler } from "./jobsink.ts";
export interface JobDeps {
	stateDir: string; now(): number; log(event: string, facts: Record<string, string | number | boolean>): void;
	holder(): JobHolder | undefined;
	/** Whether this computer is attended (no unattended policy). */ attended(): boolean;
	deliver: Pick<Deliver, "deliver">;
	handlers?: Handlers;
	/** What was sent to the machines (remote.ts). */ remote?: AskDeps["remote"];
}

export function createJobs(d: JobDeps) {
	const s = (body: Record<string, unknown>, k: string) => (typeof body[k] === "string" ? (body[k] as string).trim() : "");
	async function decide(body: Record<string, unknown>, c: Caller): Promise<Answer> {
		const ev = d.handlers?.evidence;
		if (!ev) return { ok: false, error: "This computer serves no evidence" };
		if (!c.standing) return { ok: false, error: "Only this computer's standing main approves or declines evidence requests" };
		return ev.decide(c.name, s(body, "id"), body.action === "approve", s(body, "why"));
	}
	const ask = createAsk({ ...d, decide });
	const runner = createSink({ ...d, answered: ask.answered });
	return {
		sink: runner.sink,
		send: runner.send,
		/** The `link-job` holder op of a session (linkwaitsops.ts). */
		op: ask.op,
		waking: ask.waking,
		/** The requester's look, then each handler's. */
		async tick(): Promise<void> {
			await ask.tick();
			for (const h of [runner.handler("job"), runner.handler("evidence")]) await h?.tick?.().catch((error: Error) => d.log("job-tick-failed", { error: error.message.slice(0, 160) }));
		},
	};
}
export type Jobs = ReturnType<typeof createJobs>;
