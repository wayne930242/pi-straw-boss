import type { Why } from "../contracts/ship.ts";
import type { State, Version } from "./fold.ts";
import { contains, shaOf } from "./git.ts";
import { soft } from "./lane.ts";
import { ahead, choose, crossed, place, type Reading, targetsOf, type Try, yesFor } from "./targets.ts";

/** What the server decided on before joining a line. The run consumes the go; only this turn may still use it. */
export interface Turn { saw?: Reading; over?: true; read?: string; version?: string }
export type Decision = { is: "wait" } | { is: "hold"; why: Why } | { is: "deploy"; next: Version } | { is: "undo"; head: string };
const wait = { is: "wait" } as const;
const hold = (is: Why["is"], raw?: string): Decision => ({ is: "hold", why: { is, ...(raw ? { raw } : {}) } });
const proof = (r: Reading | undefined) => r?.commit ?? (r?.said !== undefined ? "words" : r && r.failed >= 2 ? "down" : undefined);

/** The one decision before a command, in either direction and again in its turn. A failed read needs a second failure; a successful one without a commit needs one explicit go, not a match on a changing log line. */
export async function decide(s: State, key: string, read: Reading | undefined, back?: Try, turn?: Turn): Promise<Decision> {
	const p = place(s, key), t = targetsOf(s)[key], h = s.holds[key];
	if (s.unknown || (h && !soft(h))) return wait;
	if (!back && (!t?.deploy || t.ask || yesFor(s, key, t) || !ahead(s, key).length)) return wait;
	if (!back && p.reverted) return hold("by-hand");
	if (back && crossed(s, back)) return hold("alone");
	if (back && !back.from) return hold("last-good");
	if (back && !back.read) return hold("undo", "no read command");
	if (p.blind >= 2) return hold("lost", back?.read ?? t?.read);
	const needsRead = back ? back.read : t!.read;
	if (needsRead && (!proof(read) || (turn && proof(read) !== proof(turn.saw)))) return wait;
	if (read?.said !== undefined && (turn ?? p).over !== true) return hold("lacks", read.said);
	if (back) {
		const from = back.from!, there = read?.commit ?? (read?.failed ? p.now?.commit : undefined);
		if (there && there !== back.commit && there !== (back.previous ?? from.commit)) return hold("by-hand", there.slice(0, 7));
		const head = s.versions.find((v) => v.version === from.version)?.commit ?? from.commit;
		return await shaOf(s.root!, head) ? { is: "undo", head } : hold("last-good");
	}
	if (read?.commit && read.commit !== p.now?.commit) return wait; // the read is newer than the running event
	const own = read?.said !== undefined ? undefined : s.versions.find((v) => v.version === p.now?.version)?.commit ?? p.now?.commit;
	const fits = new Set<string>();
	for (const v of ahead(s, key)) if (!own || await contains(s.root!, v.commit, own)) fits.add(v.version);
	if (!fits.size) return p.now?.foreign ? hold("by-hand") : hold("lacks", p.now?.version ?? p.now?.failed);
	const { next, waits } = choose(s, key, t!, fits);
	if (!next || waits) return wait;
	if (p.lost && (p.lost.times >= 2 || !t!.read)) return hold("lost", t!.deploy);
	return { is: "deploy", next };
}
