import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Part, ToolboxError } from "../contracts/toolbox.ts";

export type Json = Record<string, unknown>;
export interface Filter extends Partial<Record<Part, string[]>> { source: string; autoload?: boolean }
export type Entry = string | Filter;
export interface Settings extends Json { packages?: Entry[]; skills?: string[] }
export const parts: Part[] = ["extensions", "skills", "prompts", "themes"];
export const source = (e: Entry) => typeof e === "string" ? e : e.source;
export const filter = (e: Entry): Filter => typeof e === "string" ? { source: e } : e;
export const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const record = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
export const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(s => typeof s === "string");
export class ToolboxFailure extends Error {
	status: number; error: ToolboxError["error"];
	constructor(status: number, error: ToolboxError["error"], message: string) { super(message); this.status = status; this.error = error; }
}
export function refuse(reason = "This action is not available here."): never { throw new ToolboxFailure(403, "refused", reason); }
export function conflict(reason = "Settings changed during the write. Refresh and try again."): never { throw new ToolboxFailure(409, "conflict", reason); }
export function text(file: string): string | undefined {
	try { return readFileSync(file, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
}
export function json(raw: string | undefined): Json {
	const object: unknown = !raw?.trim() ? {} : JSON.parse(raw.replace(/^\uFEFF/, ""));
	if (!record(object)) conflict("Expected an object in the settings file.");
	return object;
}
/** models.json accepts comments and trailing commas. Keep quoted strings intact in both passes. */
export function modelFileJson(raw?: string) {
	return json(raw?.replace(/"(?:[^"\\]|\\.)*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, s => s.startsWith('/') ? ' ' : s)
		.replace(/"(?:[^"\\]|\\.)*"|,(?=\s*[}\]])/g, s => s === ',' ? '' : s));
}
export function settings(raw: string | undefined): Settings {
	const v = json(raw);
	if (v.packages !== undefined && (!Array.isArray(v.packages) || v.packages.some((p: unknown) => typeof p !== "string" && (!record(p) || typeof p.source !== "string" || parts.some(k => k in p && !strings(p[k])))))) conflict("Invalid package settings.");
	if (parts.some(k => k in v && !strings(v[k]))) conflict("Invalid resource settings.");
	return v;
}
export const format = (v: unknown) => JSON.stringify(v, null, 2) + "\n";
export function plain(path: string) {
	if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) refuse("A settings path is a symbolic link.");
}
export function projectRoot(path: string) {
	const root = realpathSync(path);
	if (!statSync(root).isDirectory()) refuse();
	plain(join(root, ".pi")); plain(join(root, ".pi/settings.json"));
	return root;
}
/** Pi also takes <settings>.lock. Never hold it over a registry lookup or child process. */
export function replace(file: string, before: string | undefined, after: string | undefined, lockFile = file) {
	// Pi locks with realpath:false, even when the rename must target the linked file.
	const dir = dirname(file), lock = `${lockFile}.lock`, tmp = join(dir, `.${randomUUID()}.tmp`);
	plain(dir); plain(file);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	for (let attempt = 0; ; attempt++) {
		try { mkdirSync(lock, { mode: 0o700 }); break; } catch (e) {
			if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
			// proper-lockfile's default stale interval. Never follow or recursively remove a lock.
			const stat = lstatSync(lock, { throwIfNoEntry: false });
			if (attempt || (stat && (!stat.isDirectory() || stat.mtimeMs >= Date.now() - 10_000))) conflict("The file is in use. Try again.");
			if (stat) rmdirSync(lock);
		}
	}
	try {
		if (after !== undefined) writeFileSync(tmp, after, { flag: "wx", mode: 0o600, flush: true });
		if ((lockFile !== file && realpathSync(lockFile) !== file) || text(file) !== before) conflict();
		if (after !== undefined) renameSync(tmp, file);
		else if (before !== undefined) unlinkSync(file);
	} finally {
		try { if (existsSync(tmp)) unlinkSync(tmp); } finally { rmdirSync(lock); }
	}
}
