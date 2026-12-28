import { statSync } from "node:fs";
import type { Pane } from "../herdrmodel.ts";
import type { Session } from "./protocol.ts";
import { inCore, paneId } from "./ids.ts";

export interface CoreFacts {
	coreRead?: "ok" | "partial" | "stale" | "never";
	coreRows?: ReturnType<typeof identity>[];
}
export function identity(s: Session) {
	const argv = s.resume?.argv ?? (s.ending ? s.life.reopen?.argv : undefined) ?? s.argv, i = argv.findIndex(arg => arg === "--session" || (!s.resume && arg === "--session-id"));
	return { pane: paneId(s.id), on_loss: s.on_loss, state: s.ending ? "ending" as const : s.state, file: s.labels.file, session: i < 0 ? undefined : argv[i + 1] };
}

export const sameSession = (r: ReturnType<typeof identity>, file: string, id?: string) => r.file === file || (id !== undefined && r.session === id) || r.session === file;

// A lost worker cannot restart itself. A lost main can, even without a visible pane.
type Snapshot = readonly unknown[] & CoreFacts;
export function claims(r: ReturnType<typeof identity>) {
	if (r.state === "lost") return r.on_loss !== "tell";
	if (r.state !== "stuck") return true;
	// Killing just the script can leave its child writing for a while.
	if (r.on_loss !== "tell" || !r.file) return false;
	try { return Date.now() - (statSync(r.file, { throwIfNoEntry: false })?.mtimeMs ?? 0) < 10_000; }
	catch { return true; }
}
export const coreClaims = (ps: Snapshot) => ps.coreRead === "ok" ? ps.coreRows?.filter(claims) : ps.coreRows;
export function coreHolder(ps: Snapshot, file: string | undefined, id?: string, recorded?: string, except?: string) {
	if (recorded !== except && incomplete(ps) && inCore(recorded)) return recorded;
	return coreClaims(ps)?.find(r => {
		if (r.pane === except) return false;
		if (file) return sameSession(r, file, id);
		if (!id) return r.pane === recorded;
		return sameSession(r, id, id) || r.file?.endsWith(`_${id}.jsonl`) || r.session?.endsWith(`_${id}.jsonl`);
	})?.pane;
}

// Keep the verdict with this exact read, including an empty list. A later,
// concurrent read through the same router may have a different verdict.
export function paneRows(result: CoreFacts & { panes: Pane[] }): Pane[] & CoreFacts {
	const { panes, coreRead, coreRows } = result;
	if (coreRead) Object.defineProperties(panes, { coreRead: { value: coreRead }, coreRows: { value: coreRows } });
	return panes;
}
export const incomplete = (rows: Snapshot) => rows.coreRead !== undefined && rows.coreRead !== "ok";
