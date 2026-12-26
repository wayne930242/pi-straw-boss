import type { Mark } from "../src/netdata.ts";
import type { Base, Net, Unit } from "../src/contracts/snapshot.ts";
import type { HistoryEvent, Who } from "./chat.ts";
import { HEAD_KEY } from "../src/headkey.ts";
import type { NetRoute } from "./router.ts";

// What the focus views draw from. views.ts owns the one Scene and is its only writer; the views (workspace, session, dossier, location bar) are
// handed it read-only and draw whatever it holds when views.ts calls them.

export interface Scene { route: NetRoute; net?: Net; cards: Record<string, string>; info?: HistoryEvent; model?: string; ctx?: number }
export const wsOf = (scene: Readonly<Scene>) => ("ws" in scene.route ? scene.route.ws : "");

export type Found = { u: Who & { subs: Unit[]; commandHolder?: string }; base: Base; squad?: string; launcher?: Unit };

/** The head tower as the comms read a tower: a stand-in base (the net has none for it: no +Main, no Quit tower) with a tower unit whose buttons are `api/head/…` (towermodel.ts `towerRoute`). */
const headFound = (net: Net | undefined, key: string): Found | undefined => {
	const head = net?.head;
	return head?.key === key ? { u: { key, name: head.name, role: "tower", head: true, commandHolder: head.command ?? undefined, mark: head.mark, control: true, queued: head.queued, service: head.service, subs: [] }, base: { id: HEAD_KEY, label: head.name, mark: head.mark, tower: null, tabs: [], outposts: [], outside: [] } } : undefined;
};
/** A unit of a remote base two of a box's sessions show: its base as the session that shows the unit sees it (`box.units`, net.ts), so `can(base, …)` answers for that session. */
const owned = (hit: Found | undefined, key: string): Found | undefined => {
	const own = hit?.base.box?.units?.[key];
	return hit && own ? { ...hit, base: { ...hit.base, box: { ...hit.base.box!, state: own.state, scope: own.scope, can: own.can } } } : hit;
};
export function locate(net: Net | undefined, key: string): Found | undefined {
	return owned(find(net, key), key);
}
function find(net: Net | undefined, key: string): Found | undefined {
	const head = headFound(net, key);
	if (head) return head;
	for (const base of net?.bases ?? []) {
		if (base.tower?.key === key) return { u: { key, name: base.tower.name, role: "tower", mark: base.tower.mark, control: base.tower.control, pending: base.tower.pending, queued: base.tower.queued, monitors: base.tower.monitors, service: base.tower.service, docs: base.tower.docs, docsCut: base.tower.docsCut, subs: base.tower.subs }, base };
		for (const [squad, units] of [...base.tabs.map((t) => [t.label, t.units] as const), [undefined, base.outside] as const, [undefined, base.tower?.subs ?? []] as const])
			for (const u of units) {
				if (u.key === key) return { u, base, squad };
				const sub = u.subs.find((s) => s.key === key);
				if (sub) return { u: sub, base, squad, launcher: u };
			}
	}
}

/** The base whose tower the found unit is: the one base a main can be opened in from its comms, else nothing. */
export const towerBase = (hit: Found | undefined): Base | undefined => (hit?.u.role === "tower" && hit.base.tower?.key === hit.u.key ? hit.base : undefined);

/**
 * Whether a unit's channel is closed: its session left the net (`state`), or it is a finished subagent that no pane runs pi for any more. A finished
 * subagent whose pi still runs (an interactive one, not auto-exited) keeps its channel, and so does a unit that is not finished.
 */
export const closed = (u: { control?: boolean; ended?: boolean } | undefined, state?: string) => (state ? state !== "live" : !u) || Boolean(u?.ended && !u.control);

/** What the comms header says of the channel: `readonly` for an ally run (a teammate's message drives it, so the comms there are read and never written to), else open or closed as `closed` decides; `closedWord` tells a left session from one never listed. */
export function channelOf(u: { control?: boolean; ended?: boolean } | undefined, state: string | undefined, ally: boolean): "live" | "readonly" | "closed" | "none" {
	if (ally) return "readonly";
	return !closed(u, state) ? "live" : state === "recent" || u?.ended ? "closed" : "none";
}

/** The unit a session route is about, as the net describes it, else as the history's header does: the same facts the comms header and the dossier both show. */
export function subject(scene: Readonly<Scene>) {
	if (scene.route.view !== "session") return;
	const key = scene.route.key, hit = locate(scene.net, key), u = hit?.u;
	return { key, hit, u, mk: u?.mark ?? ("unknown" as Mark), state: scene.info?.state, name: u?.name ?? scene.info?.name ?? key };
}
export type Subject = NonNullable<ReturnType<typeof subject>>;
