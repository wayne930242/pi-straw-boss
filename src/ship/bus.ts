import { broken, waiting } from "./fold.ts";
import { inBase, lacking, needName, type StateOf, unmet } from "./needs.ts";
import type { Part, PartDeps } from "./parts.ts";
import { sayIn } from "./words.ts";

// Who leaves together (docs/specs/2027-01-01-ship-registry.md, "Who gets on"): the urgent ones, else the oldest by itself if nothing undoes it, else all that nothing holds. The lane asks for the urgent ones first, then by place. While the
// base has to be repaired an urgent one and another's repair may need each other, so there they go together.

/** How often a remote is asked for a version somebody waits for. */
const ASK_MS = 5 * 60_000;
export function createBus({ id, store, look, other, found, lang }: PartDeps): Part {
	const of: StateOf = (repo) => (repo === id ? store.state : other(repo)), asked = new Map<string, number>();
	return {
		mayBoard(entry, [first], state) {
			const needs = unmet(entry.needs, id, of, found).map((n) => needName(n, id, of));
			if (needs.length) return sayIn(lang())(`它在等 ${needs.join("、")}`, `it waits for ${needs.join(", ")}`);
			if (first && (entry.alone || first.alone)) return "nothing undoes it, so it goes by itself";
			return first?.urgent && !entry.urgent && !broken(state.holds.lane) ? "the urgent ones go first" : undefined;
		},
		async tick(state, now) {
			for (const e of waiting(state)) for (const { need, e: gone, off } of lacking(unmet(e.needs, id, of, found), of)) if (!store.state.entries[e.id]?.lacks?.some((l) => l.need === need && l.off === off)) store.append("sb", { ev: "lacks", entry: e.id, need, name: needName(need, id, of), ...(gone.why ? { why: gone.why } : {}), ...(off ? { off } : {}) });
			for (const need of new Set(waiting(state).flatMap((e) => unmet(e.needs, id, of, found)))) if (need.includes("@") && now - (asked.get(need) ?? -Infinity) >= ASK_MS) {
				asked.set(need, now);
				if (await inBase(need, of)) (found.add(need), look());
			}
		},
	};
}
