import { randomUUID } from "node:crypto";
import { readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

export type Attention = "active" | "clear" | "unknown";
export const SOURCES = ["boss-waits", "owner-dialogs", "run-dialogs", "link-dialogs"] as const;
const SCOPE = SOURCES.join(","), FRESH_MS = 60_000;
const file = (dir: string) => join(dir, "attention.json");
const snapshot = (state: Attention, at: number) => ({ v: 1 as const, state, computedAt: new Date(at).toISOString(), scope: SCOPE, freshForMs: FRESH_MS });

export async function sweepAttention(dir: string): Promise<void> {
	const entries = await readdir(dir, { withFileTypes: true });
	await Promise.all(entries.filter(e => e.isFile() && /^attention\.json\..+\.tmp$/.test(e.name)).map(e => unlink(join(dir, e.name))));
}

export async function writeAttention(dir: string, state: Attention, at: number): Promise<void> {
	const dst = file(dir), tmp = `${dst}.${randomUUID()}.tmp`;
	try {
		await writeFile(tmp, `${JSON.stringify(snapshot(state, at))}\n`, { mode: 0o600, flag: "wx" });
		await rename(tmp, dst);
	} finally { await unlink(tmp).catch(() => {}); }
}

/** No record, secret, socket or start. Reconstruct the public shape; never echo arbitrary file contents. */
export async function readAttention(dir: string, now = Date.now) {
	try {
		const r = JSON.parse(await readFile(file(dir), "utf8")), at = Date.parse(r.computedAt), age = now() - at;
		if (r.v === 1 && r.scope === SCOPE && r.freshForMs === FRESH_MS && Number.isFinite(at) && new Date(at).toISOString() === r.computedAt && ["active", "clear", "unknown"].includes(r.state)) {
			return snapshot(age >= 0 && age <= FRESH_MS ? r.state : "unknown", at);
		}
	} catch { /* Missing, malformed or unreadable is never clear. */ }
	return snapshot("unknown", now());
}
