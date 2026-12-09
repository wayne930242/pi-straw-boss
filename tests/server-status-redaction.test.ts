import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { afterEach, beforeEach, test } from "node:test";
import { run } from "../src/server/cli.ts";
import { describe } from "../src/server/client.ts";
import { fileOf, writeRecord } from "../src/server/record.ts";
import { World } from "./fakes.ts";
import { ServerWorld } from "./server-world.ts";

const token = "f".repeat(32), port = 47281;
let sw: ServerWorld;
beforeEach(() => {
	sw = new ServerWorld();
	mkdirSync(sw.slot.dir, { recursive: true });
	writeRecord(sw.slot, {
		pid: 7, version: "0.44.0", herdr: sw.slot.herdr, mode: "detached", desk: false, intercom: {},
		log: fileOf(sw.slot, "log"), socket: "", secret: "s".repeat(64), intercomId: "sb-server-00000000",
		stopped: true, gui: { port, token, stopped: true },
	});
});
afterEach(() => sw.close());

function assertSafeStatus(json: string, surface: string) {
	assert.equal(json.includes(token), false, `${surface} must not disclose the GUI token`);
	const result = JSON.parse(json);
	assert.deepEqual(result.gui, { port, stopped: true }, surface);
	assert.equal(Object.hasOwn(result, "url"), false, `${surface} must not include a launch URL`);
}

test("describe retains the GUI port and stopped flag but not its credentials", async () => {
	assertSafeStatus(JSON.stringify(await describe(sw.ctx())), "describe");
});

test("boss_server status omits GUI credentials in text and details", async (t) => {
	const world = new World();
	try {
		const agent = world.agent({
			id: "main", pane: "wA:p1", tab: "wA:t1", ui: true, env: { HOME: sw.env.HOME!, PI_CODING_AGENT_DIR: sw.env.PI_CODING_AGENT_DIR! },
			deps: { stateDir: sw.stateDir, version: "0.44.0", server: sw.server() },
		});
		await agent.start();
		const result = await agent.tool("boss_server", { action: "status" });
		await t.test("text", () => assertSafeStatus(result.content.map((part) => part.type === "text" ? part.text : "").join(""), "tool text"));
		await t.test("details", () => assertSafeStatus(JSON.stringify(result.details), "tool details"));
	} finally {
		await world.stopAll();
	}
});

test("CLI status stdout contains GUI facts but not credentials", async () => {
	let out = "", err = "";
	const code = await run(["status"], {
		env: sw.env, stateDir: sw.stateDir, ctx: sw.ctx(),
		out: (text) => void (out += text), err: (text) => void (err += text),
	});
	assert.equal(code, 0, err);
	assertSafeStatus(out, "CLI status stdout");
});
