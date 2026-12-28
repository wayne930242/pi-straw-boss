import type { Pane } from "../herdrmodel.ts";
import type { Session } from "./protocol.ts";
import { paneId } from "./ids.ts";

export interface CoreFacts {
	coreRead?: "ok" | "partial" | "stale" | "never";
	corePids?: number[];
	coreRows?: ReturnType<typeof identity>[];
}
export function identity(s: Session) {
	const argv = s.resume?.argv ?? s.argv, i = argv.indexOf("--session");
	return { pane: paneId(s.id), state: s.state, file: s.labels.file, session: i < 0 ? undefined : argv[i + 1] };
}

// Keep the verdict with this exact read, including an empty list. A later,
// concurrent read through the same router may have a different verdict.
export function paneRows(result: CoreFacts & { panes: Pane[] }): Pane[] & CoreFacts {
	const { panes, coreRead, coreRows, corePids } = result;
	if (coreRead) Object.defineProperties(panes, { coreRead: { value: coreRead }, coreRows: { value: coreRows }, corePids: { value: corePids } });
	return panes;
}
export const incomplete = (rows: CoreFacts & Pane[]) => rows.coreRead !== undefined && rows.coreRead !== "ok";
