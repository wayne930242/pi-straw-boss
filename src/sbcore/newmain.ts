import { createTab, HerdrError, report, startPi, type HerdrRun, type Sleep } from "../herdr.ts";
import { localeOf } from "../locale.ts";
import { inCore } from "./ids.ts";

/** Only a new main can change hosts, and only before the first open goes out.
 * Keep the current pane here so cleanup, trust and delivery follow the fallback. */
export async function newMainTab(run: HerdrRun, workspace: string, cwd: string, label: string | undefined, stateDir?: string, role = "main", env: string[] = []) {
	const create = (host: HerdrRun) => createTab(host, workspace, cwd, [`STRAW_BOSS_ROLE=${role}`, ...env], label);
	const tab = {
		...await create(run), notice: "",
		async discard(error: unknown, sleep: Sleep, terminal: { closePane(id: string): Promise<unknown> }) {
			if (error instanceof HerdrError && error.code === "core_error") return; // possibly someone else's id
			// A request can still commit for 15 s after its last lost reply. Close has its own 10 s budget.
			if (error instanceof HerdrError && error.code === "open_unknown") await sleep(15_000);
			await terminal.closePane(tab.paneId).then(() => {
				if (error instanceof HerdrError && error.code === "open_unknown") error.message = localeOf(process.env, stateDir) === "zh-TW"
					? "這次開啟的主 agent 已不在執行，可以重試。"
					: "No main is running from this attempt. You can try again.";
			}, () => {
				if (inCore(tab.paneId) && error instanceof Error) error.message += localeOf(process.env, stateDir) === "zh-TW"
					? `。無法確認窗格是否已關閉。請用 /boss core 查看 ${tab.paneId}，不要重開。`
					: `. Could not confirm the close. Check ${tab.paneId} with /boss core before opening another main.`;
			});
		},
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
