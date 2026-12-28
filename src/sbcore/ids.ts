import { randomBytes } from "node:crypto";
import { HerdrError } from "../herdrmodel.ts";

// The namespace holds 24 bytes before hex encoding. Core ids are ASCII.
export const paneId = (id: string) => `core:${id.slice(0, 19)}`;
export const newId = () => randomBytes(8).toString("hex");
export const inCore = (id: unknown): id is `core:${string}` => typeof id === "string" && id.startsWith("core:");
export const missing = (id: string) => new HerdrError("pane_not_found", `pane_not_found: ${id}`);

export function resolvePane<T extends { id: string }>(rows: T[], pane: string, partial = false): T {
	const prefix = pane.slice(5);
	if (!inCore(pane) || !prefix || prefix.length > 19) throw missing(pane);
	const matches = rows.filter(row => row.id.startsWith(prefix));
	if (matches.length > 1) throw new HerdrError("ambiguous", `ambiguous core id: ${pane}`);
	if (!matches.length && partial) throw new HerdrError("adopting", `sbcore cannot see all its sessions yet: ${pane}`);
	// A short id that disappeared is not an abbreviation for a longer stranger.
	if (!matches.length || paneId(matches[0]!.id) !== pane) throw missing(pane);
	return matches[0]!;
}
