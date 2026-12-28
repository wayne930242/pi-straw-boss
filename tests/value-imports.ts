import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/** `source` without its comments; string and template literals are kept whole, so a `/*` or `//` inside one stays code. */
export function stripComments(source: string): string {
	let out = "", quote = "";
	for (let i = 0; i < source.length; i++) {
		const c = source[i]!, next = source[i + 1];
		if (quote) {
			out += c;
			if (c === "\\") out += source[++i] ?? "";
			else if (c === quote) quote = "";
		} else if (c === "/" && next === "/") {
			while (i < source.length && source[i] !== "\n") i++;
			out += "\n";
		} else if (c === "/" && next === "*") {
			const end = source.indexOf("*/", i + 2);
			i = end < 0 ? source.length : end + 1;
			out += " ";
		} else {
			if (c === '"' || c === "'" || c === "`") quote = c;
			out += c;
		}
	}
	return out;
}

/**
 * The module specifiers a file loads at run time: every import and re-export whose clause does not begin with `type`, and every dynamic
 * `import("…")`. `import { type A } from "x"` still loads "x": tsconfig's `verbatimModuleSyntax` keeps it as `import {} from "x"`, and
 * Node's type stripping keeps it too. A statement starts a line, and a clause holds no `=`, so `export type X = {…}` is never read as one.
 */
export function valueImports(source: string, dynamic = true): string[] {
	const code = stripComments(source);
	const found: string[] = [];
	for (const [, clause = "", specifier = ""] of code.matchAll(/^[ \t]*(?:import|export)\b([^"'`;=]*?)\bfrom\s*["']([^"']+)["']/gm)) {
		if (/^\s*type\b/.test(clause)) continue;
		found.push(specifier);
	}
	for (const [, specifier = ""] of code.matchAll(/^[ \t]*import\s*["']([^"']+)["']/gm)) found.push(specifier);
	if (dynamic) for (const [, specifier = ""] of code.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) found.push(specifier);
	return found;
}

/** Every file reachable from `entry` by relative value imports. */
export function reachable(entry: string, dynamic = true): Set<string> {
	const seen = new Set<string>(), visit = (path: string) => {
		if (seen.has(path)) return;
		seen.add(path);
		for (const specifier of valueImports(readFileSync(join(root, path), "utf8"), dynamic)) if (specifier.startsWith(".")) visit(relative(root, join(root, dirname(path), specifier)));
	};
	visit(entry);
	return seen;
}
