import { readFileSync } from "node:fs";
import { holdsFor, lineageHead } from "./lineage.ts";
import { claimBlock, isScript, type Item } from "./rule.ts";
import { claimFile, holderName, poolLinks, readItems, readPools } from "./store.ts";

/** The uids an item's work went under, the newest claim's first: a list that had the item before got its copy under a new one. */
export function uidsOf(stateDir: string, key: string, it: Item): string[] {
	const uids: unknown[] = [it.claim?.uid];
	for (let n = it.claims ?? 0; n > 0; n--) try { uids.push(JSON.parse(readFileSync(claimFile(stateDir, key, it.id, n), "utf8")).tasks[0].uid); } catch { /* swept, or a claim without a file */ }
	return [...new Set([...uids, it.task.uid])].filter((u): u is string => typeof u === "string");
}
const call = (tool: string, args: object) => `${tool} ${JSON.stringify({ ...args, message: "…" })}`, TOWER = call("call_tower", { why: "blocked", reply: false });
/** Nobody else hears that this car came back: its reader is asked to tell who has the work, or the tower, which places what nobody live holds. */
const carBack = (to?: string) => (to ? `. Tell ${to} that this car came back: ${call("call_peer", { to: "main", of: to })}. If it is gone, tell the tower: ${TOWER}` : `. Tell the tower that this car came back: ${TOWER}`);
/**
 * What `session`, whose todo came back with its car, has to know of the todo's pool item before it reworks it; nothing when the copy is that session's to work on. Each state of the item with each reader is a case of
 * tests/pool-stray.test.ts, which also makes the call the words name. `copy`: its list has the todo still. `car`: a car came back, of which somebody has to hear. A ticket's record says nothing unless it was dropped (docs/specs/2026-12-23-car-settle.md, "Work whose holder has left").
 */
export function strayWord(stateDir: string, uid: string, session: string, now: number, copy = true, car = true): string | undefined {
	const passOn = (to?: string) => (car ? carBack(to) : "");
	for (const { key } of readPools(stateDir)) {
		const items = readItems(stateDir, key);
		for (const it of items) {
			const uids = uidsOf(stateDir, key, it);
			if (!uids.includes(uid)) continue;
			const name = `its pool item ${it.id}`, leave = `do not rework it${copy ? ", and delete this copy" : ""}`, why = it.history.findLast((h) => h.what === "dropped")?.why;
			if (it.state === "dropped") return `${name} was dropped${why ? ` (${why})` : ""}: ${leave}`;
			if (it.source) continue;
			if (it.state === "sent" || it.state === "sending") return `${name} is with device ${it.away?.label ?? "of a teammate"} now: ${leave}${passOn()}`;
			const open = it.state === "open" && it.last?.outcome !== "done", ended = it.state !== "claimed", by = open ? undefined : ended ? it.last?.by : (it.claim?.by ?? holderName(it));
			const head = lineageHead(stateDir, session), mine = by !== undefined && holdsFor(stateDir, by, head);
			// The list of a session that handed over may still be imported: nothing is deleted there.
			if (head !== session && (open || mine)) return `your work went on to ${head}: leave the rework of pool item ${it.id} to that session${passOn(head)}`;
			if (mine && uid === uids[0]) continue;
			if (mine) return ended ? `you finished ${name} in a newer copy: ${leave}` : `you hold ${name} in a newer copy: do the rework there${copy ? ", and delete this one" : ""}`;
			// One that finished it may be gone, and a done item comes up nowhere again: the tower is told.
			if (!open) return `${name} ${ended ? `was finished by ${by ?? "another"}` : `is with ${by} now`}: ${leave}${passOn(ended || !it.claim || isScript(it.claim.by) ? undefined : lineageHead(stateDir, it.claim.by))}`;
			// A dispatched or directed item is taken under the session it was offered to.
			const to = [it.for?.session, ...(it.dispatch?.offers ?? []).map((o) => o.to)].find((s) => s !== undefined && holdsFor(stateDir, s, session)) ?? session;
			if (!it.from?.worker && claimBlock(it, items, now, to, poolLinks(stateDir, key)) === undefined) return `${name} is on offer${it.last ? " again" : ""}: rework it only once pool ${JSON.stringify({ action: "claim", item: it.id })} gives it to you, in the copy you get then${copy ? ", and delete this one" : ""}`;
			return `${name} is ${it.dispatch ? "with its tower again, which places it" : "open again, but not yours to claim now"}: ${leave}${passOn()}`;
		}
	}
	return undefined;
}
