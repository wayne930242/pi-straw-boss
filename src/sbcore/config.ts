import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { where } from "../where.ts";

export const defaultBin = () => join(homedir(), ".sbcore", "current", "sbcore");
export function coreSettings({ env = process.env, stateDir }: { env?: NodeJS.ProcessEnv; stateDir?: string } = {}) {
	const at = where(env), self = at.coreId && at.host.kind === "core" ? at.coreId : undefined;
	const dir = stateDir ?? join(env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"), "straw-boss");
	let core: unknown;
	try { core = JSON.parse(readFileSync(join(dir, "config.json"), "utf8").replace(/^\uFEFF/, ""))?.core; } catch { /* no settings */ }
	const configured = core && typeof core === "object" && !Array.isArray(core) ? core : undefined;
	if (!self && !configured) return;
	const home = configured && "home" in configured && typeof configured.home === "string" && configured.home;
	const bin = configured && "bin" in configured && typeof configured.bin === "string" && configured.bin;
	return { self, ...(bin && { bin }), ...(configured && "newAgents" in configured && configured.newAgents === "core" && { newMains: true }), home: (self && env.SBCORE_HOME) || home || join(homedir(), ".sbcore") };
}
