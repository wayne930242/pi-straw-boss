import { randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, posix } from "node:path";
import { conflict, digest, filter, format, json, parts, plain, record, refuse, replace, settings, source, text, ToolboxFailure, type Entry, type Filter, type Json, type Settings } from "./files.ts";
import { offFilter, type Inventory, type PackageData, type SkillData } from "./inventory.ts";
import { exact, installError, npmSpec, type Registry } from "./registry.ts";
import { FULL_STARTER, type ToolboxRequest } from "../contracts/toolbox.ts";
import { newer } from "../semver.ts";
import { skipped } from "./releases.ts";

interface PackageStep { id: string; name: string; index: number; before?: Entry; after?: Entry; previousVersion?: string; installedPath?: string; enabled?: PackageData["enabled"]; skill?: string; duplicates?: PackageData["duplicates"] }
type Step = { kind: "packages"; entries: PackageStep[] } | { kind: "model"; name: string; before?: string; after?: string }
	| { kind: "skill"; name: string; paths: string[]; before?: string[]; after?: string[] }
	| { kind: "role"; name: string; file: string; before?: string; after?: string };
interface Backup { scope: string; step: Step; original?: string }
export interface Change { changed: string[]; undo?: string; editorPath?: string }
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const gate = (p: PackageData | undefined, remote: boolean) => {
	if (!p || (remote && !p.row.installed)) refuse("Choose an installed package on this computer.");
	return p;
};
const scoped = (inv: Inventory, p: PackageData) => !inv.cwd || p.row.scope === "project";
function entryStep(inv: Inventory, p: PackageData, after?: Entry): PackageStep {
	return { id: p.row.id, name: p.row.name, installedPath: p.root, index: scoped(inv, p) ? p.index : inv.target.packages?.length ?? 0, before: scoped(inv, p) ? p.entry : undefined, after };
}
function here(inv: Inventory, p: PackageData): Filter {
	if (scoped(inv, p)) return { ...filter(p.entry) };
	if (p.identity.startsWith("local:")) refuse();
	return { source: source(p.entry), autoload: false };
}
const withSource = (entry: Entry, value: string) => typeof entry === "string" ? value : { ...entry, source: value };
const pathSet = (pattern: string) => [pattern, ...(pattern.endsWith("/SKILL.md") ? [posix.dirname(pattern)] : [])];
const relevant = (s: string, paths: string[]) => paths.includes(s.replace(/^[+-]/, "").replace(/^\.\//, ""));
function skillStep(inv: Inventory, skill: SkillData, on: boolean, remote: boolean): Step {
	const { row, pattern } = skill;
	if (row.linked || row.personalOnly) refuse();
	if (row.packageId) {
		const p = gate(inv.packages.get(row.packageId), remote), next = here(inv, p);
		const patterns = next.skills?.length === 0 && next.autoload !== false ? ["!**"] : next.skills ?? [];
		next.skills = [...patterns.filter(s => !(/^[+-]/.test(s) && relevant(s, pathSet(pattern)))), (on ? "+" : "-") + pattern];
		return { kind: "packages", entries: [{ ...entryStep(inv, p, next), name: row.name, skill: pattern }] };
	}
	const before = inv.target.skills, paths = [...pathSet(pattern), ...pathSet(skill.relative)];
	const after = (before ?? []).filter(s => !(/^[+-]/.test(s) && relevant(s, paths)));
	after.push((on ? "+" : "-") + skill.relative);
	return { kind: "skill", name: row.name, paths, before, after };
}
function undoPackage(e: PackageStep, current?: PackageData): Entry | undefined {
	if (equal(current?.entry, e.after)) return e.before;
	if (!current || !e.skill || !e.after || offFilter(current.entry)) conflict("This entry has changed again.");
	const next = { ...filter(current.entry) }, paths = pathSet(e.skill);
	const matches = (s: string) => /^[+-]/.test(s) && relevant(s, paths);
	const now = next.skills ?? [], before = e.before && filter(e.before).skills;
	if (!equal(now.filter(matches), filter(e.after).skills?.filter(matches))) conflict("This skill has changed again.");
	const merged = [...now.filter(s => !matches(s)), ...(before ? before.filter(matches) : [])];
	if (!merged.length && !before) delete next.skills;
	else next.skills = merged;
	return next;
}
function agents(doc: Json): Json {
	const models = doc.models ??= {};
	if (!record(models)) conflict();
	const roles = models.agents ??= {};
	if (!record(roles)) conflict();
	return roles;
}
function roleStep(inv: Inventory, id: string, model?: string | null): Step {
	const role = inv.roles.get(id);
	if (!role || role.row.linked || !/^[\w.-]+$/.test(role.row.name) || (model && !inv.models.includes(model))) refuse();
	const { row, path, raw } = role, name = row.name;
	if (model === null && ((inv.cwd && row.source !== "project") || (row.from !== "role" && (inv.cwd || row.from !== "agents")))) refuse();
	if (model !== undefined && !inv.cwd && row.from !== "role") {
		const before = agents(json(inv.rawConfig))[name];
		return { kind: "model", name, before: typeof before === "string" ? before : undefined, after: model ?? undefined };
	}
	// Frontmatter beats config. Never edit a shipped definition, or a global one for a project.
	const copy = row.source === "shipped" || (inv.cwd && row.source !== "project");
	let file = copy ? join(inv.dir, "agents", `${name}.md`) : path;
	if (!copy && row.source === "user") {
		const original = realpathSync(path);
		// Personal role packs often link each agents/<name>.md. A project link must
		// never turn a project model change into a write outside that project.
		if (basename(dirname(original)) !== "agents" || basename(original) !== basename(path)) refuse();
		file = original;
	}
	plain(dirname(file)); plain(file);
	if (copy && existsSync(file)) conflict("A role file already exists here.");
	const header = raw.indexOf("\n---", 3), front = raw.slice(0, header + 1), rest = raw.slice(header + 1);
	if (header < 0 || (model === null && !/^model:/m.test(front))) refuse();
	const after = model === undefined ? raw : model === null ? front.replace(/^model:[^\n]*\n/m, "") + rest :
		(/^model:/m.test(front) ? front.replace(/^model:[^\r\n]*/m, `model: ${model}`) : `${front}model: ${model}\n`) + rest;
	return { kind: "role", name, file, before: copy ? undefined : raw, after };
}

/** All writes, including undo, use the same backup-before-replace path. A removal drops the
 * declaration, not the cached package files: a phone's undo never has to install a new name. */
export async function change(inv: Inventory, ask: ToolboxRequest, remote: boolean, dir: string, registry: Registry): Promise<Change> {
	const saved = (id: string) => join(dir, `${id}.json`), scope = digest(inv.file);
	const remembered = (id: string, key = scope) => join(dir, `off-${digest([key, id])}.json`);
	let step: Step, undoing = false, editorPath: string | undefined;
	const install: { name: string; version: string; previous?: string }[] = [];
	const none = { changed: [] };
	switch (ask.op) {
		case "switch": case "remove": case "inherit": {
			const p = gate(inv.packages.get(ask.id), remote);
			if (p.row.protected) refuse("The toolbox cannot disable or remove its host.");
			let after: Entry | undefined;
			if (ask.op === "switch") {
				if (ask.on === (p.row.state !== "off")) return none;
				if (ask.on) {
					const inherited = !scoped(inv, p), personalOff = inherited || !!(p.base && offFilter(p.base));
					const local = inherited ? undefined : text(remembered(ask.id));
					const last = local ?? (personalOff ? text(remembered(ask.id, digest(join(realpathSync(inv.agent), "settings.json")))) : undefined);
					if (!last && !personalOff && inv.cwd && p.row.override) {
						step = { kind: "packages", entries: [{ ...entryStep(inv, p), duplicates: p.duplicates }] }; break;
					}
					if (!last) throw new ToolboxFailure(409, "filter", "Choose the parts to enable in pi config.");
					const previous = JSON.parse(last) as PackageStep;
					if (previous.id !== ask.id) conflict();
					if (personalOff) {
						// The personal declaration stays off. A delta must include exactly the files
						// that were enabled before it went off, not all files in a later release.
						if (!previous.enabled?.length) throw new ToolboxFailure(409, "filter", "Choose the parts to enable in pi config.");
						const f: Filter = inherited ? here(inv, p) : { source: source(p.entry), autoload: false };
						for (const { part, path } of previous.enabled) (f[part] ??= []).push(`+${path}`);
						after = f;
					} else after = previous.before && withSource(previous.before, source(p.entry));
				} else {
					const f = here(inv, p);
					// Pi treats [] as no delta under autoload:false, not as a disable.
					for (const part of parts) f[part] = f.autoload === false ? ["!**"] : [];
					after = f;
				}
			} else if (!scoped(inv, p) || (ask.op === "inherit" && !inv.cwd)) refuse();
			const entry = entryStep(inv, p, after);
			if (!after && scoped(inv, p)) entry.duplicates = p.duplicates;
			if (ask.op === "switch" && !ask.on) entry.enabled = p.enabled;
			step = { kind: "packages", entries: [entry] }; break;
		}
		case "skill": {
			const skill = inv.skills.get(ask.id);
			if (!skill) refuse();
			if (skill.row.on === ask.on) return none;
			step = skillStep(inv, skill, ask.on, remote); break;
		}
		case "model": step = roleStep(inv, ask.id, ask.model); break;
		case "default": step = roleStep(inv, ask.id, null); break;
		case "edit": {
			const skill = inv.skills.get(ask.id);
			if (ask.id === "task-table") return { ...none, editorPath: inv.config };
			if (skill?.row.linked) refuse();
			if (skill) return { ...none, editorPath: realpathSync(skill.path) };
			const rule = inv.rules.find(r => r.id === ask.id), role = inv.roles.get(ask.id);
			if (rule?.linked || role?.row.linked) refuse();
			if (rule) return { ...none, editorPath: rule.original };
			if (!role) refuse();
			if (role.row.source !== "shipped" && (!inv.cwd || role.row.source === "project")) return { ...none, editorPath: realpathSync(role.path) };
			step = roleStep(inv, ask.id);
			if (step.kind === "role") editorPath = step.file;
			break;
		}
		case "full": case "install": {
			if (remote || (ask.op === "full" && inv.cwd)) refuse();
			const specs = ask.op === "full" ? FULL_STARTER.filter(name => ask.workflow || name !== "pi-anchorloop").map(npmSpec) : [npmSpec(ask.source)];
			const entries: PackageStep[] = [];
			for (const spec of specs) {
				const id = digest(`npm:${spec.name}`);
				if (inv.packages.has(id) || [...inv.packages.values()].some(p => p.row.name === spec.name)) {
					if (ask.op === "full") continue;
					conflict("Already configured. Use update instead.");
				}
				let preview;
				try { preview = await registry.lookup(spec.name, spec.version); } catch (e) { throw installError(e); }
				const { name, version } = preview;
				install.push({ name, version });
				entries.push({ id, name, index: (inv.target.packages?.length ?? 0) + entries.length, after: `npm:${name}@${version}` });
			}
			if (!entries.length) return none;
			step = { kind: "packages", entries }; break;
		}
		case "update": case "updateAll": {
			const wanted = ask.op === "update" ? [gate(inv.packages.get(ask.id), remote)] : [...inv.packages.values()].filter(p => p.row.updatable);
			const entries: PackageStep[] = [];
			for (const p of wanted) {
				if (!p.row.updatable || !p.npm || npmSpec(p.npm).name !== p.npm || !p.row.version || !exact.test(p.row.version)) refuse();
				let version;
				try { version = (await registry.lookup(npmSpec(p.npm).name)).version; } catch (e) { throw installError(e); }
				if (!newer(version, p.row.version) || skipped(dir, inv.file, p.row.id, version)) continue;
				install.push({ name: p.npm, version, previous: p.row.version });
				entries.push({ ...entryStep(inv, p, withSource(p.entry, `npm:${p.npm}@${version}`)), previousVersion: p.row.version });
			}
			if (!entries.length) return none;
			step = { kind: "packages", entries }; break;
		}
		case "undo": {
			if (!/^[0-9a-f-]{36}$/.test(ask.undo)) refuse();
			const raw = text(saved(ask.undo));
			if (!raw) refuse();
			const backup = JSON.parse(raw) as Backup;
			if (backup.scope !== scope) refuse();
			const prev = backup.step;
			undoing = true;
			if (prev.kind === "packages") {
				step = { kind: "packages", entries: prev.entries.map(e => {
					const p = inv.packages.get(e.id), current = p && scoped(inv, p) ? p : undefined;
					const after = undoPackage(e, current);
					if (p?.row.protected && !e.skill && (!after || offFilter(after))) refuse();
					if (remote && e.before && (!e.installedPath || !existsSync(e.installedPath))) refuse();
					if (e.previousVersion) {
						if (!current?.row.installed || current.npm !== e.name) refuse();
						install.push({ name: e.name, version: e.previousVersion, previous: current.row.version });
					}
					return { ...e, before: current?.entry, after, index: current?.index ?? e.index };
				}) };
			} else if (prev.kind === "skill") {
				const affected = (list?: string[]) => list?.filter(s => relevant(s, prev.paths)) ?? [];
				if (!equal(affected(inv.target.skills), affected(prev.after))) conflict();
				step = { ...prev, before: inv.target.skills, after: [...(inv.target.skills ?? []).filter(s => !relevant(s, prev.paths)), ...affected(prev.before)] };
			} else step = { ...prev, before: prev.after, after: prev.before };
			break;
		}
		default: refuse();
	}
	let file = inv.file, before = inv.raw, after: string | undefined;
	if (step.kind === "role") {
		file = step.file; before = step.before; after = step.after;
		if (text(file) !== before) conflict();
	} else if (step.kind === "model") {
		file = inv.config; before = inv.rawConfig;
		const doc = json(before), roles = agents(doc);
		if (roles[step.name] !== step.before) conflict();
		if (step.after === undefined) delete roles[step.name]; else roles[step.name] = step.after;
		after = format(doc);
	} else {
		const doc: Settings = { ...inv.target };
		if (step.kind === "skill") doc.skills = step.after;
		else {
			const list = [...doc.packages ?? []];
			// A starter's additions append in order; their undo removes from the end first.
			const edits = step.entries.every(e => !e.after) ? step.entries.toSorted((a, b) => b.index - a.index) : step.entries;
			for (const e of edits) {
				if (!e.after) for (const d of e.duplicates?.toReversed() ?? []) list.splice(d.index, 1);
				list.splice(e.index, e.before ? 1 : 0, ...(e.after ? [e.after] : []));
				if (!e.before) for (const d of e.duplicates ?? []) list.splice(d.index, 0, d.entry);
			}
			doc.packages = list;
		}
		after = format(doc);
	}
	if (before === after) return none;
	const lockFile = file;
	if (step.kind === "packages" || step.kind === "skill") {
		if (!inv.cwd && existsSync(file)) file = realpathSync(file);
		plain(dirname(file)); plain(file);
	}
	const rebase = () => {
		const latest = text(file);
		if (latest === before) return;
		const doc = settings(latest);
		if (!equal(doc.packages, inv.target.packages)) conflict();
		after = format({ ...doc, packages: settings(after).packages }); before = latest;
	};
	const undo = randomUUID(), backup: Backup = { scope, step, original: before };
	replace(saved(undo), undefined, format(backup));
	if (step.kind === "packages") for (const e of step.entries) {
		if (e.after && offFilter(e.after) && !(e.before && offFilter(e.before)) && !undoing) {
			const path = remembered(e.id); replace(path, text(path), format(e));
		}
	}
	const applied: typeof install = [];
	try {
		for (const item of install) {
			rebase();
			await registry.install(`npm:${item.name}@${item.version}`, inv.dir, inv.user);
			applied.push(item);
		}
		if (install.length) rebase();
		replace(file, before, after, lockFile);
	} catch (error) {
		for (const item of applied.reverse()) if (item.previous) {
			try { await registry.install(`npm:${item.name}@${item.previous}`, inv.dir, inv.user); }
			catch (rollback) { throw installError(`${error}; restoring ${item.name}: ${rollback}`); }
		}
		if (!install.length || (error instanceof Error && "status" in error)) throw error;
		throw installError(error);
	}
	return { changed: step.kind === "packages" ? step.entries.map(e => e.name) : [step.name], ...(!undoing && { undo }), editorPath };
}
