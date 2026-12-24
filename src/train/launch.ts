import { realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep, win32 } from "node:path";
import { OpenLimitError } from "../openlimits.ts";
import { manifestBlocks, parseSlip } from "./accept.ts";
import { appsSnapshot, gitRoot, readApps } from "./appsconfig.ts";
import { saveDeparture } from "./departure.ts";
import { openingFacts } from "./opening.ts";
import { departureTargets, type DeploymentReceipt } from "./targets.ts";
import { trainLabel, type TrainId } from "../trainrole.ts";
import { isName } from "./spec.ts";

/** An existing train's header identifies its app even when its cars span apps. */
export function headerApp(header: string): string | undefined {
	const fields = [...header.matchAll(/(?:^|[{,])[ \t>*-]*["']?app["']?[ \t]*[:=][ \t]*([^\r\n,}]*)/gim)];
	const value = fields[0]?.[1]?.trim().replace(/^(["'])(.*)\1$/, "$2");
	if (fields.length > 1 || (fields.length && !isName(value))) throw new OpenLimitError("The train manifest must name one app in its header");
	return value;
}

/** Header and forwarded cars must agree before opening. Neither supplies a path. */
export function launchApp(request: string): string | undefined {
	const { header, blocks } = manifestBlocks(request), value = headerApp(header);
	const apps = new Set(value ? [value] : []);
	for (const block of blocks) {
		const { entries } = parseSlip(block);
		for (const { key, value } of entries) if (key === "car" || key === "app") {
			if (!isName(value)) throw new OpenLimitError("A train slip names an invalid app");
			apps.add(value);
		}
	}
	if (apps.size > 1) throw new OpenLimitError("The train manifest and its slips name conflicting apps");
	return apps.values().next().value;
}

/** Only a configured relative folder in this checkout may replace the workspace cwd. A linked checkout uses the main checkout's settings, not its paths. */
export function trainFolder(dir: string, project: string, app: string | undefined): string {
	const read = readApps(dir);
	if (!read.ok) {
		if (read.missing) return dir;
		throw new OpenLimitError(read.refusal);
	}
	const matches = read.apps.filter(a => a.name === app && app !== undefined);
	if (matches.length > 1) throw new OpenLimitError(`${read.file} lists app ${app} more than once`);
	if (!matches.length && read.apps.some(a => a.dir !== undefined)) throw new OpenLimitError(`${read.file}: a train needs one configured app, not ${app ?? "an unspecified app"}`);
	const path = matches[0]?.dir;
	if (path === undefined) return dir;
	if (read.defaults?.project !== undefined && read.defaults.project !== project) throw new OpenLimitError(`${read.file}: app ${app} belongs to project ${read.defaults.project}, not ${project}`);
	const invalid = new OpenLimitError(`${read.file}: app ${app} dir must be an existing relative directory inside the project checkout, without '..'`);
	if (typeof path !== "string" || !path.trim() || path.trim() !== path || /[\\\p{Cc}]/u.test(path) || win32.parse(path).root || path.split("/").includes("..")) throw invalid;
	try {
		const root = realpathSync(gitRoot(dir)), folder = realpathSync(resolve(root, path)), rel = relative(root, folder);
		if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`) || !statSync(folder).isDirectory()) throw invalid;
		return folder;
	} catch { throw invalid; }
}

/** Validate every car and deployment against the project's settings before saving the departure. */
export function keepDeparture(stateDir: string | undefined, train: TrainId, dir: string, request: string, sender: string, receipts?: (project: string, code: string, sender: string, heads: string[], app?: string) => DeploymentReceipt[]) {
	const facts = openingFacts(request), app = launchApp(request);
	const snapshot = appsSnapshot(dir, app), settings = app && snapshot ? snapshot.apps[app] : undefined;
	const checked = departureTargets(request, app, settings, receipts?.(train.project, train.code, sender, facts.heads, app));
	if ("refusal" in checked) throw new OpenLimitError(checked.refusal);
	try { return { kept: { ...facts, ...checked }, file: stateDir ? saveDeparture(stateDir, train, app, snapshot) : undefined }; }
	catch (error) { throw new OpenLimitError(`The settings ${trainLabel(train.code)} of project ${train.project} departs with could not be kept (${(error as Error).message}); nothing opened`); }
}
