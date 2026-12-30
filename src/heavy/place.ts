import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The monitor runs in another process. Save rank, never a live waiter (which could stop the queue),
// without changing the wrapper that pi-todo-ledger recognises or storing command text.
const dir = (state: string) => join(state, "locks", "heavy", "places");
const key = (session: string, command: string) => createHash("sha256").update(JSON.stringify([session, command])).digest("hex");
const lifetime = 10 * 60_000;
export function savePlace(state: string, session: string, command: string, queuedAt: number, now: number): boolean {
	const folder = dir(state), tmp = join(folder, `${now}-${randomUUID()}`), own = key(session, command);
	try {
		mkdirSync(folder, { recursive: true });
		for (const name of readdirSync(folder)) {
			const path = join(folder, name), old = Number(name.split("-")[0]) < now - lifetime;
			if (old || name.endsWith(`-${own}`)) try {
				const at = Number(readFileSync(path, "utf8"));
				unlinkSync(path);
				if (!old && Number.isFinite(at)) queuedAt = Math.min(queuedAt, at); // one receipt a command, with its earliest time
			} catch { /* already taken */ }
		}
		writeFileSync(tmp, String(queuedAt), { mode: 0o600 });
		renameSync(tmp, join(folder, `${now}-${own}`));
		return true;
	} catch { return false; }
}

export function resumePlace(state: string, session: string, command: string, now: number): { queuedAt?: number } {
	const folder = dir(state), suffix = `-${key(session, command)}`;
	try {
		for (const name of readdirSync(folder).sort()) {
			if (!name.endsWith(suffix)) continue;
			const saved = Number(name.split("-")[0]), path = join(folder, name);
			if (!(saved <= now && now - saved <= lifetime)) continue;
			const queuedAt = Number(readFileSync(path, "utf8"));
			unlinkSync(path); // only one wrapper can consume it
			if (Number.isFinite(queuedAt) && queuedAt <= saved) return { queuedAt };
		}
	} catch { /* no saved place */ }
	return {};
}
