import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

// Whether an installed package is whole on disk: two npm installs in one folder at once removed parts of pi-straw-boss while npm still said Installed (2026-12-30), and a server upgraded onto what was left. So a restart
// and a reload pass look first, and wait for the rest. A checkout is no installed package and is never judged.

const PARTS = ["dist/server/main.mjs", "dist/server/cli.mjs", "dist/gui", "src/index.ts", "prompts"], EXACT = /^\d+\.\d+\.\d+(?:-[\w.]+)?$/;
/** How long a folder npm moves the package through counts as an install under way; an older one is what a killed npm left. */
const MOVING_MS = 2 * 60_000;
const read = (path: string) => { try { return JSON.parse(readFileSync(path, "utf8")) as { version?: unknown; dependencies?: Record<string, string> }; } catch { return undefined; } };

/** What of the installed package at `root` is missing, in words; undefined when it is whole, or not an installed package. */
export function packageGap(root: string, now = Date.now()): string | undefined {
	const modules = dirname(root), name = basename(root);
	if (basename(modules) !== "node_modules") return undefined;
	const own = read(join(root, "package.json"));
	if (!own) return "package.json";
	const part = PARTS.find((p) => !existsSync(join(root, p)));
	if (part) return part;
	for (const [dep, want] of Object.entries(own.dependencies ?? {})) {
		// As Node finds it: the package's own copy, else the one beside it.
		const found = read(join(root, "node_modules", dep, "package.json")) ?? read(join(modules, dep, "package.json"));
		if (!found) return `its dependency ${dep}`;
		if (EXACT.test(want) && found.version !== want) return `its dependency ${dep}@${want} (${String(found.version)} is there)`;
	}
	try {
		if (readdirSync(modules).some((n) => n.startsWith(`.${name}-`) && now - statSync(join(modules, n)).mtimeMs < MOVING_MS)) return "what npm is moving right now";
	} catch { /* it moved on */ }
	return undefined;
}
/** The package a `cli.mjs` (dist/server) or `cli.ts` (src/server) belongs to. */
export const rootOfCli = (cli: string) => dirname(dirname(dirname(cli)));
