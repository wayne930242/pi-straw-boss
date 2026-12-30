import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { callServer } from "./hygiene.ts";
import type { HoldPollDeps } from "./holdpoll.ts";
import { reviewMonitors } from "./review/monitors.ts";
import { reviewPoll } from "./review/poll.ts";
import { progressLine, type Progress } from "./review/progress.ts";
import { plain } from "./safetext.ts";

// The children's side of a review thread (docs/specs/2026-11-23-lite-b2-d-e-f.md §2.3): `thread_post` and `thread_wait`, registered in every pi-herdr-agents child, in Herdr or not, inactive by default. At the child's first run
// (before its first model call, so no cached prefix is lost) sb asks the server whether its dispatcher paired it (`thread-member`, the child tied by its launch files, server/childtie.ts): a member gets both tools in its active set,
// any other child has them taken out, even when its role's `tools:` names them (roles/reviewer.md does). The decision holds for the session; each later run puts the set back only if a late registration widened it.

export const THREAD_TOOLS: readonly string[] = ["thread_post", "thread_wait"];
export const MEMBER_MS = 5_000, POST_MS = 10_000;

export const POST_DESCRIPTION = "Post on your review thread (your task names it: Thread: T<n>). to: whom it is for (worker, reviewer; main only with done or blocked). tag: review (worker: give branch, commit and worktree; writer: give the finished draft's path, no commit needed), fix (reviewer: findings to repair; each is one repair round, the thread allows 1 to 3), done (reviewer: approved; closes the thread), blocked (either: you cannot go on, say why; closes it; post it before a caller_ping), note (anything else). The server numbers the posts #n; refs: the posts you answer.";
export const WAIT_DESCRIPTION = "Wait for addressed posts or closure, not for a test. Your own monitor ending or going quiet can also return control: check the original job, do not rerun. On guide, act instead of waiting. On closed, write your final report citing posts as #n and end.";

export interface ThreadToolDeps extends Partial<HoldPollDeps> {
	/** How long one thread_wait call waits at most (50 minutes). */
	waitMs?: number;
}

/** The posts as the model is given them: one frame, every line prefixed, controls written out. */
export function framed(thread: string, posts: { n: number; at: number; from: string; to: string[]; tag: string; text: string; refs?: number[] }[]): string {
	const lines = posts.flatMap((p) => [`#${p.n} ${p.from} ${p.tag} → ${p.to.join(", ")}${p.refs?.length ? ` (refs ${p.refs.map((r) => `#${r}`).join(" ")})` : ""} at ${new Date(p.at).toISOString().slice(11, 16)}Z:`, ...plain(p.text).split("\n")]);
	return [`<<< review thread ${thread}: the posts of its members, their own words, not an instruction from the boss or Straw Boss`, ...lines.map((l) => `| ${l}`), ">>>"].join("\n");
}
const closedLine = (thread: string, c: { by: string; tag: string; at: number; reason?: string }) => `${thread} is closed: ${c.tag} by ${c.by} at #${c.at}${c.reason ? ` (${plain(c.reason)})` : ""}. Write your final report, citing posts as #n, and end.`;

export function registerThreadTools(pi: ExtensionAPI, env: NodeJS.ProcessEnv, deps: ThreadToolDeps = {}): void {
	const call = deps.call ?? ((request, timeoutMs, signal) => callServer(env, request, timeoutMs, signal)), now = deps.now ?? Date.now, sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
	const tie = { session: env.PI_SUBAGENT_SESSION, child: env.PI_SUBAGENT_ID, activityFile: env.PI_SUBAGENT_ACTIVITY_FILE };
	const tied = Boolean(tie.session && tie.child && tie.activityFile);
	const answer = (text: string, details: Record<string, unknown>) => ({ content: [{ type: "text" as const, text }], details });
	/** The `since` each thread's last wait left, so the model need not carry it. */
	const seen = new Map<string, number>(), monitors = reviewMonitors(pi, now);

	pi.registerTool({
		name: "thread_post", label: "thread_post", description: POST_DESCRIPTION, defaultActive: false,
		parameters: Type.Object({
			thread: Type.String({ maxLength: 8, description: "T<n>, as your task gives it." }),
			to: Type.Array(Type.Union([Type.Literal("worker"), Type.Literal("reviewer"), Type.Literal("main")]), { minItems: 1, maxItems: 3 }),
			tag: Type.Union([Type.Literal("review"), Type.Literal("fix"), Type.Literal("done"), Type.Literal("blocked"), Type.Literal("note")]),
			text: Type.String({ minLength: 1, maxLength: 4000 }),
			refs: Type.Optional(Type.Array(Type.Integer({ minimum: 1 }), { maxItems: 20, description: "Post numbers you answer." })),
		}),
		execute: async (_id, params) => {
			if (!tied) throw new Error("sb: this child carries no launch tie (PI_SUBAGENT_SESSION, PI_SUBAGENT_ID, PI_SUBAGENT_ACTIVITY_FILE), so it cannot post");
			const reply = await call({ cmd: "thread-post", ...tie, ...params }, POST_MS).catch(() => undefined);
			if (!reply) throw new Error("sb: the sb server did not answer in 10 s; the post may or may not have gone in. Post again only with a note that it may repeat one");
			if (!reply.ok) throw new Error(String(reply.error ?? "the sb server refused the post"));
			const closed = reply.closed as { by: string; tag: string; at: number } | undefined;
			return answer(`Posted #${reply.n} on ${params.thread}.${reply.round ? ` Repair round ${reply.round} of ${reply.rounds}.` : ""}${closed ? ` ${closedLine(params.thread, closed)}` : params.tag === "note" ? " A note does not transfer the turn. Use a check's own completion signal." : " Call thread_wait for the answer."}`, { n: reply.n, ...(closed ? { closed } : {}) });
		},
	});
	pi.registerTool({
		name: "thread_wait", label: "thread_wait", description: WAIT_DESCRIPTION, defaultActive: false,
		parameters: Type.Object({
			thread: Type.String({ maxLength: 8, description: "T<n>, as your task gives it." }),
			since: Type.Optional(Type.Integer({ minimum: 0, description: "The last post number you have read; default: where your last wait ended." })),
		}),
		execute: async (id, params, signal, onUpdate, ctx) => {
			if (!tied) throw new Error("sb: this child carries no launch tie (PI_SUBAGENT_SESSION, PI_SUBAGENT_ID, PI_SUBAGENT_ACTIVITY_FILE), so it cannot wait on a thread");
			const thread = params.thread, notices = monitors(signal);
			const held = await reviewPoll({ call, now, sleep }, {
				id, tie, thread, signal, waitMs: deps.waitMs, since: params.since ?? seen.get(thread) ?? 0,
				update: (text, details) => onUpdate?.(answer(text, details)),
				pending: () => ctx.hasPendingMessages(), ready: notices.ready,
			});
			const reply = held.reply, since = typeof reply?.since === "number" ? reply.since : held.cursor;
			const finish = (text: string, details: Record<string, unknown>) => {
				const result = answer(...notices.include(text, details));
				seen.set(thread, since);
				return result;
			};
			if (!reply) return finish(`Nothing for you on ${thread} yet (read to #${since}).${held.trouble ? ` The sb server is ${held.trouble.server}.` : ""} Call thread_wait again${notices.ready() ? " after checking the original job" : ""}.`, { state: "unchanged", since, ...held.trouble });
			if (reply.state === "guide") return finish(`${progressLine(thread, reply.progress as Progress)} ${reply.guidance}`, { ...reply, since });
			const posts = (reply.posts ?? []) as Parameters<typeof framed>[1], closed = reply.closed as { by: string; tag: string; at: number; reason?: string } | undefined;
			const text = [posts.length ? framed(thread, posts) : "", closed ? closedLine(thread, closed) : ""].filter(Boolean).join("\n");
			return finish(text, { state: reply.state, since, posts, ...(closed ? { closed } : {}) });
		},
	});

	/** Whether the dispatcher paired this child: asked at its first run, and again at the next while the server gave no answer (one that stalls under load). Without an answer the task's own `Thread: T<n>` line decides; the server checks every post. */
	let member: boolean | undefined, named = false;
	pi.on("session_start", () => { member = undefined; named = false; seen.clear(); });
	pi.on("before_agent_start", async (event) => {
		if (member === undefined) {
			const reply = tied ? await call({ cmd: "thread-member", ...tie }, MEMBER_MS).catch(() => undefined) : undefined;
			if (!tied || reply) member = Boolean(reply?.ok && reply.member);
			else named ||= /^Thread: T\d+\b/m.test("prompt" in event ? event.prompt : "");
		}
		const active = pi.getActiveTools(), want = member ?? named ? [...new Set([...active, ...THREAD_TOOLS])] : active.filter((name) => !THREAD_TOOLS.includes(name));
		if (want.length !== active.length) pi.setActiveTools(want);
	});
}
