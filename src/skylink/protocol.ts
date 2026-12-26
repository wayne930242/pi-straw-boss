import { createHash, randomBytes } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { Readable } from "node:stream";

export const version = 1, setupDefault = 600_000;
export const id = () => randomBytes(16).toString("hex");
export const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
export const name = (x: unknown): x is string => typeof x === "string" && /^[a-f0-9]{32}$/.test(x);
export const argv = (x: unknown): x is string[] => Array.isArray(x) && x.length > 0 && x.every(s => typeof s === "string" && !s.includes("\0")) && !!x[0];
export function save(file: string, value: unknown) {
	const tmp = `${file}.${id()}`;
	writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
	renameSync(tmp, file);
}
export function load(file: string) { return JSON.parse(readFileSync(file, "utf8")); }
export interface Grants { connect: boolean; lend: boolean; duty: boolean }
export interface Check { run: string; cache: string; sha: string; program: string[]; install?: string[]; fresh: boolean; cap: number; setupMs?: number; bytes: number; trial?: boolean }
export interface Reply { v: number; box: string; error?: string; grants?: Grants; pid?: number; base?: string; code?: number; sha?: string; output?: string; busy?: string }
export const limit = 512 * 1024 * 1024;

/** One UTF-8 line followed by the bundle, never base64 copies of a whole repository. */
export async function header(input: Readable) {
	let part = Buffer.alloc(0);
	for await (const data of input.iterator({ destroyOnReturn: false })) {
		const chunk = Buffer.from(data), at = chunk.indexOf(10);
		part = Buffer.concat([part, at < 0 ? chunk : chunk.subarray(0, at)]);
		if (part.length > 65536) throw new Error("oversize request");
		if (at >= 0) {
			if (at + 1 < chunk.length) input.unshift(chunk.subarray(at + 1));
			return part.toString();
		}
	}
	throw new Error("incomplete request");
}
