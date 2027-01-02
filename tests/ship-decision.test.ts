import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { decide } from "../src/ship/decision.ts";
import type { Body } from "../src/ship/events.ts";
import { EMPTY, fold } from "../src/ship/fold.ts";
import { seenIn } from "../src/ship/seen.ts";
import { place, type Reading, type Try } from "../src/ship/targets.ts";
import { git, ShipWorld } from "./ship-world.ts";

// Columns are answers of read. Each cell gives the decision going out / coming back:
// D deploy, U undo, H hold, W wait. The held states are tried again after one go.
const table = [
	// state      same short older hot  id40 id7  text none time once down hang 75   lost
	["never",   "DH", "DH", "DH", "HH", "HH", "HH", "HH", "HH", "HH", "WH", "DH", "DH", "WH", "HH"],
	["live",    "DU", "DU", "HH", "HH", "HH", "HH", "HH", "HH", "HH", "WW", "DU", "DU", "WW", "HH"],
	["undone",  "DU", "DU", "HH", "HH", "HH", "HH", "HH", "HH", "HH", "WW", "DU", "DU", "WW", "HH"],
	["stays",   "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW"],
	["silent",  "DU", "DU", "HH", "HH", "HH", "HH", "HH", "HH", "HH", "WW", "DU", "DU", "WW", "HH"],
	["lost",    "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW"],
	["his",     "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW"],
	["sb",      "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW"],
	["reset",   "HU", "HU", "HH", "HH", "HH", "HH", "HH", "HH", "HH", "WW", "HU", "HU", "WW", "HH"],
	["cut",     "DU", "DU", "HH", "HH", "HH", "HH", "HH", "HH", "HH", "WW", "DU", "DU", "WW", "HH"],
	["go",      "DU", "DU", "HH", "HH", "DU", "DU", "DU", "DU", "DU", "WW", "DU", "DU", "WW", "HH"],
] as const;

test("every target state against every answer of read, for a deploy and an undo", async (t) => {
	const w = new ShipWorld({ remote: false });
	t.after(() => w.close());
	const root = git(w.root, "rev-parse", "HEAD"), child = (parent: string, name: string) => git(w.root, "commit-tree", `${parent}^{tree}`, "-p", parent, "-m", name);
	const one = child(root, "one"), two = child(one, "two"), cut = child(one, "cut"), hot = child(one, "hotfix"), reset = child(root, "reset");
	const dir = join(w.dir, "runs", "read"); mkdirSync(dir, { recursive: true });
	const read = async (out: string): Promise<Reading> => {
		writeFileSync(join(dir, "out.log"), out);
		return { ...await seenIn(w.root, w.dir, "read"), failed: 0 };
	};
	const answers = { older: await read(root), hot: await read(hot), id40: await read("d".repeat(40)), id7: await read("abcdef1"), text: await read("1.4.1-hotfix"), none: await read(""), time: await read("Up 3 minutes"), once: { failed: 1 }, down: { failed: 2 }, hang: { failed: 2 }, closed: { failed: 0 }, lost: undefined };
	const result = { deploy: "D", undo: "U", hold: "H", wait: "W" };
	for (const [name, ...want] of table) {
		const same = name === "cut" ? cut : one, next = name === "reset" ? reset : two;
		const columns = { same: await read(same), short: await read(same.slice(0, 9)), ...answers };
		let i = 0;
		for (const [answer, r] of Object.entries(columns)) {
			let s = { ...EMPTY, root: w.root } as typeof EMPTY;
			const add = (body: Body, by = "sb") => { s = fold(s, { v: 1, at: 1, n: s.n + 1, by, ...body }); };
			add({ ev: "settings", settings: { gate: [], targets: { test: { name: "test", deploy: "put", read: "get" } } } });
			add({ ev: "allow", targets: [{ target: "test", deploy: "put" }] });
			const merge = (version: string, commit: string) => add({ ev: "merged", version, commit, tree: "tree", join: version, entries: [] });
			merge("v1", one);
			if (name !== "never" || answer === "same" || answer === "short") add({ ev: "running", target: "test", version: "v1", upto: "v1", commit: same });
			if (name === "undone" || name === "silent" || name === "stays") add({ ev: "failed", version: "v2", target: "test", run: "r1", why: { is: name === "silent" ? "readback" : "deploy" }, ...(name === "stays" ? {} : { undone: "v1" }) });
			merge("v3", next);
			const on = "test";
			if (name === "his") add({ ev: "hold", on, why: { is: "hold" } }, "boss");
			if (["lost", "sb", "stays", "go"].includes(name)) add({ ev: "hold", on, why: { is: name === "lost" ? "lost" : name === "stays" ? "undo" : "twice" } });
			if (name === "go") add({ ev: "go", on }, "boss");
			if (answer === "older" || answer === "hot") add({ ev: "running", target: on, commit: answer === "older" ? root : hot, foreign: true, ...(answer === "hot" ? { upto: "v1" } : {}) });
			if (answer === "lost") place(s, on).blind = 2;
			const back: Try = { run: "r2", version: "v3", commit: next, command: "put", read: "get", spent: 0, broke: 0, ...(name === "never" ? {} : { from: { commit: same, version: "v1" } }) };
			const pair = async (turn?: Reading) => {
				const act = async (x?: Try) => result[(await decide(s, on, r, x, turn && { saw: turn, over: place(s, on).over })).is];
				return await act() + await act(back);
			};
			assert.equal(await pair(), want[i], `${name}/${answer}`);
			if (answer === "time") assert.equal(await pair({ said: "Up 2 minutes", failed: 0 }), want[i], `${name}/changing words in a turn`);
			i++;
		}
	}
});
