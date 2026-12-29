import { type Dirent, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { discoverAgentDefinitions, ROLE_PACK_DISCOVERY_EVENT } from "@weihung1017/maestro/core/roles/discovery";
import { buildRule, type Rule } from "./ttsr-rules.ts";

// pi-layers owns resolution and trust. It publishes absolute folders outermost first, including the checkout only when allowed.
export interface LayerView {
	cwd: string;
	ruleDirs?: string[];
	layers?: { trusted: boolean; contributes?: { rules?: string[] } }[];
}

const absolute = (path: unknown): path is string => typeof path === "string" && isAbsolute(path);
const markdown = (path: string) => /\.mdc?$/.test(path);

// The two legacy folders are flat. Follow links below published folders, as pi-layers does, once per real folder.
function files(dir: string, visited?: Set<string>): string[] {
	let entries: Dirent[];
	try {
		if (visited) {
			const real = realpathSync(dir);
			if (visited.has(real)) return [];
			visited.add(real);
		}
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return [];
	}
	const paths: string[] = [];
	for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
		const path = join(dir, entry.name);
		let isDir = entry.isDirectory();
		if (visited && entry.isSymbolicLink()) {
			try { isDir = statSync(path).isDirectory(); } catch { continue; }
		}
		if (isDir && visited) paths.push(...files(path, visited));
		else if (!isDir && markdown(entry.name)) paths.push(path);
	}
	return paths;
}

function layerFiles(view?: LayerView): string[] {
	if (Array.isArray(view?.ruleDirs)) {
		const visited = new Set<string>();
		return view.ruleDirs.filter(absolute).reverse().flatMap(dir => files(dir, visited));
	}
	// Older versions publish files, not folders. A single published file never licenses scanning its siblings.
	if (!Array.isArray(view?.layers)) return [];
	return view.layers.filter(layer => layer?.trusted === true).reverse().flatMap(layer => {
		const rules = layer.contributes?.rules;
		return Array.isArray(rules) ? rules.filter(absolute).filter(markdown) : [];
	});
}

function knownAgents(pi: ExtensionAPI, cwd: string, agentConfigDir: string): Set<string> {
	const agents = discoverAgentDefinitions({
		cwd, agentConfigDir,
		onRolePackDiscovered: event => pi.events.emit(ROLE_PACK_DISCOVERY_EVENT, event),
	});
	return new Set(["main", ...agents.map(agent => agent.name)]);
}

export function discoverRules(pi: ExtensionAPI, cwd: string, view?: LayerView): { rules: Rule[]; warnings: string[] } {
	const user = getAgentDir(), childRole = process.env.PI_SUBAGENT_AGENT?.trim();
	const role = process.env.PI_SUBAGENT_ID ? (childRole === "main" ? undefined : childRole) : "main";
	const warnings: string[] = [], rules = new Map<string, Rule>();
	let known: Set<string> | null | undefined;
	const paths = [...files(join(cwd, ".pi", "rules")), ...layerFiles(view?.cwd === cwd ? view : undefined), ...files(join(user, "rules"))];
	for (const path of new Set(paths)) {
		let rule: Rule | undefined;
		try {
			if (!statSync(path).isFile()) continue;
			rule = buildRule(path, readFileSync(path, "utf8"), warnings);
		} catch (error) {
			warnings.push(`${path}: ${(error as Error).message}`);
			continue;
		}
		if (!rule) continue;
		if (rule.agents) {
			// The catalog supplies diagnostics, not the session's role. Losing it must not disable a guard.
			if (known === undefined) {
				try { known = knownAgents(pi, cwd, user); } catch (error) {
					known = null;
					warnings.push(`Could not check agent names: ${(error as Error).message}`);
				}
			}
			for (const name of new Set(rule.agents)) if (known && !known.has(name)) warnings.push(`${rule.name}: unknown agent "${name}"`);
			if (!role || !rule.agents.includes(role)) continue;
		}
		if (!rules.has(rule.name)) rules.set(rule.name, rule);
	}
	return { rules: [...rules.values()], warnings };
}
