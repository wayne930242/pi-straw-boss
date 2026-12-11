import { lstatSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { type AppIntegration, appIntegrationOf, appsSnapshot } from "./appsconfig.ts";
import { readJsonFile, trainboardDir, writePrivate } from "./board.ts";
import { FOLDER_CODE_RE, isCode, isName, isObject } from "./spec.ts";
import type { Unwritten } from "./waits.ts";

// A departed train keeps the settings it departed with (docs/specs/2026-12-06-integration-advisor.md B.5, D3). At a train's open the opener writes what the funnel (appsconfig.ts) reads then: the `integration` of the train's app,
// the top-level `integration` its sizes fall back to, and the file with its revision (mtime). The train's guard (trainguard.ts: the manifest check, the integrator's `train` todo) and the server's receipt (carlanding.ts: the base)
// read it for that train; the integrator's yard, which decides the next departure, reads the funnel. A train opened before this has none and reads the funnel, as it did. The snapshot sits beside the train folders, in
// `<project>/departures/`, not in the train's own folder: the folder marks the code used (opener.ts), so an open that failed would keep the code. A code's folder without a `board.json` (a train that opened and has
// not written its board yet) holds the lane and targets of the app its snapshot names (`departedApp`), and its whole project when the snapshot names none or does not read (waits.ts).

export interface Departure { v: 1; project: string; code: string; app?: string; file: string; revision: number; defaults?: Record<string, unknown>; apps: Record<string, Record<string, unknown>> }
const MAX_BYTES = 256 * 1024;
const DEPARTURES = "departures";

/** `<state>/trainboard/<project>/departures/<code>.json`; throws for a project or code that is no path-safe name. */
export function departureFile(stateDir: string, project: string, code: string): string {
	if (!isName(project) || !isCode(code)) throw new Error(`sb: no departure settings for ${project}/${code}`);
	return join(trainboardDir(stateDir), project, DEPARTURES, `${code}.json`);
}

/** Writes the settings train `t` departs with, from the apps.json of its checkout `dir` (`app`: the manifest's, else every app with an integration), whole or not at all. Returns the file, or undefined when the project has no apps.json to keep. */
export function writeDeparture(stateDir: string, t: { project: string; code: string }, dir: string, app: string | undefined): string | undefined {
	const snapshot = appsSnapshot(dir, app);
	if (!snapshot) return undefined;
	const file = departureFile(stateDir, t.project, t.code), root = trainboardDir(stateDir), departure: Departure = { v: 1, project: t.project, code: t.code, ...(app ? { app } : {}), ...snapshot };
	writePrivate(file, `${JSON.stringify(departure)}\n`, [root, join(root, t.project), dirname(file)]);
	return file;
}
/** Removes the settings of a train whose open failed. */
export const dropDeparture = (file: string | undefined): void => void (file && rmSync(file, { force: true }));

/** The snapshot of train `code` of `project`: undefined when it has none; a refusal when it is there and cannot be read or is no snapshot, never the funnel instead. */
function readDeparture(stateDir: string, project: string, code: string): Departure | { refusal: string } | undefined {
	let file: string;
	try { file = departureFile(stateDir, project, code); } catch { return undefined; }
	const read = readJsonFile(file, MAX_BYTES), unknown = `so the settings train ${code} departed with are unknown`;
	if (!read.ok) return read.reason === "cannot read: ENOENT" ? undefined : { refusal: `sb: ${file} cannot be read (${read.reason}), ${unknown}` };
	const d = read.value;
	if (!isObject(d) || d.v !== 1 || typeof d.file !== "string" || !isObject(d.apps) || (d.defaults !== undefined && !isObject(d.defaults))) return { refusal: `sb: ${file} is no departure snapshot, ${unknown}` };
	return d as unknown as Departure;
}

/**
 * The app train `code` of `project` departed with, and the targets that app deploys to in those settings: what a train that has not written its board yet might hold (board.ts `factsOf`). Undefined when the train kept no
 * snapshot, it does not read, it names no app (an open without a manifest's app keeps every app's), or the app's settings or targets are no object: then nothing narrows what the train holds.
 */
export function departedApp(stateDir: string): (project: string, code: string) => Unwritten | undefined {
	return (project, code) => {
		const read = readDeparture(stateDir, project, code);
		if (read === undefined || "refusal" in read || read.project !== project || read.code !== code || !isName(read.app)) return undefined;
		const integration = read.apps[read.app] ?? {}, targets = integration.targets ?? {};
		if (!isObject(integration) || !isObject(targets)) return undefined;
		return { app: read.app, targets: Object.keys(targets).filter(isName).sort(), ...(integration.overlap === 1 || integration.overlap === 0 ? { overlap: integration.overlap } : {}) };
	};
}

/** The integration of `app` as train `code` of `project` departed with it, checked as the funnel's is (`appIntegrationOf`): undefined when the train kept none for that app, and the caller reads the funnel. */
export function departedIntegration(stateDir: string, project: string, code: string, app: string): AppIntegration | undefined {
	const read = readDeparture(stateDir, project, code);
	if (read === undefined || "refusal" in read) return read && { ok: false, refusal: read.refusal };
	const integration = read.apps[app];
	return integration === undefined ? undefined : appIntegrationOf(`${read.file} (as train ${code} departed with it)`, read.defaults, { name: app, integration }, app);
}
/** `integration.base` of `app` as train `code` of `project` departed with it, as written (the receipt checks it as it checks the funnel's): undefined when the train kept none for that app. */
export function departedBase(stateDir: string, project: string, code: string, app: string): { base: unknown } | { refusal: string } | undefined {
	const read = readDeparture(stateDir, project, code);
	if (read === undefined || "refusal" in read) return read;
	const integration = read.apps[app];
	return isObject(integration) ? { base: integration.base } : undefined;
}

/**
 * The settings of trains that have no folder of their own and are older than `keepMs` (the sweep's, trainsweep.ts): a train whose open succeeded and that never wrote a board. A train's folder that the sweep removes takes its
 * settings with it (`departureFile`). Returns the files removed, or that would be on a dry run.
 */
export function staleDepartures(stateDir: string, project: string, now: number, keepMs: number, dryRun = false): string[] {
	const folder = join(trainboardDir(stateDir), project, DEPARTURES), out: string[] = [];
	let names: string[];
	try { names = readdirSync(folder); } catch { return out; }
	for (const name of names) {
		const code = name.replace(/\.json$/, ""), file = join(folder, name), st = lstatSync(file, { throwIfNoEntry: false });
		if (!name.endsWith(".json") || !FOLDER_CODE_RE.test(code) || !st?.isFile() || now - st.mtimeMs < keepMs || lstatSync(join(trainboardDir(stateDir), project, code), { throwIfNoEntry: false })) continue;
		if (!dryRun) rmSync(file, { force: true });
		out.push(file);
	}
	return out;
}
