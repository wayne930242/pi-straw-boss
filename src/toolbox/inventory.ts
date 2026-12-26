import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { discoverAgentDefinitions } from "@weihung1017/maestro/core/roles/discovery";
import { parseModelConfig, resolveModelDefault } from "@weihung1017/maestro/core/config/model-config";
import type { Part, Scope, ToolboxPackage, ToolboxRole, ToolboxRule, ToolboxSkill } from "../contracts/toolbox.ts";
import { gitRoot } from "../train/appsconfig.ts";
import { resolvePi } from "../server/runchild.ts";
import { packageRoot, PACKAGE } from "../server/version.ts";
import { newer } from "../semver.ts";
import { conflict, digest, filter, json, modelFileJson, parts, projectRoot, record, settings, strings, text, ToolboxFailure, type Entry, type Settings } from "./files.ts";
import { author } from "./registry.ts";
import { purpose } from "./purposes.ts";

export interface Location { agent: string; env: NodeJS.ProcessEnv; cwd?: string; pi?: string }
interface PackageFile { source: string; scope: Scope; installedPath?: string; identity: string }
interface Resource { path: string; enabled: boolean; metadata: { source: string; scope: Scope; origin: string; packageRoot?: string; baseDir?: string } }
interface Discovery { packages: PackageFile[]; resources: Record<Part, Resource[]>; modelNames: Record<string, string> }
function discover({ env, agent, cwd, pi: configured }: Location, user: Settings, project: Settings): Promise<Discovery> {
	const pi = resolvePi(env, configured);
	return new Promise((resolve, reject) => {
		const proc = execFile(pi.node, [join(packageRoot(), "src/toolbox/discover.mjs"), pi.cli], {
			env: { ...env, PI_OFFLINE: "1", PI_CODING_AGENT_DIR: agent }, cwd: packageRoot(),
			maxBuffer: 16 * 1024 * 1024, timeout: 30_000, killSignal: "SIGKILL", windowsHide: true,
		}, (error, stdout) => {
			if (error) return reject(new Error("Pi could not read the installed resources."));
			try { resolve(JSON.parse(stdout)); } catch (e) { reject(e); }
		});
		const resources = (s: Settings) => ({ packages: s.packages, ...Object.fromEntries(parts.map(k => [k, s[k]])) });
		proc.stdin!.on("error", reject).end(JSON.stringify({ agentDir: agent, cwd, user: resources(user), project: resources(project) }));
	});
}
export interface PackageData {
	row: ToolboxPackage; identity: string; entry: Entry; index: number; root?: string; base?: Entry; npm?: string; repository?: unknown;
	duplicates?: { index: number; entry: Entry }[];
	enabled: { part: Part; path: string }[];
}
export interface SkillData { row: ToolboxSkill; path: string; pattern: string; relative: string }
export interface Stamp { name: string; hash: string }
const posix = (s: string) => s.split(sep).join("/");
const field = (raw: string, key: string) => raw.replace(/\r/g, "").match(/^---\n([\s\S]*?)\n---/)?.[1].split("\n").find(s => s.startsWith(key + ":"))?.slice(key.length + 1).trim().replace(/^['"]|['"]$/g, "");
const excerpt = (raw: string) => raw.replace(/\r/g, "").replace(/^---\n[\s\S]*?\n---(?:\n|$)/, "").trim().replace(/^# [^\n]+\n+/, "").split("\n").slice(0, 5).join("\n").trim().slice(0, 800);
function skillDescription(raw: string) {
	const description = field(raw, "description");
	if (!description || !/^[>|][-+]?$/.test(description)) return description || excerpt(raw);
	const block = raw.replace(/\r/g, "").match(/^---\n([\s\S]*?)\n---/)?.[1].match(/^description:.*\n((?:[ \t]+[^\n]*(?:\n|$))+)/m)?.[1];
	return block?.trim().replace(/\s+/g, " ") ?? "";
}
function outside(root: string, path: string) {
	const rel = relative(root, realpathSync(path));
	return isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`);
}
// Maestro opens every file before returning its definitions. If a link leaves the project,
// give discovery only copies of the checked files, then map its paths back to the checkout.
function definitions(agent: string, cwd: string | undefined, safe: Map<string, string> | undefined) {
	const stage = safe && mkdtempSync(join(tmpdir(), "sb-roles-"));
	try {
		if (stage && safe) {
			mkdirSync(join(stage, ".pi/agents"), { recursive: true, mode: 0o700 });
			for (const [path, raw] of safe) writeFileSync(join(stage, ".pi/agents", basename(path)), raw, { mode: 0o600 });
		}
		return discoverAgentDefinitions({ agentConfigDir: agent, cwd: stage || cwd || join(agent, "straw-boss", "no-project"), onRolePackDiscovered: e => e.register(join(packageRoot(), "roles")) });
	} finally { if (stage) rmSync(stage, { recursive: true, force: true }); }
}
export const offFilter = (entry: Entry) => parts.every(k => {
	const f = filter(entry), a = f[k];
	return f.autoload === false ? a?.length === 1 && a[0] === "!**" : a?.length === 0;
});

/** Revisions retain only per-entry hashes and labels. A changed role body or filter counts even
 * when the projected fields are unchanged. No settings from an earlier read drive a write. */
export async function inventory(location: Location, latest: Map<string, string>) {
	const { agent } = location, cwd = location.cwd && projectRoot(location.cwd), dir = cwd ? join(cwd, ".pi") : existsSync(agent) ? realpathSync(agent) : agent;
	// A home folder kept in git holds the personal settings too: it is no project's boundary.
	const root = cwd && gitRoot(cwd), repository = root && existsSync(agent) && !outside(root, agent) ? cwd : root, warnings = new Set<string>();
	function required<T>(path: string, parse: (raw?: string) => T) {
		try {
			const raw = text(path);
			return { raw, value: parse(raw) };
		} catch { throw new ToolboxFailure(503, "unreadable", basename(path)); }
	}
	function optional<T>(path: string, read: () => T) {
		try { return read(); } catch { warnings.add(basename(path)); }
	}
	const md = (dir: string) => optional(dir, () => existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith(".md")).map(f => join(dir, f)) : []) ?? [];
	const file = join(dir, "settings.json"), globalFile = join(agent, "settings.json"), config = join(agent, "herdr-agents/config.json");
	const { raw: rawUser, value: user } = required(globalFile, settings);
	const { raw: rawProject, value: project } = cwd ? required(file, settings) : { raw: undefined, value: settings(undefined) };
	const { raw: rawConfig, value: modelConfig } = required(config, raw => parseModelConfig(json(raw)));
	const target = cwd ? project : user;
	const stamps: Record<string, Stamp> = {}, mark = (key: string, name: string, data: unknown) => { stamps[key] = { name, hash: digest(data) }; };
	const result = await discover({ ...location, cwd }, user, project);
	const packages = new Map<string, PackageData>(), skills = new Map<string, SkillData>();
	const bindings = new Map<string, PackageData>();
	for (const [i, p] of result.packages.entries()) {
		const scoped = p.scope === "project", index = i - (scoped ? user.packages?.length ?? 0 : 0);
		const entry = (scoped ? project : user).packages![index], id = digest(p.identity), prior = packages.get(id);
		if (prior?.row.scope === p.scope) { (prior.duplicates ??= []).push({ index, entry }); continue; }
		const base = filter(entry).autoload === false ? prior : undefined;
		const root = base?.root ?? p.installedPath, fileName = join(root ?? "", "package.json");
		const npm = p.identity.startsWith("npm:") ? p.identity.slice(4) : undefined;
		const fallback = npm ?? basename(p.identity), warning = `${fallback} · package.json`;
		let manifest: string | undefined, meta: Record<string, unknown> = {};
		try {
			if (root && statSync(root).isDirectory()) manifest = text(fileName);
			if (manifest !== undefined && !manifest.trim()) warnings.add(warning);
			meta = json(manifest);
		} catch { warnings.add(warning); }
		const name = npm ?? (typeof meta.name === "string" ? meta.name : fallback), version = typeof meta.version === "string" ? meta.version : undefined;
		const protectedPackage = name === PACKAGE || meta.name === PACKAGE || (!!root && realpathSync(root) === realpathSync(packageRoot()));
		const state = offFilter(entry) || (base?.row.state === "off" && !parts.some(k => filter(entry)[k]?.some(s => !/^[!-]/.test(s)))) ? "off" : "on";
		const next = npm && latest.get(npm), installed = !!root && (!npm || (!!version && meta.name === npm));
		const personalOnly = !!cwd && !scoped && p.identity.startsWith("local:");
		const row: ToolboxPackage = { id, name, version, personalOnly, author: author(meta.author), purpose: purpose(name, meta.description), scope: p.scope, installed, protected: protectedPackage,
			state, off: [], current: !!(next && version && next === version), override: !!prior, updatable: !!npm && installed && (!cwd || (scoped && !base)), ...(next && version && newer(next, version) && { newer: next }) };
		const data: PackageData = { row, identity: p.identity, entry, index, root, npm, repository: meta.repository, base: base?.entry, enabled: [] };
		packages.set(id, data); bindings.set(`${p.scope}:${p.source}`, data);
		mark(`${id}:${p.scope}`, name, [entry, manifest]);
	}
	for (const part of parts) for (const res of result.resources[part]) {
		const { metadata: m, path, enabled } = res, bound = m.origin === "package" ? bindings.get(`${m.scope}:${m.source}`) : undefined;
		const pkg = bound && packages.get(bound.row.id), pattern = pkg?.root ? posix(relative(pkg.root, path)) : posix(path);
		if (pkg) (enabled ? pkg.enabled : pkg.row.off).push({ part, path: pattern });
		if (part !== "skills" || pkg?.row.state === "off") continue;
		// A project delta changes selection, not ownership of the inherited package's files.
		const linked = !!repository && m.scope === "project" && optional(path, () => {
			if (pkg?.base) return !pkg.root || outside(realpathSync(pkg.root), path);
			return outside(repository, path);
		}) !== false;
		const raw = linked ? "" : optional(path, () => text(path)), id = digest([pkg?.row.id, pattern]);
		if (raw === undefined) continue;
		const name = field(raw, "name") || (basename(path) === "SKILL.md" ? basename(dirname(path)) : basename(path, ".md"));
		const row: ToolboxSkill = { id, name, on: enabled, description: skillDescription(raw), scope: m.scope, packageId: pkg?.row.id, folder: linked ? "" : dirname(path), linked, personalOnly: pkg ? pkg.row.personalOnly : !!cwd && m.scope === "user" };
		skills.set(id, { row, path, pattern, relative: posix(relative(m.baseDir ?? dir, path)) }); mark(id, name, [raw, row]);
	}
	for (const { row, enabled } of packages.values()) {
		if (row.state === "on" && row.off.length) row.state = "partial";
		const counts: NonNullable<ToolboxPackage["contents"]> = {};
		for (const { part } of [...enabled, ...row.off]) counts[part] = (counts[part] ?? 0) + 1;
		row.contents = counts;
		mark(row.id, row.name, [row.off, enabled]);
	}
	const rules: ToolboxRule[] = [], linked = md(join(agent, "rules"));
	const roots = new Set(linked.flatMap(path => optional(path, () => [dirname(dirname(realpathSync(path)))]) ?? []));
	function rule(path: string, scope: Scope) {
		if (!existsSync(path)) return;
		const name = basename(path), id = digest(["rule", path]);
		if (repository && scope === "project" && outside(repository, path)) {
			rules.push({ id, name, scope, linked: true, original: "", generated: false, excerpt: "" }); mark(id, name, "linked"); return;
		}
		if (!statSync(path).isFile()) { warnings.add(name); return; }
		const raw = text(path)!;
		let original = realpathSync(path);
		if (path === join(agent, "AGENTS.md")) for (const root of roots) {
			for (const template of ["AGENTS.md.in", "AGENTS.unattended.md.in"]) {
				const candidate = join(root, "pi", template), header = text(candidate)?.trimEnd();
				if (header && raw.startsWith(header)) original = candidate;
			}
		}
		const when = /^(AGENTS|CLAUDE)\.md$/.test(name) || field(raw, "alwaysApply") === "true" ? "always" :
			field(raw, "paths") !== undefined || field(raw, "globs") || field(raw, "alwaysApply") === "false" ? "needed" : undefined;
		rules.push({ id, name, scope, original, generated: original !== realpathSync(path), when, excerpt: excerpt(raw) }); mark(id, name, [original, raw]);
	}
	for (const path of [join(agent, "AGENTS.md"), join(agent, "CLAUDE.md"), ...linked]) optional(path, () => rule(path, "user"));
	if (cwd) for (const path of [join(cwd, "AGENTS.md"), join(cwd, "CLAUDE.md"), ...md(join(dir, "rules")), ...md(join(cwd, ".claude/rules"))]) optional(path, () => rule(path, "project"));
	const tasks: Record<string, string[]> = { ...modelConfig.tasks };
	const models = new Set([modelConfig.default, ...Object.values(modelConfig.agents), ...Object.values(tasks).flat()]);
	for (const s of [user, project]) {
		if (typeof s.defaultProvider === "string" && typeof s.defaultModel === "string") models.add(`${s.defaultProvider}/${s.defaultModel}`);
		if (strings(s.enabledModels)) s.enabledModels.forEach(m => models.add(m));
	}
	const modelFile = optional("models.json", () => text(join(agent, "models.json"))), custom = optional("models.json", () => modelFileJson(modelFile).providers);
	if (record(custom)) for (const [provider, spec] of Object.entries(custom)) if (record(spec)) {
		if (record(spec.modelOverrides)) for (const [id, entry] of Object.entries(spec.modelOverrides)) {
			if (record(entry) && typeof entry.name === "string" && entry.name.trim()) result.modelNames[`${provider}/${id}`] = entry.name;
		}
		if (Array.isArray(spec.models)) for (const m of spec.models) if (record(m) && typeof m.id === "string") {
			const key = `${provider}/${m.id}`; models.add(key);
			if (typeof m.name === "string" && m.name.trim()) result.modelNames[key] = m.name;
		}
	}
	const roles = new Map<string, { row: ToolboxRole; path: string; raw: string }>();
	const safe = new Map<string, string>(), shadowed = new Set<string>();
	if (repository) for (const path of md(join(dir, "agents"))) {
		if (optional(path, () => outside(repository, path)) !== false) {
			const name = basename(path, ".md"), id = digest(["linked-role", path]);
			shadowed.add(name);
			roles.set(id, { row: { id, name, linked: true, description: "", excerpt: "", source: "project", from: "parent" }, path, raw: "" }); mark(id, name, "linked");
		} else { const raw = optional(path, () => text(path)); if (raw !== undefined) safe.set(path, raw); }
	}
	for (const def of definitions(agent, cwd, roles.size ? safe : undefined)) {
		if (shadowed.has(def.name)) continue;
		const { name } = def, path = def.source === "project" ? join(dir, "agents", basename(def.path)) : def.path, id = digest(["role", name]), raw = text(path)!;
		const model = resolveModelDefault(name, def.model, modelConfig);
		const fallback = def.model ? resolveModelDefault(name, undefined, modelConfig) : modelConfig.default;
		const modelReadOnly = def.source === "project" && (lstatSync(path).isSymbolicLink() || lstatSync(dirname(path)).isSymbolicLink());
		const row: ToolboxRole = { id, name, modelReadOnly, description: def.description ?? "", model, fallback, excerpt: excerpt(raw), source: def.source === "package" ? "shipped" : def.source === "global" ? "user" : "project",
			from: def.model ? "role" : Object.hasOwn(modelConfig.agents, name) ? "agents" : model ? "default" : "parent" };
		models.add(model); roles.set(id, { row, path, raw }); mark(id, name, [row, raw]);
	}
	for (const [name, list] of Object.entries(tasks)) mark(`task:${name}`, `task:${name}`, list);
	const choices = [...models].filter((m): m is string => !!m && /^[\w.-]+\/[\w./:-]+$/.test(m));
	const modelNames = Object.fromEntries(choices.filter(m => result.modelNames[m]).map(m => [m, result.modelNames[m]!]));
	mark("models", "models", [choices, modelNames]);
	const revision = digest([file, rawUser, rawProject, rawConfig, modelFile, stamps]);
	if (rawUser !== text(globalFile) || (cwd && rawProject !== text(file)) || rawConfig !== text(config)) conflict();
	return { warnings: [...warnings], agent, cwd, dir, file, raw: cwd ? rawProject : rawUser, config, rawConfig, user, target, packages, skills, roles, rules, tasks, models: choices, modelNames, revision, stamps };
}
export type Inventory = Awaited<ReturnType<typeof inventory>>;
