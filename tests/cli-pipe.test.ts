import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

test("a reader that left before the answer ends the command quietly, not with a stack trace", { skip: process.platform === "win32" && "no EPIPE there" }, async () => {
	const child = spawn(process.execPath, [fileURLToPath(new URL("../src/server/cli.ts", import.meta.url)), "--help"], { stdio: ["ignore", "pipe", "pipe"] });
	child.stdout.destroy();
	let said = "";
	child.stderr.setEncoding("utf8").on("data", (x: string) => { said += x; });
	const [code] = await once(child, "close");
	assert.deepEqual([code, said], [1, ""]);
});
