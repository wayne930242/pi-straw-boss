import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { basename } from "node:path";

/**
 * A tower run's pi loads no skills and no AGENTS.md of the user's agent folder: `--no-skills --no-context-files`, and Maestro's isolated-context extension, which puts the project's and its ancestors'
 * AGENTS.md back (the `isolated` role's launch, adapters/pi/launch-command.ts `isolatedRoleArgs`). The path is passed as it is: Herdr and the RPC child take an argv, not a shell line.
 */
export function assertIsolatedRun(args: readonly string[]) {
	assert.ok(args.includes("--no-skills"), `no skills: ${args.join(" ")}`);
	assert.ok(args.includes("--no-context-files"), `no context files: ${args.join(" ")}`);
	const at = args.indexOf("-e");
	assert.ok(at >= 0, `an extension that loads the project's AGENTS.md: ${args.join(" ")}`);
	const ext = args[at + 1]!;
	assert.equal(basename(ext), "isolated-context.js");
	assert.ok(existsSync(ext), `${ext} is on disk`);
}
