import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { localeOf } from "../locale.ts";
import type { Session } from "./protocol.ts";
import { paneId } from "./ids.ts";

export const checkTurn = (zh: boolean) => zh ? "請先確認中斷前的操作結果，再繼續。" : "Check what finished before continuing.";
const hex = (s: string) => Buffer.from(s).toString("hex");
const pending = (folder: string, pane: string) => join(folder, `reviving-${hex(pane)}`);
const receipt = (folder: string, terminal: string) => join(folder, `both-${hex(terminal)}`);

// The new pi and a sweep can both see the launch before restore answers.
// Cover that gap, then leave one receipt for both sides of this handoff.
export function requestedRestore(dir: string, pane: string) {
	const folder = join(dir, "core-notices"), path = pending(folder, pane);
	mkdirSync(folder, { recursive: true, mode: 0o700 });
	writeFileSync(path, "", { mode: 0o600 });
	return (terminal?: string) => {
		if (terminal) writeFileSync(receipt(folder, terminal), "", { mode: 0o600 });
		rmSync(path, { force: true });
	};
}

// The same launch survives a restart of either server. Record delivery before
// publishing, as for main_died. A tower that was not serving can try again.
export function tellOnce(dir: string, row: Session, to: "tower" | "pi", send: (text: string, key: string) => boolean, rearm = "") {
	const first = row.state === "stuck" && !row.resume;
	if (row.on_loss !== "restore" || row.ending || (!first && (row.state !== "running" || row.life.restored == null))) return;
	if (to === "pi" && (first || (!row.life.restored && !rearm))) return;
	const key = `${to}-${first ? "first" : "back"}-${hex(row.id)}-${row.pid}-${row.started}`;
	const folder = join(dir, "core-notices"), path = join(folder, key);
	const asked = statSync(pending(folder, paneId(row.id)), { throwIfNoEntry: false });
	if (!first && asked && Date.now() - asked.mtimeMs < 300_000) return "pending";
	if (!first && existsSync(receipt(folder, `${row.id}:${row.pid}:${row.started}`))) return;
	mkdirSync(folder, { recursive: true, mode: 0o700 });
	try { writeFileSync(path, "", { flag: "wx", mode: 0o600 }); }
	catch (e) { if ((e as NodeJS.ErrnoException).code === "EEXIST") return; throw e; }
	const zh = localeOf(process.env, dir) === "zh-TW", pane = paneId(row.id);
	const text = to === "pi" ? (zh ? `核心已復原這次工作。${checkTurn(zh)}` : `Core restored this session mid-turn. ${checkTurn(zh)}`)
		: first ? (zh ? `${pane} 在第一則訊息前中斷，沒有可復原的對話。` : `${pane} stopped before its first message. There is no conversation to restore.`)
		: zh ? `核心已復原 ${pane}，不必再開。` : `Core restored ${pane}. Do not open it again.`;
	const message = rearm ? (row.life.restored ? `${text}\n${rearm}` : rearm) : text;
	if (!send(message, `core:${key}`)) rmSync(path, { force: true });
}
