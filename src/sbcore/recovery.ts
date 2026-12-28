import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { localeOf } from "../locale.ts";
import type { Session } from "./protocol.ts";
import { paneId } from "./ids.ts";

// The same launch survives a restart of either server. Record delivery before
// publishing, as for main_died. A tower that was not serving can try again.
export function tellOnce(dir: string, row: Session, to: "tower" | "pi", send: (text: string, key: string) => boolean) {
	const first = row.state === "stuck" && !row.resume;
	if (row.on_loss !== "restore" || row.ending || (!first && (row.state !== "running" || row.life.restored == null))) return;
	if (to === "pi" && (first || !row.life.restored)) return;
	const key = `${to}-${first ? "first" : "back"}-${Buffer.from(row.id).toString("hex")}-${row.pid}-${row.started}`;
	const folder = join(dir, "core-notices"), path = join(folder, key);
	mkdirSync(folder, { recursive: true, mode: 0o700 });
	try { writeFileSync(path, "", { flag: "wx", mode: 0o600 }); }
	catch (e) { if ((e as NodeJS.ErrnoException).code === "EEXIST") return; throw e; }
	const zh = localeOf(process.env, dir) === "zh-TW", pane = paneId(row.id);
	const text = to === "pi" ? (zh ? "核心已復原這次工作。請先確認中斷前的操作結果，再繼續。" : "Core restored this session mid-turn. Check what finished before continuing.")
		: first ? (zh ? `${pane} 在第一則訊息前中斷，沒有可復原的對話。` : `${pane} stopped before its first message. There is no conversation to restore.`)
		: zh ? `核心已復原 ${pane}，不必再開。` : `Core restored ${pane}. Do not open it again.`;
	if (!send(text, `core:${key}`)) rmSync(path, { force: true });
}
