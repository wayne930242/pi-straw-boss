import { randomBytes } from "node:crypto";
import { basename } from "node:path";
import { isPiPane } from "./answerpane.ts";
import type { PlainPane } from "./contracts/snapshot.ts";
import type { Pane } from "./herdr.ts";

// Plain terminals (docs/specs/2026-12-24-ade.md §4): the panes of a project that run no agent, by title and folder. The boss's own page and his paired devices see them and may show one live and type into it;
// an operate session gets none (operateslice.ts names what it passes on). The page knows a pane by an unguessable id made here, never by Herdr's, and the id is void once the pane closes, runs an agent, or is another terminal.

export interface PlainRef { pane: string; terminal?: string }
export type PlainPanes = ReturnType<typeof createPlainPanes>;

/** `idle`: whether nothing runs in a terminal (plainclose.ts); a project's last pane is never said to be so. */
export function createPlainPanes(id: () => string = () => randomBytes(16).toString("hex"), idle: (ref: PlainRef) => boolean = () => false) {
	let known = new Map<string, PlainRef & { id: string }>();
	return {
		/** The plain terminals of the projects in `bases`, from one reading of Herdr. `held`: a pane of the net's own (a session's, a subagent's) that Herdr reports no agent on yet. */
		read(panes: Pane[], bases: ReadonlySet<string>, held: ReadonlySet<string> = new Set()): PlainPane[] {
			const next: typeof known = new Map(), count = Map.groupBy(panes, (p) => p.workspace_id);
			const rows = panes.flatMap((p): PlainPane[] => {
				if (!p.workspace_id || !bases.has(p.workspace_id) || held.has(p.pane_id) || isPiPane(p) || p.tokens?.sb_closing) return [];
				const old = known.get(p.pane_id), ref = old && old.terminal === p.terminal_id ? old : { id: id(), pane: p.pane_id, ...(p.terminal_id ? { terminal: p.terminal_id } : {}) };
				next.set(p.pane_id, ref);
				return [{ id: ref.id, ws: p.workspace_id, name: p.label || basename(p.cwd ?? ""), ...(p.cwd ? { dir: p.cwd } : {}), ...(count.get(p.workspace_id)!.length > 1 && idle(ref) ? { idle: true as const } : {}) }];
			});
			known = next;
			return rows;
		},
		/** Every pane of the last reading. */
		refs: (): PlainRef[] => [...known.values()],
		/** The pane behind an id of the last reading. */
		get(asked: string): PlainRef | undefined {
			const ref = [...known.values()].find((r) => r.id === asked);
			return ref && { pane: ref.pane, ...(ref.terminal ? { terminal: ref.terminal } : {}) };
		},
	};
}
