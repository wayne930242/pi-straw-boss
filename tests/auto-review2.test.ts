import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { AUTO_FILE, type By, OWN_FILE, parseAuto, parseOwn, SAID_MAX } from "../src/autostate.ts";
import { autoPanel, autoReply } from "../src/server/autoops.ts";
import type { Request } from "../src/server/socket.ts";
import { roundWorlds } from "./round-world.ts";

// The faults the second review of auto alert found (docs/specs/2026-12-25-auto-alert.md, The night rule and The morning list; findings F003 and F005 to F011), one test each or more. The rule's own words are in night-rule.test.ts.

const { world, root } = roundWorlds();
type Server = ReturnType<ReturnType<typeof world>["server"]>;
const boss = (session?: string) => ({ via: "pi" as const, name: "boss", ...(session ? { requester: { session } } : {}) });
const onDisk = (name: string) => readFileSync(join(root(), name), "utf8");

// ---- F003: a sealed record always reads back

/** A text that a cut at `max` leaves with something its reader would take off or change: a blank, a control character, half an emoji. */
const atCut = (max: number, head = "") => [" ", "\u0007", " ", "😴", "　 "].map((bad) => `${head}${"n".repeat(max - 1 - head.length)}${bad}${"m".repeat(20)}`);
type Bad = (max: number, head?: string) => string;
const heads = { on: "我要睡了 ", off: "我起床了 " };
/** Every door that writes `auto.json`, the way it switches, and a bad text in every field it takes. The confirm adds "(asked by pi)" to a name, so names of several lengths put its cut elsewhere. */
const DOORS: { door: string; to: "on" | "off"; go(s: Server, bad: Bad): void }[] = [
	...[80, 72, 69, 66].map((name) => ({ door: `the socket's on and its confirm, a name of ${name}`, to: "on" as const, go: (s: Server, bad: Bad) => {
		const staged = autoReply(s.auto, { cmd: "auto-on", said: bad(SAID_MAX, "/boss auto on "), name: bad(name), session: bad(80), pane: bad(80) } as Request)!;
		assert.equal(autoReply(s.auto, { cmd: "auto-confirm", id: (staged.pending as { id: string }).id, name: bad(name), session: bad(80), pane: bad(80) } as Request)!.ok, true);
	} })),
	{ door: "the page's confirm of a staged on", to: "on", go: (s, bad) => {
		const staged = autoReply(s.auto, { cmd: "auto-on", said: bad(SAID_MAX, "/boss auto on "), name: bad(80), session: bad(80) } as Request)!;
		assert.equal(autoPanel(s.auto).confirm((staged.pending as { id: string }).id, true).status, 200);
	} },
	{ door: "the socket's off", to: "off", go: (s, bad) => void autoReply(s.auto, { cmd: "auto-off", name: bad(80), session: bad(80), pane: bad(80), pid: 7 } as Request) },
	...(["on", "off"] as const).flatMap((to) => [
		{ door: "the page's switch", to, go: (s: Server) => void autoPanel(s.auto).set(to === "on", false) },
		{ door: "the head's word from an event", to, go: (s: Server, bad: Bad) => void s.auto.bossAuto(to === "on", { event: { id: `e${n++}`, text: bad(SAID_MAX, heads[to]) } }, { session: bad(80), pane: bad(80) }) },
		{ door: "the head's typed line", to, go: (s: Server, bad: Bad) => void s.auto.bossAuto(to === "on", { typed: { text: bad(SAID_MAX, heads[to]), run: "r", seq: n++ } }, { session: bad(80) }) },
		{ door: "a switch called as it is", to, go: (s: Server, bad: Bad) => { const by = { via: "pi" as const, name: bad(80), said: bad(SAID_MAX), requester: { session: bad(80), pane: bad(80) } }; to === "on" ? s.auto.switchOn(by) : s.auto.switchOff(by); } },
	]),
];
let n = 0;
test("F003: whatever stands at the cut of a sealed field, through every door and either way, both files read back and a restart keeps the state", () => {
	const s = world().server();
	for (const { door, to, go } of DOORS) for (let i = 0; i < atCut(80).length; i++) {
		if (s.auto.view().on === (to === "on")) to === "on" ? s.auto.switchOff(boss()) : s.auto.switchOn(boss());
		go(s, (max, head) => atCut(max, head)[i]!);
		const where = `${door}, ${to}, ${JSON.stringify(atCut(80)[i]!.slice(78, 82))}`, on = to === "on";
		assert.equal(s.auto.view().on, on, `${where}: it switched`);
		assert.equal(parseAuto(onDisk(AUTO_FILE))?.on, on, `${where}: every session reads it`);
		assert.equal(parseOwn(onDisk(OWN_FILE))?.state.on, on, `${where}: a restart reads it`);
		const before = onDisk(AUTO_FILE);
		s.auto.tick();
		assert.equal(onDisk(AUTO_FILE), before, `${where}: nothing to put back`);
	}
});

test("F003: a state that would not read back is not written: the switch is refused and the good one stays", () => {
	const s = world().server(), odd = { via: "pigeon", name: "x" } as unknown as By;
	s.auto.switchOn(boss());
	const files = [onDisk(AUTO_FILE), onDisk(OWN_FILE)], told: number[] = [];
	s.auto.onSwitch(({ to }) => void told.push(to.rev));
	const off = s.auto.switchOff(odd);
	assert.deepEqual([off.ok, s.auto.view().on, told, onDisk(AUTO_FILE), onDisk(OWN_FILE)], [false, true, [], ...files]);
	assert.match(String((off as { error: string }).error), /would not read back/);
	writeFileSync(join(root(), AUTO_FILE), "{ half");
	s.auto.tick();
	assert.equal(parseAuto(onDisk(AUTO_FILE))?.on, true, "the good one is put back");
});
