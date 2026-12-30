import type { ReleaseNotes, ToolboxRole, ToolboxRule, ToolboxSkill, Words } from "../src/contracts/toolbox.ts";
import { roles } from "./toolcopy.ts";

export const models = ["claude-bridge/opus", "claude-bridge/sonnet", "claude-bridge/haiku", "openai-codex/astra", "openai-codex/sol"];
export const modelNames = Object.fromEntries(models.map((id, i) => [id, ["Claude Opus 5.6", "Claude Sonnet 5.6", "Claude Haiku 5.5", "GPT-6.3 Astra", "GPT-6.2 Sol"][i]]));
export function demoRoles(): ToolboxRole[] {
	const pack = [...roles].map<ToolboxRole>(([name, { en }]) => {
		const inherited = ["designer", "isolated", "media-tester"].includes(name);
		const excerpt = name === "worker" ? "You are a worker dispatched by a main agent. Your task message states the outcome, its evidence, the reality anchor, the user’s authorizations, and the worktree when it has one; together they bound the work." : en[2];
		return { id: name, name, description: en[1], source: "shipped", excerpt, model: models[name === "scout" ? 1 : ["reader", "writer"].includes(name) ? 4 : 0], fallback: models[0], from: inherited ? "default" : "agents" };
	});
	pack.push({ id: "archivist", name: "archivist", description: "File meeting minutes under the meeting date.", source: "user", from: "agents", model: models[3], fallback: models[0],
		excerpt: "Keep the original notes and group the minutes by date.", words: words("File minutes", "Sorts meeting minutes by date.", "整理會議紀錄", "把會議紀錄依日期歸檔") });
	return pack;
}
export const words = (name: string, line: string, title: string, text: string): Words => ({ en: { name, line }, zh: { name: title, line: text } });
export function demoNotes(): ReleaseNotes[] {
	const web = words("Web search", "Reads local PDFs and fixes Gemini search.", "上網查資料", "可以讀你電腦裡的 PDF，也修好 Gemini 搜尋");
	web.en.points = ["Reads PDFs on this computer as well as online.", "Gemini search works again after Google’s changes.", "You can add a search service without waiting for an update.", "Removed 14 rarely used search services."];
	web.zh.points = ["可以讀你電腦裡的 PDF，以前只能讀網路上的。", "Google 改版後壞掉的 Gemini 搜尋，修好了。", "可以自己加別家的搜尋服務，不用等新版。", "拿掉 14 個少人用的搜尋服務。"];
	return [
		{ text: "Local PDF support. Fixed Gemini search. Added custom search providers and removed 14 little-used providers.", words: web },
		{ text: "Fixed a missed check on dangerous commands.", words: words("Command checks", "Fixes a missed command check.", "檢查指令", "補上一個會放行危險指令的漏洞") },
		{ text: "Faster startup and support for long tool names.", words: words("External services", "Starts faster and handles long names.", "接外部服務", "pi 開得比較快，名稱太長的工具不再出錯") },
	];
}
export function demoSkills(): ToolboxSkill[] {
	return [
		["ego-browser", "Use a browser", "Opens pages, fills forms and takes screenshots.", "操作瀏覽器", "開網頁、填表單、按按鈕、截圖"],
		["agent-desktop", "Use desktop apps", "Works with windows, menus and dialogs.", "操作桌面程式", "看視窗、按選單、處理系統對話框"],
		["prose-style", "Write in your style", "Drafts and edits in two languages.", "照你的文風寫作", "起草、修改和潤飾中文、英文文章"],
		["finding-sources", "Find sources", "Checks facts, figures and quotations.", "找資料來源", "替文章查事實、數字、引文和文獻"],
		["making-infographics", "Draw diagrams", "Makes timelines, maps and flow charts.", "畫資訊圖表", "時間軸、比較表、地圖和流程圖"],
		["recording", "Record video", "Records pages and live streams.", "錄影", "錄網頁、影片直播或整個螢幕"],
		["transcribe", "Transcribe audio", "Turns recordings into text.", "錄音轉文字", "把錄音寫成逐字稿"],
		["calendar", "Calendar", "Finds time for meetings.", "行事曆", "查行事曆、找空檔、加行程"],
		["drive", "Cloud storage", "Finds and shares files.", "雲端硬碟", "在雲端硬碟找檔案、上傳、分享"],
		["mail", "Email", "Searches mail and drafts replies.", "收發郵件", "搜尋郵件、讀信、寄信、管理草稿"],
		["review", "Review a draft", "Checks a draft before publication.", "檢查文稿", "檢查文章裡的錯字和引文"],
		["cloud", "Cloud computing", "Runs larger calculations.", "用雲端電腦算", "需要大量計算時用雲端電腦"],
		["coordinate", "Coordinate work", "Splits work among agents.", "分配工作", "把工作分給幾位 agent"],
	].map(([name, en, line, zh, text]) => ({ id: name, name, description: name === "ego-browser" ? "Use a browser to navigate, fill forms, click buttons and capture screenshots." : line,
		folder: `skills/${name}`, on: name !== "review", scope: "user", words: words(en, line, zh, text) }));
}
export function demoRules(): ToolboxRule[] {
	return [
		["AGENTS.md", "Shared rules", "Language, delegation and when to ask.", "共用約定", "用什麼語言、怎麼分工、哪些事要先問你"],
		["briefing.md", "Delegate work", "What to include in a brief.", "交辦工作", "把工作交給另一位 agent 時怎麼寫"],
		["browser.md", "Browser", "Which browser to use and what to close.", "瀏覽器", "用哪個瀏覽器、用完要關掉什麼"],
		["clean-architecture.md", "Code structure", "How to organise a change.", "程式架構", "設計或重整程式時怎麼分層"],
		["dependencies.md", "Dependencies", "What to check before adding a package.", "套件", "加新套件前要先看什麼"],
		["deployment.md", "Deploy", "What to do before deploying.", "上線", "部署前後要做的事"],
		["ui-design.md", "Screen design", "How to draw borders and show status.", "畫面設計", "卡片邊框和狀態標示的畫法"],
		["presenting.md", "Reports", "How to present results.", "說明和報告", "怎麼把結果講給你聽、什麼時候開一頁"],
		["session-rotation.md", "Handovers", "When to hand a conversation over.", "換手", "對話太長時怎麼交給下一位"],
		["system-dialogs.md", "System dialogs", "When a password is needed.", "系統密碼視窗", "會跳出密碼視窗時先說明"],
		["processes.md", "Stop a process", "Which processes to close.", "關閉程式", "只關自己開的程式"],
		["git.md", "Stage files", "Which files belong in a commit.", "加入版本", "只加這次改的檔案"],
		["typescript.md", "Write TypeScript", "Types and formatting.", "寫 TypeScript", "型別和格式的約定"],
	].map(([name, en, line, zh, text], i) => ({ id: `rule-${i}`, name, scope: "user", original: i ? `rules/${name}` : "pi/AGENTS.md.in", generated: !i,
		when: i ? "needed" : "always", words: words(en, line, zh, text), excerpt: name === "ui-design.md" ? "- Cards and panels carry a uniform border on all four sides, or no border at all.\n- Status, category, and emphasis show through a badge, an icon, a heading, or a background tint, never through a thicker or colored border on one side of a card or blockquote." : line }));
}
