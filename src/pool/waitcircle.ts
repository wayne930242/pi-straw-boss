import type { MainCap } from '../capacity.ts';
import type { Item } from './rule.ts';
import { itemWaits } from './waits.ts';

// Waits that close a circle never end (docs/specs/2026-12-29-wait-links.md, "Circles"). The graph is what every main's capacity file says of its open todos, with the pool's items and the cars whose todo is known. A todo needs all it
// waits for, so one link in a circle holds it, whatever its other links do. Pure.

/** `parked`: a main sb put away, whose waits stand though it is closed, and the items it posted. */
export type GraphCap = MainCap & { parked?: true };
export interface CircleNode { key: string; uid?: string; parked?: true; session?: string; id?: number; item?: string; until?: number }
interface Edge { to: string; /** The link, for a wait; none for a `blockedBy`. */ link?: string; since?: number }
export interface Graph { nodes: Map<string, CircleNode>; edges: Map<string, Edge[]> }
export interface Circle { nodes: CircleNode[]; /** The node whose wait closed it: the one that cuts it. */ cut: CircleNode; link?: string }

const numbered = (session: string, id: number) => `${session}#${id}`;

/** `carTodo`: the uid of the todo that a car which came back needs again, by the head a link names. `heir`: the main that has a session's work now, for the poster of an item. */
export function waitGraph(caps: readonly GraphCap[], items: readonly Item[], carTodo: (head: string) => string | undefined = () => undefined, heir: (session: string) => string = (s) => s): Graph {
	const nodes = new Map<string, CircleNode>(), edges = new Map<string, Edge[]>(), byUid = new Map<string, string>();
	const add = (from: string, edge: Edge) => { const list = edges.get(from); if (list) list.push(edge); else edges.set(from, [edge]); };
	for (const c of caps) for (const t of [...(c.waitTodos ?? []), ...(c.waits ?? [])]) {
		const key = numbered(c.session, t.id);
		if (!nodes.has(key)) nodes.set(key, { key, session: c.session, id: t.id, ...(t.uid && { uid: t.uid }), ...(c.parked && { parked: true as const }) });
		if (t.uid) byUid.set(t.uid, key);
	}
	// An item's wait is its poster's to change, so it sleeps with its poster.
	const asleep = new Set(caps.flatMap((c) => (c.parked ? [c.session] : []))), sleeps = (by: string) => asleep.size > 0 && by.startsWith('session:') && asleep.has(heir(by.slice(8)));
	for (const it of items) if (it.state === 'open' || it.state === 'claimed') nodes.set(`item:${it.id}`, { key: `item:${it.id}`, item: it.id, ...(sleeps(it.posted.by) && { parked: true as const }), ...(it.until !== undefined && { until: it.until }) });
	/** The todo or item a link stands for, when it is open here. */
	const target = (link: string): string | undefined => {
		const ref = link.slice(link.indexOf(':') + 1);
		if (link.startsWith('todo:')) {
			if (!ref.includes('#')) { const moved = items.find((it) => it.movedUid === ref && (it.state === 'open' || it.state === 'claimed')); return moved ? `item:${moved.id}` : byUid.get(ref); }
			const [prefix, id] = ref.split('#'), of = caps.filter((c) => c.session.slice(0, 8) === prefix), key = of.length === 1 ? numbered(of[0]!.session, Number(id)) : '';
			return nodes.has(key) ? key : undefined;
		}
		if (link.startsWith('item:')) return nodes.has(link) ? link : undefined;
		if (link.startsWith('ticket:')) { const it = items.filter((x) => x.source?.id === ref && nodes.has(`item:${x.id}`)); return it.length === 1 ? `item:${it[0]!.id}` : undefined; }
		// A car on its way lands without its todo, open or not. One that came back lands when that todo sends it again.
		if (link.startsWith('car:')) { const uid = carTodo(ref); return uid ? byUid.get(uid) : undefined; }
		return undefined;
	};
	for (const c of caps) {
		for (const w of c.waits ?? []) {
			const from = numbered(c.session, w.id);
			if (w.until !== undefined) nodes.get(from)!.until = w.until;
			// A todo that waits for its own car was told already that it came back, and one that waits for its own ticket waits for the tracker to close it.
			const own = (to: string, link: string) => (link.startsWith('car:') && to === from) || (link.startsWith('ticket:') && w.uid !== undefined && items.some((it) => it.claim?.uid === w.uid && to === `item:${it.id}`));
			if (!w.inferred) for (const link of w.links) { const to = target(link); if (to && !own(to, link)) add(from, { to, link, since: w.since?.[link] ?? 0 }); }
		}
		for (const b of c.blocks ?? []) for (const id of b.on) add(numbered(c.session, b.id), { to: numbered(c.session, id) });
	}
	for (const it of items) if (nodes.has(`item:${it.id}`)) {
		// A held item ends with its holder's todo, which carries the item's waits.
		const held = it.state === 'claimed' && it.claim?.uid ? byUid.get(it.claim.uid) : undefined;
		if (held) add(`item:${it.id}`, { to: held });
		else for (const link of itemWaits(it)) { const to = target(link); if (to) add(`item:${it.id}`, { to, link, since: it.waitSince?.[link] ?? 0 }); }
	}
	return { nodes, edges };
}

/** The shortest circle through `start`, if there is one; with `by`, one that leaves it by such an edge. */
export function circleThrough(g: Graph, start: string, by: (to: string) => boolean = () => true): Circle | undefined {
	const back = new Map<string, { from: string; edge: Edge }>(), queue = [start];
	for (let at = queue.shift(); at !== undefined; at = queue.shift()) for (const edge of g.edges.get(at) ?? []) {
		if (at === start && !by(edge.to)) continue;
		if (edge.to === start) {
			const steps: { from: string; edge: Edge }[] = [{ from: at, edge }];
			for (let node = at; node !== start; node = back.get(node)!.from) steps.unshift(back.get(node)!);
			return circleOf(g, steps);
		}
		if (!back.has(edge.to) && g.nodes.has(edge.to)) { back.set(edge.to, { from: at, edge }); queue.push(edge.to); }
	}
	return undefined;
}
/** The fixed rule for who cuts: of the mains that are awake, the one whose wait was set last, since that one closed the circle; of two set together, the later key. Every main reads the same answer from it. A main put away cuts
 * only when all are, since it does nothing before it is woken. */
function circleOf(g: Graph, steps: { from: string; edge: Edge }[]): Circle {
	const links = steps.filter((s) => s.edge.link !== undefined), awake = links.filter((s) => !g.nodes.get(s.from)!.parked);
	const last = (awake.length ? awake : links).sort((a, b) => b.edge.since! - a.edge.since! || (a.from < b.from ? 1 : -1))[0] ?? steps.at(-1)!;
	return { nodes: steps.map((s) => g.nodes.get(s.from)!), cut: g.nodes.get(last.from)!, ...(last.edge.link && { link: last.edge.link }) };
}
/** Every circle once, no todo in two of them: once the first is cut, the next look finds the other. */
export function circles(g: Graph): Circle[] {
	const seen = new Set<string>(), out: Circle[] = [];
	for (const key of [...g.edges.keys()].sort()) {
		if (seen.has(key)) continue;
		const c = circleThrough(g, key);
		if (!c || c.nodes.some((n) => seen.has(n.key))) continue;
		for (const n of c.nodes) seen.add(n.key);
		out.push(c);
	}
	return out;
}
/** `#3 of 01a2b1d5 → item p_… → #3 of 01a2b1d5`, from `me` when it is one of them. */
export function circleText(c: Circle, me?: string): string {
	const at = Math.max(0, c.nodes.findIndex((n) => n.session === me)), order = [...c.nodes.slice(at), ...c.nodes.slice(0, at)];
	const name = (n: CircleNode) => (n.item ? `pool item ${n.item}` : n.session === me ? `your #${n.id}` : `#${n.id} of main ${n.session!.slice(0, 8)}${n.parked ? ' (parked)' : ''}`);
	return [...order, order[0]!].map(name).join(' → ');
}
