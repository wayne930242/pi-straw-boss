import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ensureTower } from "../src/towertab.ts";
import type { HerdrRun, Workspace } from "../src/herdr.ts";
import { assertIsolatedRun } from "./run-context.ts";

// The resident tower (towertab.ts, only while `towerRuns.enabled` is false) is started like a tower run (runcontext.ts): no skills and no AGENTS.md of the user's agent folder, the project's kept.

test("a resident tower's pi starts with no skills and no context files, and the extension that loads the project's AGENTS.md", async () => {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "psb-tower-")));
	try {
		let started: string[] | undefined;
		const run: HerdrRun = async (args) => {
			const ok = (result: unknown) => JSON.stringify({ result });
			if (args[0] === "workspace" && args[1] === "list") return ok({ workspaces: [{ workspace_id: "wA", label: "A", tokens: {} }] });
			if (args[0] === "pane" && args[1] === "list") return ok({ panes: [] });
			if (args[0] === "tab" && args[1] === "list") return ok({ tabs: [] });
			if (args[0] === "tab" && args[1] === "create") return ok({ tab: { tab_id: "wA:t1" }, root_pane: { pane_id: "wA:p1" } });
			if (args[0] === "agent" && args[1] === "start") {
				started = args.slice(args.indexOf("--") + 1);
				throw new Error("stop here: the start is what this test reads");
			}
			return ok({});
		};
		const workspace = { workspace_id: "wA", label: "A", tokens: {} } as unknown as Workspace;
		await assert.rejects(ensureTower({ run, sleep: async () => {}, live: async () => false, moveFirst: async () => {} }, workspace, dir), /stop here/);
		assert.deepEqual(started?.slice(0, 2), ["--name", "tower · A"]);
		assertIsolatedRun(started!);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
