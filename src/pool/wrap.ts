import { readdirSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { ledgerList } from "../forkimport.ts";
import { artifacts, readJson } from "../netdata.ts";
import { posterLineages } from "./lineage.ts";
import { readItems, readPools } from "./store.ts";

/** Only a wrap reads these records. The boss sees paths, never worktree or session contents. */
export function poolAtWrap(state: string, session: string, file: string | undefined, branch: readonly unknown[]): string {
	const open = readPools(state).flatMap(p => readItems(state, p.key)).filter(it => it.state === "open"), posters = posterLineages(state, open);
	const items = open.filter(it => posters.get(it.posted.by)?.includes(session));
	if (!items.length) return "";
	const paths = new Set<string>();
	const add = (path: unknown) => { if (typeof path === "string" && isAbsolute(path) && statSync(path, { throwIfNoEntry: false })?.isDirectory()) paths.add(path); };
	for (const t of ledgerList(branch)?.tasks ?? []) add((t.metadata as { boundBranch?: { worktree?: unknown } } | undefined)?.boundBranch?.worktree);
	if (file) {
		const dir = join(artifacts(file), "worktree-runs");
		if (statSync(dir, { throwIfNoEntry: false })?.isDirectory()) for (const name of readdirSync(dir)) if (name.endsWith(".json")) add(readJson(join(dir, name))?.path);
	}
	const lines = items.map(it => `${it.id}: ${it.task.subject} (posted for: ${it.for?.session ?? "any main"})`).sort();
	return ["Unclaimed pool items you posted:", ...lines, "Worktrees still present:", ...(paths.size ? [...paths].sort() : ["(none)"])].join("\n");
}
