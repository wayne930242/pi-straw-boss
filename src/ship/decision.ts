import type { Why } from "../contracts/ship.ts";
import type { State, Version } from "./fold.ts";
import { contains, git, shaOf } from "./git.ts";
import { soft } from "./lane.ts";
import { ahead, choose, crossed, place, type Ran, type Reading, targetsOf, type There, type Try, yesFor } from "./targets.ts";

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

/**
 * Whose cut a commit on top of a version is: the newest version in it, and whether that version's deploy made it itself, which it did if the commit was made between the first start of such a deploy, on any target, and the end of the command here.
 * The one answer for the record, for both directions and for the message. Undefined: it is a version, holds none, or no deploy of that one came to an end here.
 */
export async function cutOf(s: State, key: string, commit: string): Promise<{ version: string; own: boolean; made: number; began: number; ended: number } | undefined> {
	let v: Version | undefined;
	for (const x of s.versions.toReversed()) if (await contains(s.root!, commit, x.commit)) { v = x; break; }
	const runs = v && v.commit !== commit ? Object.values(s.runs).filter((r) => r.kind === "deploy" && r.head === v.commit && r.end?.result !== "notnow" && r.end?.result !== "stopped") : [], ended = runs.findLast((r) => r.of === key && r.end)?.end?.ended;
	if (!v || ended === undefined) return undefined;
	const made = Number(await git(s.root!, ["show", "-s", "--format=%ct", commit])) * 1000, began = Math.floor(Math.min(...runs.map((r) => r.end?.began ?? r.at)) / 1000) * 1000; // git keeps whole seconds
	return { version: v.version, own: made >= began && made <= ended, made, began, ended };
}
const utc = (at: number) => `${new Date(at).toISOString().slice(0, 19).replace("T", " ")} UTC`;
/** Somebody put a commit there. One on top of a version that is no cut of it is named with the rule that says so. */
const byHand = (commit: string, cut: Awaited<ReturnType<typeof cutOf>>): Decision => hold("by-hand", `${commit.slice(0, 7)}${cut && !cut.own ? ` was made at ${utc(cut.made)}. Only a commit made while ${cut.version} was deployed, from ${utc(cut.began)} to ${utc(cut.ended)}, counts as ${cut.version}` : ""}`);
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
		if (on && on !== back.commit && on !== (back.previous ?? from.commit)) {
			const cut = await cutOf(s, key, on);
			if (!cut?.own || cut.version !== back.version) return byHand(on, cut);
		}
		const head = s.versions.find((v) => v.version === from.version)?.commit ?? from.commit;
		return await shaOf(s.root!, head) ? { is: "undo", head } : hold("last-good");
	}
	const known = there?.commit === undefined || there.commit === p.now?.commit;
	if (!known && seen.read?.answered) return look; // the read is newer than the running event
	// Before the first answer since a command, what was known before it may still stand there: that only forbids, it never allows.
	const stands: (Ran & { failed?: string }) | undefined = there?.said !== undefined ? undefined : known ? p.now : { commit: there.commit! }, is = stands?.version ?? stands?.failed, own = s.versions.find((v) => v.version === is)?.commit ?? stands?.commit;
	const fits = new Set<string>();
	for (const v of ahead(s, key)) if (!own || await contains(s.root!, v.commit, own)) fits.add(v.version);
	if (!fits.size) return stands && !is ? byHand(stands.commit, await cutOf(s, key, stands.commit)) : hold("lacks", is);
	const { next, waits } = choose(s, key, t!, fits);
	if (!next || waits) return wait;
	if (words) return words; // only now could something go over them
	if (p.lost && (p.lost.times >= 2 || !t!.read)) return hold("lost", t!.deploy);
	return { is: "deploy", next };
}
