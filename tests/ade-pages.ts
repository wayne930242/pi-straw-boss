import assert from "node:assert/strict";

/** The pages ADE's list opens, for a test that opens none of them: gui/main.ts names their chunks. */
export const NO_PAGES = { loadRules: () => assert.fail("no rules page here"), loadNeed: () => assert.fail("no need page here") };
