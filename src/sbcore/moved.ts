import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeJson } from "../server/record.ts";
import { identity } from "./facts.ts";
import type { Session } from "./protocol.ts";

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
