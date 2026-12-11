import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { appIntegrationOf, validateApps } from "../src/train/appsconfig.ts";
import { departedIntegration, writeDeparture } from "../src/train/departure.ts";

// docs/specs/2026-12-11-stacked-trains.md §6 and slice S1: `integration.overlap` (0 or 1) and `integration.recutIgnore` are per-app fields, checked by `validateApps` and returned by `appIntegrationOf`; a departed train keeps
// the overlap it departed with (B.5).

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const app = (integration: Record<string, unknown>) => ({ name: "v3", dir: ".", match: ["v3"], integration: { base: "develop", stages: ["merge"], ...integration } });
const refusals = (config: unknown) => validateApps(config, "apps.json");

test("overlap 2 is refused, and overlap at the top level is set per app", () => {
	assert.deepEqual(refusals({ apps: [app({ overlap: 2 })] }), ["apps.json: app v3: integration.overlap must be 0 or 1, not 2"]);
	assert.deepEqual(refusals({ integration: { overlap: 1 }, apps: [app({})] }), ["apps.json: integration.overlap is set per app"]);
	assert.deepEqual(refusals({ integration: { recutIgnore: [] }, apps: [app({})] }), ["apps.json: integration.recutIgnore is set per app"]);
	assert.deepEqual(refusals({ apps: [app({ overlap: 0 }), { ...app({ overlap: 1 }), name: "web" }] }), []);
});

test("recutIgnore needs overlap 1, and refuses absolute, parent and dotted-key entries", () => {
	assert.deepEqual(refusals({ apps: [app({ overlap: 0, recutIgnore: ["CHANGELOG.md"] })] }), ["apps.json: app v3: integration.recutIgnore needs integration.overlap 1"]);
	assert.deepEqual(refusals({ apps: [app({ recutIgnore: ["CHANGELOG.md"] })] }), ["apps.json: app v3: integration.recutIgnore needs integration.overlap 1"]);
	for (const bad of ["../x", "/x", "a#b.c", "a\\b", "a//b", "a#b#c", ""]) assert.equal(refusals({ apps: [app({ overlap: 1, recutIgnore: [bad] })] }).length, 1, bad);
	assert.equal(refusals({ apps: [app({ overlap: 1, recutIgnore: Array.from({ length: 17 }, (_, i) => `f${i}`) })] }).length, 1, "at most 16");
	assert.deepEqual(refusals({ apps: [app({ overlap: 1, recutIgnore: ["CHANGELOG.md", "package.json#version", "apps/v3/meta.json"] })] }), []);
});

test("appIntegrationOf returns overlap and recutIgnore, absent when not set (0 and none)", () => {
	const on = appIntegrationOf("apps.json", undefined, app({ overlap: 1, recutIgnore: ["package.json#version"] }), "v3");
	assert.ok(on.ok);
	assert.equal(on.overlap, 1);
	assert.deepEqual(on.recutIgnore, ["package.json#version"]);
	const off = appIntegrationOf("apps.json", undefined, app({}), "v3");
	assert.ok(off.ok);
	assert.equal(off.overlap, undefined, "absent is 0, and the result keeps its old shape");
	assert.equal(off.recutIgnore, undefined);
	assert.equal(appIntegrationOf("apps.json", undefined, app({ overlap: 2 }), "v3").ok, false);
});

test("a departure snapshot keeps overlap 1 after the funnel's file says 0", () => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "psb-overlap-"))); dirs.push(root);
	const checkout = join(root, "repo"), state = join(root, "state"), file = join(checkout, ".straw-boss", "apps.json");
	mkdirSync(join(checkout, ".git"), { recursive: true }); mkdirSync(join(checkout, ".straw-boss"));
	writeFileSync(file, JSON.stringify({ apps: [app({ overlap: 1, recutIgnore: ["CHANGELOG.md"] })] }));
	assert.ok(writeDeparture(state, { project: "mp", code: "2026-12-11-a" }, checkout, "v3"));
	writeFileSync(file, JSON.stringify({ apps: [app({ overlap: 0 })] }));
	const departed = departedIntegration(state, "mp", "2026-12-11-a", "v3");
	assert.ok(departed?.ok);
	assert.equal(departed.overlap, 1);
	assert.deepEqual(departed.recutIgnore, ["CHANGELOG.md"]);
});
