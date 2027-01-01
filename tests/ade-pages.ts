import assert from "node:assert/strict";

/** The pages ADE's list opens, for a test that opens none of them: gui/main.ts names their chunks. */
export const NO_PAGES = { loadMachines: () => assert.fail("no machines page here"), loadRules: () => assert.fail("no rules page here"), loadNeed: () => assert.fail("no need page here"), loadShip: () => assert.fail("no ship page here"), loadPaused: () => assert.fail("no pane of paused work here") };
