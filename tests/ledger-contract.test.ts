import "./pkg-loader.ts";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { type List, handover } from "./handover-fake.ts";
import { dice } from "./dice.ts";

// The fake ledger's hand-over writes against pi-todo-ledger's own code, the same requests to both. SB_LEDGER names a checkout, else one beside this worktree is looked for, else the installed package. Nothing in it is changed.

const root = [process.env.SB_LEDGER, resolve(import.meta.dirname, "../../../pi-todo-ledger/handed-over"), resolve(import.meta.dirname, "../node_modules/pi-todo-ledger")].find((d) => d && existsSync(join(d, "src/state/handover.ts")));

test("the fake ledger answers and writes as pi-todo-ledger does", { skip: root ? false : "no pi-todo-ledger source here" }, async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 24) }); // the day of the `until` below: past it, a wait that was free to end is over
	const real = await import(pathToFileURL(join(root!, "src/state/handover.ts")).href), kinds = new Set<string>();
	const A = "a".repeat(40), B = "b".repeat(40), at = (n: number) => new Date(Date.UTC(2026, 11, 24, 0, n)).toISOString(), plain = (x: unknown) => JSON.parse(JSON.stringify(x, (k, v) => (k === "refusal" ? undefined : v)));
	for (let seed = 1; seed <= 400; seed++) {
		const r = dice(seed), pick = <T>(of: readonly T[]): T => of[Math.floor(r() * of.length)]!, links = [`car:${A}`, `car:${A.slice(0, 9)}`, `car:${B}`, `car:${A} car:${B}`, "train:2026-12-24-ha"], one = links.filter((l) => !l.includes(" "));
		let list: List = { nextId: 5, tasks: [
			{ id: 1, uid: "t_aaaaaaaaaa", subject: "one", status: pick(["pending", "in_progress", "completed", "deleted"]), ...(r() < 0.4 ? { metadata: { waitsOn: pick(links), ...(r() < 0.5 ? { until: at(500) } : {}), ...(r() < 0.5 ? { ticket: "T-1" } : {}) } } : {}) },
			{ id: 2, uid: "t_bbbbbbbbbb", subject: "two", status: "pending", blockedBy: [1] },
			{ id: 3, uid: "t_cccccccccc", subject: "three", status: "pending", blockedBy: [1, 2], metadata: { waitsOn: pick(links) } },
			{ id: 4, uid: "t_dddddddddd", subject: "four", status: "deleted", moved: { moveId: "m", from: "a", to: "b", at: at(0), status: "pending" } },
		] };
		for (let i = 0; i < 12; i++) {
			const item = pick(["t_aaaaaaaaaa", "t_aaaaaaaaaa", "t_aaaaaaaaaa", "t_bbbbbbbbbb", "t_dddddddddd", "t_eeeeeeeeee"]), when = at(Math.floor(r() * 12)), kind = pick(["over", "over", "back", "land", "land", "next"]), uid = `t_new${i}`;
			const link = pick(one), to = pick(links), free = r() < 0.4, line = "l", reason = "red";
			const [mine, theirs] = kind === "over" ? [handover(list, "todo:hand-over", { item, to, receipt: "r", line, at: when }, uid), real.handOver(list, { item, links: to.split(" "), receipt: "r", line, at: when })]
				: kind === "back" ? [handover(list, "todo:reopen", { item, link, reason, at: when }, uid), real.reopen(list, { item, link, reason, at: when })]
				: kind === "land" ? [handover(list, "todo:settle", { ...(free ? {} : { item }), link, line, at: when }, uid), real.settle(list, { ...(free ? {} : { item }), link, line, at: when })]
				: [handover(list, "todo:follow-up", { link: to, subject: "s", lines: ["x", "y"] }, uid), real.followUp(list, { links: to.split(" "), subject: "s", lines: ["x", "y"], uid })];
			assert.deepEqual(plain(mine), plain(theirs), `seed ${seed}, step ${i}: ${kind}`);
			kinds.add(`${kind} ${String(theirs.reply.code ?? theirs.reply.changed)}`);
			list = theirs.next ?? list;
		}
	}
	for (const k of ["over true", "over stale", "over closed", "over moved", "over unknown", "back true", "back false", "land true", "land false", "next true", "next false"]) assert.ok(kinds.has(k), `never seen: ${k}`);
});
