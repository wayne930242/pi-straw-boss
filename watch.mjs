// Preload: says what the main thread did in each gap of the archive move: garbage collection, synchronous file calls, or neither.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { PerformanceObserver } from "node:perf_hooks";
const calls = [], gcs = [], gaps = []; let from, to;
for (const n of ["renameSync", "rmSync", "openSync", "closeSync", "writeFileSync", "writeSync", "appendFileSync", "fsyncSync", "readFileSync", "readdirSync", "lstatSync", "statSync", "existsSync", "mkdirSync", "chmodSync", "unlinkSync"]) {
	const real = fs[n]; fs[n] = (...a) => { const t = performance.now(); if (n === "renameSync" && String(a[1]).includes(".leaving")) { from ??= t; to = t; } try { return real(...a); } finally { const ms = performance.now() - t; if (ms > 0.02) calls.push({ n, t, ms, f: String(a[0]).split("/").slice(-2).join("/") }); } };
}
syncBuiltinESMExports();
const o = new PerformanceObserver((l) => { for (const e of l.getEntries()) gcs.push({ t: e.startTime, ms: e.duration, kind: e.detail?.kind }); }); o.observe({ entryTypes: ["gc"] });
let last = performance.now(), cpu = process.cpuUsage();
const w = setInterval(() => { const now = performance.now(), c = process.cpuUsage(); if (now - last > 9) gaps.push({ t: last, end: now, cpu: (c.user + c.system - cpu.user - cpu.system) / 1000 }); last = now; cpu = c; }, 1); w.unref();
process.on("exit", () => {
	const r = (n) => Math.round(n * 10) / 10, over = (x, g) => Math.max(0, Math.min(x.t + x.ms, g.end) - Math.max(x.t, g.t));
	for (const g of gaps.filter((g) => from !== undefined && g.end > from - 300 && g.t < to + 40)) {
		const mine = calls.filter((c) => over(c, g) > 0), top = [...mine].sort((a, b) => b.ms - a.ms).slice(0, 2);
		console.log("GAP", JSON.stringify({ ms: r(g.end - g.t), atMs: r(g.t - from), ofMs: r(to - from), processCpuMs: r(g.cpu), gcMs: r(gcs.reduce((s, x) => s + over(x, g), 0)), fileMs: r(mine.reduce((s, x) => s + over(x, g), 0)), files: mine.length, top: top.map((c) => `${c.n} ${c.f} ${r(c.ms)}`) }));
	}
});
