import type { ExtensionContext, MessageEndEvent } from "@earendil-works/pi-coding-agent";
import { adoption } from "../closeout.ts";
import type { Session } from "../intercom/session.ts";
import type { Kit } from "../state.ts";
import { STRAGGLER, stragglers } from "../stragglers.ts";
import { todosOfBranch } from "../todo.ts";
import { hostCaller } from "./caller.ts";
import { annotateLost } from "./lost.ts";
import { createRescue } from "./rescue.ts";
import { steerKept } from "./result-delivery.ts";
import { hostOwnsRuns } from "./state.ts";

/** One session start owns the scan, the rescue offers and the corresponding resume checks.
 * The host extension starts separately, so test its control at each look, not at construction. */
export function hostRecovery({ pi, s, cfg, guiDir, tell }: Kit, log: ExtensionContext["sessionManager"], live: () => boolean, sessions: () => Promise<Session[]>, note: (text: string) => void) {
	const caller = hostCaller(log, live), file = () => log.getSessionFile(), branch = () => log.getBranch();
	const source = { ...adoption(guiDir, file, branch, cfg.now), run: cfg.run, now: cfg.now, stateDir: guiDir, file, tell };
	const rescue = createRescue({
		...source, sessions, sleep: cfg.sleep, entries: branch, active: caller.active,
		tracked: () => new Set(caller.children().map(k => k.id)),
	});
	const rescueFor = (ctx: ExtensionContext) => caller.active() && ctx.sessionManager === log ? rescue : undefined;
	const look = stragglers({
		...source, sessions, entries: () => log.getEntries(), children: caller.children, todos: () => todosOfBranch(branch()), note,
		active: () => hostOwnsRuns() && !s.isTower && caller.active(),
		deliver: (text, details) => steerKept(pi, { customType: STRAGGLER, content: text, display: true, details }, { triggerTurn: true, deliverAs: "steer" }),
		emit: (event, payload) => pi.events.emit(event, payload),
	});
	return { ...look, rescueFor, lost: (event: MessageEndEvent, ctx: ExtensionContext) => rescueFor(ctx) && annotateLost(event.message, rescue.lostFacts) };
}
