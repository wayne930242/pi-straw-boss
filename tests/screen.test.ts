import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { observed, type Screen } from "../src/screen.ts";

// Herdr's live stream as a process (src/screen.ts): what its frames become, when it is given up, and that no observer outlives the one who opened it. A stand-in for `herdr` prints what a case gives it, writes its pid down,
// and then stays, as an observer of a quiet pane does.

const posix = { skip: process.platform === "win32" && "a shell holds each observer; on Windows the server polls" };
const frame = (text: string, more = {}) => JSON.stringify({ type: "terminal.frame", seq: 1, encoding: "ansi", width: 10, height: 2, full: false, bytes: Buffer.from(text).toString("base64"), ...more });
const FIRST = frame("\x1b[?2026h\x1b[?25l\x1b[2J\x1b[1;1H\x1b[0;39;49mone\x1b[2;1Htwo\x1b[0m\x1b[2;4H\x1b[?25l\x1b[?2026l", { full: true });
function herdr(lines: string[], stay = true) {
	const dir = mkdtempSync(join(tmpdir(), "sb-screen-")), bin = join(dir, "herdr"), pid = join(dir, "pid");
	writeFileSync(bin, `#!${process.execPath}\nconst { writeFileSync } = require("node:fs");\nwriteFileSync(${JSON.stringify(pid)}, String(process.pid) + " " + process.argv.slice(2).join(" ") + " " + process.env.HERDR_SOCKET_PATH);\nprocess.stdout.write(${JSON.stringify(lines.map((l) => `${l}\n`).join(""))});\n${stay ? "setInterval(() => {}, 1000);" : ""}\n`);
	chmodSync(bin, 0o755);
	return { env: { ...process.env, HERDR_BIN_PATH: bin }, ran: () => (existsSync(pid) ? readFileSync(pid, "utf8") : "") };
}
/** Waits for a process, however busy the machine is; the test's own limit ends a wait that never comes true. */
const until = async (what: () => boolean) => { while (!what()) await sleep(20); };
const runs = (pid: number) => { try { return process.kill(pid, 0); } catch { return false; } };

/** Opens the stand-in's screen until it is heard to say `last`. */
async function opened(lines: string[], last: string, stay = true): Promise<{ heard: string[]; screen: Screen; ran: () => string }> {
	const h = herdr(lines, stay), heard: string[] = [], screen = observed("/a/herdr.sock", h.env)("w1:p2", { rows: 2, cols: 10 }, (what) => heard.push(what));
	await until(() => heard.includes(last));
	return { heard, screen, ran: h.ran };
}

test("frames become rows, a full frame after the first says the pane was resized, and the observer ends when the screen is let go", { ...posix, timeout: 60_000 }, async () => {
	const { heard, screen, ran } = await opened([FIRST, frame("\x1b[2;1H\x1b[0;31;49mTWO\x1b[0m"), FIRST], "resized");
	assert.deepEqual(heard, ["changed", "changed", "resized"]);
	const [pid, ...args] = ran().split(" ");
	assert.equal(args.join(" "), "terminal session observe w1:p2 --cols 10 --rows 2 /a/herdr.sock");
	assert.deepEqual((await screen.take())!.map((r) => r.trimEnd()), ["one", "two"]);
	assert.ok(runs(Number(pid)));
	screen.stop();
	await until(() => !runs(Number(pid)));
	assert.equal(heard.includes("broken"), false, "letting go is no failure");
});

test("rows that were taken stay as they were when a later frame comes", { ...posix, timeout: 60_000 }, async () => {
	const taken: string[][] = [], h = herdr([FIRST, frame("\x1b[1;1HONE")]);
	const screen = observed("/s", h.env)("p", { rows: 2, cols: 10 }, () => void taken.push(screen.take() as string[]));
	await until(() => taken.length === 2);
	screen.stop();
	assert.deepEqual(taken.map((rows) => rows[0]!.trimEnd()), ["one", "ONE"]);
});

test("a Herdr without observe, one that is not there, a closed terminal, another size, and a sequence the decoder does not know are each given up once, with no process left", { ...posix, timeout: 60_000 }, async () => {
	for (const [name, lines, stay] of [["exits at once", [], false], ["closed", [FIRST, JSON.stringify({ type: "terminal.closed", reason: "gone" })], true], ["another size", [frame("x", { width: 11 })], true], ["unknown", [FIRST, frame("\x1b[5n"), frame("late")], true], ["no JSON", ["herdr: what?"], true]] as [string, string[], boolean][]) {
		const { heard, ran } = await opened(lines, "broken", stay);
		await until(() => !runs(Number(ran().split(" ")[0])));
		assert.equal(heard.filter((x) => x === "broken").length, 1, name);
		assert.equal(heard.at(-1), "broken", `${name}: and it says nothing more`);
	}
	const heard: string[] = [];
	observed("/s", { ...process.env, HERDR_BIN_PATH: "/nowhere/herdr" })("p", { rows: 2, cols: 10 }, (what) => heard.push(what));
	await until(() => heard.length > 0);
	assert.deepEqual(heard, ["broken"]);
});

test("an observer of a quiet pane ends when the server that opened it is killed", { ...posix, timeout: 60_000 }, async () => {
	const h = herdr([FIRST]), src = new URL("../src/screen.ts", import.meta.url).href;
	const owner = spawn(process.execPath, ["--input-type=module", "-e", `const { observed } = await import(${JSON.stringify(src)}); observed("/s")("p", { rows: 2, cols: 10 }, (what) => console.log(what)); setInterval(() => {}, 1000);`], { env: h.env, stdio: ["ignore", "pipe", "inherit"] });
	await new Promise((resolve) => owner.stdout.once("data", resolve));
	const pid = Number(h.ran().split(" ")[0]);
	assert.ok(runs(pid));
	owner.kill("SIGKILL");
	await until(() => !runs(pid));
});
