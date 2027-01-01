import { type Ctx, probe, type Probe } from "./client.ts";
import { loadFactor, systemLoadPerCore } from "./load.ts";
import type { ServerRecord } from "./record.ts";
import { callControl, ControlError } from "./socket.ts";

// A server that runs and answers its hello late is waited for, not taken as gone (docs/how-it-works.md, A slow sb server). On 2026-11-29 and 11-30 (load 4 to 5.5 per core) a session's look gave up
// on the hello after 2 s and failed the request before sending it: a tower run's polls, its tool calls and its tower_done all failed so ("runs but did not answer hello", 13 run transcripts), and the
// server, which heard no poll for 30 s, ended 19 runs as crashed. A look now gives the hello a window stretched by the load and asks again while nothing was sent.

/** The look's probe of the hello, the hello of the request's own connection, and how long a look asks again for a hello that comes late (never past the request's own timeout or deadline). */
export const PROBE_MS = 2000, HELLO_MS = 5000, PATIENCE_MS = 30_000;
const FIRST_GAP = 250, MAX_GAP = 2000;

/** The windows and the load a look uses (tests set them). */
export interface Patience { load?: () => number; probeMs?: number; helloMs?: number; patienceMs?: number }
type Answer = { ok: boolean; error?: string; [key: string]: unknown };

/**
 * The probe and the send of one request of a look (server-look.ts `ask`). Each is asked again, after a gap that grows from 250 ms to 2 s, while the server's hello comes late (a probe that timed out
 * on a server that runs; a request whose hello timed out before it was written). They share one time before sending (`presend`: `patienceMs`, the request's own timeout or its deadline, the first to
 * come): each try has what is left of it for its hello, and a request is not sent once it has passed (review F005). Once sent, the command waits for its answer for its own time. A failure after the
 * request was written is never asked again: it may have been carried out. A claim's failure before it was written tells the run it may claim again (runmode.ts `claimRun`).
 */
export function patience(ctx: Ctx, request: Record<string, unknown>, o: { timeoutMs: number; deadline?: number } & Patience) {
	const factor = loadFactor((o.load ?? systemLoadPerCore)()), presend = Math.min(o.deadline ?? Infinity, ctx.now() + Math.min(o.timeoutMs, o.patienceMs ?? PATIENCE_MS));
	const probeMs = Math.round((o.probeMs ?? PROBE_MS) * factor), helloMs = Math.round((o.helloMs ?? HELLO_MS) * factor), left = () => presend - ctx.now();
	const again = async <T>(attempt: () => Promise<T>, late: (got: T) => boolean): Promise<T> => {
		for (let gap = FIRST_GAP; ; gap = Math.min(gap * 2, MAX_GAP)) {
			const got = await attempt();
			if (!late(got) || ctx.now() + gap >= presend) return got;
			await ctx.sleep(gap);
		}
	};
	const retryHello = request.cmd === "claim" ? { retryHello: true } : {};
	/** `heard`: the answer is the server's own; without it nobody answered, and `answer` says why. */
	const tell = (record: ServerRecord) => again(async (): Promise<{ answer: Answer; heard?: true; late?: true }> => {
		const ms = o.deadline === undefined ? o.timeoutMs : Math.max(1, Math.min(o.timeoutMs, o.deadline - ctx.now())), budget = left();
		if (budget <= 0) return { answer: { ok: false, error: `the sb server (pid ${record.pid}) did not answer hello before the request's time to reach it ran out`, ...retryHello } };
		try {
			const { reply } = await callControl(record.socket, record.secret, { ...request, cmd: String(request.cmd) }, ms, Math.min(helloMs, budget), { at: presend, now: ctx.now });
			return reply ? { answer: reply, heard: true } : { answer: { ok: false, error: "the sb server gave no answer" } };
		} catch (error) {
			if (request.cmd === "core-move" && error instanceof ControlError && error.sent) return { answer: { ok: false, error: "unconfirmed" } };
			const late = error instanceof ControlError && error.failure === "timeout" && !error.sent;
			// `unconfirmed`: the request was written and no answer came, so it may have been carried out.
			return { answer: { ok: false, error: (error as Error).message, ...(error instanceof ControlError && error.sent ? { unconfirmed: true } : {}), ...(late ? retryHello : {}) }, ...(late ? { late: true as const } : {}) };
		}
	}, (got) => got.late === true);
	return {
		retryHello, tell,
		probe: (): Promise<Probe> => again(() => probe(ctx, o.deadline, false, Math.max(1, Math.min(probeMs, left()))), (seen) => seen.slow === true && !seen.live),
		send: async (record: ServerRecord): Promise<Answer> => (await tell(record)).answer,
	};
}
