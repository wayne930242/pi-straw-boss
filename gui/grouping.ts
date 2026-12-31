import type { Net } from "../src/contracts/snapshot.ts";
import type { Duty } from "../src/duty.ts";
import type { Monitor } from "../src/monitors.ts";
import type { Mark } from "../src/netdata.ts";
import type { Rest } from "../src/rest.ts";
import type { TodoSum } from "../src/todo.ts";
import { noun } from "./nouns.ts";
import { m } from "./sentences.ts";

// The net as a list of rows, grouped as the map groups it: what the phone's drawer (drawer.ts) and ADE's list (adelist.ts) are both drawn from.

export interface Row { id: string; key: string; ws: string; name: string; role: string; duty?: Duty; mark: Mark; note?: string; ended: boolean; /** When its run ended, and when it took its present state. */ endedAt?: number; since?: number; /** Why it rests, and the monitors that go on meanwhile (aderest.ts). */ rest?: Rest; monitors?: Monitor[]; /** What is left on its list. */ todo?: TodoSum; sub: boolean; control: boolean }
export interface Group { id: string; label?: string; rows: Row[] }
export interface Section { id: string; label: string; mark: Mark; groups: Group[] }
type Who = { key: string; name: string; role: string; duty?: Duty; mark: Mark; note?: string; ended?: boolean; endedAt?: number; since?: number; rest?: Rest; monitors?: Monitor[]; todo?: TodoSum; control?: boolean; subs: Who[] };

const rows = (ws: string, units: Who[]): Row[] => units.flatMap((u) => [u, ...u.subs.map((c) => ({ ...c, sub: true }))].map((x): Row => ({ id: x.key, key: x.key, ws, name: x.name, role: x.role, duty: x.duty, mark: x.mark, note: x.note, ended: Boolean(x.ended), endedAt: x.endedAt, since: x.since, rest: x.rest, monitors: x.monitors, todo: x.todo, sub: "sub" in x, control: Boolean(x.control) })));
/** Every unit of every base, in the map's groups: the tower with its subagents, each tab's units with theirs, then the units outside the net. A base with nothing in it is left out. */
export function groupUnits(net: Net): Section[] {
	return net.bases.flatMap((b) => {
		const groups: Group[] = [
			{ id: "tower", rows: b.tower ? rows(b.id, [{ ...b.tower, role: "tower" }]) : [] },
			...b.tabs.map((t) => ({ id: t.id, label: m.tab_label({ label: t.label }), rows: rows(b.id, t.units) })),
			{ id: "outside", label: noun("outside_net"), rows: rows(b.id, b.outside) },
		].filter((g) => g.rows.length);
		return groups.length ? [{ id: b.id, label: b.label, mark: b.mark, groups }] : [];
	});
}
/** A group's rows with each subagent under the unit before it, as the map hangs them. */
export const nest = (list: Row[]) => list.reduce<(Row & { subs: Row[] })[]>((out, r) => (r.sub ? out.at(-1)?.subs.push(r) : out.push({ ...r, subs: [] }), out), []);
