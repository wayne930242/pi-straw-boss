import { closeSync, constants, fstatSync, openSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";

const limit = 64 * 1024;
function body(path: string): string | undefined {
	try {
		if (!statSync(path).isFile()) return;
		const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
		try {
			const file = fstatSync(fd);
			if (!file.isFile() || !file.size || file.size > limit) return;
			const bytes = Buffer.allocUnsafe(file.size);
			if (readSync(fd, bytes) !== file.size || bytes.includes(0)) return;
			return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		} finally { closeSync(fd); }
	} catch { return; } // not a readable local text file
}

/** A literal path as the shell takes it from `cwd`; none for a word the shell expands, or a relative one in a folder only the shell knows. */
export const pathAt = (cwd: string | undefined, name: string) => !name || /[$`*?\0]/.test(name) ? undefined : /^~(?:\/|$)/.test(name) ? resolve(homedir(), `.${name.slice(1)}`) : isAbsolute(name) ? resolve(name) : cwd && resolve(cwd, name);
/** One parse, one read per literal path (including misses). Never search PATH or expand a word. */
export function localScripts() {
	const seen = new Map<string, string | undefined>();
	return (cwd: string | undefined, name: string) => {
		const path = pathAt(cwd, name);
		if (path === undefined) return;
		if (!seen.has(path)) seen.set(path, body(path));
		return seen.get(path);
	};
}
