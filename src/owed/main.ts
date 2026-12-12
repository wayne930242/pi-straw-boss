import { rmSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { OWED_MESSAGE, owedDir, owedList, reminder, scanOwed, writeOwed, type OwedScan } from "../owed.ts";
import type { Kit } from "../state.ts";
import { DROPPED_ENTRY } from "./closure.ts";
import { sweepOwed } from "./sweep.ts";

/** The branch is the source of truth, including across reloads. The board and reminder are projections of the same scan. */
export function registerOwed(kit: Kit, isMain: () => boolean): void {
	const { pi, cfg, me, guiDir } = kit, dir = owedDir(guiDir);
	let written = "", wrote: string | undefined, scan: OwedScan | undefined;
	const read = (ctx: ExtensionContext) => scan = scanOwed(ctx.sessionManager.getBranch(), me(), cfg.now(), scan);
	const publish = (s?: OwedScan) => {
		const list = s ? owedList(s, cfg.now()) : [], drops = [...(s?.drops.values() ?? [])], session = me();
		const key = JSON.stringify([session, list.map(o => o.id), drops]);
		if (key !== written && session) {
			try { writeOwed(dir, session, list, drops); written = key; wrote = session; } catch { /* retry at the next turn */ }
		}
		return list;
	};
	pi.on("before_agent_start", async (_event, ctx) => {
		if (!isMain()) return;
		const session = me();
		let current = read(ctx);
		if (current.open.size) {
			const drops = await sweepOwed(owedList(current, cfg.now()), session, cfg.env, guiDir, cfg.now());
			if (session !== me() || !isMain()) return;
			if (drops.length) {
				current = read(ctx);
				const stillOpen = drops.filter(d => current.open.get(d.id)?.from.id === d.from);
				if (stillOpen.length) { pi.appendEntry(DROPPED_ENTRY, stillOpen); current = read(ctx); }
			}
		}
		const text = reminder(publish(current), cfg.now());
		return text ? { message: { customType: OWED_MESSAGE, content: text, display: false } } : undefined;
	});
	pi.on("turn_end", (_event, ctx) => { if (isMain()) publish(read(ctx)); else if (wrote) publish(); });
	pi.on("session_shutdown", (event) => {
		if (event.reason !== "reload" && wrote) try { rmSync(join(dir, `${wrote}.json`), { force: true }); } catch { /* gone */ }
		wrote = undefined; written = ""; scan = undefined;
	});
}
