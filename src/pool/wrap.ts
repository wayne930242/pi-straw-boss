import { readdirSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { ledgerList } from "../forkimport.ts";
import { artifacts, readJson } from "../netdata.ts";
import { posterLineages } from "./lineage.ts";
import { readItems, readPools } from "./store.ts";
import { timeBlocked } from "./timeblock.ts";
export function poolAtWrap(state: string, session: string, file: string | undefined, branch: readonly unknown[], now: number, use: 'wrap' | 'park' = 'wrap') {
	const open = readPools(state).flatMap(p => readItems(state, p.key)).filter(it => it.state === "open"), posters = posterLineages(state, open);
	const items = open.filter(it => posters.get(it.posted.by)?.includes(session));
	// A wrap ends the role. A pause keeps it and never uses a post's subject to classify a todo.
	const questions = use === 'wrap' ? items.filter(it => (it.until || it.waitsOn?.length || it.task.metadata?.waitsOn) && /\bboss\b|老闆/i.test(`${it.task.subject} ${it.task.description ?? ''} ${it.task.metadata?.waitsOn ?? ''}`)).map(it => it.id) : [];
	if (questions.length) throw new Error(`Stay open: your pool posts ${questions.join(", ")} wait and name the boss. If he owes an answer, park with boss_wrap {park: {boss: {need}}}. If nothing is due from him now, drop them and post them again without naming him.`);
	const timed = items.filter(it => timeBlocked(it.until, now)).map(it => `${it.id}: blocked until ${new Date(it.until!).toISOString()}`).sort().join("\n");
	const lines = items.filter(it => !timeBlocked(it.until, now)).map(it => `${it.id}: ${it.task.subject} (posted for: ${it.for?.session ?? "any main"})`).sort();
	if (!lines.length) return { timed, pool: "" };
	const paths = sessionWorktrees(file, branch);
	return { timed, pool: ["Unclaimed pool items you posted:", ...lines, "Worktrees still present:", ...(paths.length ? paths : ["(none)"])].join("\n") };
}

export function sessionWorktrees(file: string | undefined, branch: readonly unknown[]) {
	const paths = new Set<string>();
	const add = (path: unknown) => { if (typeof path === "string" && isAbsolute(path) && statSync(path, { throwIfNoEntry: false })?.isDirectory()) paths.add(path); };
	for (const t of ledgerList(branch)?.tasks ?? []) add((t.metadata as { boundBranch?: { worktree?: unknown } } | undefined)?.boundBranch?.worktree);
	if (file) {
		const dir = join(artifacts(file), "worktree-runs");
		if (statSync(dir, { throwIfNoEntry: false })?.isDirectory()) for (const name of readdirSync(dir)) if (name.endsWith(".json")) add(readJson(join(dir, name))?.path);
	}
	return [...paths].sort();
}
