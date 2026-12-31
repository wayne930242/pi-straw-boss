import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { remoteText } from "../src/bossremote.ts";
import { startGui } from "../src/gui.ts";
import { getServer } from "../src/handover.ts";
import { MACHINE_STATES, machinesFixture } from "./fixtures/machines.ts";

// `/boss remote [<machine>]` (src/bossremote.ts): the list of the page 「遠端機器」 as text, view only (docs/specs/2026-12-31-remote-machines.md, section 7), over the made-up answers of tests/fixtures/machines.ts.
const NOW = new Date(2026, 11, 31, 6, 40).getTime();
const said = (state: (typeof MACHINE_STATES)[number], query = "", lang: "en" | "zh-TW" = "en") => remoteText(machinesFixture(state, NOW, (zh, en) => (lang === "en" ? en : zh)), query, lang, NOW);
const has = (text: string, ...words: string[]) => words.forEach((w) => assert.ok(text.includes(w), `«${w}» is not in:\n${text}`));

test("every machine with its rows, who sent each, and what was sent there", () => {
	const text = said("work").text;
	has(text, "harbor-01 · connected · 16 running", "harbor-02 · connected · 2 running", "Sent by this Mac", "Not sent by this Mac", "Handed work arrives whole", "sent by “handoff-main”", "a ticket the machine picked up", "number 2 in line",
		"3 more not listed", "2 this Mac may not see", "Sent from this Mac", "waiting to be received", "the machine sent it back", "sent before the update", "Did last week’s backups finish · ended");
});

test("one machine named: also its helpers, commands, what is on it, what ended and what happened", () => {
	const text = said("work", "harbor-01").text;
	has(text, "check-lengths (working)", "npm test -- handoff (since ", "branch feat/handoff", "1 not on origin", "2 files not committed", "Ended in the last 24 hours", "broke off, and will not go on by itself", "Lately", "Could not reach this machine");
	assert.ok(!text.includes("harbor-02 · connected"));
});

test("a name that starts two machines names them, and one that is none says which there are", () => {
	for (const query of ["harbor", "nothing"]) {
		const got = said("work", query);
		assert.equal(got.ok, false);
		has(got.text, "harbor-01", "harbor-02");
	}
});

test("each state says what it is", () => {
	has(said("lost").text, "harbor-01 · can’t reach it, last list 05:52 · 16 were running", "may still be running");
	has(said("partly", "harbor-01").text, "from the list of 06:14");
	has(said("old").text, "too old");
	has(said("no-grant").text, "does not let this Mac see its work");
	has(said("silent").text, "No list has come from this machine yet");
	has(said("empty").text, "no work running");
	has(said("work", "", "zh-TW").text, "在跑 16 件", "這台 Mac 送的", "小林的電腦送的");
});

test("an old machine with nothing listed is not said to be idle, and only its mains are said to be listed", () => {
	const view = machinesFixture("old", NOW, (_zh, en) => en);
	Object.assign(view.machines[1]!, { rows: [], running: 0 });
	const text = remoteText(view, "harbor-02", "en", NOW).text;
	has(text, "harbor-02 · connected\n", "Only mains opened for someone are listed here");
	assert.ok(!text.includes("no work running"));
});

test("different senders are said only where there are some; an unattended computer is told where to look", () => {
	const view = machinesFixture("work", NOW, (_zh, en) => en);
	view.machines[1]!.rows[0]!.mixed = true;
	assert.ok(!remoteText(view, "harbor-02", "en", NOW).text.includes("from different senders"));
	assert.match(remoteText({ rev: 1, at: NOW, machines: [] }, "", "en", NOW, true).text, /is an unattended machine/);
});

test("a machine's text cannot repaint the screen, and with no machine it says so", () => {
	const view = machinesFixture("work", NOW);
	view.machines[0]!.rows[0]!.title = "a\u001b]52;c;x\u0007\nb";
	const text = remoteText(view, "", "en", NOW).text;
	assert.ok(!/[\u001b\u0007]/.test(text));
	has(text, "\\x1b", "\\nb");
	assert.equal(remoteText({ rev: 1, at: NOW, machines: [] }, "", "en", NOW).text, "No team has an unattended machine.");
});

test("the list is read from the recorded server, as its own page reads it", async (t) => {
	const bundle = mkdtempSync(join(tmpdir(), "sb-remote-page-")), view = machinesFixture("work", NOW);
	writeFileSync(join(bundle, "index.html"), "<!doctype html><head></head>");
	const gui = await startGui({ read: async () => ({ bases: [] }), dir: bundle, machines: { read: () => ({ status: 200, body: view }), sent: () => ({ status: 404, body: {} }) } });
	t.after(() => gui.stop());
	const reply = await getServer({ pid: process.pid, port: gui.port, token: gui.token, csrf: gui.csrf, owner: "test" }, "machines", 5_000);
	assert.equal(reply.status, 200);
	assert.deepEqual(reply.body, JSON.parse(JSON.stringify(view)));
});
