import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// The sb that runs beside this one while an update is under way (a server keeps its version until its trains have ended, a session until it reloads) and after a rollback: its own source from its tag, never a copy of its rules.

export const OLD = "0.186.0";
const root = join(import.meta.dirname, "..");
const here = (tag: string) => spawnSync("git", ["-C", root, "cat-file", "-e", `${tag}^{commit}`]).status === 0;
/** The reason to skip without the tag (a shallow or exported checkout). CI fetches it (test.yml), so there its absence fails. */
export const noOldSb = (version = OLD): string | false => !process.env.CI && !here(`v${version}`) && `git fetch origin tag v${version}`;

const folders = new Map<string, string>();
/** A module of that version, by its path in the package. */
export async function oldSb<T>(path: string, version = OLD): Promise<T> {
	let folder = folders.get(version);
	if (!folder) {
		const dir = mkdtempSync(join(tmpdir(), "sb-old-"));
		execFileSync("tar", ["-x", "-C", dir], { input: execFileSync("git", ["-C", root, "archive", `v${version}`, "package.json", "src", "tests/train-guard-rig.ts", "tests/train-fixtures.ts"], { maxBuffer: 256 * 1024 * 1024 }) });
		symlinkSync(realpathSync(join(root, "node_modules")), join(dir, "node_modules"));
		folders.set(version, folder = realpathSync(dir));
	}
	return await import(pathToFileURL(join(folder, path)).href) as T;
}
