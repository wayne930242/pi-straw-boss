import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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
// D deploy, U undo, H hold, W wait, R read first. The held states are tried again after one go.
// The last four stand on v3, whose deploy failed: its commit, its own cut, a commit of a minute after that deploy ended, and v4, merged while it ran.
const table = [
	// state      same short older hot  id40 id7  text none time once down hang 75   lost bad  own  late newer
	["never",   "DH", "DH", "DH", "HH", "HH", "HH", "HH", "HH", "HH", "RH", "DH", "DH", "RH", "HH", "DH", "DH", "HH", "WH"],
	["live",    "DU", "DU", "HH", "HH", "HH", "HH", "HH", "HH", "HH", "RR", "DU", "DU", "RR", "HH", "DU", "DU", "HH", "WH"],
	["undone",  "DU", "DU", "HH", "HH", "HH", "HH", "HH", "HH", "HH", "RR", "DU", "DU", "RR", "HH", "DU", "DU", "HH", "WH"],
	["stays",   "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW"],
	["silent",  "DU", "DU", "HH", "HH", "HH", "HH", "HH", "HH", "HH", "RR", "DU", "DU", "RR", "HH", "DU", "DU", "HH", "WH"],
	["lost",    "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW"],
	["his",     "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW"],
	["sb",      "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW", "WW"],
	["reset",   "HU", "HU", "HH", "HH", "HH", "HH", "HH", "HH", "HH", "RR", "HU", "HU", "RR", "HH", "DU", "DU", "HH", "WH"],
	["cut",     "DU", "DU", "HH", "HH", "HH", "HH", "HH", "HH", "HH", "RR", "DU", "DU", "RR", "HH", "DU", "DU", "HH", "WH"],
	["over",    "DU", "DU", "HH", "HH", "HH", "HH", "HH", "HH", "HH", "RR", "DU", "DU", "RR", "HH", "DU", "DU", "HH", "WH"], // v2 failed and stands there: v3 went over it, and the way back is v1
	["go",      "DU", "DU", "HH", "HH", "HH", "HH", "HH", "HH", "HH", "RR", "DU", "DU", "RR", "HH", "DU", "DU", "HH", "WH"], // it lifted another hold
	["resume",  "DU", "DU", "HH", "HH", "HH", "HH", "HH", "HH", "HH", "RR", "DU", "DU", "RR", "HH", "DU", "DU", "HH", "WH"], // it ended his pause
	["let",     "DU", "DU", "HH", "HH", "DU", "DU", "DU", "DU", "DU", "RR", "DU", "DU", "RR", "HH", "DU", "DU", "HH", "WH"], // it lifted the hold for words
] as const;

test("every target state against every answer of read, for a deploy and an undo", async (t) => {
	const w = new ShipWorld({ remote: false });
	t.after(() => w.close());
	const END = Date.UTC(2027, 0, 4, 9), child = (parent: string, name: string, at = END - 60_000) => execFileSync("git", ["commit-tree", `${parent}^{tree}`, "-p", parent, "-m", name], { cwd: w.root, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "Ann", GIT_AUTHOR_EMAIL: "ann@acme.example", GIT_COMMITTER_NAME: "Ann", GIT_COMMITTER_EMAIL: "ann@acme.example", GIT_COMMITTER_DATE: new Date(at).toISOString() } }).trim();
	const root = git(w.root, "rev-parse", "HEAD"), one = child(root, "one"), bad = child(one, "bad"), two = child(one, "two"), cut = child(one, "cut"), hot = child(one, "hotfix"), reset = child(root, "reset"), repair = child(bad, "repair");
	const dir = join(w.dir, "runs", "read"); mkdirSync(dir, { recursive: true });
	const read = async (out: string): Promise<Reading> => {
		writeFileSync(join(dir, "out.log"), out);
		return { ...await seenIn(w.root, w.dir, "read"), failed: 0 };
	};
	const answers = { older: await read(root), hot: await read(hot), id40: await read("d".repeat(40)), id7: await read("abcdef1"), text: await read("1.4.1-hotfix"), none: await read(""), time: await read("Up 3 minutes"), once: { failed: 1 }, down: { failed: 2 }, hang: { failed: 2 }, closed: { failed: 0 }, lost: undefined };
	const result = { deploy: "D", undo: "U", hold: "H", wait: "W", read: "R" };
	for (const [name, ...want] of table) {
		const same = name === "cut" ? cut : name === "over" ? bad : one, next = name === "reset" ? reset : name === "over" ? repair : two, v4 = child(next, "v4"), on3 = { bad: next, own: child(next, "its cut", END), late: child(next, "by hand", END + 60_000), newer: v4 };
		const columns = { same: await read(same), short: await read(same.slice(0, 9)), ...answers, bad: await read(on3.bad), own: await read(on3.own), late: await read(on3.late), newer: await read(on3.newer) };
		let i = 0;
		for (const [answer, r] of Object.entries(columns)) {
			let s = { ...EMPTY, root: w.root } as typeof EMPTY;
			const add = (body: Body, by = "sb") => { s = fold(s, { v: 1, at: 1, n: s.n + 1, by, ...body }); };
			const on = "test", v1 = name !== "never" || answer === "same" || answer === "short", live = v1 ? { upto: "v1" } : {};
			add({ ev: "settings", settings: { gate: [], targets: { test: { name: "test", deploy: "put", read: "get" } } } });
			add({ ev: "allow", targets: [{ target: "test", deploy: "put" }] });
			const merge = (version: string, commit: string) => add({ ev: "merged", version, commit, tree: "tree", join: version, entries: [] });
			merge("v1", one);
			if (v1) add({ ev: "running", target: on, version: "v1", ...live, commit: name === "over" ? one : same });
			if (name === "over") (merge("v2", bad), add({ ev: "failed", version: "v2", target: on, run: "r1", why: { is: "deploy" } }), add({ ev: "running", target: on, failed: "v2", ...live, commit: bad }));
			if (name === "undone" || name === "silent" || name === "stays") add({ ev: "failed", version: "v2", target: "test", run: "r1", why: { is: name === "silent" ? "readback" : "deploy" }, ...(name === "stays" ? {} : { undone: "v1" }) });
			merge("v3", next);
			// v1's deploy ended as late as v3's, so the hotfix on v1 passes for v1's own cut; it is not v3's.
			const ran = (run: string, head: string, how: "ok" | "red") => ({ [run]: { run, kind: "deploy" as const, of: on, head, step: "put", n: s.n, at: 1, end: { n: s.n, at: END + 600_000, ended: END, result: how } } });
			s = { ...s, runs: { ...ran("r0", one, "ok"), ...ran("r2", next, "red") } };
			if (answer in on3) (add({ ev: "failed", version: "v3", target: on, run: "r2", why: { is: "deploy" } }), merge("v4", v4));
			if (name === "his") add({ ev: "hold", on, why: { is: "hold" } }, "boss");
			if (name === "let" || name === "resume") (add({ ev: "run", run: "r3", kind: "readback", of: on, head: one, step: "get" }), add({ ev: "end", run: "r3", result: "red", exit: 0, line: "it names no commit" }));
			if (["lost", "sb", "stays", "go", "let"].includes(name)) add({ ev: "hold", on, why: { is: name === "lost" ? "lost" : name === "stays" ? "undo" : name === "let" ? "lacks" : "twice" } });
			if (name === "resume") add({ ev: "hold", on, why: { is: "hold" } }, "boss");
			if (["go", "let", "resume"].includes(name)) add({ ev: "go", on }, "boss");
			if (answer === "older" || answer === "hot") add({ ev: "running", target: on, commit: answer === "older" ? root : hot, foreign: true, ...(answer === "hot" ? { upto: "v1" } : {}) });
			if (answer in on3) add({ ev: "running", target: on, commit: on3[answer as keyof typeof on3], ...(answer === "newer" ? { version: "v4", upto: "v4" } : answer === "late" ? { foreign: true, upto: "v3" } : { failed: "v3", ...live }) });
			if (answer === "lost") place(s, on).blind = 2;
			const back: Try = { run: "r2", version: "v3", commit: next, command: "put", read: "get", spent: 0, broke: 0, ...(name === "never" ? {} : { from: { commit: name === "over" ? one : same, version: "v1" }, previous: same }) };
			const words = place(s, on).words, pair = async (turn?: Reading) => {
				const act = async (x?: Try) => result[(await decide(s, on, r, x, turn && { saw: turn, ...(words ? { words } : {}) })).is];
				return await act() + await act(back);
			};
			assert.equal(await pair(), want[i], `${name}/${answer}`);
			if (answer === "time") assert.equal(await pair({ said: "Up 2 minutes", failed: 0 }), want[i], `${name}/changing words in a turn`);
			i++;
		}
	}
});
