import assert from "node:assert/strict";
import { test } from "node:test";
import { herdrFixture } from "./host-contract-herdr.test.ts";
import { contract } from "./host-contract.ts";
import { reachable } from "./value-imports.ts";

test("neither pi nor the server loads the core adapter", () => {
	for (const entry of ["src/index.ts", "src/server/main.ts", "src/server/cli.ts"]) {
		const files = reachable(entry);
		assert.ok(files.size > 3, entry);
		assert.deepEqual([...files].filter(x => /^src[\\/]sbcore[\\/]/.test(x)), []);
	}
});

// Baseline: no core transport. Refuse a main that fell back to a Herdr tab.
contract(async () => {
	const fixture = await herdrFixture(), base = fixture.client();
	return {
		...fixture, client: () => ({ ...base, run: async (args: string[]) => {
			const reply = await base.run(args);
			if (args[1] === "create") assert.match(JSON.parse(reply).result.root_pane.pane_id, /^core:/, "expected a core reservation");
			return reply;
		} }),
	};
});
