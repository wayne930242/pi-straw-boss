/** POST api/toolbox/<op>. The body is the request without op. Omit project for user settings. */
export type ToolboxRequest = { project?: string; revision?: string } & (
	| { op: "read" | "check" | "updateAll" | "reload" }
	| { op: "lookup" | "install"; source: string }
	| { op: "search"; query: string }
	| { op: "full"; workflow: boolean }
	| { op: "switch" | "skill"; id: string; on: boolean }
	| { op: "model"; id: string; model: string }
	| { op: "skip"; id: string; version: string }
	| { op: "default" | "update" | "remove" | "inherit" | "edit"; id: string }
	| { op: "undo"; undo: string }
);
/** The minimal choice changes nothing. The full choice skips configured packages. */
export const FULL_STARTER = ["pi-web-access", "@pify/memory", "cc-safety-net", "@juicesharp/rpiv-ask-user-question", "pi-todo-ledger", "pi-better-show", "pi-robot-hand", "pi-todo-monitor", "pi-mcp-adapter", "pi-anchorloop"] as const;
export type Scope = "user" | "project";
export type Part = "extensions" | "skills" | "prompts" | "themes";
export type Purpose = { by: "sb"; en: string; zh: string; detail?: { en: string; zh: string }; original?: string } | { by: "author"; text: string };
export interface Wording { name: string; line: string; points?: string[] }
export interface Words { en: Wording; zh: Wording }
export interface ReleaseNotes { text: string; words?: Words }
export interface ToolboxPackage {
	personalOnly?: boolean;
	words?: Words; notes?: ReleaseNotes; current?: boolean; contents?: Partial<Record<Part, number>>;
	id: string; name: string; version?: string; author?: string; purpose: Purpose; scope: Scope;
	installed: boolean; protected: boolean; state: "on" | "off" | "partial";
	off: { part: Part; path: string }[]; newer?: string; updatable: boolean; override: boolean;
}
export interface ToolboxSkill {
	linked?: boolean; personalOnly?: boolean;
	words?: Words;
	id: string; name: string; description: string; on: boolean; scope: Scope; packageId?: string; folder: string;
}
export interface ToolboxRule {
	linked?: boolean;
	id: string; name: string; scope: Scope; original: string; generated: boolean;
	excerpt: string; when?: "always" | "needed"; words?: Words;
}
export interface ToolboxRole {
	linked?: boolean; modelReadOnly?: boolean;
	id: string; name: string; description: string; source: Scope | "shipped"; model?: string;
	excerpt: string; words?: Words; fallback?: string;
	/** A model in the role text wins over models.agents. */
	from: "role" | "agents" | "default" | "parent";
}
export interface ToolboxQuestion { idle: number; busy: number; pass?: string; agents: { name: string; busy: boolean }[] }
export interface ToolboxView {
	checked?: boolean; warnings?: string[];
	project?: string; projects: { id: string; name: string }[]; canInstall: boolean;
	packages: ToolboxPackage[]; skills: ToolboxSkill[]; rules: ToolboxRule[]; roles: ToolboxRole[];
	/** Explicit task:<category> wins over every role default. */
	tasks: Record<string, string[]>; models: string[]; modelNames?: Record<string, string>;
	revision: string; elsewhere: string[]; changed: string[]; undo?: string; question: ToolboxQuestion;
	/** File prepared by edit, on this computer only. */
	editorPath?: string;
}
export interface PackagePreview { name: string; version: string; author?: string; purpose: Purpose; downloads: number | null }
export interface ToolboxSearch { results: PackagePreview[] }
export interface ToolboxError { error: "unreadable" | "filter" | "network" | "not_found" | "pi_version" | "space" | "install" | "refused" | "invalid" | "conflict" | "unavailable"; reason: string }
