import { readFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { heirsDir } from "../carry.ts";
import type { Agents } from "../net.ts";
import { heirMarks } from "../ownersources.ts";
import { handovers } from "../peertargets.ts";
import { roleFiles, rolesDir } from "../roles.ts";
import { writeDurable } from "./towerstore.ts";

// Which sessions are one agent (docs/specs/2026-12-24-ade.md, "3. Agent as the unit"). An agent's id is the id of its first session. A session that a rotation or a handover opened continues the agent of the one before it, which names it
// in its role record (`handedOver`), or in its heir mark while a handover is under way. Nothing else links two sessions: after /new, /resume, /fork, /clone or an adoption there is another agent.
// `agents.json` in the state folder keeps the links of the role records, which go after 14 days of rest. Only the primary server writes it, only here, and only when something changed. A session it does not hold is its own agent, so a lost
// file costs the ids of older handovers and nothing else. A link that only a heir mark tells is not written: a handover that is called off takes it back.

const DAY = 86_400_000, KEEP_MS = 14 * DAY, HOUR = 3_600_000;
/** A folder changed this lately is read again: its time may be too coarse to show a second change right after. */
const FRESH_MS = 2000;
interface Line { agent: string; from: string; seen: number }

const isLine = (v: unknown): v is Line => typeof v === "object" && v !== null && typeof (v as Line).agent === "string" && typeof (v as Line).from === "string" && Number.isFinite((v as Line).seen);
function load(file: string): Map<string, Line> {
	try {
		const { v, sessions } = JSON.parse(readFileSync(file, "utf8")) as { v?: unknown; sessions?: Record<string, unknown> };
		return new Map(v === 1 ? Object.entries(sessions ?? {}).flatMap(([id, line]) => (isLine(line) ? [[id, line] as const] : [])) : []);
	} catch {
		return new Map(); // missing, cut or not ours: the role records give what they still hold
	}
}

export interface AgentsDeps { stateDir: string; /** The server of the default Herdr; another one keeps its links in memory. */ primary: boolean; now?(): number; log?(event: string, facts: Record<string, string>): void }
export function createAgents({ stateDir, primary, now = Date.now, log }: AgentsDeps): Agents {
	const file = join(stateDir, "agents.json"), lines = primary ? load(file) : new Map<string, Line>(), began = now();
	let told = new Map<string, string>(), marked = new Map<string, string>(), live: ReadonlySet<string> = new Set(), sign = "", dirty = false, failed = false; // told, marked: by successor, the session a role record or a heir mark says it came from
	const before = (id: string) => lines.get(id)?.from ?? told.get(id) ?? marked.get(id);
	/** The sessions before `id`, the nearest first. */
	function* line(id: string) {
		for (let seen = new Set([id]), at = before(id); at !== undefined && !seen.has(at); at = before(at)) (seen.add(at), yield at);
	}
	const agentOf = (id: string) => {
		let at = id;
		for (const next of [id, ...line(id)]) {
			const known = lines.get((at = next));
			if (known) return known.agent;
		}
		return at;
	};
	/** Reads who came after whom, only when one of the two folders changed. */
	async function read() {
		const [roles, heirs] = await Promise.all([rolesDir(stateDir), heirsDir(stateDir)].map((dir) => stat(dir).then((s) => s.mtimeMs, () => 0)));
		const next = `${roles}:${heirs}`;
		if (next === sign && [roles, heirs].every((at) => Math.abs(Date.now() - at!) > FRESH_MS)) return;
		sign = next;
		// A fork copies its parent's entry of the handover, so two records can name one successor, and nothing tells which of them handed over: no link then, rather than a wrong one.
		const back = (links: Map<string, string>) => {
			const all = [...links], named = new Map<string, number>();
			for (const [, to] of all) named.set(to, (named.get(to) ?? 0) + 1);
			return new Map(all.flatMap(([from, to]) => (named.get(to) === 1 ? [[to, from] as const] : [])));
		};
		marked = back(await heirMarks(stateDir)); // before the records: a handover writes its record, then clears its mark
		told = back(handovers(stateDir, await roleFiles(stateDir)));
	}
	function save() {
		dirty = false;
		if (!primary) return;
		try {
			writeDurable(file, { v: 1, sessions: Object.fromEntries(lines) });
			failed = false;
		} catch (error) {
			dirty = true; // tried again at the next reading
			if (!failed) log?.("error", { code: "agents", text: `agents.json could not be written: ${(error as Error).message}`.slice(0, 200) });
			failed = true;
		}
	}
	return {
		async look(ids) {
			live = ids;
			await read();
			const at = now();
			for (const id of live) for (const next of [id, ...line(id)].reverse()) {
				const from = told.get(next);
				if (from === undefined || lines.has(next)) continue;
				const agent = agentOf(from);
				for (const l of lines.values()) if (l.agent === next) l.agent = agent; // `next` was the first of a line until its own predecessor was known
				lines.set(next, { agent, from, seen: at });
				dirty = true;
			}
			for (const [id, l] of lines) {
				if (!live.has(id) && at - l.seen > KEEP_MS && Math.abs(at - began) > HOUR) dirty = lines.delete(id); // not in the first hour: after a long pause Herdr's panes may still be coming back
				else if (live.has(id) ? Math.abs(at - l.seen) >= DAY : l.seen - at >= DAY) (l.seen = at), (dirty = true); // once a day; a time ahead of a clock that was turned back starts over
			}
			if (dirty) save();
		},
		of(id) {
			const from = [...line(id)];
			return from.length ? { agent: agentOf(id), from: from.find((x) => live.has(x)) ?? from[0]! } : {};
		},
		heir(id) {
			const after = [...live].map((x) => [x, [...line(x)].indexOf(id)] as const).filter(([, n]) => n >= 0);
			return after.sort((a, b) => b[1] - a[1])[0]?.[0];
		},
	};
}
