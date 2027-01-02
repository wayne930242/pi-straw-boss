import type { Why } from "../contracts/ship.ts";
import type { State, Version } from "./fold.ts";
import { contains, shaOf } from "./git.ts";
import { soft } from "./lane.ts";
import { ahead, choose, crossed, place, type Reading, targetsOf, type There, type Try, versionAt, yesFor } from "./targets.ts";

/** What a decision goes by: what the target last answered, and what the last read brought. */
export interface Seen { there?: There; read?: Reading }
/** What the server decided on before joining a line. `saw`: what its read proved. */
export interface Turn { saw?: string; read?: string; version?: string }
/** `read`: it takes a read that proves something first. */
export type Decision = { is: "wait" } | { is: "read" } | { is: "hold"; why: Why } | { is: "deploy"; next: Version } | { is: "undo"; head: string };
const wait = { is: "wait" } as const, look = { is: "read" } as const;
const hold = (is: Why["is"], raw?: string): Decision => ({ is: "hold", why: { is, ...(raw ? { raw } : {}) } });
/** What the last read proves: the commit there, that it names none, or that the target is down. */
export const proof = ({ there, read }: Seen): string | undefined => (read?.answered ? there?.commit ?? "words" : read && read.failed >= 2 ? "down" : undefined);

/** Somebody put a commit there. One on top of a version is named with that one: it would count as the version if a deploy of it had named it. */
async function byHand(s: State, commit: string): Promise<Decision> {
	let on: string | undefined;
	if (!versionAt(s, commit)) for (const v of s.versions.toReversed()) if (await contains(s.root!, commit, v.commit)) { on = v.version; break; }
	return { is: "hold", why: { is: "by-hand", raw: commit.slice(0, 7), ...(on ? { on } : {}) } };
}
/** The one decision before a command, in either direction and again in its turn. A failed read needs a second failure; a successful one without a commit needs one explicit go, not a match on a changing log line. */
export async function decide(s: State, key: string, seen: Seen, back?: Try, turn?: Turn): Promise<Decision> {
	const p = place(s, key), t = targetsOf(s)[key], h = s.holds[key];
	if (s.unknown || (h && !soft(h))) return wait;
	if (!back && (!t?.deploy || t.ask || yesFor(s, key, t) || !ahead(s, key).length)) return wait;
	if (!back && p.reverted) return hold("by-hand");
	if (back && crossed(s, back)) return hold("alone");
	if (back && !back.from) return hold("last-good");
	if (back && !back.read) return hold("deploy", "with no read command sb does not go back");
	if (p.blind >= 2) return hold("lost", back?.read ?? t?.read);
	const { there } = seen, proves = proof(seen), words = there?.said !== undefined && p.words !== "let" ? hold("lacks", there.said) : undefined;
	if ((back ? back.read : t!.read) && (!proves || (turn && proves !== turn.saw))) return look;
	if (back) {
		if (words) return words;
		const from = back.from!, on = there?.commit;
		if (on && on !== (back.previous ?? from.commit) && versionAt(s, on) !== back.version) return byHand(s, on);
		const head = s.versions.find((v) => v.version === from.version)?.commit ?? from.commit;
		return await shaOf(s.root!, head) ? { is: "undo", head } : hold("last-good");
	}
	if (there?.commit !== undefined && there.commit !== p.now?.commit && seen.read?.answered) return look; // the read is newer than the running event
	// Before the first answer since a command, what was known before it may still stand there: that only forbids, it never allows.
	const on = there?.said !== undefined ? undefined : there?.commit ?? p.now?.commit, is = on && versionAt(s, on), own = s.versions.find((v) => v.version === is)?.commit ?? on;
	const fits = new Set<string>();
	for (const v of ahead(s, key)) if (!own || await contains(s.root!, v.commit, own)) fits.add(v.version);
	if (!fits.size) return on && !is ? byHand(s, on) : hold("lacks", is);
	const { next, waits } = choose(s, key, t!, fits);
	if (!next || waits) return wait;
	if (words) return words; // only now could something go over them
	if (p.lost && (p.lost.times >= 2 || !t!.read)) return hold("lost", t!.deploy);
	return { is: "deploy", next };
}
