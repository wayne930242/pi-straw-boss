/** POST loaded/<session key> {} for the list, {id} for just that row. No paths in the request. */
export type LoadedReply = LoadedList | { text: string; cut: boolean } | { old: "pi" | "bridge"; total?: number; window?: number; at?: number };
export interface LoadedList {
	total: number; window: number; at?: number; estimated: boolean; opening?: true;
	groups: LoadedGroup[];
}
export interface LoadedGroup {
	kind: "talk" | "tools" | "skills" | "rules" | "extensions" | "rest";
	tokens: number; rows: LoadedRow[];
}
export interface LoadedRow {
	kind: "user" | "assistant" | "result" | "summary" | "package" | "skill" | "rule" | "extension";
	id: string; tokens: number; name: string; source?: string; preview?: string; time?: number; target?: LoadedTarget;
}
export interface LoadedTarget {
	kind: "rules" | "skills" | "packages"; name: string; id?: string; folder?: string; project?: string;
}
export const TEXT_LIMIT = 64_000;
