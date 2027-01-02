import { contains, git, remoteOf, shaOf } from "./git.ts";
import { current, off } from "./fate.ts";
import { type Entry, type State, tested } from "./fold.ts";
import { comes, ended } from "./targets.ts";

// What an entry needs to be there first (docs/specs/2027-01-01-ship-registry.md, "Who gets on"). Kept as `<registry>/<entry>`, with `+base` behind it where the base alone counts, or `<registry>@<version>` for a tag that may still come, or `<registry>@<commit>` for what the base held when it was named (ops.ts asks once). An entry is followed to the one that
// has its work now, so a newer head inherits every need that named the old one. Two repositories never move as one step: a need only orders them, and a circle is refused.

/** The state of a registry of this home. */
export type StateOf = (repo: string) => State | undefined;
/** Versions that were found in a base, as they are kept: a base only moves forward. */
export type Found = ReadonlySet<string>;
/** `base`: of another repository, met once the base holds it tested, live or not. */
export const needOn = (repo: string, entry: string, base = false): string => `${repo}/${entry}${base ? "+base" : ""}`;
const split = (need: string): { repo: string; entry?: string; base?: boolean; rev?: string } => { const i = need.search(/[/@]/), rest = need.slice(i + 1); return { repo: need.slice(0, i), ...(need[i] === "/" ? { entry: rest.replace(/\+base$/, ""), base: rest.endsWith("+base") } : { rev: rest }) }; };
const nameOf = (repo: string, s: State | undefined): string => s?.name ?? repo.slice(0, -9);
/** A commit, in 7 to 40 digits; else it is a version. */
export const isCommit = (rev: string): boolean => /^[0-9a-f]{7,40}$/.test(rev);
/** The entry a need means now. */
export function entryOf(need: string, of: StateOf): { repo: string; s: State; e: Entry } | undefined {
	const { repo, entry } = split(need), s = of(repo), e = s?.entries[entry ?? ""];
	return s && e && { repo, s, e: current(s, e) };
}
/** As it is shown: `#3`, `api #4`, `web@1.4.0`. */
export function needName(need: string, own: string, of: StateOf): string {
	const { repo, rev } = split(need), at = entryOf(need, of), name = nameOf(repo, of(repo));
	return rev !== undefined && !at ? `${name}@${rev}` : `${repo === own ? "" : `${name} `}#${at?.e.place ?? "?"}`;
}
/** Those that are not met yet. In the same repository an entry is once it is merged, in another once it had its end there: tested as it stands on the base, and live where it has first targets. One that is no longer kept ended long ago: its version says whether it was merged. */
export const unmet = (needs: readonly string[] | undefined, own: string, of: StateOf, found: Found): string[] => (needs ?? []).filter((need) => {
	const { repo, entry, base, rev = "" } = split(need), at = entryOf(need, of);
	if (at?.e.state === "ready") return true;
	if (at?.e.state === "merged") return repo !== own && !(tested(at.s, at.e) && (base || ended(at.e)));
	return entry === undefined ? !isCommit(rev) && !found.has(need) : at !== undefined || !of(repo)?.versions.some((v) => v.entries.includes(entry));
});
/** Those of the unmet that got off, or have to be repaired after the merge, and that nobody goes on with. `off`: merged in this repository, where ship is off by now and nothing brings it live. */
export const lacking = (needs: readonly string[] | undefined, of: StateOf): { need: string; e: Entry; off?: string }[] => (needs ?? []).flatMap((n) => {
	const at = entryOf(n, of), stuck = at?.e.state === "merged" && at.s.on === "off" && !ended(at.e) && !comes(at.s, at.e);
	return at && (stuck || off(at.e)) ? [{ need: needOn(at.repo, at.e.id), e: at.e, ...(stuck ? { off: nameOf(at.repo, at.s) } : {}) }] : [];
});
/** The need that leads back to one of `start`, if these needs do. */
export function circle(start: readonly string[], needs: readonly string[], of: StateOf): string | undefined {
	const seen = new Set<string>(), leads = (need: string): boolean => {
		const at = entryOf(need, of);
		if (!at) return false;
		const key = needOn(at.repo, at.e.id);
		if (start.includes(key)) return true;
		if (at.e.state === "merged" || seen.has(key)) return false;
		seen.add(key);
		return (at.e.needs ?? []).some(leads);
	};
	return needs.find(leads);
}
/** Whether a base holds a commit, or the tag of a version, by what the remote says now. Nothing of the checkout moves: its own refs are the lane's. */
export async function inBase(need: string, of: StateOf): Promise<boolean> {
	const { repo, rev = "" } = split(need), { root, base } = of(repo) ?? {};
	if (!root || !base) return false;
	const tags = [`refs/tags/${rev}`, `refs/tags/v${rev}`], commit = isCommit(rev) ? rev : undefined, head = `refs/heads/${base}`;
	if ((await remoteOf(root)) === undefined) { const at = await shaOf(root, tags[0]!) ?? await shaOf(root, tags[1]!) ?? (commit && await shaOf(root, commit)); return at !== undefined && contains(root, head, at); }
	const refs = new Map((await git(root, ["ls-remote", "origin", head, ...tags, ...tags.map((t) => `${t}^{}`)])).split("\n").map((l) => l.split("\t").reverse() as [string, string]));
	const tip = refs.get(head), at = tags.flatMap((t) => refs.get(`${t}^{}`) ?? refs.get(t) ?? [])[0] ?? commit;
	if (!tip || !at) return false;
	if (!(await shaOf(root, tip))) await git(root, ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--refmap=", "origin", head], { ms: 10 * 60_000 });
	const sha = await shaOf(root, at); // a base that holds it came with it
	return sha !== undefined && contains(root, tip, sha);
}
