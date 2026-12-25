/** POST api/toolbox/<op>. The body is the request without op. Omit project for user settings. */
export type ToolboxRequest = { project?: string; revision?: string } & (
	| { op: "read" | "check" | "updateAll" | "reload" }
	| { op: "lookup" | "install"; source: string }
	| { op: "search"; query: string }
	| { op: "switch" | "skill"; id: string; on: boolean }
	| { op: "model"; id: string; model: string }
	| { op: "update" | "remove" | "inherit" | "edit"; id: string }
	| { op: "undo"; undo: string }
);
export type Scope = "user" | "project";
export type Part = "extensions" | "skills" | "prompts" | "themes";
export type Purpose = { by: "sb"; en: string; zh: string } | { by: "author"; text: string };
export interface ToolboxPackage {
	id: string; name: string; version?: string; author?: string; purpose: Purpose; scope: Scope;
	installed: boolean; protected: boolean; state: "on" | "off" | "partial";
	off: { part: Part; path: string }[]; newer?: string; updatable: boolean; override: boolean;
}
export interface ToolboxSkill {
	id: string; name: string; description: string; on: boolean; scope: Scope; packageId?: string; folder: string;
}
export interface ToolboxRule { id: string; name: string; scope: Scope; original: string; generated: boolean }
export interface ToolboxRole {
	id: string; name: string; description: string; source: Scope | "shipped"; model?: string;
	/** A model in the role text wins over models.agents. */
	from: "role" | "agents" | "default" | "parent";
}
export interface ToolboxQuestion { idle: number; busy: number; pass?: string; agents: { name: string; busy: boolean }[] }
export interface ToolboxView {
	project?: string; projects: { id: string; name: string }[]; canInstall: boolean;
	packages: ToolboxPackage[]; skills: ToolboxSkill[]; rules: ToolboxRule[]; roles: ToolboxRole[];
	/** Explicit task:<category> wins over every role default. */
	tasks: Record<string, string[]>; models: string[];
	revision: string; elsewhere: string[]; changed: string[]; undo?: string; question: ToolboxQuestion;
	/** File prepared by edit, on this computer only. */
	editorPath?: string;
}
export interface PackagePreview { name: string; version: string; author?: string; purpose: Purpose; downloads: number | null }
export interface ToolboxSearch { results: PackagePreview[] }
export interface ToolboxError { error: "network" | "not_found" | "pi_version" | "space" | "install" | "refused" | "invalid" | "conflict" | "unavailable"; reason: string }
