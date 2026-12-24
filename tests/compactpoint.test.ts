import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { type ExtensionContext, SettingsManager } from "@earendil-works/pi-coding-agent";
import { compactPoint } from "../src/compactpoint.ts";

const root = mkdtempSync(join(tmpdir(), "psb-compactpoint-"));
after(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
/** The point pi's own settings reader gives with these user settings, for model `m-1` with a window of 200,000. */
function point(settings: object, { window = 200_000 as number | undefined, id = "m-1" } = {}) {
	const dir = join(root, String(++n));
	mkdirSync(dir);
	writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
	const ctx = { cwd: dir, model: { provider: "p", id }, getContextUsage: () => (window ? { tokens: null, contextWindow: window, percent: null } : undefined) } as unknown as ExtensionContext;
	return compactPoint(ctx, () => SettingsManager.create(dir, dir, { projectTrusted: false }));
}

test("pi compacts at the window less its reserve: pi's default, the user's, or the one set for the model", () => {
	assert.equal(point({}), 200_000 - 16_384);
	assert.equal(point({ compaction: { reserveTokens: 30_000 } }), 170_000);
	const each = { compaction: { reserveTokens: 30_000, modelOverrides: { "p/m-1": { reserveTokens: 50_000 } } } };
	assert.deepEqual([point(each), point(each, { id: "m-2" })], [150_000, 170_000]);
});

test("nothing is said when pi does not compact by itself, or the window or the reserve is not known", () => {
	assert.deepEqual([point({ compaction: { enabled: false } }), point({}, { window: undefined }), point({ compaction: { reserveTokens: 300_000 } }), point({ compaction: { reserveTokens: "many" } })], [undefined, undefined, undefined, undefined]);
	assert.equal(compactPoint({} as ExtensionContext), undefined);
});
