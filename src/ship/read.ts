import { type Entry, goodVerdict, serious, unread } from "./fold.ts";
import { contains, git, onlyRelease } from "./git.ts";
import type { Out, Part, PartDeps } from "./parts.ts";
import { type Ask, askFor, cameOf } from "./tabs.ts";

// The read of a joined head (docs/specs/2027-01-01-ship-registry.md, "The read"): a reader in a tab of its own, beside the gate. It is left out in one case: one entry, reviewed as it is, on a base that it holds but for release files.

export const createRead = ({ store }: PartDeps): Part => ({
	async read(join, round, state) {
		const root = state.root!, entries = round.entries.flatMap((id) => state.entries[id] ?? []), base = unread(state);
		const turned = entries.filter((e) => state.verdicts.some((v) => v.head === e.head) && !goodVerdict(state, e.head)); // the newest review of its own head says no
		if (turned.length) return { off: turned.map((e) => ({ entry: e.id, why: { is: "read" as const } })) };
		// Every finding of this join counts until its entry is off: a later reader only gets what changed since.
		const said = state.verdicts.filter((v) => v.run && state.runs[v.run]?.of === join.id).flatMap((v) => v.findings.filter(serious).map((f) => ({ ...f, run: v.run! })));
		const named = (all: readonly Entry[]): NonNullable<Out["off"]> => all.flatMap((e) => { const mine = said.filter((f) => f.entry === e.id); return mine.length ? [{ entry: e.id, why: { is: "read" as const, text: mine.map((f) => f.text).join("; ") }, run: mine.at(-1)!.run }] : []; });
		const off = named(entries), blame = named(base?.entries ?? []), loose = said.filter((f) => !f.entry), run = blame[0]?.run ?? loose[0]?.run; // `loose`: it lies on the base unread, and no entry brought it there
		if (run) return { off, blame, stop: { is: "another-tree", text: [...blame.map((b) => b.why.text!), ...loose.map((f) => f.text)].join("; ") }, run };
		if (off.length) return { off };
		// Somebody's review of a branch compares it with the base, and so passes over what lies unread there already: for the base itself counts sb's own read, or a review made after that commit became the base.
		const tip = state.versions.at(-1), own = join.entries.length ? undefined : goodVerdict(state, round.head);
		if (!join.entries.length ? own && (own.run || (tip?.commit === own.head && own.at > tip.at)) : entries.length === 1 && !base && goodVerdict(state, entries[0]!.head) && (await contains(root, entries[0]!.head, round.base) || await onlyRelease(root, await git(root, ["merge-base", entries[0]!.head, round.base]), round.base))) return "read";
		const ask: Ask = { kind: "read", of: join.id, head: round.head, step: "the joined head" }, came = cameOf(state, ask);
		if (came === undefined) store.append("sb", askFor(ask));
		if (came === undefined || came === "working") return "reading";
		return typeof came === "object" && came.verdict?.ok ? "read" : { stop: { is: "no-agent" } };
	},
});
