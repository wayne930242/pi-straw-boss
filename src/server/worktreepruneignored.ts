import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { TIDY_BOX } from "../buildnames.ts";

// Directory names, not filename suffixes. A private file called `bin` is not build output.
const rebuildable = new Set("node_modules dist build out .next .nuxt .svelte-kit .turbo .cache coverage target __pycache__ .pytest_cache .mypy_cache .ruff_cache .venv venv bin obj .gradle .parcel-cache playwright-report test-results".split(" "));
const sample = (paths: string[], path: string) => { if (paths.length < 5) paths.push(path); };

/** `!!` from --ignored=matching can stand for an entire directory. Look inside it even for node_modules:
 * a nested repo can hold commits or edits that no package manager will restore. Never follow directory symlinks.
 * A failed or oversized inspection throws, which keeps the checkout. No contents are read. */
export async function inspectIgnored(root: string, status: string) {
	const ignored: string[] = [], nested: string[] = [], directories: string[] = [];
	let dirty = false, newest = 0, seen = 0;
	const deadline = performance.now() + 60_000;
	const bound = (n: number) => {
		seen += n;
		if (seen > 1_000_000 || performance.now() > deadline) throw new Error("ignored path scan exceeded its limit");
	};
	for (const row of status.split("\0")) {
		if (!row) continue;
		if (!row.startsWith("!! ")) { dirty = true; continue; }
		const path = row.slice(3).replace(/\/$/, ""), parts = path.split("/");
		if (parts.some(p => !p || p === "." || p === ".." || p.includes("\uFFFD"))) throw new Error("unreadable ignored path");
		bound(1);
		const st = await lstat(join(root, path));
		if (st.isDirectory()) directories.push(path);
		if (parts.some(p => p.toLowerCase() === ".git")) sample(nested, path);
		if (!(st.isDirectory() ? parts : parts.slice(0, -1)).some(p => rebuildable.has(p) || TIDY_BOX.test(p))) {
			sample(ignored, path);
			// Stat the entry Git reported, not every file below an ignored folder. Even after the sample fills,
			// a sixth entry's mtime still counts toward the activity clock.
			newest = Math.max(newest, st.mtimeMs);
		}
	}
	while (directories.length && !nested.length) {
		const path = directories.pop()!;
		const entries = await readdir(join(root, path), { withFileTypes: true });
		bound(entries.length + 1);
		for (const entry of entries) {
			if (entry.name.toLowerCase() === ".git") sample(nested, `${path}/${entry.name}`);
			else if (entry.isDirectory()) {
				if (entry.name.includes("\uFFFD")) throw new Error("unreadable ignored directory name");
				directories.push(`${path}/${entry.name}`);
			}
		}
	}
	return { dirty, newest, ignored, nested };
}
