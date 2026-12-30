import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { leaveForGood } from "./lineops.ts";
import { lineNames, lineOf, ownsIn } from "./lines.ts";
import { armSignals, signalSeen } from "./signalseen.ts";

// A session that ends for good gives up the places it has in the resource lines (docs/specs/2026-12-23-baton.md, "Passing on"), which otherwise stand 15 minutes for its return. A main says so where it closes on purpose with no
// successor (session.ts), a subagent where its run ends (`registerLineEnd`).

/** Marks the entries of `session` on every line. A line that is busy or cannot be read keeps its places for their 15 minutes: the session ends all the same. */
export const leavesForGood = async (stateDir: string, env: NodeJS.ProcessEnv, session: string): Promise<void> => {
	try { await leaveForGood(lineNames(stateDir).map((name) => lineOf(stateDir, name, env)), (holder) => ownsIn(stateDir)(holder, session)); } catch { /* as above */ }
};

/** A subagent's run is over when its pi quits, but not when it asked its parent (`caller_ping`), which may resume it, nor when a signal ended it, which a revival undoes. One that said `subagent_done` is over whatever ends its pi. */
export function registerLineEnd(pi: Pick<ExtensionAPI, "on">, d: { run: string; stateDir: string; env: NodeJS.ProcessEnv }): void {
	let said: string | undefined;
	pi.on("session_start", () => armSignals());
	pi.on("tool_execution_end", (event) => { if ((event.toolName === "caller_ping" || event.toolName === "subagent_done") && !event.isError) said = event.toolName; });
	pi.on("session_shutdown", async (event) => {
		if (event.reason !== "quit" || said === "caller_ping" || (signalSeen() && said !== "subagent_done")) return;
		await leavesForGood(d.stateDir, d.env, d.run);
	});
}
