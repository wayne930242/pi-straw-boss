import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { DefaultResourceLoader } from "@earendil-works/pi-coding-agent";
import { reachable } from "./value-imports.ts";

const released = ["./src/index.ts", "./src/balance.ts", "./src/blocked.ts", "./src/hygiene.ts", "./src/rolepack.ts", "./src/host/index.ts"];
const shipped = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).pi.extensions as string[];

test("keep the released manifest paths: each path is the key to pi's cached factory across session switches", () => {
	assert.deepEqual(shipped, released);
});

test("after an install, a new pi loader in the same process gets all old factories until /reload replaces all six", async t => {
	const root = mkdtempSync(join(tmpdir(), "sb-session-version-")), pkg = join(root, "package"), agentDir = join(root, "agent");
	const pane = process.env.HERDR_PANE_ID;
	t.after(() => {
		if (pane === undefined) delete process.env.HERDR_PANE_ID; else process.env.HERDR_PANE_ID = pane;
		rmSync(root, { recursive: true, force: true });
	});
	process.env.HERDR_PANE_ID = "w1:p1";
	mkdirSync(agentDir);
	// A flag identifies the code that ran, not the version on disk. From v2 on run the actual shipped
	// entry, with its full pane module replaced by the same flag probe, to exercise the dynamic import too.
	function install(version: number) {
		const extensions = version === 1 ? released : shipped;
		for (const [i, path] of extensions.entries()) {
			const file = join(pkg, path);
			mkdirSync(dirname(file), { recursive: true });
			const probe = `export default pi => pi.registerFlag("entry-${i}-v${version}", { type: "boolean" });`;
			if (version > 1 && i === 0) {
				// The entry reads its host before choosing a pane factory. Ship its actual dependencies too.
				for (const source of reachable(path, false)) {
					mkdirSync(dirname(join(pkg, source)), { recursive: true });
					writeFileSync(join(pkg, source), readFileSync(join(import.meta.dirname, "..", source)));
				}
				writeFileSync(join(pkg, "src", "panefull.ts"), probe);
				if (path !== released[0]) writeFileSync(join(pkg, released[0]!), probe);
			} else writeFileSync(file, probe);
		}
		writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "pi-straw-boss", version: `${version}.0.0`, type: "module", pi: { extensions } }));
	}
	const create = () => new DefaultResourceLoader({ cwd: root, agentDir, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, additionalExtensionPaths: [pkg] });
	async function check(loader: DefaultResourceLoader, version: number) {
		await loader.reload();
		const { errors, extensions } = loader.getExtensions();
		assert.deepEqual(errors, []);
		assert.deepEqual(extensions.flatMap(e => [...e.flags.keys()]).sort(), released.map((_, i) => `entry-${i}-v${version}`));
	}
	install(1);
	await check(create(), 1);
	for (const version of [2, 3]) {
		install(version);
		const next = create(); // /new, /resume, /fork or boss_rotate, not /reload
		await check(next, version - 1);
		await check(next, version); // /reload clears the cache
	}
});
