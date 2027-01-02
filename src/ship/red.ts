import type { Run, State } from "./fold.ts";
import { aboard, secondRun, stepRuns } from "./fold.ts";
import { changedFiles, contains, mergeTrees } from "./git.ts";
import type { Part, PartDeps } from "./parts.ts";
import { type Ask, askFor, cameOf } from "./tabs.ts";
import { line, short } from "./words.ts";

// A conflict, and a red gate of several entries (docs/specs/2027-01-01-ship-registry.md, "Red", "One join"): a joiner resolves the one, and finds whose the other is. It changes nothing else: what it leaves is the plain merge but for the files
// that conflicted, and sb makes the commit itself.

export const createRed = ({ store }: PartDeps): Part => ({
	repair(trouble, state) {
		const { is, join } = trouble, again = is === "red" && stepRuns(state, join.id, trouble.round.head, trouble.step).filter((r) => r.end?.result === "red").length > 1;
		const ask: Ask = { kind: "joiner", of: join.id, ...(is === "conflict" ? { head: trouble.head, step: `a conflict of #${trouble.entry.place}, made by git merge ${trouble.entry.head}` } : { head: trouble.round.head, step: `${again ? "a gate that is red again" : "a red gate"}: ${trouble.step}` }) };
		const came = cameOf(state, ask);
		if (came === undefined) store.append("sb", askFor(ask));
		if (typeof came !== "object") return came ?? "working";
		const { do: verb, entry, why, head } = came.word!, said = { is, ...(why ? { text: why } : {}) }, run = is === "red" ? { run: trouble.run } : {};
		return verb === "gate" ? { head: head! } : verb === "back" ? { off: [{ entry: entry!, why: said, ...run }] } : { stop: trouble.is === "conflict" ? { ...said, text: `#${trouble.entry.place}: ${why}` } : said, ...run };
	},
});
/** Why the head a joiner leaves is not taken. Of a red gate nothing may change; of a conflict only the files that had one. */
export async function refusedHead(s: State, r: Run, head: string): Promise<string | undefined> {
	const root = s.root!, j = s.join;
	if (j?.id !== r.of) return undefined; // it is over, and the call is told so
	if (j.rounds.at(-1)?.head === r.head) return head !== r.head ? `You repair nothing here: go back to ${short(r.head)}. If an entry is at fault, send it back.` : secondRun(s, j) ? "The tests ran a second time in this join already: send the entry back that is at fault, or stop." : undefined;
	for (const e of aboard(s)) if (!(await contains(root, r.head, e.head))) {
		if (!(await contains(root, head, r.head)) || !(await contains(root, head, e.head))) return `This folder's head does not hold both: merge ${short(e.head)} into ${short(r.head)}, resolve it and commit.`;
		const plain = await mergeTrees(root, r.head, e.head), other = (await changedFiles(root, plain.tree, head)).filter((f) => !plain.conflicts?.includes(f));
		return other.length ? `Only files that conflict may differ from the plain merge, and this differs in ${other.slice(0, 5).map((f) => line(f)).join(", ")}. Put that back and commit, then call ship again.` : undefined;
	}
	return undefined;
}
