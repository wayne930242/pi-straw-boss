import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { ageText } from "../src/procs/guard.ts";
import { PS_ARGS, readTable } from "../src/procs/table.ts";
import { knownStart, linuxStarts, olderStart, startMs, startTicks, storedStart } from "../src/procstart.ts";
import { type Flag, type StallConfig, stallText } from "../src/server/stallwatch.ts";
import { createStartOf, startOf } from "../src/startof.ts";

// The start a process is known by (src/procstart.ts), on a /proc of the test's own: what is read, how a text of before compares, and what a failed read means.

const BOOT = "0f0e0d0c-1111-2222-3333-444455556666", BTIME = Date.parse("2026-12-24T10:00:00Z") / 1000;
const stat = (pid: number, comm: string, ticks: number) => `${pid} (${comm}) S 1 ${pid} ${pid} 0 -1 4194560 100 0 0 0 5 6 0 0 20 0 1 0 ${ticks} 1000 200 18446744073709551615 0 0 0\n`;
const gone = (code = "ENOENT") => Object.assign(new Error(code), { code });
function machine() {
	const files = new Map<string, string | Error>([["/proc/sys/kernel/random/boot_id", `${BOOT}\n`], ["/proc/stat", `cpu 1 2 3\nbtime ${BTIME}\nprocesses 9\n`], ["/proc/7/stat", stat(7, "node", 360_050)]]);
	const reads: string[] = [];
	let mono = 0;
	const starts = linuxStarts({ mono: () => mono, read: (path) => { reads.push(path); const file = files.get(path) ?? gone(); if (typeof file !== "string") throw file; return file; } });
	return { files, reads, starts, step: (seconds: number) => { mono += 5000; files.set("/proc/stat", `btime ${BTIME + seconds}\n`); } };
}
const SEVEN = `linux:${BOOT}:360050`; // an hour after the boot, and half a second

test("the ticks are field 22, counted from the last parenthesis: a program may be named `a) S 1 (b` or hold a newline", () => {
	for (const comm of ["node", "a) S 1 (b", "tmux: server", "x\ny", ")"]) assert.equal(startTicks(stat(7, comm, 4321)), "4321", comm);
	for (const text of ["", "7 (node", "7 (node) S 1 2", "7 S 1 7 7 0 -1 4194560 100 0 0 0 5 6 0 0 20 0 1 0 55 1"]) assert.equal(startTicks(text), undefined, text);
});

test("a start is the boot id and the ticks, and stays when the clock is set; its time moves with the clock, as that of ps does", () => {
	const m = machine();
	assert.equal(m.starts.start(7), SEVEN);
	assert.equal(m.starts.startMs(SEVEN), Date.parse("2026-12-24T11:00:00.500Z"));
	m.step(5);
	assert.equal(m.starts.start(7), SEVEN);
	assert.equal(m.starts.startMs(SEVEN), Date.parse("2026-12-24T11:00:05.500Z"));
	assert.ok(Number.isNaN(m.starts.startMs(SEVEN.replace("0f0e", "ffff"))), "of another boot: no time of this clock");
	assert.equal(m.starts.startMs("Thu Dec 24 11:00:00 2026"), Date.parse("2026-12-24T11:00:00Z"), "ps text is UTC");
	assert.equal(m.starts.startMs("2026-12-24T11:00:00.123Z"), Date.parse("2026-12-24T11:00:00.123Z"), "Windows");
	assert.ok(Number.isNaN(m.starts.startMs("")) && Number.isNaN(m.starts.startMs("t7")));
});

test("two texts of one pid: equal ones agree, other ticks and another boot do not, and an lstart agrees on its second and the ones beside it", () => {
	const { starts: { sameStart } } = machine();
	assert.equal(sameStart(SEVEN, SEVEN), true);
	assert.equal(sameStart(SEVEN, `linux:${BOOT}:360051`), false);
	assert.equal(sameStart(SEVEN, SEVEN.replace("0f0e", "ffff")), false);
	for (const [second, same] of [["10:59:58", false], ["10:59:59", true], ["11:00:00", true], ["11:00:01", true], ["11:00:02", false]] as const) {
		assert.equal(sameStart(SEVEN, `Thu Dec 24 ${second} 2026`), same, second);
		assert.equal(sameStart(`Thu Dec 24 ${second} 2026`, SEVEN), same, second);
	}
	assert.equal(sameStart(SEVEN.replace("0f0e", "ffff"), "Thu Dec 24 11:00:00 2026"), false);
	assert.equal(sameStart(SEVEN, "2026-12-24T11:00:00.500Z"), false, "no Linux record holds this form");
	// macOS and Windows: the text alone, as before.
	assert.equal(sameStart("Thu Dec 24 11:00:00 2026", "Thu Dec 24 11:00:01 2026"), false);
	assert.equal(sameStart("2026-12-24T11:00:00.500Z", "2026-12-24T11:00:00.501Z"), false);
	assert.equal(sameStart(undefined, SEVEN), false);
});

test("startOf on Linux reads /proc and starts no ps; a pid that is gone and one that cannot be read have no start; without a boot id ps stands", async () => {
	const m = machine(), times = createStartOf({ platform: "linux", starts: m.starts, ps: () => assert.fail("no ps"), psAsync: () => assert.fail("no ps") });
	assert.deepEqual([times.startOf(7), await times.startedLater(7), await times.startedOrWait(7, 60_000), times.startOf(8), await times.startedLater(8)], [SEVEN, SEVEN, SEVEN, undefined, undefined]);
	m.files.set("/proc/7/stat", gone("EMFILE"));
	assert.equal(times.startOf(7), undefined);
	m.files.set("/proc/7/stat", stat(7, "node", 99));
	assert.equal(times.startOf(7), `linux:${BOOT}:99`, "not kept: a pid is reused");
	const bare = createStartOf({ platform: "linux", starts: linuxStarts({ read: () => { throw gone(); } }), ps: () => "Thu Dec 24 11:00:00 2026\n", psAsync: async () => "Thu Dec 24 11:00:00 2026" });
	assert.deepEqual([bare.startOf(7), await bare.startedLater(7)], ["Thu Dec 24 11:00:00 2026", "Thu Dec 24 11:00:00 2026"]);
});

test("the Linux table: each row by its ticks, a process that ended after ps is dropped, and a /proc that cannot be read fails the table: a live process never looks gone for it", async () => {
	const m = machine(), row = (pid: number) => `  ${pid} 1 ${pid} 501 S 100 Thu Dec 24 11:00:00 2026 0:01.00 node`, ask = async (_: string, args: string[]) => (assert.deepEqual(args, PS_ARGS), [row(7), row(8)].join("\n"));
	const read = (platform: NodeJS.Platform) => readTable(ask, { uid: 501, platform, starts: m.starts });
	assert.deepEqual((await read("linux"))!.map((p) => [p.pid, p.started]), [[7, SEVEN]]);
	assert.deepEqual((await read("darwin"))!.map((p) => [p.pid, p.started]), [[7, "Thu Dec 24 11:00:00 2026"], [8, "Thu Dec 24 11:00:00 2026"]], "macOS: the row's own");
	m.files.set("/proc/8/stat", gone("EMFILE"));
	await assert.rejects(read("linux"), /EMFILE/);
});

test("the boot time is read once for many rows, and again a second later", () => {
	const m = machine(), asked = () => m.reads.filter((path) => path === "/proc/stat").length;
	for (let i = 0; i < 50; i++) m.starts.startMs(SEVEN);
	assert.equal(asked(), 1);
	m.step(0);
	m.starts.startMs(SEVEN);
	assert.equal(asked(), 2);
});

test("a boot time that cannot be read for a moment: the last one stands, a failure is not kept, and a live process with an lstart record stays itself", () => {
	const m = machine(), old = "Thu Dec 24 11:00:00 2026", told = m.files.get("/proc/stat")!;
	m.files.set("/proc/stat", gone("EMFILE"));
	assert.ok(Number.isNaN(m.starts.startMs(SEVEN)), "nothing was ever told");
	m.files.set("/proc/stat", told);
	assert.equal(m.starts.sameStart(SEVEN, old), true, "read again at once, not after a second");
	m.step(0);
	m.files.set("/proc/stat", gone("EMFILE"));
	assert.equal(m.starts.sameStart(SEVEN, old), true, "the last one told stands");
	m.step(3600);
	assert.equal(m.starts.sameStart(SEVEN, old), false, "and it is read again when it can be");
});

test("what a person reads: an age from a start of another boot is unknown, and the stall watch's check gives a command for the ticks", () => {
	assert.equal(ageText(SEVEN, Date.now()), "?");
	const flag: Omit<Flag, "text"> = { kind: "flag", pid: 7, started: SEVEN, session: "s1", pane: "p1", signals: ["cpu"], cpuMinutes: 9, told: 0 };
	const cfg = { cpuPercent: 90, cpuMinutes: 10, missingMinutes: 10, silentMinutes: 10, remindMinutes: 60 } as StallConfig;
	const text = stallText(flag, cfg);
	assert.match(text, /`sed 's\/\.\*\) \/\/' \/proc\/7\/stat \| cut -d ' ' -f 20` prints 360050\)/);
	assert.doesNotMatch(text, /lstart|linux:/);
	assert.match(stallText({ ...flag, started: "Thu Dec 24 11:00:00 2026" }, cfg), /started Thu Dec 24 11:00:00 2026 UTC.*`TZ=UTC LC_ALL=C ps -o lstart= -p 7` prints Thu Dec 24 11:00:00 2026\)/s);
});

test("the text for an older sb: the lstart of the ticks, with a day below 10 padded as ps does; a file keeps both, and what is not in ticks is not touched", { skip: process.platform !== "linux" }, () => {
	const now = startOf(process.pid)!, ps = execFileSync("ps", ["-o", "lstart=", "-p", String(process.pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" } }).trim();
	assert.equal(olderStart(now), ps);
	const cut = now.lastIndexOf(":") + 1, later = (Date.UTC(new Date().getUTCFullYear() + 1, 0, 5, 1, 2, 3) - startMs(now)) / 10;
	assert.match(olderStart(now.slice(0, cut) + (Number(now.slice(cut)) + later)), /^\w{3} Jan  5 01:02:03 \d{4}$/);
	const other = "linux:00000000-0000-0000-0000-000000000000:5";
	for (const text of [other, "Mon Nov  3 08:00:00 2025", "2026-11-03T08:00:00.000Z"]) assert.equal(olderStart(text), text);
	const file = { v: 1, owners: [{ pid: 1, started: now, snapshot: [{ pid: 2, started: now }, { pid: 3, started: ps }] }], start: "x", none: null };
	const text = JSON.stringify(file, storedStart);
	assert.deepEqual(JSON.parse(text).owners, [{ pid: 1, started: ps, start: { ticks: now, lstart: ps }, snapshot: [{ pid: 2, started: ps, start: { ticks: now, lstart: ps } }, { pid: 3, started: ps }] }]);
	assert.deepEqual(JSON.parse(text, knownStart), file);
	assert.equal(JSON.stringify(JSON.parse(text, knownStart)), JSON.stringify(file), "the fields keep their order");
	const copied = { ...JSON.parse(JSON.stringify({ pid: 1, started: now }, storedStart)), pid: 9, started: "Mon Nov  3 08:00:00 2025" };
	assert.equal(JSON.parse(JSON.stringify(copied), knownStart).started, copied.started, "an older sb wrote its own start over the record: the ticks beside it are not its");
});
