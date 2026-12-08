import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * What a tower run's pi is started with besides its name and tools: no skills and no context files, so nothing of the user's agent folder (its skills, its AGENTS.md) reaches a tower, and Maestro's
 * isolated-context extension, which puts back the AGENTS.md of the run's working folder and its ancestors through pi's own loader and clears the skills an extension adds later. It is the launch of the
 * `isolated` role (Maestro's adapters/pi/launch-command.ts `isolatedRoleArgs`), whose path is shell-quoted there: a run's arguments are an argv (`herdr agent start --`, the RPC child), so it is built here.
 *
 * The extension is found next to Maestro's launch module as installed beside this package, not by `import.meta.url` of a bundled copy (dist/server holds no Maestro files). Resolved once, when the
 * server makes its runs, and at each opening of a resident tower (towertab.ts, in the session's own process): a package without it is a broken install, and the server says so at its start, the
 * opening by failing, rather than starting towers with the user's skills.
 */
export function towerContextArgs(sbRoot = fileURLToPath(new URL("../../", import.meta.url))): string[] {
	const launch = createRequire(join(sbRoot, "package.json")).resolve("@weihung1017/maestro/adapters/pi/launch-command");
	const ext = join(dirname(launch), "child", "isolated-context.js");
	if (!existsSync(ext)) throw new Error(`Maestro's isolated-context extension is not at ${ext}: a tower run cannot be kept from the user's skills and AGENTS.md`);
	return ["--no-skills", "--no-context-files", "-e", ext];
}
