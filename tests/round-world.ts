import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach } from "node:test";
import type { Net, Unit } from "../src/net.ts";
import { startAsks } from "../src/server/askops.ts";
import type { AskRecord } from "../src/server/askstore.ts";
import { createAutoMode } from "../src/server/automode.ts";
import { createRound, ROUND_FILE, type Round } from "../src/server/autoround.ts";
import { AFTER, type Reply, type Request } from "../src/server/socket.ts";
import type { Took } from "../src/server/tellonce.ts";

// The round before the boss rests (docs/specs/2026-12-25-auto-alert.md) for its tests: real files, the real Ask store and the real auto mode; the net, the clock and the sends are the test's. `server()` again on the same
// world is the server after a restart.

export const START = new Date(2026, 11, 25, 0, 40).getTime(), MIN = 60_000;
export type U = Partial<Unit> & { key: string };
/** A main with an open todo. */
export const busy = (key: string, over: Partial<Unit> = {}): U => ({ key, todo: { done: 0, total: 2 }, ...over });
export const many = (n: number) => Array.from({ length: n }, (_, i) => busy(`m${String(i + 1).padStart(2, "0")}`));
export const unit = ({ key, ...over }: U): Unit => ({ id: key, key, control: true, name: `${key}-name`, role: "main", mark: "idle", subs: [], ...over });
export interface Send { to: string; text: string; id: string }
export const card = (over: Record<string, unknown> = {}) => ({ q: "放上正式區？", why: "客戶回報", options: ["測試通過就放", "等早上"], recommend: 0, because: "測過", touches: ["production"], where: ["elsewhere"], undo: "退回上一版", without: "明早仍錯", ...over });
export const plan = (over: Record<string, unknown> = {}) => ({ tonight: ["跑完測試"], until: "05:30", needs: [], ...over });
export const answerId = (n: number) => `answer-${String(n).padStart(12, "0")}`;

/** The worlds of a test file, each test in a folder of its own. */
export function roundWorlds() {
	let root = "", stops: (() => void)[] = [];
	beforeEach(() => void (root = mkdtempSync(join(tmpdir(), "psb-round-"))));
	afterEach(() => (stops.forEach((s) => s()), (stops = []), rmSync(root, { recursive: true, force: true })));
	function world(units: U[] = [], o: { took?: (s: Send) => Took | Promise<Took>; links?: string[]; loops?: string[]; unattended?: boolean } = {}) {
		const at = { now: START, /** Whom the panes were opened for; a test makes it slow. */ foreign: async (): Promise<(session: string) => boolean> => (s) => o.links?.includes(s) ?? false, units: [{ key: "boss" }, ...units] as U[], rotated: new Map<string, string>(), sent: [] as Send[], /** How often the round read the role records. */ records: 0, /** What the head tower was told; `false` when none is open. */ head: [] as { text: string; key: string }[], headOpen: true, took: o.took ?? ((): Took => "delivered"), log: [] as [string, Record<string, unknown>][] };
		const net = (): Net => ({ bases: [{ id: "wA", label: "Alpha", mark: "idle", tower: null, outposts: [], outside: [], tabs: [{ id: "wA:t1", label: "docs", units: at.units.map(unit) }] }] });
		const server = () => {
			const listeners = new Set<(n: Net) => void>(), read = async () => { const n = net(); listeners.forEach((cb) => cb(n)); return n; };
			const lookup = (key: string) => { const u = at.units.find((x) => x.key === key); return u && { key, base: "wA", name: `${key}-name`, role: u.role ?? "main", live: true }; };
			const log = (event: string, facts: Record<string, unknown>) => void at.log.push([event, facts]);
			let round: ReturnType<typeof createRound> | undefined;
			const auto = createAutoMode({ dir: root, now: () => at.now, log, offAgain: () => round?.end("off"), night: (since, until) => round?.morning(since, until) });
			auto.start();
			const asks = startAsks({ slot: { dir: root }, now: () => at.now, watch: () => ({ onRead: (cb) => (listeners.add(cb), () => void listeners.delete(cb)), read, lookup }), rotations: () => at.rotated, log: () => {} });
			stops.push(asks.stop);
			const made = round = createRound({
				dir: root, now: () => at.now, log, auto, asks: () => asks, read, lookup, foreign: () => at.foreign(), loops: (s) => o.loops?.includes(s) ?? false, rotations: () => (at.records++, at.rotated), tellHead: (text: string, key: string) => (at.headOpen && at.head.push({ text, key }), at.headOpen),
				tell: async (to, text, id) => { const s = { to, text, id }; at.sent.push(s); return at.took(s); }, cli: "node '/pkg/dist/server/cli.mjs'", unattended: () => o.unattended ?? false,
			});
			stops.push(made.stop);
			const ask = async (cmd: string, body: Record<string, unknown> = {}): Promise<Reply> => (await made.reply({ cmd, ...body } as Request))!;
			/** The clock moves on in the server's two-second looks. */
			const pass = async (ms: number) => { for (const end = at.now + ms; at.now < end;) { at.now += 2000; await read(); made.tick(); await made.settled(); } };
			return { round: made, auto, asks, ask, pass, read, alert: async (words = "", over: Record<string, unknown> = {}) => { const r = await ask("auto-alert", { words, session: "boss", name: "boss-main", ...over }); r[AFTER]?.(); await made.settled(); return r; } };
		};
		return { at, server, to: (s: string) => at.sent.filter((x) => x.to === s), file: () => JSON.parse(readFileSync(join(root, ROUND_FILE), "utf8")) as Round };
	}
	return { world, root: () => root };
}
/** His answer to one card, as the store takes it. */
export const answered = (s: { asks: { store: ReturnType<typeof startAsks>["store"] } }, r: AskRecord, reply: object, n = 1) => assert.equal(s.asks.store.answer(r.id, { answerId: answerId(n), digest: r.digest, replies: [reply], by: "terminal" }).status, 200);
