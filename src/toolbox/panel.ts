import { statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import type { Reply } from "../control.ts";
import type { ToolboxQuestion, ToolboxRequest, ToolboxView } from "../contracts/toolbox.ts";
import type { Session } from "../intercom/session.ts";
import { readTowerRuns } from "../server/towerruns.ts";
import { targetGate } from "../server/reloadgate.ts";
import type { ReloadPasses } from "../server/reloadpass.ts";
import { change, type Change } from "./changes.ts";
import { digest, refuse, ToolboxFailure, type Json } from "./files.ts";
import { inventory, type Stamp } from "./inventory.ts";
import { installError, npmSpec, registry, type Registry } from "./registry.ts";
import { noteKey, releaseNotes, skip, skipped } from "./releases.ts";
import { createWords, piWords, type RunWords } from "./words.ts";

interface Options {
	env: NodeJS.ProcessEnv; stateDir: string; sessions(): Promise<Session[]>;
	reloads(): Pick<ReloadPasses, "look" | "start" | "status"> | undefined;
	registry?: Registry; runWords?: RunWords; notes?: typeof releaseNotes;
}
const fields: Record<ToolboxRequest["op"], string[]> = {
	read: [], check: [], reload: [], full: ["workflow"], lookup: ["source"], search: ["query"], install: ["source"],
	updateAll: [], update: ["id"], skip: ["id", "version"], default: ["id"], remove: ["id"], inherit: ["id"], edit: ["id"], undo: ["undo"],
	switch: ["id", "on"], skill: ["id", "on"], model: ["id", "model"],
};
function request(op: string, body: Json, remote: boolean): ToolboxRequest {
	if (!Object.hasOwn(fields, op) || (remote && ["install", "full", "lookup", "search", "edit"].includes(op))) refuse();
	const keys = fields[op as keyof typeof fields];
	if (Object.keys(body).some(k => !["revision", "project", ...keys].includes(k))) refuse();
	for (const k of [...keys, "project", "revision"]) {
		const v = body[k];
		if (v === undefined && !keys.includes(k)) continue;
		if (k === "on" || k === "workflow" ? typeof v !== "boolean" : typeof v !== "string" || !v || v.length > 300 || /[\0\r\n]/.test(v)) refuse();
	}
	return { ...body, op } as ToolboxRequest;
}
function differences(before: Record<string, Stamp> | undefined, after: Record<string, Stamp>) {
	if (!before) return ["settings"];
	const keys = new Set([...Object.keys(before), ...Object.keys(after)]), names = new Set<string>();
	for (const key of keys) if (before[key]?.hash !== after[key]?.hash) names.add((after[key] ?? before[key]).name);
	return names.size ? [...names] : ["settings"];
}

export function createToolbox(o: Options) {
	const agent = o.env.PI_CODING_AGENT_DIR || join(o.env.HOME || homedir(), ".pi/agent"), dir = join(o.stateDir, "toolbox");
	const npm = o.registry ?? registry(o.env, dir, o.stateDir), latest = new Map<string, string>();
	const words = createWords(o.stateDir, o.runWords ?? piWords(o.env, o.stateDir)), notes = new Map<string, string>();
	const revisions = new Map<string, Record<string, Stamp>>(), old = new Map<string, string | undefined>();
	const answered = new Set<string>();
	let queue = Promise.resolve(), pass: string | undefined, generation = 0;
	let lastQuestion: ToolboxQuestion = { idle: 0, busy: 0, agents: [] };
	async function agents(cwd: string | undefined, changed: boolean, reload: boolean, sessions: Session[]): Promise<ToolboxQuestion> {
		const passes = o.reloads();
		if (!passes || (!changed && !old.size)) return { idle: 0, busy: 0, agents: [] };
		const started = changed ? ++generation : generation;
		const seen = (await passes.look()).filter(s => targetGate(s).in);
		if (started !== generation) return lastQuestion;
		const live = new Set(seen.map(s => s.session));
		for (const key of old.keys()) if (!live.has(key)) old.delete(key);
		for (const s of seen) {
			if (changed && (!cwd || sessions.some(t => t.id === s.session && t.cwd === cwd))) old.set(s.session, s.bridge?.id);
			else if (s.bridge && old.has(s.session) && old.get(s.session) !== s.bridge.id) old.delete(s.session);
		}
		const pending = seen.filter(s => old.has(s.session));
		let agents = pending.map(s => ({ session: s.session, name: s.name, busy: !["idle", "done"].includes(s.status) || !!s.subagents || !!s.monitors || s.loops }));
		if (changed || !pending.length) pass = undefined;
		if (reload && pending.length) {
			try {
				const joined = (await passes.start({ starter: { kind: "boss" }, settingsSessions: pending.map(s => s.session), why: "Toolbox settings" })).pass;
				pass = joined.id;
				// What the running pass leaves out does not reload now: do not name it as if it did.
				const going = new Set(joined.targets.map(t => t.session)), left = new Set(joined.excluded?.map(e => e.session));
				agents = agents.filter(a => going.has(a.session) || !left.has(a.session));
			} catch (error) {
				const current = passes.status();
				if (!current || current.ended) throw error;
				throw new ToolboxFailure(409, "refused", `reload ${current.id}: ${(error as Error).message}`);
			}
		}
		const busy = agents.filter(a => a.busy).length;
		lastQuestion = { agents: agents.map(({ name, busy }) => ({ name, busy })), idle: agents.length - busy, busy, pass };
		return lastQuestion;
	}
	async function serve(ask: ToolboxRequest, remote: boolean): Promise<Reply> {
		if (ask.op === "search" || ask.op === "lookup") {
			try {
				if (ask.op === "search") return { status: 200, body: { results: await npm.search(ask.query) } };
				const { name, version } = npmSpec(ask.source), body = await npm.lookup(name, version);
				if (!version) { latest.set(name, body.version); answered.add(name); }
				if (!version) latest.set(name, body.version);
				return { status: 200, body };
			} catch (e) { throw e instanceof ToolboxFailure ? e : installError(e); }
		}
		const sessions = await o.sessions(), folders = new Map<string, string>();
		for (const s of sessions) if (s.cwd && isAbsolute(s.cwd)) {
			try { if (statSync(s.cwd, { throwIfNoEntry: false })?.isDirectory()) folders.set(digest(s.cwd), s.cwd); }
			catch { /* A session can outlive its working directory. */ }
		}
		const cwd = ask.project && folders.get(ask.project);
		if (ask.project && !cwd) refuse("Choose a project on this computer.");
		const location = { env: o.env, agent, cwd, pi: readTowerRuns(o.stateDir).pi };
		let inv = await inventory(location, latest);
		const elsewhere = ask.revision && ask.revision !== inv.revision ? differences(revisions.get(ask.revision), inv.stamps) : [];
		let result: Change = { changed: [] };
		if (ask.op === "check") {
			const entries = [...inv.packages.values()].filter(p => p.row.updatable);
			const next = async () => {
				for (let p; (p = entries.shift());) {
					const name = npmSpec(p.npm!).name;
					try { latest.set(name, (await npm.lookup(name)).version); answered.add(name); }
					catch (e) {
						// A registry 404 is an answer. A dropped one must not claim that nothing is newer.
						if (installError(e).error === "not_found") answered.add(name); else answered.delete(name);
					}
				}
			};
			await Promise.all(Array.from({ length: Math.min(4, entries.length) }, next));
			inv = await inventory(location, latest);
			const updates = [...inv.packages.values()].filter(p => p.row.updatable && p.row.newer && !skipped(dir, inv.file, p.row.id, p.row.newer));
			const load = async () => {
				for (let p; (p = updates.shift());) {
					const key = noteKey(p);
					if (!notes.has(key)) notes.set(key, await (o.notes ?? releaseNotes)(p.repository, p.row.version!, p.row.newer!).catch(() => ""));
					if (notes.size > 128) notes.delete(notes.keys().next().value!);
				}
			};
			await Promise.all(Array.from({ length: Math.min(4, updates.length) }, load));
		} else if (ask.op === "skip") {
			skip(dir, inv, ask.id, ask.version);
		} else if (ask.op !== "read" && ask.op !== "reload") {
			result = await change(inv, ask, remote, dir, npm);
			if (result.changed.length) inv = await inventory(location, latest);
		}
		for (const p of inv.packages.values()) if (p.row.newer) {
			if (skipped(dir, inv.file, p.row.id, p.row.newer)) delete p.row.newer;
			else {
				const text = notes.get(noteKey(p));
				if (text) p.row.notes = { text };
			}
		}
		revisions.set(inv.revision, inv.stamps);
		if (revisions.size > 64) revisions.delete(revisions.keys().next().value!);
		const body: ToolboxView = {
			project: ask.project, projects: [...folders].map(([id, path]) => {
				const name = basename(path) || path;
				return { id, name: [...folders.values()].some(other => other !== path && basename(other) === name) ? `${basename(dirname(path))}/${name}` : name };
			}), canInstall: !remote, warnings: inv.warnings,
			checked: [...inv.packages.values()].every(p => !p.row.updatable || answered.has(npmSpec(p.npm!).name)),
			packages: [...inv.packages.values()].map(p => p.row), skills: [...inv.skills.values()].map(s => s.row), roles: [...inv.roles.values()].map(r => r.row),
			rules: inv.rules, models: inv.models, modelNames: inv.modelNames, tasks: inv.tasks, revision: inv.revision, elsewhere, ...result,
			question: await agents(cwd, !!result.changed.length, ask.op === "reload", sessions),
		};
		words(body, remote ? false : ask.op === "read" && !ask.revision ? "open" : ask.op === "check" ? "notes" : false);
		return { status: 200, body };
	}
	return async (op: string, body: Json, remote: boolean): Promise<Reply> => {
		try {
			const ask = request(op, body, remote);
			if (ask.op === "read") {
				try { return await serve(ask, remote); } catch (e) {
					if (!(e instanceof ToolboxFailure) || e.error !== "conflict") throw e;
					return await serve(ask, remote);
				}
			}
			const task = queue.then(() => serve(ask, remote));
			queue = task.then(() => {}, () => {});
			return await task;
		} catch (e) {
			return e instanceof ToolboxFailure ? { status: e.status, body: { error: e.error, reason: e.message } }
				: { status: 503, body: { error: "unavailable", reason: "Could not read or save the toolbox. Check pi and the settings files." } };
		}
	};
}
