import { basename } from "node:path";
import { createTab, panes, report, type HerdrRun, type Pane, workspaces } from "../herdr.ts";
import { herdrOperations } from "../terminal/herdr.ts";
import { type CoreClient, partial } from "./client.ts";
import { coreSettings, defaultBin } from "./config.ts";
import { inCore, paneId } from "./ids.ts";
import type { Session } from "./protocol.ts";

const quote = (word: string) => /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
export const attach = (bin: string, home: string, id: string) => `env SBCORE_HOME=${quote(home)} ${quote(bin)} attach ${quote(id)}`;

const ENDED = "No running main in this workspace";
const opening = new Map<string, Promise<string>>();
// A restarted Herdr can give a pane id to another pane, or keep it with only a shell inside. Its terminal id is never used again.
export const viewOf = (p: Pane, rows: Session[]) => p.tokens?.sb_view ?? (p.terminal_id && rows.find(r => r.labels.view === p.terminal_id)?.id);

/** Use the bare Herdr transport. The viewer replaces its shell, so leaving
 * attach closes this pane, not the main. Never open from a periodic look. */
export async function showCore(run: HerdrRun, bin: string, core: CoreClient, row: Session, focus = false) {
	const key = JSON.stringify([core.home, row.id]);
	const request = opening.get(key) ?? openView(run, bin, core, row).finally(() => opening.delete(key));
	opening.set(key, request);
	const tab = await request;
	if (focus) await run(["tab", "focus", tab]);
}

const moving = new Map<string, Promise<{ group: string; mains: number }>>();
/** A new workspace for everything core still runs of one that Herdr closed with its last tab, so its mains keep sharing a tower. Only on the boss's word: a list
 * without the workspace is no proof that it is gone. `mains`: how many moved, none when it stands again or another call was faster. */
export async function rehome(run: HerdrRun, core: CoreClient, row: Session) {
	const old = row.labels.group!, key = JSON.stringify([core.home, old]);
	const request = moving.get(key) ?? move(run, core, row, old).finally(() => moving.delete(key));
	moving.set(key, request);
	const { group, mains } = await request;
	return { row: { ...row, labels: { ...row.labels, group } }, mains };
}
async function move(run: HerdrRun, core: CoreClient, { id, cwd }: Session, old: string) {
	const [list, open] = await Promise.all([core.list(1000), workspaces(run)]); // his answer may have taken minutes
	const main = list.sessions.find(r => r.id === id), now = main?.labels.group;
	if (partial(list) || !open.length) throw new Error("Core or Herdr does not list everything yet");
	if (!now || main.ending || main.state !== "running") throw new Error(ENDED);
	if (now !== old || open.some(w => w.workspace_id === old)) return { group: now, mains: 0 };
	const rows = list.sessions.filter(r => r.labels.group === old && r.state !== "ended");
	const terminal = herdrOperations(run), { workspace } = await terminal.createWorkspace(cwd, basename(cwd));
	const label = (group: string) => Promise.allSettled(rows.map(r => core.request({ op: "label", id: r.id, set: { group } })));
	const failed = (await label(workspace)).find(r => r.status === "rejected");
	if (failed) {
		const undone = await label(old);
		if (undone.some(r => r.status === "rejected")) {
			// A worker may have vanished, or a label stuck despite a lost reply. Close only a workspace nobody still names.
			const after = await core.list(1000).catch(() => undefined);
			if (!after || partial(after) || after.sessions.some(r => r.state !== "ended" && r.labels.group === workspace)) throw failed.reason;
		}
		await terminal.closeWorkspace(workspace).catch(() => {});
		throw failed.reason;
	}
	return { group: workspace, mains: rows.filter(r => r.on_loss === "restore").length };
}

/** Whether Herdr's own list still holds the workspace open once `pane` has gone. Core's rows hold nothing there, and the view of a leaving core main goes with it.
 * `rows`: core's, to know a view whose mark ran out. */
export const holdsOpen = (bare: Pane[], workspace: string, pane: string | undefined, rows: Session[] = []) => bare.some(p => {
	const view = viewOf(p, rows);
	return p.workspace_id === workspace && p.pane_id !== pane && !inCore(p.pane_id) && !p.tokens?.sb_closing && !(view && paneId(view) === pane);
});

/** Herdr closes a workspace with its last pane. Before sb closes that one, show a main core still runs there: without its workspace it has no tower. True when it did. */
export async function keepWorkspace({ herdr, core }: HerdrRun, settings: Parameters<typeof coreSettings>[0], workspace: string, pane: string | undefined): Promise<boolean> {
	if (!herdr || !core) return false;
	const bare = await panes(herdr, workspace);
	if (!(pane && inCore(pane)) && holdsOpen(bare, workspace, pane)) return false;
	const list = await core.list(1000);
	if (partial(list) || holdsOpen(bare, workspace, pane, list.sessions)) return false;
	const row = list.sessions.find(r => r.on_loss === "restore" && r.state === "running" && !r.ending && r.labels.group === workspace && paneId(r.id) !== pane);
	if (row) await showCore(herdr, coreSettings(settings)?.bin ?? defaultBin(), core, row);
	return !!row;
}

async function openView(run: HerdrRun, bin: string, core: CoreClient, row: Session) {
	const { group, title } = row.labels;
	if (!group || row.ending || row.state !== "running") throw new Error(ENDED);
	const view = (await panes(run, group)).find(p => viewOf(p, [row]) === row.id);
	if (view && !view.tokens?.sb_view) await report(run, "pane", view.pane_id, { sb_view: row.id });
	let tab = view?.tab_id;
	if (!tab) {
		const made = await createTab(run, group, row.cwd, [], title || (row.argv.includes("--name") && row.argv[row.argv.indexOf("--name") + 1]) || "pi");
		tab = made.tabId;
		try {
			await report(run, "pane", made.paneId, { sb_view: row.id });
			const terminal = (await panes(run, group)).find(p => p.pane_id === made.paneId)?.terminal_id;
			if (terminal) await core.request({ op: "label", id: row.id, set: { view: terminal } });
			await run(["pane", "run", made.paneId, `exec ${attach(bin, core.home, row.id)}`]);
		} catch (error) {
			await run(["pane", "close", made.paneId]).catch(() => {});
			throw error;
		}
	}
	return tab;
}

// A complete list only. Close the marked pane, never a split the user added.
export async function keepViews(run: HerdrRun, rows: Session[], only?: string) {
	for (const p of await panes(run)) {
		const id = viewOf(p, rows);
		if (!id || (only && only !== id)) continue;
		const row = rows.find(r => r.id === id);
		if (!row) continue; // The tab may have opened after this list, or belong to another core.
		if (row.state === "ended") await run(["pane", "close", p.pane_id]);
		else await report(run, "pane", p.pane_id, { sb_view: id });
	}
}
