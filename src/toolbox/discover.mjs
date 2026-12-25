// A separate, offline Node process beside the installed pi CLI. The server cannot import pi,
// and resource discovery must never start extensions, prompt for trust or install a missing package.
import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const cli = process.argv[2], dist = basename(dirname(cli)) === "bundle" ? dirname(dirname(cli)) : dirname(cli);
const { DefaultPackageManager } = await import(pathToFileURL(join(dist, "core/package-manager.js")).href);
const { agentDir, cwd, user, project } = JSON.parse(readFileSync(0, "utf8"));
const manager = new DefaultPackageManager({ agentDir, cwd: cwd ?? agentDir, settingsManager: {
	getGlobalSettings: () => user, getProjectSettings: () => project, isProjectTrusted: () => Boolean(cwd),
	// No legacy global npm fallback: even a read of a missing declaration could run npmCommand.
	getNpmCommand() { throw new Error("Offline inventory"); },
} });
const packages = manager.listConfiguredPackages().map(p => ({ ...p, identity: manager.getPackageIdentity(p.source, p.scope) }));
const resources = await manager.resolve(async () => "skip");
process.stdout.write(JSON.stringify({ packages, resources }));
