import { readdirSync, readFileSync, statSync } from "node:fs";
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

function files(dir: string, recursive = false): string[] {
	try {
		return readdirSync(dir, { recursive, withFileTypes: true })
			.filter(entry => markdown(entry.name) && (entry.isFile() || entry.isSymbolicLink()))
			.map(entry => join(entry.parentPath, entry.name)).sort();
	} catch {
		return [];
	}
}

function layerFiles(view?: LayerView): string[] {
	if (Array.isArray(view?.ruleDirs)) return view.ruleDirs.filter(absolute).reverse().flatMap(dir => files(dir, true));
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
	let known: Set<string> | undefined;
	const paths = [...files(join(cwd, ".pi", "rules")), ...layerFiles(view?.cwd === cwd ? view : undefined), ...files(join(user, "rules"))];
	for (const path of new Set(paths)) {
		let text: string;
		try {
			if (!statSync(path).isFile()) continue;
			text = readFileSync(path, "utf8");
		} catch (error) {
			warnings.push(`${path}: ${(error as Error).message}`);
			continue;
		}
		const rule = buildRule(path, text, warnings);
		if (!rule) continue;
		if (rule.agents) {
			if (!rule.agents.length) {
				warnings.push(`${rule.name}: empty agents list; rule skipped`);
				continue;
			}
			known ??= knownAgents(pi, cwd, user);
			for (const name of new Set(rule.agents)) if (!known.has(name)) warnings.push(`${rule.name}: unknown agent "${name}"`);
			if (!role || !rule.agents.includes(role)) continue;
		}
		if (!rules.has(rule.name)) rules.set(rule.name, rule);
	}
	return { rules: [...rules.values()], warnings };
}
