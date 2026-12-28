import { GUARD_MS, RESTORE_WAIT_MS } from "../guard.ts";
import { hostFor } from "../hostpick.ts";
export { worldFor as serverWorld } from "../hostpick.ts";
import type { Config, Deps } from "../state.ts";

/** What a process that is not a pi session (the sb server) may be given in place of the real Herdr connections. */
export type HeadlessDeps = Pick<Deps, "run" | "world" | "api" | "call" | "sleep" | "now" | "events" | "watch" | "guardMs" | "couple" | "autoTower" | "detectMs" | "stateDir" | "restoreMs">;

const unavailable = (what: string) => (() => { throw new Error(`${what} is not available in a headless process`); }) as never;

/** The configuration of a pi session, with what only a screen (the clipboard, a browser) uses left unavailable. */
export function headlessConfig(d: HeadlessDeps, env: NodeJS.ProcessEnv, socket?: string): Config {
	const { run, world, api, call, watch, events } = hostFor({ ...d, env, socket });
	return {
		run, world, api, call, watch, events, env, stateDir: d.stateDir,
		sleep: d.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))), now: d.now ?? Date.now,
		guardMs: d.guardMs ?? GUARD_MS, couple: d.couple ?? true, autoTower: d.autoTower ?? true, detectMs: d.detectMs ?? 1000,
		copy: unavailable("copy"), openUrl: unavailable("openUrl"), later: unavailable("later"),
		promptDir: "", nudgeMs: 0, version: "", adoptMs: 0, restoreMs: d.restoreMs ?? RESTORE_WAIT_MS, integrationMs: 0, joinRetryMs: [], cwd: () => process.cwd(),
	};
}

