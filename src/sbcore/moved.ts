import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeJson } from "../server/record.ts";
import { loadRecord, recordPath } from "../roles.ts";
import { partial, type CoreClient } from "./client.ts";
import { identity, sameSession } from "./facts.ts";
import { inCore, resolvePane } from "./ids.ts";
import type { Session } from "./protocol.ts";

// Herdr may restore its last save from just before a move into core. Only a
// complete list and the exact live row named by this role can displace it.
// `undefined`: core has not said yet.
export async function runningInCore(dir: string, core: CoreClient, file: string, session: string) {
	const path = recordPath(dir, file), record = loadRecord(path);
	if (record?.role !== "main" || record.file !== file || !inCore(record.pane)) return false;
	try {
		const list = await core.list(1000);
		if (partial(list)) return;
		if (!list.sessions.some(row => row.id.startsWith(record.pane.slice(5)))) return false;
		const row = resolvePane(list.sessions, record.pane), owner = identity(row);
		// During rotation one of the two identities can still name the previous conversation.
		if ((owner.file && owner.file !== file) || (owner.session && ![session, file].includes(owner.session))) return false;
		const latest = loadRecord(path);
		if (!row.ending && row.state === "running" && sameSession(owner, file, session) && latest?.role === "main"
			&& latest.file === file && latest.pane === record.pane && !displaced(dir, core.home, row)) return record.pane;
		// Core brings a lost row back by itself: not settled yet.
		return row.on_loss === "restore" && !row.ending && ["lost", "starting"].includes(row.state) ? undefined : false;
	} catch { /* An unknown owner is no reason to quit. */ }
}

// end can be lost on power failure. Keep its receipt independently of the role:
// rotating, closing, or moving again can replace that record before the next login.
const path = (dir: string, home: string, id: string) => join(dir, "core-notices", `moved-${createHash("sha256").update(`${home}\0${id}`).digest("hex")}`);
export const moveReceipt = (dir: string, home: string, id: string) => existsSync(path(dir, home, id));
export function leftCore(dir: string, home: string, terminal: string, session: string, file: string, at: number) {
	const id = terminal.split(":")[0]!;
	mkdirSync(join(dir, "core-notices"), { recursive: true, mode: 0o700 });
	writeJson(path(dir, home, id), { id, session, file, at });
}
export function displaced(dir: string, home: string, row: Session) {
	if (row.on_loss !== "restore" || row.ending || row.state === "ended" || !row.resume) return false;
	try {
		const old = JSON.parse(readFileSync(path(dir, home, row.id), "utf8")), { session } = identity(row);
		return old.id === row.id && Number.isFinite(old.at) && !!session && (session === old.session || session === old.file);
	} catch { return false; }
}
