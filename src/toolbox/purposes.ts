import type { Purpose } from "../contracts/toolbox.ts";

const sentences = new Map<string, [string, string, string?, string?]>([
	["pi-claude-bridge", ["Use your Claude subscription for agent work.", "讓 agent 使用你的 Claude 訂閱"]],
	["@pify/memory", ["Keeps your preferences and project agreements across conversations.", "跨對話記得你的偏好和每個專案的約定",
		"Remembers your preferences, corrections and agreements for each project. The agent reads them when a new conversation starts, so you don’t have to repeat yourself.", "記得你說過的偏好、你更正過它的事，還有每個專案的約定。開新對話時，它會先讀這些，所以不用每次重講。"]],
	["pi-mcp-adapter", ["Connect services such as Linear, Figma and Trello.", "例如 Linear、Figma、Trello"]],
	["pi-intercom", ["Ask another open session a question and get its reply here.", "向另一個開著的對話提問，在這裡看回覆"]],
	["@juicesharp/rpiv-ask-user-question", ["Offers choices instead of guessing when a decision is yours.", "需要你決定時給你選項，不自己猜"]],
	["pi-todo-ledger", ["Breaks work into steps and checks them off as they’re done.", "把工作拆成步驟，做完一步勾一步"]],
	["@sherif-fanous/pi-catppuccin", ["Give your terminal the Catppuccin colour scheme.", "把終端機換成 Catppuccin 配色"]],
	["pi-open-tui", ["Gives pi's terminal a clearer header, footer and editor.", "讓 pi 的終端機畫面更清楚"]],
	["@latentminds/pi-quotas", ["See how much quota each model has left.", "看各個模型還剩多少額度"]],
	["pi-jev-picks", ["Adjusts thinking time to the difficulty of your question.", "問題簡單就快點答，難的多想一會兒"]],
	["pi-prose-watch", ["Tells the agent once when its writing sounds machine-made.", "文章讀起來像機器寫的，會提醒 agent 一次"]],
	["cc-safety-net", ["Stops commands before they delete files or read passwords.", "刪除檔案或讀到密碼檔之前先擋下來",
		"When the agent tries to delete files, rewrite version history or read a password file, this stops the command and explains why.", "agent 要刪除檔案、改寫版本紀錄或讀密碼檔時，先擋下來，再告訴它為什麼。"]],
	["pi-codex-image-gen", ["Create or edit images with your ChatGPT subscription.", "用 ChatGPT 訂閱產生或修改圖片",
		"Use your ChatGPT subscription to make a new image or change an existing one as you describe.", "用你的 ChatGPT 訂閱產生圖片，或照你的意思修改現有的圖片。"]],
	["pi-robot-hand", ["Prepares commands you need to run yourself.", "要你親自執行的事，先準備好再交給你"]],
	["pi-auto-tab-name", ["Names each tab after the work in it.", "照著手上的工作替分頁取名"]],
	["pi-better-show", ["Opens documents, charts and forms where you can respond directly.", "說明、圖表和表單直接打開，可以在上面回答"]],
	["pi-straw-boss", ["Shares work among agents and powers this screen.", "把工作分給多位 agent，也是你現在看的畫面"]],
	["pi-todo-monitor", ["Resumes at a set time or when a long job finishes.", "時間到了再繼續，或等一件長工作做完"]],
	["pi-evals", ["See how often tools and skills work as expected.", "看工具和技能有幾次達到預期效果"]],
	["pi-team-work", ["Pick up, hand over and close tickets in GitHub, Linear or Trello.", "從 GitHub、Linear 或 Trello 領票、交接、結案"]],
	["@narumitw/pi-goal", ["Keeps working toward the same goal over several turns.", "一輪做不完，下輪接著做，直到達成目標"]],
	["@narumitw/pi-accounts", ["Choose which account to use for each service.", "同一個服務有好幾個帳號時，選一個用"]],
	["pi-web-access", ["Search the web and read pages, PDFs and videos.", "搜尋、讀網頁、PDF 和影片",
		"The agent searches the web, reads pages, PDFs and videos, and brings the findings and their sources back to the conversation.", "讓 agent 搜尋網路，讀網頁、PDF 和影片，再把找到的內容和出處帶回對話。"]],
	["pi-layers", ["Share the same rules across related folders.", "讓幾個相關的資料夾共用同一套規則"]],
	["pi-code", ["Applies your project’s Claude Code rules.", "沿用專案裡的 Claude Code 規則"]],
	["pi-anchorloop", ["Explains the check before work starts and shows you the result afterward.", "先說怎麼驗證再動手，做完拿結果給你看"]],
]);
export function purpose(name: string, description: unknown): Purpose {
	const line = sentences.get(name), text = typeof description === "string" ? description : "";
	if (!line) return { by: "author", text };
	const [en, zh, longer, more] = line;
	return { by: "sb", en, zh, original: text, ...(longer && more && { detail: { en: longer, zh: more } }) };
}
