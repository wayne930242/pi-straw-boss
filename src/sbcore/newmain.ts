import { createTab, HerdrError, report, startPi, type HerdrRun, type Sleep } from "../herdr.ts";
import { localeOf } from "../locale.ts";
import { inCore } from "./ids.ts";

/** Only a new main can change hosts, and only before the first open goes out.
 * Keep the current pane here so cleanup, trust and delivery follow the fallback. */
export async function newMainTab(run: HerdrRun, workspace: string, cwd: string, label: string | undefined, stateDir?: string, role = "main") {
	const create = (host: HerdrRun) => createTab(host, workspace, cwd, [`STRAW_BOSS_ROLE=${role}`], label);
	const tab = {
		...await create(run), notice: "",
		async start(sleep: Sleep, name: string, args: string[], tokens: Record<string, string>, prepare?: (pane: string) => Promise<void> | void) {
			const launch = async () => {
				await report(run, "pane", tab.paneId, { sb_open_main: "1", ...tokens });
				await prepare?.(tab.paneId);
				return startPi(run, sleep, name, tab.paneId, args);
			};
			try { await launch(); }
			catch (e) {
				if (!(e instanceof HerdrError && e.code === "not_sent" && inCore(tab.paneId) && run.herdr)) throw e;
				Object.assign(tab, await create(run.herdr));
				tab.notice = localeOf(process.env, stateDir) === "zh-TW" ? "無法連上相容的核心，已改在 Herdr 開啟。" : "No compatible core answered, so the main opened in Herdr.";
				await launch();
			}
		},
	};
	return tab;
}
