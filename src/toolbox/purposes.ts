import type { Purpose } from "../contracts/toolbox.ts";

const sentences = new Map<string, [string, string]>([
	["pi-claude-bridge", ["The agent can use Claude through the local command line.", "智慧體可以透過這台電腦的指令列使用 Claude。"]],
	["@pify/memory", ["The agent can look up decisions from earlier conversations.", "智慧體可以查到先前談妥的決定。"]],
	["pi-mcp-adapter", ["The agent can use tools on the MCP servers you connect.", "智慧體可以使用你連接的 MCP 伺服器上的工具。"]],
	["pi-intercom", ["The agent can ask another open session a question.", "智慧體可以向另一個開著的對話提問。"]],
	["@juicesharp/rpiv-ask-user-question", ["The agent can offer choices and wait for your answer.", "智慧體可以列出選項，等你回答。"]],
	["pi-todo-ledger", ["The agent can track a task and record what passed its checks.", "智慧體可以追蹤待辦事項，記下哪些檢查已經通過。"]],
	["@sherif-fanous/pi-catppuccin", ["The agent can display its terminal in Catppuccin colours.", "智慧體可以用 Catppuccin 配色顯示終端機。"]],
	["pi-open-tui", ["The agent can open terminal applications for you.", "智慧體可以替你開啟終端機程式。"]],
	["@latentminds/pi-quotas", ["The agent can show how much model quota remains.", "智慧體可以顯示模型還剩多少額度。"]],
	["pi-jev-picks", ["The agent can choose how long to think about each request.", "智慧體可以按問題的難度決定要想多久。"]],
	["pi-prose-watch", ["The agent can flag passages that sound machine-written.", "智慧體可以標出讀來像機器寫的段落。"]],
	["cc-safety-net", ["The agent can stop a dangerous command before it runs.", "智慧體可以在執行前擋下危險指令。"]],
	["pi-codex-image-gen", ["The agent can create images from a description.", "智慧體可以照你的描述畫圖。"]],
	["pi-robot-hand", ["The agent can hand you a command to check and run yourself.", "智慧體可以把指令交給你檢查，再由你親自執行。"]],
	["pi-auto-tab-name", ["The agent can name its tab after the work at hand.", "智慧體可以用手上的工作替分頁命名。"]],
	["pi-better-show", ["The agent can show a document in your browser and receive your comments.", "智慧體可以在瀏覽器展示文件，收取你的意見。"]],
	["pi-straw-boss", ["The agent can share work with other agents and show their progress here.", "智慧體可以和其他智慧體分工，在這裡回報進度。"]],
	["pi-todo-monitor", ["The agent can follow a running program and come back when it finishes.", "智慧體可以追蹤執行中的程式，等它跑完再接手。"]],
	["pi-evals", ["The agent can check how often its tools and skills work as expected.", "智慧體可以查工具和技能有多少次達到預期效果。"]],
	["pi-team-work", ["The agent can pick up a ticket and hand it to a teammate.", "智慧體可以接下工單，再交給隊友。"]],
	["@narumitw/pi-goal", ["The agent can keep working toward a goal across turns.", "智慧體可以分好幾輪完成同一個目標。"]],
	["@narumitw/pi-accounts", ["The agent can use the account you choose for each provider.", "智慧體可以用你為各家服務選的帳號。"]],
	["pi-web-access", ["The agent can search the web and read the pages it finds.", "智慧體可以上網搜尋，讀取找到的網頁。"]],
	["pi-layers", ["The agent can follow shared rules across related folders.", "智慧體可以在相關資料夾裡遵守同一套規則。"]],
	["pi-code", ["The agent can follow a project's Claude Code rules.", "智慧體可以遵守專案裡的 Claude Code 規則。"]],
	["pi-anchorloop", ["The agent can run a check after each change and fix what fails.", "智慧體可以每次修改後都做檢查，沒通過就接著修。"]],
]);
export function purpose(name: string, description: unknown): Purpose {
	const line = sentences.get(name);
	return line ? { by: "sb", en: line[0], zh: line[1] } : { by: "author", text: typeof description === "string" ? description : "" };
}
