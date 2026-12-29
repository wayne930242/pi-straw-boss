import type { Base, Net } from "../src/contracts/snapshot.ts";
import type { Line } from "./adelist.ts";
import { sessionOf } from "./agent.ts";
import { can, type Can } from "./boxmodel.ts";
import { h } from "./dom.ts";
import { noun } from "./nouns.ts";
import { aimTower, aimUnit } from "./quit.ts";
import { locate } from "./scene.ts";
import { m } from "./sentences.ts";

// What the menu on a row of ADE's list offers (docs/specs/2026-12-24-ade.md §4): only acts the page has already, and one that is not allowed now is left out, by the rule that hides it elsewhere (quit.ts, boxmodel.ts, the header's own Terminal and facts).

export type Do = "talk" | "term" | "info" | "open" | "copy" | "fold" | "add" | "wake" | "quit" | "dismiss" | "shut";
export interface RowAct { do: Do; say: string; /** What quit.ts acts on. */ data?: Record<string, string | undefined>; /** Where 新增 agent opens one. */ base?: Base; /** The session whose terminal it is. */ key?: string; /** 立即喚醒, as the foot's button does it. */ press?(): void }
/** What a put away one's foot offers now (adeaway.ts `wakeAct`, a part of the session view). */
export type Wake = (session: string) => { say: string; press(): void } | undefined;

/** The terminals where nothing runs: of the project `id`, or the one of that id. */
export const idles = (net: Net, id: string) => (net.plain ?? []).flatMap((p) => (p.idle && (p.ws === id || p.id === id) ? p.id : []));

/** Every act of `given` is still there, for the same session. */
export const holds = (given: RowAct[], now: RowAct[]) => given.every((a) => now.some((b) => b.do === a.do && b.key === a.key && b.data?.key === a.data?.key));
export function actsOf(net: Net, line: Line, away: Wake): RowAct[] {
	const act = (what: Do, say: string, more: Partial<RowAct> = {}): RowAct => ({ do: what, say, ...more }), id = line.id.slice(2);
	const fold = line.fold ? [act("fold", (line.fold === "open" ? m.ade_collapse : m.ade_expand)())] : [], copy = act("copy", m.ade_copy_name()), n = idles(net, id).length, all = n > 1 ? [act("shut", m.ade_shut_all({ n }))] : [];
	if (line.kind === "project" || line.kind === "plains") {
		if (!line.id.startsWith("p:")) return [...fold, ...all];
		const base = net.bases.find((b) => b.id === id);
		return base ? [...(base.box ? [] : [act("add", m.ade_new(), { base })]), ...fold, copy, ...all] : [];
	}
	if (line.kind === "plain") return net.plain?.some((p) => p.id === id) ? [act("open", m.ade_open()), copy, ...(n ? [act("shut", m.close())] : [])] : [];
	if (line.kind !== "agent") return [];
	const talk = act("talk", m.direct_open());
	if (line.id.startsWith("z:")) {
		const asleep = net.away;
		if (!asleep || ![...asleep.needs, ...asleep.rows, ...asleep.closed].some((p) => p.session === id)) return [];
		const wake = away(id);
		return wake ? [talk, copy, act("wake", wake.say, wake)] : [talk, copy];
	}
	const head = line.id === "head", key = head ? net.head?.key : line.route?.view === "session" ? line.route.key : sessionOf(id)?.key, hit = key ? locate(net, key) : undefined;
	if (!hit) return [];
	const exists = head && net.head!.state !== "absent", terminal = head ? exists : hit.u.control && hit.u.role !== "subagent";
	// The head has no facts, and its own Close; any other is quit or dismissed by the rule of the map's button (quit.ts).
	const quit = h("button", null), allowed = (what: Can) => can(hit.base, what);
	quit.dataset.close = "unit";
	if (!head) hit.u.role === "tower" && hit.base.tower?.key === hit.u.key ? aimTower(quit, hit.base.tower, allowed) : aimUnit(quit, hit.u, allowed);
	const end = head ? (exists ? [act("quit", m.head_close(), { data: { close: "head", name: noun("head_tower") } })] : [])
		: quit.hidden ? [] : [quit.dataset.close === "dismiss" ? act("dismiss", m.dismiss(), { data: { ...quit.dataset } }) : act("quit", m.ade_quit(), { data: { ...quit.dataset } })];
	return [talk, ...(terminal ? [act("term", m.terminal(), { key })] : []), ...(head ? [] : [act("info", m.ade_info())]), copy, ...fold, ...end];
}
