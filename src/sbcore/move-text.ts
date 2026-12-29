import type { Locale } from "../locale.ts";

const reasons: Record<string, [string, string]> = {
	main: ["Choose one running main, not a worker, train or tower. Wake a parked main first.", "請選一位執行中的主 agent，不能移動工作 agent、合併火車或塔台。已停放的主 agent 要先喚醒。"],
	busy: ["The main is busy or has queued messages. Wait until it is idle.", "主 agent 還在工作或有訊息排隊。請等他閒下來再移動。"],
	editor: ["The editor must be empty. Save your draft elsewhere and clear it first.", "輸入欄必須空白。請先另存草稿，再清空輸入欄。"],
	question: ["A question is open. Answer it first.", "還有問題沒回答。請先回答再移動。"],
	subagents: ["The main still has active agents. Wait for them to finish.", "主 agent 派出的 agent 還在工作。請等他們完成。"],
	monitor: ["A monitor is running. Wait for it to finish or stop it first.", "還有監看工作在執行。請等它完成或先停止監看。"],
	loop: ["A loop is active. Pause or finish it first.", "還有循環工作在執行。請先暫停或完成它。"],
	bridge: ["The main could not confirm it was idle. Reload it and try again.", "無法確認主 agent 是否閒置。請重新載入對話再試。"],
	file: ["The conversation or its folder could not be verified. Check that it has a saved message and the project is open.", "無法確認對話檔或工作目錄。請確認對話已有儲存的訊息，專案也已開啟。"],
	offline: ["Both hosts must be available. Check /boss core and restart the sb server if you just enabled core.", "兩邊都要能連線。請用 /boss core 檢查，剛啟用核心時請先重啟 sb 伺服器。"],
	locked: ["A move or recovery is in progress. Wait for it to finish.", "對話正在移動或復原。請等它完成。"],
	changed: ["The original pane or process changed. Check where the main is running before trying again.", "原本的窗格或程序已變更。請先確認主 agent 在哪裡執行再試。"],
	twin: ["Another pi has this conversation. Check the open panes before trying again.", "另一個 pi 已開啟這段對話。請先查看已開啟的窗格再試。"],
	unserved: ["This workspace has no tower on the sb server to tell if the move fails. Nothing was moved. Run /boss tower first. If towerRuns.enabled is false in config.json, turn it on before that.", "這個工作區在 sb 伺服器上沒有塔台，移動失敗時沒有人會知道，所以沒有移動。請先執行 /boss tower。如果 config.json 的 towerRuns.enabled 是 false，要先改成 true。"],
	untouched: ["Nothing was moved. Restart the sb server and try again.", "沒有移動任何主 agent。請重啟 sb 伺服器再試。"],
	waiting_stop: ["The main has not finished stopping. The sb server will check again. Do not reopen the conversation.", "主 agent 還沒完全停止。sb 伺服器會再檢查，請勿重開對話。"],
	waiting: ["The main was stopped. The sb server is still trying to reopen it. Do not open another copy.", "主 agent 已停止。sb 伺服器會繼續嘗試重開，請勿另開同一段對話。"],
	waiting_limit: ["The move timed out. The sb server will check where the main is running. Do not open another copy.", "移動逾時。sb 伺服器會確認主 agent 在哪裡執行，請勿另開同一段對話。"],
	unconfirmed: ["The move is not confirmed. Check Herdr and /boss core before opening this conversation again.", "尚未確認移動結果。請先查看 Herdr 和 /boss core，不要重開對話。"],
	down_failed: ["The main was stopped and is not running on either host. Neither host could reopen it. Check the tower’s recovery list.", "主 agent 已停止，兩邊都沒有執行。兩邊都無法重開對話，請查看塔台的復原清單。"],
	down_expired: ["The main was stopped and is not running on either host. The move timed out. Check the tower’s recovery list.", "主 agent 已停止，兩邊都沒有執行。移動逾時，請查看塔台的復原清單。"],
	down_unknown: ["The main was stopped. The move timed out before sb could confirm a restart. Check Herdr and /boss core before reopening the conversation.", "主 agent 已停止。移動逾時，sb 無法確認是否已重啟。請先查看 Herdr 和 /boss core 再重開對話。"],
	down_twin: ["The main was stopped. Another pi has this conversation. Check the open panes before trying again.", "主 agent 已停止。另一個 pi 已開啟這段對話，請先查看已開啟的窗格再試。"],
	down_changed: ["The main was stopped. Its pane or role changed. Check Herdr and /boss core before reopening it.", "主 agent 已停止。窗格或角色已變更，請先查看 Herdr 和 /boss core 再重開對話。"],
	down_file: ["The main was stopped. The sb server could not verify its conversation or folder. Check the saved file and project.", "主 agent 已停止。sb 伺服器無法確認對話檔或工作目錄，請檢查存檔和專案。"],
};
export function moveText(lang: Locale, result: { pane?: unknown; back?: unknown; error?: string }) {
	const zh = lang === "zh-TW", pane = result.pane;
	if (typeof pane !== "string") {
		const why = result.error === "failed" ? "down_failed" : result.error ?? "";
		return reasons[Object.hasOwn(reasons, why) ? why : "untouched"]![zh ? 1 : 0];
	}
	if (result.back) return zh ? `移動未完成。主 agent 仍在原來那一邊，窗格是 ${pane}。` : `The move failed. The main is on its original host in ${pane}.`;
	return zh ? `主 agent 已移到 ${pane}，繼續原來的對話。` : `The main moved to ${pane} with the same conversation.`;
}
