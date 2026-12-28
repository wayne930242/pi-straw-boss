import { createTab, panes, report, type HerdrRun } from "../herdr.ts";
import type { Session } from "./protocol.ts";

const quote = (word: string) => /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
export const attach = (bin: string, home: string, id: string) => `env SBCORE_HOME=${quote(home)} ${quote(bin)} attach ${quote(id)}`;

/** Use the bare Herdr transport. The viewer replaces its shell, so leaving
 * attach closes this pane, not the main. Never open from a periodic look. */
export async function showCore(run: HerdrRun, bin: string, home: string, row: Session, focus = false) {
	const { group, title } = row.labels;
	if (!group || row.ending || row.state !== "running") throw new Error("No running main in this workspace");
	const view = (await panes(run, group)).find(p => p.tokens?.sb_view === row.id);
	let tab = view?.tab_id;
	if (!tab) {
		const made = await createTab(run, group, row.cwd, [], title || (row.argv.includes("--name") && row.argv[row.argv.indexOf("--name") + 1]) || "pi");
		tab = made.tabId;
		try {
			await report(run, "pane", made.paneId, { sb_view: row.id });
			await run(["pane", "run", made.paneId, `exec ${attach(bin, home, row.id)}`]);
		} catch (error) {
			await run(["pane", "close", made.paneId]).catch(() => {});
			throw error;
		}
	}
	if (focus) await run(["tab", "focus", tab]);
}

// A complete list only. Close the marked pane, never a split the user added.
export async function keepViews(run: HerdrRun, rows: Session[], only?: string) {
	for (const p of await panes(run)) {
		const id = p.tokens?.sb_view;
		if (!id || (only && only !== id)) continue;
		const row = rows.find(r => r.id === id);
		if (!row || row.state === "ended") await run(["pane", "close", p.pane_id]);
		else await report(run, "pane", p.pane_id, { sb_view: id });
	}
}
