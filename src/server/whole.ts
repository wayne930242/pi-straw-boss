import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

// Whether an installed package is whole on disk: two npm installs in one folder at once removed parts of pi-straw-boss while npm still said Installed (2026-12-30), and a server upgraded onto what was left. So a restart
// and a reload pass look first, and wait for the rest. A checkout is no installed package and is never judged.

const PARTS = ["dist/server/main.mjs", "dist/server/cli.mjs", "dist/gui", "src/index.ts", "prompts"];
/** How long a folder npm moves the package through counts as an install under way; an older one is what a killed npm left. */
const MOVING_MS = 2 * 60_000;
const read = (path: string) => { try { return JSON.parse(readFileSync(path, "utf8")) as { dependencies?: Record<string, string> }; } catch { return undefined; } };

/** What of the installed package at `root` is missing, in words; undefined when it is whole, or not an installed package. */
export function packageGap(at: string, now = Date.now()): string | undefined {
	let root = at;
	try { root = realpathSync(at); } catch { /* it is gone: judged by its name */ } // a linked checkout is a checkout, and pnpm's packages stand elsewhere
	const above = (function* () { for (let dir = dirname(root); ; dir = dirname(dir)) { yield dir; if (dirname(dir) === dir) return; } })(), folders = [...above], modules = folders[0]!;
	if (basename(modules) !== "node_modules") return undefined;
	const own = read(join(root, "package.json"));
	if (!own) return "package.json";
	const part = PARTS.find((p) => !existsSync(join(root, p)));
	if (part) return part;
	// As Node finds a dependency: the package's own copy, else one in a node_modules above it. Its version is npm's matter (`overrides`).
	const lost = Object.keys(own.dependencies ?? {}).find((dep) => ![join(root, "node_modules"), ...folders.map((f) => (basename(f) === "node_modules" ? f : join(f, "node_modules")))].some((f) => existsSync(join(f, dep, "package.json"))));
	if (lost) return `its dependency ${lost}`;
	try {
		// npm renames the old copy to this name first and removes it last. A rename keeps the folder's mtime and sets its ctime.
		if (readdirSync(modules).some((n) => n.startsWith(`.${basename(root)}-`) && now - statSync(join(modules, n)).ctimeMs < MOVING_MS)) return "what npm is moving right now";
	} catch { /* it moved on */ }
	return undefined;
}
/** The package a `cli.mjs` (dist/server) or `cli.ts` (src/server) belongs to. */
export const rootOfCli = (cli: string) => dirname(dirname(dirname(cli)));
/** What is said where a restart was asked for. */
export const gapText = (root: string, gap: string) => `the sb server goes on as it is: the package at ${root} is not whole on disk (missing: ${gap}). An npm install may still run there; if none does, install the package again`;
