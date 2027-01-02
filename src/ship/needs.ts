import { contains, git, remoteOf, shaOf } from "./git.ts";
import { current, off } from "./fate.ts";
import { type Entry, type State, tested } from "./fold.ts";

// What an entry needs to be there first (docs/specs/2027-01-01-ship-registry.md, "Who gets on"). Kept as `<registry>/<entry>`, or `<registry>@<commit or version>` for what no entry brings yet: a commit that is shipped later is that entry from then on. An entry is followed to the one that
// has its work now, so a newer head inherits every need that named the old one. Two repositories never move as one step: a need only orders them, and a circle is refused.

/** The state of a registry of this home. */
export type StateOf = (repo: string) => State | undefined;
/** Commits and versions that were found in a base, as they are kept: a base only moves forward. */
export type Found = ReadonlySet<string>;
export const needOn = (repo: string, entry: string): string => `${repo}/${entry}`;
const split = (need: string): { repo: string; entry?: string; rev?: string } => { const i = need.search(/[/@]/), rest = need.slice(i + 1); return { repo: need.slice(0, i), ...(need[i] === "/" ? { entry: rest } : { rev: rest }) }; };
const nameOf = (repo: string, s: State | undefined): string => s?.name ?? repo.slice(0, -9);
/** The entry whose head a commit names, in 7 to 40 digits; of several the newest. */
export const headOf = (s: State, rev: string): Entry | undefined => (/^[0-9a-f]{7,40}$/.test(rev) ? Object.values(s.entries).findLast((e) => e.head.startsWith(rev)) : undefined);
/** The entry a need means now. */
export function entryOf(need: string, of: StateOf): { repo: string; s: State; e: Entry } | undefined {
	const { repo, entry, rev } = split(need), s = of(repo), e = s && (rev === undefined ? s.entries[entry ?? ""] : headOf(s, rev));
	return s && e && { repo, s, e: current(s, e) };
}
/** As it is shown: `#3`, `api #4`, `web@1.4.0`. */
export function needName(need: string, own: string, of: StateOf): string {
	const { repo, rev } = split(need), at = entryOf(need, of), name = nameOf(repo, of(repo));
	return rev !== undefined && !at ? `${name}@${/^[0-9a-f]{40}$/.test(rev) ? rev.slice(0, 7) : rev}` : `${repo === own ? "" : `${name} `}#${at?.e.place ?? "?"}`;
}
/** Those that are not met yet. In the same repository an entry is once it is merged, in another once its version was tested as it stands on the base. One that is no longer kept ended long ago: its version says whether it was merged. A commit whose entry got
 * off can be on the base all the same. */
export const unmet = (needs: readonly string[] | undefined, own: string, of: StateOf, found: Found): string[] => (needs ?? []).filter((need) => {
	const { repo, entry } = split(need), at = entryOf(need, of);
	if (at?.e.state === "ready") return true;
	if (at?.e.state === "merged") return repo !== own && !tested(at.s, at.e);
	return entry === undefined ? !found.has(need) : at !== undefined || !of(repo)?.versions.some((v) => v.entries.includes(entry));
});
/** Those that got off and that nobody goes on with. */
export const lacking = (needs: readonly string[] | undefined, of: StateOf): { need: string; e: Entry }[] => (needs ?? []).flatMap((n) => { const at = entryOf(n, of); return at && at.e.state !== "merged" && off(at.e) ? [{ need: needOn(at.repo, at.e.id), e: at.e }] : []; });
/** The need that leads back to one of `start`, if these needs do. `start`: the entries, and the head that is shipped now as `<registry>@<commit>`, as somebody may wait for that by a part of it. */
export function circle(start: readonly string[], needs: readonly string[], of: StateOf): string | undefined {
	const seen = new Set<string>(), leads = (need: string): boolean => {
		const at = entryOf(need, of), key = at ? needOn(at.repo, at.e.id) : need;
		if (start.includes(key) || (!at && /@[0-9a-f]{7,40}$/.test(need) && start.some((x) => x.startsWith(need)))) return true;
		if (!at || at.e.state === "merged" || seen.has(key)) return false;
		seen.add(key);
		return (at.e.needs ?? []).some(leads);
	};
	return needs.find(leads);
}
/** Whether a base holds a commit, or the tag of a version, by what the remote says now. Nothing of the checkout moves: its own refs are the lane's. */
export async function inBase(need: string, of: StateOf): Promise<boolean> {
	const { repo, rev = "" } = split(need), { root, base } = of(repo) ?? {};
	if (!root || !base) return false;
	const tags = [`refs/tags/${rev}`, `refs/tags/v${rev}`], commit = /^[0-9a-f]{7,40}$/.test(rev) ? rev : undefined, head = `refs/heads/${base}`;
	if ((await remoteOf(root)) === undefined) { const at = await shaOf(root, tags[0]!) ?? await shaOf(root, tags[1]!) ?? (commit && await shaOf(root, commit)); return at !== undefined && contains(root, head, at); }
	const refs = new Map((await git(root, ["ls-remote", "origin", head, ...tags, ...tags.map((t) => `${t}^{}`)])).split("\n").map((l) => l.split("\t").reverse() as [string, string]));
	const tip = refs.get(head), at = tags.flatMap((t) => refs.get(`${t}^{}`) ?? refs.get(t) ?? [])[0] ?? commit;
	if (!tip || !at) return false;
	if (!(await shaOf(root, tip))) await git(root, ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--refmap=", "origin", head], { ms: 10 * 60_000 });
	const sha = await shaOf(root, at); // a base that holds it came with it
	return sha !== undefined && contains(root, tip, sha);
}
