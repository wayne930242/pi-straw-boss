import { inside } from "../link/routing.ts";
import { POOL_CAP, type PoolTarget, type PoolWire, type WirePoolItem, wireTask } from "../link/pool.ts";
import { pushItem } from "./away.ts";
import {claimable, type Item, type Links} from "./rule.ts";
import { poolLinks, readItems, readPools, updateItem } from "./store.ts";
import { checkTask } from "./task.ts";

// Posting to a teammate's device (docs/specs/2026-12-02-todo-pool.md §3 "Who may post, and where", §7 `device: "auto"`), under today's trust rules unchanged: the target's policy must trust this computer at
// `dispatch` and a box held by another controller refuses, both judged on the target by code (`targetRefusal`, the checks a worker slip and a hold pass); the home refuses before anything goes what it can see
// itself (`homeRefusal`). An unattended computer posts to its own pool only (boss decision 3). `auto` keeps the item here and pushes it, once nobody here claimed it in 5 minutes, to the first unattended,
// unheld teammate whose fresh capacity row has room for its points.

const MIN = 60_000;
/** An `auto` item waits this long for a claimant here; a box that refused it is not asked again for an hour; a capacity row older than 30 minutes says nothing of room. */
export const AUTO_AFTER_MS = 5 * MIN, REFUSED_SKIP_MS = 60 * MIN, CAP_FRESH_MS = 30 * MIN;
/** The load per core under which a box has room, as the `held-room` notice reads it. */
const LOAD_MAX = 0.7;

/** Why this computer does not push `item` to `target`, or none. */
export function homeRefusal(o: { attended: boolean; self: string; target: PoolTarget; item: Item; teamProject: string | undefined }): string | undefined {
	if (!o.attended) return "an unattended computer posts work to its own pool only: ask its controller with link_wait";
	if (o.item.kind === "standing") return "a standing item stays on the computer it was posted to";
	if (o.target.heldBy && o.target.heldBy !== o.self) return `${o.target.label} (${o.target.short}) is held by another controller: its capacity is that device's`;
	if (!o.target.poolOk) return `not every device of the team takes pool items yet (${POOL_CAP}): an older pi-straw-boss, or one not heard from for 2 hours`;
	if (!o.teamProject || !inside(o.item.project, o.teamProject)) return "the item's project is not in the folder the team binds on this computer";
	try { checkTask(wireTask(o.item.task)); } catch (error) { return `its task would be refused there: ${(error as Error).message}`; } // the check the target makes (review RV-F002)
	return undefined;
}
export { targetRefusal } from "./target.ts";
/** Whether `t`'s fresh capacity row has room for `points`, under its budget and its load. */
export const roomFor = (t: PoolTarget, points: number, now: number) => t.cap !== undefined && now - t.cap.at <= CAP_FRESH_MS && t.cap.budget !== undefined && t.cap.budget - t.cap.points >= points && t.cap.load1 < LOAD_MAX * Math.max(1, t.cap.cores);
/** The box `auto` pushes `it` to: the first unattended teammate that takes pool items, held by none or by this computer, with room, and that did not refuse or send back the item in the last hour. */
export function pickAuto(it: Item, targets: readonly PoolTarget[], self: string, now: number): PoolTarget | undefined {
	const refused = new Set(it.history.flatMap((h) => (h.what === "returned" && h.by && now - h.at < REFUSED_SKIP_MS ? [h.by] : [])));
	return targets.find((t) => !t.attended && t.poolOk && (!t.heldBy || t.heldBy === self) && !refused.has(t.label) && roomFor(t, it.task.points ?? 1, now));
}
/** An `auto` item nobody here took in 5 minutes since it was posted or came back. */
const autoDue = (it: Item, pool:Item[], now: number, link: Links) => it.device?.to === "auto" && claimable(it,pool,now,undefined,link) && it.kind === "once" && !it.claim && !it.from && now - Math.max(it.posted.at,it.until??0, ...it.history.filter((h) => h.what === "returned").map((h) => h.at)) >= AUTO_AFTER_MS;

export interface PlaceDeps {
	stateDir: string; now(): number; log(event: string, facts: Record<string, string | number | boolean>): void;
	/** This computer's device id, and whether it is attended. */ self(): string | undefined; attended(): boolean;
	/** Every teammate (the link holder's `poolTargets`). */ targets(): PoolTarget[];
	/** The folder a team binds on this computer. */ teamProject(team: string): string | undefined;
	send(team: string, device: string, m: PoolWire): Promise<void>;
	/** The items a teammate's last board names (the box's received items, Phase C). */ remote?(team: string, device: string): WirePoolItem[] | undefined;
}
/** The teammate a post names by its id, short id or label, or why none. */
export function targetOf(targets: readonly PoolTarget[], query: string, project: string, teamProject: PlaceDeps["teamProject"]): PoolTarget | { refusal: string } {
	const q = query.trim(), hit = targets.filter((t) => t.device === q || (q.length >= 6 && t.device.startsWith(q)) || t.short === q || t.label === q);
	if (hit.length > 1 && hit.every((t) => t.device === hit[0]!.device)) {
		const matching = hit.filter((t) => { const folder = teamProject(t.team); return folder && inside(project, folder); });
		if (matching.length === 1) return matching[0]!;
		return { refusal: `${JSON.stringify(q)} belongs to teams ${hit.map((t) => t.team).join(", ")}; ${matching.length ? "several bind" : "none binds"} the post's project ${project}` };
	}
	return hit.length === 1 ? hit[0]! : { refusal: hit.length ? `${JSON.stringify(q)} names several teammates: give its id` : `no teammate is named ${JSON.stringify(q)}` };
}
/** The home pushes item `id` to `target`: refused here for what this computer can see, and judged again there. */
export async function placeItem(d: PlaceDeps, key: string, id: string, target: PoolTarget, ask?: string, allow?: (it:Item)=>boolean): Promise<Item> {
	const it = readItems(d.stateDir, key).find((x) => x.id === id), self = d.self();
	if (!it) throw new Error(`No pool item ${id} here`);
	if (!self) throw new Error("This computer's link holder is not running, so nothing was pushed");
	const no = homeRefusal({ attended: d.attended(), self, target, item: it, teamProject: d.teamProject(target.team) });
	if (no) throw new Error(`Not pushed to ${target.label}: ${no}`);
	return pushItem({ stateDir: d.stateDir, key, id, target: { team: target.team, device: target.device, label: target.label }, allow, now: d.now(), send: (team, device, m) => d.send(team, device, m), ...(ask ? { ask } : {}) });
}
/** The server's look (§7): each `auto` item nobody here took in 5 minutes goes to the first box with room. Returns how many went. */
export async function autoLook(d: PlaceDeps): Promise<number> {
	const now = d.now(), self = d.self();
	if (!self || !d.attended()) return 0;
	let n = 0;
	for (const { key } of readPools(d.stateDir)) {const pool=readItems(d.stateDir,key), links=poolLinks(d.stateDir,key); for (const it of pool) {
		if (!autoDue(it, pool,now,links)) continue;
		const to = pickAuto(it, d.targets(), self, now);
		if (!to) continue;
		try { await placeItem(d, key, it.id, to); n++; d.log("pool-auto", { item: it.id, to: to.short }); } catch (error) { d.log("pool-auto-failed", { item: it.id, text: (error as Error).message.slice(0, 200) }); }
	}}
	return n;
}
/** What a box's board says of the items this computer sent it (`sent → box 2 · claimed · worker feat/parser`): kept on the item for the views, written only when it changed. */
export function syncRemote(d: PlaceDeps): void {
	const now = d.now();
	for (const { key } of readPools(d.stateDir)) for (const it of readItems(d.stateDir, key)) {
		const a = it.away, row = it.state === "sent" && a ? d.remote?.(a.team, a.device)?.find((x) => x.item === it.id) : undefined;
		if (!row || (a!.remote?.state === row.state && a!.remote.holder === row.holder && a!.remote.sha === row.sha)) continue;
		try { updateItem(d.stateDir, key, it.id, undefined, (x) => (x.state === "sent" && x.away ? { ...x, away: { ...x.away, remote: { state: row.state, ...(row.holder ? { holder: row.holder } : {}), ...(row.sha ? { sha: row.sha } : {}), at: now } } } : undefined)); } catch { /* busy: the next minute */ }
	}
}
