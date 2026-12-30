import { closeSync, constants, fstatSync, openSync, readSync, statSync } from "node:fs";
import { resolve } from "node:path";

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

/** One parse, one read per literal path (including misses). Never search PATH or expand a word. */
export function localScripts(cwd: string) {
	const seen = new Map<string, string | undefined>();
	return (name: string) => {
		if (!name || /[$`*?\0]/.test(name)) return;
		const path = resolve(cwd, name);
		if (!seen.has(path)) seen.set(path, body(path));
		return seen.get(path);
	};
}
