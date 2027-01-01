import type { ToolboxRole, ToolboxView, Words } from "../src/contracts/toolbox.ts";
import { getLocale } from "./paraglide/runtime.js";
import { m } from "./sentences.ts";

export const localWords = (words?: Words) => getLocale() === "zh-TW" ? words?.zh : words?.en;
const say = (en: string, zh: string) => getLocale() === "zh-TW" ? zh : en;
const packages = new Map<string, [string, string]>([
	["pi-claude-bridge", ["Use Claude", "使用 Claude"]], ["pi-intercom", ["Talk to another agent", "和其他 agent 說話"]],
	["@sherif-fanous/pi-catppuccin", ["Terminal colours", "終端機配色"]], ["pi-open-tui", ["Terminal look", "終端機畫面"]],
	["@latentminds/pi-quotas", ["Check model quota", "查看剩餘額度"]], ["pi-jev-picks", ["Choose thinking time", "決定要想多久"]],
	["pi-prose-watch", ["Check the writing", "檢查文句"]], ["pi-auto-tab-name", ["Name tabs", "替分頁取名"]],
	["pi-evals", ["Check tool results", "檢查工具成效"]], ["pi-team-work", ["Share tickets", "交接工單"]],
	["@narumitw/pi-goal", ["Follow a goal", "追蹤目標"]], ["@narumitw/pi-accounts", ["Choose accounts", "選用帳號"]],
	["pi-layers", ["Share folder rules", "共用資料夾規則"]], ["pi-code", ["Use Claude Code rules", "遵守 Claude Code 的規則"]],
]);
export function extraTitle(name: string) {
	const pair = packages.get(name);
	return pair && say(...pair);
}

// Only sb's message types and the ones listed here have a known owner. Other extensions' section names stand as written.
const packageTypes = new Map([["memory-context", "@pify/memory"]]);
export const typePackage = (type: string) => packageTypes.get(type);
const extensionNames = new Map<string, () => string>([
	["straw-tower", m.load_tower], ["straw-link", m.load_link], ["straw-auto", m.auto_chip_off], ["straw-boss", m.load_role],
	["straw-boss-ally", m.load_link], ["straw-boss-topic", m.load_topic], ["straw-boss-factory", m.load_role], ["straw-boss-rotation-user-input", m.load_rotation],
	["straw-boss-train-step", m.load_train], ["straw-boss-long-run", m.load_long],
]);
export const extensionName = (name: string) => extensionNames.get(name)?.() ?? (/^(straw-boss-|subagent_|sb-)/.test(name) ? "Straw Boss" : undefined);

type RoleText = [name: string, line: string, detail: string];
interface Role { en: RoleText; zh: RoleText; tasks: string[] }
export const roles = new Map<string, Role>([
	["scout", { tasks: ["recon", "docs"], zh: ["找程式碼", "先看現有的程式和寫法，回報重點", "先查現有的程式碼，找出相關檔案和慣用寫法，回報給指派工作的人。"], en: ["Find code", "Finds relevant code and conventions.", "Traces how the existing code works and reports where a change would fit."] }],
	["planner", { tasks: ["architecture"], zh: ["規劃", "動手前寫好做法和步驟", "先看過程式和需求，寫下做法、步驟和檢查方式。"], en: ["Plan", "Works out the steps before implementation.", "Reads the request and the code, then writes a plan with steps and checks."] }],
	["designer", { tasks: ["architecture"], zh: ["畫畫面", "先畫出畫面給你看，再交給別人做", "先畫出畫面和操作方式，等你看過再交給別人做。"], en: ["Design screens", "Draws screens for you to check first.", "Shows you how a screen will look and work before anyone builds it."] }],
	["worker", { tasks: ["coding", "complex-coding"], zh: ["寫程式", "照說好的做法改程式、修錯、補測試", "照說好的做法改程式、修錯、補測試。你說話的那位 agent 會把工作交給它。"], en: ["Write code", "Changes code, fixes bugs and adds tests.", "The agent you talk to hands it the plan. It changes the code, fixes bugs and adds tests."] }],
	["isolated", { tasks: ["coding", "complex-coding"], zh: ["獨立實作", "不看你的共用約定，只看專案的約定", "照專案裡的約定做事，不載入你的共用約定和技能。"], en: ["Work in isolation", "Uses project instructions, not personal ones.", "Works from the project’s instructions without loading your personal instructions or skills."] }],
	["reviewer", { tasks: ["review"], zh: ["審查", "看改動有沒有錯、安不安全", "獨立檢查改過的程式，說明哪裡可能出錯、怎麼重現。"], en: ["Review", "Checks changes for bugs and risks.", "Reviews the change independently and explains how to reproduce each problem."] }],
	["adversarial-reviewer", { tasks: ["review"], zh: ["挑毛病", "帶幾位審查者一起找漏洞", "請幾位審查者各自挑毛病，再整理哪些問題確實會發生。"], en: ["Challenge a change", "Asks several reviewers to look for flaws.", "Compares independent reviews and reports which problems hold up."] }],
	["writer", { tasks: ["docs"], zh: ["寫文章", "寫和修改說明、文件、文章", "依照你交代的內容，起草或修改說明、文件和文章。"], en: ["Write prose", "Drafts and revises articles and guides.", "Turns a brief into a draft, or revises an existing document."] }],
	["joiner", { tasks: [], zh: ["處理合併", "解合併衝突，找出測試沒過是誰的問題", "上線清單把幾件合在一起時，由它解開衝突，或找出是哪一件讓測試沒過。sb 會自己開。"], en: ["Join changes", "Resolves merge conflicts and finds whose red test it is.", "When the ship list joins several changes, it resolves a conflict or finds the one that fails the tests. sb opens it by itself."] }],
	["reader", { tasks: ["docs"], zh: ["試讀", "第一次讀的人看懂了什麼", "第一次讀你的文章，回報看懂了什麼、哪裡讀不懂，不改原稿。"], en: ["Read a draft", "Reports what a first-time reader understood.", "Reads the draft without editing and tells you what was clear and what was confusing."] }],
	["visual-tester", { tasks: ["qa"], zh: ["檢查畫面", "打開做好的畫面，回報看到的問題", "打開做好的畫面，照著操作一遍，回報看到的問題。"], en: ["Check screens", "Opens the finished page and reports problems.", "Tries the finished interface and reports what it sees for you to judge."] }],
	["media-tester", { tasks: ["qa"], zh: ["聽看錄影", "檢查影片和錄音，標出時間點", "檢查影片和錄音，把問題和出現的時間一併告訴你。"], en: ["Check recordings", "Marks issues in audio and video by time.", "Watches or listens to a recording and reports when each issue occurs."] }],
]);
export function roleText(name: string) {
	const role = roles.get(name);
	return getLocale() === "zh-TW" ? role?.zh : role?.en;
}
export const modelName = (v: ToolboxView, id?: string) => id ? v.modelNames?.[id] || id : m.tb_parent();
export function provider(id: string) {
	const source = id.split("/")[0];
	return source === "claude-bridge" ? m.tb_claude() : source === "openai-codex" || source === "codex" ? m.tb_chatgpt() : source;
}
const work = new Map<string, [string, string]>([
	["coding", ["routine coding", "一般寫程式"]], ["complex-coding", ["complex coding", "難的"]],
	["architecture", ["planning", "規劃"]], ["review", ["code review", "審查程式"]], ["docs", ["documentation", "寫文件"]],
	["qa", ["testing", "測試"]], ["recon", ["finding code", "查程式碼"]],
]);
export function settingTitle(key: string) {
	if (key === "models") return m.tb_model_list();
	if (!key.startsWith("task:")) return;
	const label = work.get(key.slice(5));
	return label ? `${m.tb_task_list()} · ${say(...label)}` : m.tb_task_list();
}
export function taskNote(v: ToolboxView, role: ToolboxRole) {
	const items = roles.get(role.name)?.tasks.flatMap(key => {
		const names = v.tasks[key]?.map(id => modelName(v, id)), label = work.get(key);
		return names?.length && label ? [m.tb_task({ name: say(...label), models: names.join(" / ") })] : [];
	});
	return items?.length ? m.tb_tasks({ choices: items.join(say("; ", "，")) }) : undefined;
}
