import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { heavyLines, openTable, type Holder } from "../src/heavyslots.ts";
import { readMarks } from "../src/procs/marker.ts";
import { createProcs } from "../src/server/procs.ts";
import { createSlotUse, readSlotUse, usageFileOf, useText } from "../src/server/slotuse.ts";
import { runHeavy } from "../src/server/heavycli.ts";

const ROOT = process.env.SB_TEST_ROOT!;
function rng(seed: number) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
const T0 = Date.parse("2026-12-09T10:00:00Z"), STARTED = "Tue Dec  9 09:00:00 2026";

for (let seed = 1; seed <= 48; seed++) test(`seed ${seed}`, async () => {
	const r = rng(seed), pick = <T>(a: T[]) => a[Math.floor(r() * a.length)]!;
	const secret = () => `SEKRET${Math.floor(r() * 1e9)}x`;
	const secrets: string[] = [];
	const S = () => { const s = secret(); secrets.push(s); return s; };
	const IDS = ["a1b2c3d4e5f60718", "0011223344556677"] as const;
	// pis 100 and 300 hold marked slots IDS[0], IDS[1]; pid 500 is a heavy run process holder under pi 100.
	type Node = { pid: number; ppid: number; heavy?: string; hidden: boolean; argv: string; env: string; comm: string };
	const nodes: Node[] = [
		{ pid: 100, ppid: 1, hidden: false, argv: `node pi --key=${S()}`, env: `TOKEN=${S()}`, comm: `/opt/${S()}/node` },
		{ pid: 300, ppid: 1, hidden: false, argv: `node pi`, env: `AWS_SECRET=${S()}`, comm: "/usr/bin/node" },
		{ pid: 500, ppid: 100, hidden: false, argv: `node cli.mjs heavy run -- ${S()}`, env: "", comm: "/usr/bin/node" },
		{ pid: 900, ppid: 1, hidden: false, heavy: IDS[0], argv: `stray SB_HEAVY_ID=${IDS[0]}`, env: `SB_HEAVY_ID=${IDS[0]}`, comm: "/x" },
	];
	let next = 1000;
	const n = 5 + Math.floor(r() * 40);
	for (let i = 0; i < n; i++) {
		const parent = pick(nodes.filter((x) => x.pid !== 900));
		const startsCmd = (parent.pid === 100 || parent.pid === 300) && r() < 0.5;
		const heavy = startsCmd ? (parent.pid === 100 ? IDS[0] : IDS[1]) : parent.pid === 100 || parent.pid === 300 ? undefined : parent.heavy;
		const plantedArg = r() < 0.3 ? ` SB_HEAVY_ID=${S()}` : "";
		const plantedOwner = r() < 0.2 ? ` STRAW_BOSS_OWNER=${S()}` : "";
		nodes.push({ pid: next++, ppid: parent.pid, ...(heavy ? { heavy } : {}), hidden: r() < 0.3, argv: `prog --password=${S()}${plantedArg}${plantedOwner} ${S()}`, env: `PATH=/bin SECRET=${S()} ${heavy ? `SB_HEAVY_ID=${heavy}` : ""} API_KEY=${S()}`, comm: r() < 0.5 ? `/usr/bin/${S()}` : "/usr/local/bin/node" });
	}
	const table = nodes.map((x) => ({ pid: x.pid, ppid: x.ppid, pgid: x.pid, uid: 501, started: STARTED, cpu: Math.floor(r() * 100), rssKb: Math.floor(r() * 1e6), comm: x.comm, zombie: false }));
	const psText = (pids: number[]) => nodes.filter((x) => pids.includes(x.pid)).map((x) => `${String(x.pid).padStart(5)} ${x.argv}${x.hidden ? "" : ` ${x.env}`}`).join("\n") + "\n";
	const asked: number[][] = [];
	const run = async (_f: string, args: string[]) => { const pids = args.at(-1)!.split(",").map(Number); asked.push(pids); return psText(pids); };
	const dir = mkdtempSync(join(ROOT, "prop-"));
	try {
		let ids!: Parameters<ReturnType<typeof createSlotUse>["tick"]>[1];
		const logs: string[] = [];
		const procs = createProcs({ dir, now: () => T0, log: (e: string, f: unknown) => logs.push(`${e} ${JSON.stringify(f)}`), self: [9], platform: "darwin", read: async () => table, startOf: () => undefined, cwds: async () => new Map(), inode: () => "1",
			marks: (pids: readonly number[]) => readMarks(pids, { run, platform: "darwin" }), watch: async (_t, f) => void (ids = f) });
		await procs.tick();
		const holders: Holder[] = [
			{ v: 1, id: IDS[0], k: 1, pid: 100, session: "s1", name: "n1", label: "web vitest", class: "test", tier: "normal", head: "npm test", since: new Date(T0).toISOString(), tree: "marked" },
			{ v: 1, id: IDS[1], k: 2, pid: 300, session: "s2", name: "n2", label: "api tsc", class: "build", tier: "normal", head: "tsc", since: new Date(T0).toISOString(), tree: "marked" },
			{ v: 1, id: "9999888877776666", k: 3, pid: 500, session: "s3", name: "n3", label: "web e2e", class: "test", tier: "normal", head: "x", since: new Date(T0).toISOString() },
		];
		const base = join(dir, "state");
		let wall = T0;
		const use = createSlotUse({ file: usageFileOf(base), now: () => wall, mono: () => wall, every: 30_000, holders: () => holders, still: () => false, log: (e: string, f: unknown) => logs.push(`${e} ${JSON.stringify(f)}`) });
		await use.tick(table, ids); wall += 10_000; await use.tick(table, ids); wall += 60_000; await use.tick(table, ids);
		const list = use.list();
		// attribution: never overcount, never another's
		const below = (root: number) => { const out = new Set<number>(); const walk = (p: number) => { for (const c of nodes) if (c.ppid === p && !out.has(c.pid)) (out.add(c.pid), walk(c.pid)); }; walk(root); return out; };
		for (const h of holders.slice(0, 2)) {
			const truth = new Set(nodes.filter((x) => x.heavy === h.id && below(h.pid).has(x.pid)).map((x) => x.pid));
			const got = list.find((u) => u.id === h.id)!;
			assert.ok(got.procs <= truth.size, `seed ${seed}: ${h.id} counted ${got.procs} > truth ${truth.size}`);
			const anyHidden = nodes.some((x) => truth.has(x.pid) && x.hidden) || nodes.some((x) => below(h.pid).has(x.pid) && x.hidden && / SB_HEAVY_ID=/.test(x.argv));
			if (!anyHidden) assert.equal(got.procs, truth.size, `seed ${seed}: undercount without hidden env`);
		}
		const p3 = list.find((u) => u.id === "9999888877776666")!;
		assert.equal(p3.procs, below(500).size);
		assert.equal(new Set(asked.flat()).size, asked.flat().length, "marker cache asks each pid once across ticks");
		for (const a of asked) for (const pid of a) assert.ok(below(100).has(pid) || below(300).has(pid), `asked ${pid} outside marked pis`);
		holders.pop(); // the process holder ends: heavy-measured
		wall += 10_000; await use.tick(table, ids);
		const out: string[] = [JSON.stringify(list), ...logs, existsSync(usageFileOf(base)) ? readFileSync(usageFileOf(base), "utf8") : "", ...list.map(useText)];
		const used = readSlotUse(base, wall);
		out.push(...heavyLines({ holders: holders, waiters: [], count: { total: 3, inForce: 3, level: "green" } }, wall, used));
		const cliTable = openTable({ dir: join(dir, "locks"), slots: () => ({ total: 3, inForce: 3, level: "green" }) });
		cliTable.look = () => ({ holders, waiters: [], count: { total: 3, inForce: 3, level: "green" } });
		let printed = "";
		await runHeavy(["list"], { stateDir: base, table: cliTable, env: {}, out: (t: string) => (printed += t), err: (t: string) => (printed += t), now: () => wall });
		await runHeavy(["list", "--json"], { stateDir: base, table: cliTable, env: {}, out: (t: string) => (printed += t), err: (t: string) => (printed += t), now: () => wall });
		assert.ok(printed.includes("min awake"));
		out.push(printed);
		const all = out.join("\n");
		assert.ok(logs.some((l) => l.startsWith("heavy-measured")), "measured logged");
		for (const s of secrets) assert.ok(!all.includes(s), `seed ${seed}: secret ${s} leaked`);
		for (const bad of ["SEKRET", "password", "API_KEY", "PATH=", "/usr/bin", "prog "]) assert.ok(!all.includes(bad), `seed ${seed}: ${bad} leaked:\n${all}`);
		rmSync(base, { recursive: true, force: true });
	} finally { rmSync(dir, { recursive: true, force: true }); }
});
