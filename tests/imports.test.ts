import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { measureBudgets, pageAssets } from "../scripts/budgets.mjs";
import strawBoss from "../src/index.ts";
import { createStrawBoss } from "../src/panefull.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

// Pi reloads extension TypeScript on /reload, but Node caches native .js/.mjs modules for the
// life of the process. A relative JavaScript import would keep an old version after an upgrade.
test("extension code imports relative modules only as .ts", () => {
	for (const dir of ["src", "src/trust", "src/lan"]) {
		for (const name of readdirSync(join(root, dir)).filter((file) => file.endsWith(".ts"))) {
			for (const [, specifier] of readFileSync(join(root, dir, name), "utf8").matchAll(/from\s+["'](\.[^"']*)["']/g)) {
				// The one plain-JavaScript module the extension loads: exe.mjs finds programs by absolute path, and balance.mjs, which Node runs from node_modules where it will not strip types, needs it too.
				if (/(^|\/)exe\.mjs$/.test(specifier ?? "")) continue;
				assert.match(specifier ?? "", /\.ts$/, `${dir}/${name} imports ${specifier}`);
			}
		}
	}
});

test("the module loads, its factory runs, and outside Herdr it registers nothing", () => {
	assert.equal(typeof strawBoss, "function");
	const registered: string[] = [];
	const pi = { on: (type: string) => registered.push(type), registerTool: () => registered.push("tool"), registerCommand: () => registered.push("command") };
	createStrawBoss({ env: {} })(pi as never);
	assert.deepEqual(registered, []);
});

test("the manifest ships only src, the built GUI and server bundles, prompts, the role pack (roles/), the subagent host's skill (skills/), README, NOTICE (the QR encoder's and pi-herdr-agents' MIT notices), the Maestro host's config example, and LICENSE, has only tsx, the Maestro engine, the work store, Jev picks and the shell and YAML parsers as runtime dependencies, builds the bundles before packing and the page before testing, and points at a real entry", () => {
	const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
	assert.deepEqual(manifest.files, ["src", "dist/gui", "dist/server", "orca-plugin", "prompts", "roles", "skills", "README.md", "NOTICE.md", "config.json.example", "LICENSE"]);
	assert.deepEqual(manifest.pi.skills, ["./skills"], "the subagent host's operating skill");
	// tsx: the server loads pi-intercom's TypeScript client through it (docs/specs/2026-10-26-sb-backend.md, Process model). @weihung1017/maestro: the subagent engine src/host/ hosts, an exact npm release.
	// @weihung1017/work-store: the pool's records, shared with ttt (docs/specs/2026-12-11-work-store.md), an exact npm release.
	assert.deepEqual(Object.keys(manifest.dependencies).sort(), ["@weihung1017/maestro", "@weihung1017/work-store", "pi-jev-picks", "tsx", "unbash", "yaml"]);
	assert.match(manifest.dependencies.yaml, /^\d+\.\d+\.\d+$/, "the TTSR role-list parser is pinned to an exact npm release");
	assert.match(manifest.dependencies["pi-jev-picks"], /^\d+\.\d+\.\d+$/, "Jev picks is pinned to an exact npm release");
	assert.match(manifest.dependencies["@weihung1017/maestro"], /^\d+\.\d+\.\d+$/, "Maestro is pinned to an exact npm release");
	assert.match(manifest.dependencies["@weihung1017/work-store"], /^\d+\.\d+\.\d+$/, "the work store is pinned to an exact npm release");
	assert.ok(manifest.devDependencies.vite, "the page is built with Vite, as a development dependency only");
	assert.equal(manifest.scripts.prepack, "npm run gui:build && npm run build:server");
	assert.equal(manifest.scripts.pretest, "npm run gui:build");
	assert.ok(manifest.keywords.includes("pi-package"));
	assert.equal(manifest.peerDependencies["@earendil-works/pi-coding-agent"], "*");
	assert.equal(manifest.peerDependencies["@earendil-works/pi-tui"], "*");
	for (const entry of manifest.pi.extensions) assert.ok(existsSync(join(root, entry)), entry);
});

function skipUnbuiltGui(fast: boolean, builtDirExists: boolean) {
	return fast && !builtDirExists && "dist/gui is absent; npm test builds the GUI and checks its assets";
}
const guiArtifactTest = { skip: skipUnbuiltGui(process.env.SB_CHECK_FAST === "1", existsSync(join(root, "dist/gui"))) };

test("the shipped GUI includes private-cache fingerprints and decodable transfer variants", guiArtifactTest, async () => {
	const { brotliDecompressSync, gunzipSync } = await import("node:zlib");
	const dir = join(root, "dist/gui"), wire = join(dir, ".wire"), files: string[] = JSON.parse(readFileSync(join(wire, "list.json"), "utf8"));
	const entry = [...pageAssets(dir).eager].find(name => name.startsWith("index-"));
	assert.ok(entry && files.includes(`assets/${entry}`));
	for (const name of files) assert.match(name, /^(assets\/|themes\/[^/]+\/)[^/]+-[\w-]{8}\.\w+$/);
	for (const name of [`assets/${entry}`, ...files.filter(f => f.endsWith(".css"))]) {
		const raw = readFileSync(join(dir, name));
		for (const [ext, decode] of [[".br", brotliDecompressSync], [".gz", gunzipSync]] as const) assert.deepEqual(decode(readFileSync(join(wire, name + ext))), raw, name);
	}
});

test("the shipped GUI has the worker of the phone's notices, under its own name and never as a file to keep", guiArtifactTest, () => {
	const dir = join(root, "dist/gui"), files: string[] = JSON.parse(readFileSync(join(dir, ".wire/list.json"), "utf8"));
	assert.match(readFileSync(join(dir, "sw.js"), "utf8"), /notificationclick/);
	assert.ok(!files.includes("sw.js"));
});

test("only the fast check may omit artifact checks, and only without dist/gui", () => {
	assert.match(String(skipUnbuiltGui(true, false)), /dist\/gui is absent/);
	assert.equal(skipUnbuiltGui(true, true), false);
	assert.equal(skipUnbuiltGui(false, false), false);
	assert.equal(skipUnbuiltGui(false, true), false);
});

// The block chunk bundles code under licenses that ask for their notice to go with copies (the npm package ships dist/gui): pi-better-show (MIT) and yaml (ISC).
test("NOTICE.md carries the notices of what the block chunk bundles, with the version and licence text of each", guiArtifactTest, () => {
	const notice = readFileSync(join(root, "NOTICE.md"), "utf8");
	const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { devDependencies: Record<string, string> };
	const chunk = readdirSync(join(root, "dist/gui/assets")).find((name) => /^blockschunk-.*\.js$/.test(name));
	assert.ok(chunk, "the build has a block chunk");
	assert.match(notice, /## pi-better-show/);
	assert.ok(notice.includes(`pi-better-show](https://github.com/wayne930242/pi-better-show) ${manifest.devDependencies["pi-better-show"]}`), "the pinned version");
	assert.match(notice, /MIT License, Copyright \(c\) 2026 wayne930242/);
	assert.match(notice, /yaml\]\(https:\/\/github\.com\/eemeli\/yaml\) library \d+\.\d+\.\d+/);
	assert.match(notice, /ISC License, Copyright Eemeli Aro/);
	assert.match(notice, /Permission to use, copy, modify, and\/or distribute this software for any purpose/);
	// npm can hoist yaml when the extension and pi-better-show pin the same version.
	const fromShow = createRequire(join(root, "node_modules/pi-better-show/package.json"));
	const yaml = fromShow("yaml/package.json") as { version: string };
	assert.ok(notice.includes(`library ${yaml.version}`), "the version of yaml resolved by pi-better-show");
});

test("no file in src or gui passes 1,100 lines (docs/specs/2026-11-30-file-split.md)", () => {
	const files: string[] = [];
	const GENERATED = ["paraglide", "node_modules", "project.inlang"];
	const walk = (dir: string) => { for (const e of readdirSync(join(root, dir), { withFileTypes: true })) e.isDirectory() ? !GENERATED.includes(e.name) && walk(join(dir, e.name)) : /\.(ts|mts|mjs)$/.test(e.name) && !/\.d\.m?ts$/.test(e.name) && files.push(join(dir, e.name)); };
	walk("src");
	walk("gui");
	const over = files.map((file) => [file, readFileSync(join(root, file), "utf8").trimEnd().split("\n").length] as const).filter(([, n]) => n > 1100);
	assert.deepEqual(over, [], "split a file by responsibility before it passes 1,100 lines");
});

test("the built page is small, self-contained (no remote URLs, fonts, or imports), and carries no demo fixture", { skip: !existsSync(join(root, "dist/gui/index.html")) && "run npm run gui:build first" }, () => {
	const dir = join(root, "dist/gui");
	const files = [join(dir, "index.html"), ...readdirSync(join(dir, "assets")).filter((name) => !name.endsWith(".woff2")).map((name) => join(dir, "assets", name))];
	// The one font: the Nerd Font symbols a pane's screen may show (about 1.1 MB), served by the page's own server and fetched only for such a glyph.
	const fonts = readdirSync(join(dir, "assets")).filter((name) => name.endsWith(".woff2"));
	assert.ok(fonts.length === 1 && fonts[0]!.startsWith("SymbolsNerdFontMono-") && statSync(join(dir, "assets", fonts[0]!)).size <= 1_200_000, `fonts: ${fonts.join(", ")}`);
	const text = files.map((file) => readFileSync(file, "utf8")).join("\n");
	// Paraglide's runtime names two placeholder origins in its URL helpers and its docs in an error message; the page fetches none of them.
	const named = ["http://www.w3.org/2000/svg", "http://example.com", "http://fallback.com", "https://paraglidejs.com/errors#no-locale-found"];
	const remote = [...text.matchAll(/https?:\/\/[^\s"'`)]+/g)].map((m) => m[0]).filter((url) => !named.includes(url));
	assert.deepEqual(remote, [], "nothing is fetched from elsewhere");
	assert.ok(!/@import|<link[^>]+href="https?:/.test(text));
	assert.ok(!text.includes("Harbor API") && !text.includes("demo fixture") && !text.includes("harbor-1"), "the demo fixture stays out of the bundle");
	assert.ok(/EventSource/.test(text), "the built page reads the live stream");
	assert.ok(!/\.innerHTML\s*=|insertAdjacentHTML/.test(text), "no page code writes markup");
	const assets = readdirSync(join(dir, "assets")), size = (name: string) => readFileSync(join(dir, "assets", name));
	const { eager } = pageAssets(dir);
	assert.ok([...eager].some((name) => name.startsWith("boot-")), "boot.js is among the files loaded at start");
	for (const ext of [".js", ".css"]) {
		const sheet = assets.filter(name => name.startsWith("loaded-") && name.endsWith(ext));
		assert.equal(sheet.length, 1, `the context sheet owns one ${ext} chunk`);
		assert.ok(!eager.has(sheet[0]), "the breakdown loads on demand");
	}
	// pi-better-show's elements load lazily (todo #129): only the block chunk (blockschunk-*) holds them, and only mdbody's dynamic import reaches it; no eager file, and no chunk of the chat, the documents, or Zen, carries a block element or the package's parser.
	const withBlocks = assets.filter((name) => name.endsWith(".js") && /pbs-callout|pbs-answer/.test(size(name).toString()));
	assert.equal(withBlocks.length, 1, `the block elements are in one chunk: ${withBlocks.join(", ")}`);
	assert.match(withBlocks[0]!, /^blockschunk-/);
	assert.ok(!eager.has(withBlocks[0]!), "the block chunk is not loaded at start");
	assert.ok(![...eager].some((name) => name.endsWith(".js") && /blockschunk/.test(size(name).toString())), "no eager file names the block chunk: it is a dynamic import");
	assert.ok(assets.some((name) => /^blockschunk-.*\.css$/.test(name)), "the token map is the block chunk's own stylesheet");
	const musicChunk = readdirSync(join(dir, "themes", "zen")).find((n) => n.startsWith("zenmusic-")); // zenmusic.ts is a chunk of its own, in the Zen theme's folder: at most 4 KB raw (the spec's Asset budget)
	assert.ok(musicChunk, "the music chunk (createPlayer) is in the build");
	const musicSize = readFileSync(join(dir, "themes", "zen", musicChunk)).length;
	assert.ok(musicSize <= 4096, `the music chunk is ${musicSize} bytes`);
});

// The Zen rows of the keymap exist only because the Zen theme's entry imports zenrows.ts for its side effect: nothing else loads them in the page, so dropping that "unused" import leaves Enter, H, [, ], and the palette key dead while every other test stays green.
test("the Zen theme's entry imports zenrows.ts, which registers the Zen keymap rows", () => {
	assert.match(readFileSync(join(root, "gui/themes/zen/index.ts"), "utf8"), /^import\s+["']\.\.\/\.\.\/zenrows\.ts["'];?/m);
	assert.match(readFileSync(join(root, "gui/zenrows.ts"), "utf8"), /KEYMAP\.zen\s*=|KEYMAP\[["']zen["']\]\s*=/);
});

test("the built themes and page stay within their byte budgets", guiArtifactTest, () => {
	const figures = measureBudgets(join(root, "dist/gui"));
	const budgets = JSON.parse(readFileSync(join(root, "tests/budgets.json"), "utf8"));
	assert.deepEqual(Object.keys(figures).sort(), Object.keys(budgets).sort(), "one budget for every theme and page group");
	for (const [name, actual] of Object.entries(figures)) {
		const row = budgets[name];
		assert.ok(actual.raw <= row.ceiling, `${name}: ${actual.raw} raw bytes exceed ceiling ${row.ceiling}`);
		for (const unit of ["raw", "gz"] as const) {
			const limit = Math.floor(row[unit] + Math.max(row[unit] / 100, 2048));
			assert.ok(actual[unit] <= limit, `${name}: ${actual[unit]} ${unit} bytes exceed ${limit} (recorded ${row[unit]}); this build: ${JSON.stringify(figures)}`);
		}
	}
});

test("Zen's own modules do not import the trains model statically: a computer with no trains carries none of its words (TPG-F001, spec §26)", () => {
	for (const name of readdirSync(join(root, "gui")).filter((n) => /^zen.*\.ts$/.test(n))) assert.doesNotMatch(readFileSync(join(root, "gui", name), "utf8"), /^import\s[^;]*from\s+["']\.\/trains\.ts["']/m, `gui/${name} imports trains.ts at start`);
	assert.match(readFileSync(join(root, "gui/zenpage.ts"), "utf8"), /import\(["']\.\/trains\.ts["']\)/, "zenpage loads it once a snapshot carries yards");
});

test("headless runs type into no pane (docs/specs/2026-11-23-lite-b2-d-e-f.md §4.8 test 5, as far as the switch release allows): only standing.ts types (`pane run`), and the headless modules import nothing of Herdr", () => {
	const server = readdirSync(join(root, "src/server")).filter((n) => n.endsWith(".ts"));
	const typers = server.filter((n) => /\["pane", "run"/.test(readFileSync(join(root, "src/server", n), "utf8")));
	assert.deepEqual(typers, ["standing.ts"]);
	for (const file of ["src/server/runchild.ts", "src/server/runkids.ts", "src/server/runring.ts", "src/server/entrycmds.ts", "src/towerprompt/entry.ts"]) {
		const text = readFileSync(join(root, file), "utf8");
		assert.doesNotMatch(text, /startPi|"agent", "start"|send-keys|send-text/, `${file} starts or types into no pane`);
	}
	// The pane path (runstart.ts `launch` with herdr.ts `startPi`) stays behind `towerRuns.headless` off for this release; the release that deletes it makes this test the full §4.8 rule.
	const source = (file: string) => readFileSync(join(root, "src", file), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
	const start = source("server/runstart.ts"), placement = source("coordination/domain/run-placement.ts");
	assert.match(placement, /^export function launchPlacement\(f: LaunchFacts\): Placement \{\s*return f\.activeHeadless \|\| f\.configuredHeadless \? "server-child" : "pane";\s*\}$/m);
	assert.match(start, /^import \{ launchPlacement, missingRunSeat \} from "\.\.\/coordination\/domain\/run-placement\.ts";$/m);
	// Check the first statements of launch, not a call left somewhere after the pane path.
	const launch = start.split(/^\tconst launch = async [^{]+\{\s*/m);
	assert.equal(launch.length, 2);
	assert.deepEqual(launch[1]!.split("\n", 3).map(line => line.trim()), [
		"const { rec, svc } = active, id = rec.id;",
		'if (launchPlacement({ activeHeadless: active.headless, get configuredHeadless() { return headlessOn(); } }) === "server-child") return launchKid(active, [...runArgs(active, name), ...extra]);',
		"writeRun(slot, rec);",
	]);
});
