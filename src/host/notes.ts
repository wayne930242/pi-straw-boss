import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Config } from "../state.ts";
import { stragglers } from "../stragglers.ts";
import { hostCaller } from "./caller.ts";
import { hostOwnsRuns } from "./state.ts";

/** A subagent notes the terminals of the subagents it launched, as a main does: after a Herdr restart its reopened pi knows them by that (reopened.ts). It never starts the straggler scan, so it tells and offers nothing. */
export function noteChildren(pi: ExtensionAPI, cfg: Config, stateDir: string): void {
	let timer: NodeJS.Timeout | undefined, stop: (() => void) | undefined;
	const end = () => { clearInterval(timer); stop?.(); };
	pi.on("session_shutdown", end);
	pi.on("session_start", (_event, ctx) => {
		end();
		const log = ctx.sessionManager;
		let live = true;
		stop = () => void (live = false);
		const caller = hostCaller(log, () => live && hostOwnsRuns());
		const look = stragglers({ ...caller, run: cfg.run, now: cfg.now, stateDir, file: () => log.getSessionFile(), entries: () => [], sessions: async () => [], todos: () => undefined, deliver: () => {}, tell: () => {}, note: () => {}, emit: () => {} });
		timer = setInterval(() => void look.poll(), cfg.nudgeMs).unref();
	});
}
