import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {startRefusal} from './night.ts';
import { heldHere } from "../hold.ts";
import { readEffectiveConfig, readPolicy } from "../link/policy.ts";
import { replayEncoded } from "../link/roster.ts";
import { LinkStore } from "../link/store.ts";
import type { updateItem } from "./store.ts";
import { type Item, type From, withHistory } from "./rule.ts";

const HOLD = 'this computer is held by another controller';
/** Capacity holds govern admission, not a give that already has a claimant. */
export const heldRefusal=(reason:string|undefined)=>reason===HOLD||reason?.startsWith(`${HOLD}:`)===true;
export function targetRefusal(m: { from: string; fromLabel: string; fromAttended: boolean | undefined; level: string }, heldBy: string | undefined): string | undefined {
	if (m.fromAttended === undefined) return "the sender is not in this team's current roster";
	if (!m.fromAttended) return "a box posts no work to another device: pool items come from an attended controller";
	if (m.level !== "dispatch") return `this computer trusts ${m.fromLabel} at ${m.level}; a pool item needs dispatch`;
	return startRefusal({now:0,held:!!heldBy&&heldBy!==m.from});
}

/** `absent` only on a verified roster; an unreadable roster cannot end a delivery retry. */
export function rosterSender(dir: string, f: From): boolean | "absent" | undefined {
	const link = join(dir, "link");
	try {
		const self = readFileSync(join(link, "device.id"), "utf8").trim(), tf = new LinkStore(link).readTeam(f.team);
		const roster = replayEncoded(Buffer.from(f.team, "hex"), tf.entries.map(e => Buffer.from(e, "base64url")));
		if (roster.ok && roster.value.members.has(self)) return roster.value.members.get(f.device)?.attended ?? "absent";
	} catch { /* No verified roster, no work. */ }
	return undefined;
}

export function receivedRefusal(dir: string, f: From, now: number, policyPath?: string): string | undefined {
	const sender = rosterSender(dir, f), attended = typeof sender === "boolean" ? sender : undefined;
	const home = homedir(), dirs = { home, agentDir: process.env.PI_CODING_AGENT_DIR ?? join(home, ".pi", "agent") };
	return targetRefusal({ from: f.device, fromLabel: f.label, fromAttended: attended, level: readEffectiveConfig(readPolicy({ ...dirs, ...(policyPath ? { path: policyPath } : {}) }), dir, dirs).trust.get(f.device) ?? "none" }, heldHere(dir, now)?.device);
}

export type ReceivedCheck = typeof receivedRefusal;
const rejected = (it: Item, now: number, why: string): Item => ({ ...it, state: "dropped", history: withHistory(it, { at: now, what: "refused", why }) });

/** Before the watch offers a received item, reject the same push under its lock if authorization has changed. The box reports the dropped copy on its minute. */
export function mayOfferReceived(update: typeof updateItem, dir: string, key: string, it: Item, now: number, check: ReceivedCheck = receivedRefusal): boolean {
	if (!it.from) return true;
	const why = check(dir, it.from, now);
	if (!why) return true;
	update(dir, key, it.id, undefined, x => x.state === "open" && x.from?.pushId === it.from!.pushId ? rejected(x, now, why) : undefined);
	return false;
}

export function refuseClaim(dir: string, it: Item, now: number, check: ReceivedCheck = receivedRefusal, write: (next: Item) => void): string | undefined {
	const why = it.from && check(dir, it.from, now);
	// Refuse the claim, but leave a give for giveTick to recheck and report home.
	if (why && !it.from?.give) write(rejected(it, now, why));
	return why;
}
