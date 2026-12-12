import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { slotOf } from "../server/record.ts";
import type { OwnerRecord } from "../server/procs.ts";
import type { Owed } from "../owed.ts";
import { dropped, type Dropped } from "./closure.ts";

/** Signal zero only; a reused pid keeps the ask for the broker check. An inaccessible pid is not an exit. */
function exited(pid: number): boolean {
	try { process.kill(pid, 0); return false; } catch (e) { return (e as NodeJS.ErrnoException).code === "ESRCH"; }
}

/** Once at the reminder boundary, not on tool calls. pi-intercom writes a scoped record before delivering a native ask, unlinks it on close/cancel, and gives it its actual expiry.
 * No directory (older intercom), unreadable or malformed state: unknown, not closed. Ordinary sb requests never have broker ask records. */
export async function sweepOwed(items: readonly Owed[], me: string, env: NodeJS.ProcessEnv, stateDir: string, now: number): Promise<Dropped[]> {
	const drops: Dropped[] = [], pending: Owed[] = [];
	let owners: OwnerRecord[] = [];
	if (items.some(o => o.senderPid)) try {
		const registry = JSON.parse(await readFile(join(slotOf(stateDir, env).dir, "procs", "owners.json"), "utf8"));
		if (registry?.v === 1 && Array.isArray(registry.owners)) owners = registry.owners.filter((r: OwnerRecord) => Number.isFinite(r?.helloAt) && Number.isFinite(r.ended?.at));
	} catch { /* unknown: the independent pid and broker evidence still count */ }
	for (const o of items) {
		if (o.senderPid && (exited(o.senderPid) || owners.some(r => r.pid === o.senderPid && r.helloAt <= o.at && r.ended!.at >= o.at))) drops.push(dropped(o, "asker ended"));
		else if (o.native) pending.push(o);
	}
	if (!pending.length) return drops;
	const dir = join(env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent"), "intercom", "pending-asks"), scope = env.PI_INTERCOM_SCOPE_ID?.trim();
	const prefix = scope ? `${createHash("sha256").update(scope).digest("hex")}-` : "";
	let names: Set<string>;
	try { names = new Set(await readdir(dir)); } catch { return drops; }
	for (const o of pending) {
		try {
			const name = `${prefix}${encodeURIComponent(o.id)}.json`;
			if (!names.has(name)) { drops.push(dropped(o, "not pending")); continue; }
			const r = JSON.parse(await readFile(join(dir, name), "utf8"));
			if (r?.messageId === o.id && r.asker?.sessionId === o.from.id && r.target?.sessionId === me && Number.isFinite(r.expiresAt) && now > r.expiresAt) drops.push(dropped(o, "expired"));
		} catch { /* raced an unlink, or could not read it: check next turn */ }
	}
	return drops;
}
