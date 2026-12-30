import { resolve } from "node:path";
import { postTask } from "./post.ts";
import { withHistory } from "./rule.ts";
import { findItem, poolKey, updateItem } from "./store.ts";
import { requestPromotion } from "./promote.ts";
import { bossList } from "./bosslist.ts";
export const POOL_USAGE = "Usage: /boss pool [list] [--project DIR] | /boss pool post <subject> [--points N] [--every 1d] [--project DIR] | /boss pool drop <item> | /boss pool promote <item>";
export function bossPool(args: string, stateDir: string, cwd: string, now: number): string {
	const words = args.trim().split(/\s+/).filter(Boolean), op = words[0] && !words[0].startsWith("--") ? words.shift()! : "list";
	const flags: Record<string, string> = {}, rest: string[] = [];
	for (let i = 0; i < words.length; i++) {
		const f = /^--(points|every|project)$/.exec(words[i]!);
		if (f && words[i + 1] !== undefined) flags[f[1]!] = words[++i]!;
		else if (words[i]!.startsWith("--")) return POOL_USAGE;
		else rest.push(words[i]!);
	}
	const project = poolKey(resolve(cwd, flags.project ?? "."));
	try {
		if (op === "list") return bossList(stateDir, project, now);
		if (op === "post") {
			if (!rest.length) return POOL_USAGE;
			const it = postTask(stateDir, { subject: rest.join(" "), ...(flags.points ? { points: Number(flags.points) } : {}) }, { project: project.project, by: "boss", name: "the boss", now, ...(flags.every ? { every: flags.every } : {}), ...(flags.project ? { aim: resolve(cwd, flags.project) } : {}) });
			return `Posted ${it.id} «${it.task.subject}» to the pool of ${it.project}.${flags.project ? "" : " It has no target: the tower decides who takes it; add --project DIR to have it offered to the main whose topic covers that folder."}`;
		}
		if (op === "promote" && rest.length === 1 && !Object.keys(flags).length) return requestPromotion(stateDir, rest[0]!);
		if (op === "drop" && rest.length === 1) {
			const found = findItem(stateDir, rest[0]!);
			if (!found) return `No pool item ${rest[0]}.`;
			const done = updateItem(stateDir, found.key, found.item.id, undefined, (x) => {
				if (x.from?.give) throw new Error('Ask the duty to withdraw this give.');
				if (x.state === 'done' || x.state === 'dropped') return;
				return { ...x, state: 'dropped', history: withHistory(x, { at: now, what: 'dropped', by: 'boss' }) };
			});
			return done ? `Dropped ${found.item.id}.` : `${found.item.id} is ${found.item.state} already.`;
		}
		return POOL_USAGE;
	} catch (error) {
		return `Nothing changed: ${(error as Error).message}`;
	}
}
