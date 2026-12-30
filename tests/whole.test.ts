import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { packageGap, rootOfCli } from "../src/server/whole.ts";

const put = (path: string, text = "") => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
/** An installed pi-straw-boss with one dependency of its own and one beside it. */
function installed(folder = "node_modules") {
	const root = join(mkdtempSync(join(tmpdir(), "sb-whole-")), folder, "pi-straw-boss");
	put(join(root, "package.json"), JSON.stringify({ version: "1.0.0", dependencies: { "pi-jev-picks": "0.1.0", "@x/store": "0.2.3", loose: "^1.0.0" } }));
	for (const f of ["dist/server/main.mjs", "dist/server/cli.mjs", "dist/gui/index.html", "src/index.ts", "prompts/a.md"]) put(join(root, f));
	put(join(root, "node_modules/pi-jev-picks/package.json"), '{"version":"0.1.0"}');
	put(join(dirname(root), "@x/store/package.json"), '{"version":"0.2.3"}');
	put(join(dirname(root), "loose/package.json"), '{"version":"1.4.0"}');
	return root;
}

test("an installed package is whole with its files and its dependencies, its own or beside it; a checkout is not judged", () => {
	const root = installed();
	assert.equal(packageGap(root), undefined);
	assert.equal(rootOfCli(join(root, "dist/server/cli.mjs")), root);
	const checkout = installed("projects");
	rmSync(join(checkout, "dist"), { recursive: true });
	assert.equal(packageGap(checkout), undefined);
});

test("each part the broken install of 12/30 lost is named", () => {
	for (const [gone, said] of [["package.json", /package\.json/], ["dist/gui", /dist\/gui/], ["node_modules/pi-jev-picks", /pi-jev-picks/], ["../@x/store", /@x\/store/]] as const) {
		const root = installed();
		rmSync(join(root, gone), { recursive: true });
		assert.match(packageGap(root) ?? "", said, gone);
	}
});

test("a dependency any node_modules above holds is there, in whatever version; a linked checkout is a checkout", () => {
	const root = installed(), nested = join(dirname(root), "host/node_modules/pi-straw-boss");
	mkdirSync(dirname(nested), { recursive: true });
	renameSync(root, nested);
	assert.equal(packageGap(nested), undefined);
	put(join(dirname(root), "@x/store/package.json"), '{"version":"9.0.0"}');
	assert.equal(packageGap(nested), undefined);
	const checkout = installed("projects"), link = join(dirname(root), "pi-straw-boss");
	rmSync(join(checkout, "dist"), { recursive: true });
	symlinkSync(checkout, link, "junction");
	assert.equal(packageGap(link), undefined);
});

test("the old copy npm renamed away means an install runs, however old the copy; one a killed npm left long ago means nothing", () => {
	const root = installed(), copy = join(dirname(root), "copy"), moving = join(dirname(root), ".pi-straw-boss-aB3dE"), old = new Date(Date.now() - 58 * 3_600_000);
	mkdirSync(copy);
	utimesSync(copy, old, old);
	renameSync(copy, moving);
	assert.match(packageGap(root)!, /npm is moving/);
	assert.equal(packageGap(root, Date.now() + 10 * 60_000), undefined);
});
