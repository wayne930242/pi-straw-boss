import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const BANNED = ["@earendil-works/pi-tui", "typebox", "@earendil-works/pi-coding-agent"];

// The server bundle marks pi-tui, typebox, and pi-coding-agent external and fails when it still imports them, and pi's peer dependencies
// are not on disk where the server runs. What the server loads is walked from its data modules: a value import of the three anywhere in
// the graph fails here; a type import is erased, so it stays fine.

/** `source` without its comments; string and template literals are kept whole, so a `/*` or `//` inside one stays code. */
function stripComments(source: string): string {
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
function valueImports(source: string): string[] {
	const code = stripComments(source);
	const found: string[] = [];
	for (const [, clause = "", specifier = ""] of code.matchAll(/^[ \t]*(?:import|export)\b([^"'`;=]*?)\bfrom\s*["']([^"']+)["']/gm)) {
		if (/^\s*type\b/.test(clause)) continue;
		found.push(specifier);
	}
	for (const [, specifier = ""] of code.matchAll(/^[ \t]*import\s*["']([^"']+)["']/gm)) found.push(specifier);
	for (const [, specifier = ""] of code.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) found.push(specifier);
	return found;
}

/** Every banned package a value import reaches from `entry`, with the chain of files that leads to it. */
function bannedFrom(entry: string, read: (path: string) => string = (path) => readFileSync(join(root, path), "utf8"), seen = new Set<string>()): string[] {
	const hits: string[] = [];
	const visit = (path: string, chain: string[]) => {
		if (seen.has(path)) return;
		seen.add(path);
		for (const specifier of valueImports(read(path))) {
			if (specifier.startsWith(".")) visit(relative(root, join(root, dirname(path), specifier)), [...chain, path]);
			else if (BANNED.some((name) => specifier === name || specifier.startsWith(`${name}/`))) hits.push(`${[...chain, path].join(" -> ")} -> ${specifier}`);
		}
	};
	visit(entry, []);
	return hits;
}

test("the value-import reader tells value imports from type imports", () => {
	const source = [
		'import { a } from "./a.ts";',
		'import type { B } from "./b.ts";',
		'import { type C, type D } from "./c.ts";',
		'import { type E, f } from "./e.ts";',
		'import g, { h } from "./g.ts";',
		'import * as i from "./i.ts";',
		'import "./side.ts";',
		'export { j } from "./j.ts";',
		'export type { K } from "./k.ts";',
		'export * from "./l.ts";',
		'const m = await import("./m.ts");',
		'// import { n } from "./n.ts";',
		'/* import { o } from "./o.ts"; */',
		"import {",
		"\tp,",
		'} from "./p.ts";',
		'const q = "/* not a comment";',
		'import { r } from "./r.ts";',
		"export type S = {",
		"\ts: string;",
		"}",
		'import { t } from "./t.ts";',
	].join("\n");
	// c.ts loads although every name is a type: verbatimModuleSyntax keeps `import {} from "./c.ts"`.
	assert.deepEqual(valueImports(source), ["./a.ts", "./c.ts", "./e.ts", "./g.ts", "./i.ts", "./j.ts", "./l.ts", "./p.ts", "./r.ts", "./t.ts", "./side.ts", "./m.ts"]);
});

test("the walk finds a banned package behind a chain of relative imports, and not behind a type import", () => {
	const files: Record<string, string> = {
		"src/entry.ts": 'import { a } from "./a.ts";\nimport type { T } from "@earendil-works/pi-tui";',
		"src/a.ts": 'import { matchesKey } from "@earendil-works/pi-tui";',
		"src/clean.ts": 'import type { Tool } from "@earendil-works/pi-coding-agent";\nimport { open } from "node:fs";',
	};
	const read = (path: string) => files[path] ?? assert.fail(path);
	assert.deepEqual(bannedFrom("src/entry.ts", read), ["src/entry.ts -> src/a.ts -> @earendil-works/pi-tui"]);
	assert.deepEqual(bannedFrom("src/clean.ts", read), []);
});

// The data module is what the server loads from the dashboard; net.ts, ask.ts, and reach.ts are the modules that read it. guihost.ts is the GUI host that moved into the server (it
// replaces host.ts's server half), main.ts and cli.ts are the server's entries, and guiport.ts is the GUI's way to the link holder: nothing they load imports tools.ts, pairing.ts, or trust/ask.ts.
for (const entry of ["src/netdata.ts", "src/net.ts", "src/ask.ts", "src/reach.ts", "src/server/guihost.ts", "src/server/main.ts", "src/server/cli.ts", "src/link/guiport.ts", "src/server/towers.ts", "src/server/towerclient.ts"]) {
	test(`${entry} reaches no value import of pi-tui, typebox, or pi-coding-agent`, () => {
		assert.deepEqual(bannedFrom(entry), []);
	});
}

// Not only the three packages: the modules that import them (the tools and the pairing overlay are the session's, and trust/ask.ts registers pi's trust question) stay out of the server's graph.
const PI_SIDE = ["src/tools.ts", "src/pairing.ts", "src/trust/ask.ts"];
/** Every file reachable from `entry` by relative value imports. */
function reachable(entry: string): Set<string> {
	const seen = new Set<string>(), visit = (path: string) => {
		if (seen.has(path)) return;
		seen.add(path);
		for (const specifier of valueImports(readFileSync(join(root, path), "utf8"))) if (specifier.startsWith(".")) visit(relative(root, join(root, dirname(path), specifier)));
	};
	visit(entry);
	return seen;
}
for (const entry of ["src/server/guihost.ts", "src/server/main.ts", "src/server/cli.ts", "src/link/guiport.ts"]) {
	test(`${entry} loads none of tools.ts, pairing.ts, and trust/ask.ts`, () => {
		const found = reachable(entry);
		assert.deepEqual(PI_SIDE.filter((file) => found.has(file)), []);
		assert.ok(found.size > 3, "the walk found the server's modules");
	});
}
// B3: the link holder runs in the server, so the server loads the link service and everything under it. It must not load the pi-side modules: the tools (typebox), the pairing
// overlay (pi-tui), the trust question (pi-coding-agent), or the session half of the link (approval and remote-turn hooks).
test("src/server/main.ts reaches no value import of pi's packages, and none of the pi-side modules", () => {
	const reached = new Set<string>();
	assert.deepEqual(bannedFrom("src/server/main.ts", undefined, reached), []);
	assert.ok(reached.has("src/link/service.ts") && reached.has("src/link/holder.ts") && reached.has("src/link/election.ts"), "the link holder is in the server's graph");
	for (const piSide of ["src/tools.ts", "src/pairing.ts", "src/trust/ask.ts", "src/link/runtime.ts", "src/link/hooks.ts", "src/link/approval.ts", "src/index.ts"]) assert.ok(!reached.has(piSide), `${piSide} is loaded by the server`);
});

// The page loads its modules in the browser: `vite build` shakes an unused `node:` import away, but `vite gui` (gui:dev) loads each module
// whole, so a page module whose value imports reach a `node:` builtin breaks the dev page (0.54.0 to 0.59.5: termcard.ts and
// confirmwords.ts took ENDING from src/probe.ts, which loads src/runs.ts and node:crypto).
test("no page module reaches a node: builtin through its value imports", () => {
	const pages = readdirSync(join(root, "gui")).filter((name) => name.endsWith(".ts") && !name.endsWith(".d.ts") && name !== "vite.config.ts").map((name) => `gui/${name}`); // vite.config.ts is the build, not a page module
	const hits: string[] = [];
	for (const entry of pages) {
		const seen = new Set<string>();
		const visit = (path: string, chain: string[]) => {
			if (seen.has(path) || !path.endsWith(".ts")) return;
			seen.add(path);
			for (const specifier of valueImports(readFileSync(join(root, path), "utf8"))) {
				if (specifier.startsWith(".")) visit(relative(root, join(root, dirname(path), specifier)), [...chain, path]);
				else if (specifier.startsWith("node:")) hits.push(`${[...chain, path].join(" -> ")} -> ${specifier}`);
			}
		};
		visit(entry, []);
	}
	assert.ok(pages.length > 50, `the page's modules were read (${pages.length})`);
	assert.deepEqual([...new Set(hits)], []);
});

const rules = [
	"boardauto", "boardplan", "straggler", "closeoutrule", "boardtext", "carline", "herdrmodel", "openlimits", "planowner", "towerroute", "waitbudget", "workerslip",
	"link/crypto", "link/pool", "pool/rule", "pool/dispatch", "pool/task", "pool/cap", "pool/bound", "link/device", "link/holdertypes", "link/holdview", "link/operate", "procs/guard", "procs/killset", "procs/paths", "procs/proc",
	"server/askmirror", "server/headgate", "server/operatescope", "server/phrase", "server/runtypes", "server/towertypes", "server/typegate", "server/waitcard",
	"train/accept", "train/carfacts", "train/cars", "train/risk", "train/spec", "train/waits",
];

function sourceGraph(): Map<string, string[]> {
	const graph = new Map<string, string[]>();
	function walk(dir: string) {
		for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
			const file = posix.join(dir, e.name);
			if (e.isDirectory()) walk(file);
			else if (/\.(ts|mts|mjs)$/.test(file) && !/\.d\.m?ts$/.test(file)) graph.set(file, valueImports(readFileSync(join(root, file), "utf8")).map(s => s.startsWith(".") ? posix.join(posix.dirname(file), s) : s));
		}
	}
	walk("src");
	return graph;
}

test("rule modules reach no IO", () => {
	const graph = sourceGraph(), blocked = new Set(["fs", "fs/promises", "child_process", "net", "http", "https", "os", "src/exe.mjs", "src/herdr.ts"]);
	for (const rule of rules) {
		const entry = `src/${rule}.ts`, seen = new Set<string>();
		assert.ok(graph.has(entry), `missing rule module: ${entry}`);
		function visit(file: string, path: string[]) {
			if (seen.has(file)) return;
			seen.add(file);
			for (const next of graph.get(file) ?? []) {
				const chain = [...path, next];
				if (next === "node:os" && file === "src/procs/guard.ts" && file === entry) {
					const rest = stripComments(readFileSync(join(root, file), "utf8")).replace(/^import\s*\{\s*homedir\s*\}\s*from\s*["']node:os["'];?/m, "");
					assert.ok(!valueImports(rest).includes(next), `${chain.join(" -> ")}: only the homedir default is allowed`);
					continue;
				}
				assert.ok(!blocked.has(next.replace(/^node:/, "")), chain.join(" -> "));
				if (graph.has(next)) visit(next, chain);
			}
		}
		visit(entry, [entry]);
	}
});

// Tarjan: a back edge to an active file joins its component; an edge to a completed one does not.
function runtimeCycles(graph: Map<string, string[]>): string[][] {
	const index = new Map<string, number>(), low = new Map<string, number>();
	const stack: string[] = [], active = new Set<string>(), cycles: string[][] = [];
	function connect(file: string) {
		const at = index.size;
		index.set(file, at); low.set(file, at); stack.push(file); active.add(file);
		for (const next of graph.get(file)!) {
			if (!graph.has(next)) continue;
			if (!index.has(next)) {
				connect(next);
				low.set(file, Math.min(low.get(file)!, low.get(next)!));
			} else if (active.has(next)) low.set(file, Math.min(low.get(file)!, index.get(next)!));
		}
		if (low.get(file) !== at) return;
		const component: string[] = [];
		let member: string;
		do { member = stack.pop()!; active.delete(member); component.push(member); } while (member !== file);
		if (component.length > 1 || graph.get(file)!.includes(file)) cycles.push(component.sort());
	}
	for (const file of graph.keys()) if (!index.has(file)) connect(file);
	return cycles;
}

test("the cycle guard distinguishes a shared dependency, a cycle and a self-import", () => {
	const graph = new Map(Object.entries({ a: ["b", "c"], b: ["c"], c: [], d: ["e"], e: ["d", "b"], f: ["f"] }));
	assert.deepEqual(runtimeCycles(graph), [["d", "e"], ["f"]]);
});

test("src has no runtime import cycle", () => {
	assert.deepEqual(runtimeCycles(sourceGraph()), [], "runtime import cycles (strongly connected components)");
});
