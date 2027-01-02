import type { Why } from "../contracts/ship.ts";
import type { State, Version } from "./fold.ts";
import { contains, git, shaOf } from "./git.ts";
import { soft } from "./lane.ts";
import { ahead, choose, crossed, type Place, place, type Reading, targetsOf, type Try, yesFor } from "./targets.ts";

/** What the server decided on before joining a line. The run consumes the go; only this turn may still use it. */
export interface Turn { saw?: Reading; words?: Place["words"]; read?: string; version?: string }
/** `read`: it takes a read that proves something first. */
export type Decision = { is: "wait" } | { is: "read" } | { is: "hold"; why: Why } | { is: "deploy"; next: Version } | { is: "undo"; head: string };
const wait = { is: "wait" } as const, look = { is: "read" } as const;
const hold = (is: Why["is"], raw?: string): Decision => ({ is: "hold", why: { is, ...(raw ? { raw } : {}) } });
const proof = (r: Reading | undefined) => r?.commit ?? (r?.said !== undefined ? "words" : r && r.failed >= 2 ? "down" : undefined);

/**
 * Whose cut a commit on top of a version is: the newest version in it, and whether that version's deploy made it itself, which it did if the commit is no younger than the end of the command. The one answer for the record, for both directions and
 * for the message. Undefined: it is a version, holds none, or no deploy of that one came to an end here.
 */
export async function cutOf(s: State, key: string, commit: string): Promise<{ version: string; own: boolean; made: number; ended: number } | undefined> {
	let v: Version | undefined;
	for (const x of s.versions.toReversed()) if (await contains(s.root!, commit, x.commit)) { v = x; break; }
	const ended = v && v.commit !== commit ? Object.values(s.runs).findLast((r) => r.kind === "deploy" && r.of === key && r.head === v.commit && r.end && r.end.result !== "notnow" && r.end.result !== "stopped")?.end?.ended : undefined;
	if (!v || ended === undefined) return undefined;
	const made = Number(await git(s.root!, ["show", "-s", "--format=%ct", commit])) * 1000;
	return { version: v.version, own: made <= ended, made, ended };
}
const utc = (at: number) => `${new Date(at).toISOString().slice(0, 19).replace("T", " ")} UTC`;
/** Somebody put a commit there. One on top of a version, too young to be its cut, is named with the rule that says so. */
const byHand = (commit: string, cut: Awaited<ReturnType<typeof cutOf>>): Decision => hold("by-hand", `${commit.slice(0, 7)}${cut && !cut.own ? ` was made at ${utc(cut.made)}. Only a commit made before the deploy of ${cut.version} ended, at ${utc(cut.ended)}, counts as ${cut.version}` : ""}`);
/** The one decision before a command, in either direction and again in its turn. A failed read needs a second failure; a successful one without a commit needs one explicit go, not a match on a changing log line. */
export async function decide(s: State, key: string, read: Reading | undefined, back?: Try, turn?: Turn): Promise<Decision> {
	const p = place(s, key), t = targetsOf(s)[key], h = s.holds[key];
	if (s.unknown || (h && !soft(h))) return wait;
	if (!back && (!t?.deploy || t.ask || yesFor(s, key, t) || !ahead(s, key).length)) return wait;
	if (!back && p.reverted) return hold("by-hand");
	if (back && crossed(s, back)) return hold("alone");
	if (back && !back.from) return hold("last-good");
	if (back && !back.read) return hold("deploy", "with no read command sb does not go back");
	if (p.blind >= 2) return hold("lost", back?.read ?? t?.read);
	const needsRead = back ? back.read : t!.read;
	if (needsRead && (!proof(read) || (turn && proof(read) !== proof(turn.saw)))) return look;
	if (read?.said !== undefined && (turn ?? p).words !== "let") return hold("lacks", read.said);
	if (back) {
		const from = back.from!, there = read?.commit ?? (read?.failed ? p.now?.commit : undefined);
		if (there && there !== back.commit && there !== (back.previous ?? from.commit)) {
			const cut = await cutOf(s, key, there);
			if (!cut?.own || cut.version !== back.version) return byHand(there, cut);
		}
		const head = s.versions.find((v) => v.version === from.version)?.commit ?? from.commit;
		return await shaOf(s.root!, head) ? { is: "undo", head } : hold("last-good");
	}
	if (read?.commit && read.commit !== p.now?.commit) return look; // the read is newer than the running event
	const own = read?.said !== undefined ? undefined : s.versions.find((v) => v.version === (p.now?.version ?? p.now?.failed))?.commit ?? p.now?.commit;
	const fits = new Set<string>();
	for (const v of ahead(s, key)) if (!own || await contains(s.root!, v.commit, own)) fits.add(v.version);
	if (!fits.size) return p.now?.foreign ? byHand(p.now.commit, await cutOf(s, key, p.now.commit)) : hold("lacks", p.now?.version ?? p.now?.failed);
	const { next, waits } = choose(s, key, t!, fits);
	if (!next || waits) return wait;
	if (p.lost && (p.lost.times >= 2 || !t!.read)) return hold("lost", t!.deploy);
	return { is: "deploy", next };
}
