import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { workspaces } from "./herdr.ts";
import { editSettings, localeOf, type Locale } from "./locale.ts";
import { coreClient, partial } from "./sbcore/client.ts";
import { coreScope, coreSettings, defaultBin } from "./sbcore/config.ts";
import { repoRoot } from "./train/appsconfig.ts";
import { paneId } from "./sbcore/ids.ts";
import { attach, rehome, showCore } from "./sbcore/view.ts";
import type { Kit } from "./state.ts";
import { moveText } from "./sbcore/move-text.ts";
import type { ServerLook } from "./server-look.ts";
import { where } from "./where.ts";

const WORDS = {
	en: {
		help: "Core trial: move an idle main between Herdr and core, check status, switch, show, attach or install",
		usage: "Usage: /boss core [status | on [all] | off [all] | move [id] | show [id] | attach [id] | install]",
		setting: (on: boolean, project: string) => `${project || "All projects"}: new mains open in ${on ? "core" : "Herdr"}. Existing agents stay where they are.`,
		scope: (all: boolean, paths: string) => `Default: ${all ? "core" : "Herdr"}. Exceptions: ${paths}`,
		restart: "Restart the sb server and reload existing sessions to pick up the new core settings.",
		status: (v: string, n: number) => `Core ${v} is running with ${n} agent${n === 1 ? "" : "s"}.`,
		partial: "Core is still finding its agents. Try again shortly.", away: "Core did not answer.",
		pick: "Choose one running main by its id from /boss core.", shown: "The view is open. Closing it leaves the agent running.",
		rehome: "Open the view in a new workspace?", rehomeWhy: "Herdr does not list this main's workspace. It closes a workspace with its last tab. If Herdr is just starting, choose No and try again shortly: the main would leave its old workspace and tower.",
		unlisted: "Herdr lists no workspace yet. Try again shortly.", notShown: "The view was not opened. The agent keeps running.",
		rehomed: (n: number) => `The view is in a new workspace. Run /reload there to give the main a tower again.${n > 1 ? ` ${n} mains moved there: run /boss core show <id> and /reload for each.` : ""}`,
		install: "Install core?", confirm: "This installs a login service on this Mac.", installed: "Core installed.", cancelled: "Core was not installed.",
		paths: "Use absolute paths for core.bin and core.home.", invalid: "The core setting must be a JSON object.",
	},
	"zh-TW": {
		help: "試用核心：在 Herdr 和核心之間移動閒置的主 agent、查狀態、開關、檢視、連線或安裝",
		usage: "用法：/boss core [status | on [all] | off [all] | move [編號] | show [編號] | attach [編號] | install]",
		setting: (on: boolean, project: string) => `${project || "所有專案"}：新的主 agent 會在${on ? "核心" : " Herdr "}開啟。現有 agent 留在原處。`,
		scope: (all: boolean, paths: string) => `預設在${all ? "核心" : " Herdr "}開啟。例外專案：${paths}`,
		restart: "請重啟 sb 伺服器，並重新載入現有對話，讓核心設定生效。",
		status: (v: string, n: number) => `核心 ${v} 執行中，共 ${n} 位 agent。`,
		partial: "核心還在確認有哪些 agent，請稍後再試。", away: "核心沒有回應。",
		pick: "請從 /boss core 選一位執行中的主 agent，指定他的編號。", shown: "已開啟檢視。關掉分頁後，agent 會繼續執行。",
		rehome: "要在新的工作區開啟檢視嗎？", rehomeWhy: "Herdr 沒有列出這位主 agent 的工作區；最後一個分頁關閉時，工作區也會一起關閉。如果 Herdr 正在啟動，請選「否」，稍後再試，否則主 agent 會離開原本的工作區和塔台。",
		unlisted: "Herdr 還沒有列出任何工作區，請稍後再試。", notShown: "沒有開啟檢視，agent 會繼續執行。",
		rehomed: (n: number) => `已在新的工作區開啟檢視。請在那裡執行 /reload，讓主 agent 重新接上塔台。${n > 1 ? `共有 ${n} 位主 agent 移到這裡，請逐一執行 /boss core show <編號> 和 /reload。` : ""}`,
		install: "要安裝核心嗎？", confirm: "安裝後，登入這台 Mac 時會自動啟動核心。", installed: "已安裝核心。", cancelled: "未安裝核心。",
		paths: "core.bin 和 core.home 請用絕對路徑。", invalid: "核心設定必須是 JSON 物件。",
	},
};
export const coreArguments = (lang: Locale) => ["core", "core status", "core on", "core on all", "core off", "core off all", "core move", "core show", "core attach", "core install"].map(value => ({ value, label: value, description: WORDS[lang].help }));

export async function bossCore({ cfg, guiDir, tell, s }: Kit, args: string, confirm: (title: string, body: string) => Promise<boolean>, server?: ServerLook) {
	const [action = "status", id, more] = args.trim().split(/\s+/).filter(Boolean), w = WORDS[localeOf(cfg.env, guiDir)];
	const settings = coreSettings({ env: cfg.env, stateDir: guiDir }), home = settings?.home ?? join(homedir(), ".sbcore"), bin = settings?.bin ?? defaultBin();
	const toggle = action === "on" || action === "off";
	if (more || (id && (toggle ? id !== "all" : action !== "show" && action !== "attach" && action !== "move"))) return tell(w.usage, "warning");
	if (action === "move") {
		const request = { cmd: "core-move", target: id ?? where(cfg.env).sbPane };
		const result = await (server ? server.ask(request, { start: "never", timeoutMs: 240_000 }) : cfg.ask?.(request, { start: "never" }));
		return tell(moveText(localeOf(cfg.env, guiDir), result ?? { error: "untouched" }), result?.ok ? "info" : "warning");
	}
	const project = repoRoot(cfg.cwd());
	if (toggle) {
		const on = action === "on";
		editSettings(guiDir, config => {
			const core = config.core ?? {};
			if (typeof core !== "object" || Array.isArray(core)) throw new Error(w.invalid);
			const { all, except } = coreScope(core);
			if (id) except.clear();
			else if (on === all) except.delete(project);
			else except.add(project);
			const next = { ...core, newAgents: (id ? on : all) ? "core" : "herdr", exceptProjects: except.size ? [...except] : undefined };
			config.core = next;
		});
		return tell([w.setting(on, id ? "" : project), !cfg.run.core && w.restart].filter(Boolean).join("\n"));
	}
	if (!isAbsolute(home) || !isAbsolute(bin)) return tell(w.paths, "warning");
	if (action === "install") {
		if (!(await confirm(w.install, `${w.confirm}\n${bin} install\nSBCORE_HOME=${home}`))) return tell(w.cancelled);
		await promisify(execFile)(bin, ["install"], { env: { ...cfg.env, SBCORE_HOME: home }, timeout: 60_000 });
		return tell(w.installed);
	}
	if (!["status", "show", "attach"].includes(action)) return tell(w.usage, "warning");
	const core = coreClient(home), scope = settings?.scope ?? coreScope();
	const setting = scope.except.size ? `${w.setting(scope.usesCore(project), project)}\n${w.scope(scope.all, [...scope.except].join(", "))}` : w.setting(scope.all, "");
	const info = await Promise.all([core.request({ op: "hello" }, 1000), core.list(1000)]).catch(() => undefined);
	if (!info) return tell(`${w.away}\n${setting}`, "warning");
	const [hello, list] = info;
	if (partial(list)) return tell(`${w.partial}\n${setting}`, "warning");
	const live = list.sessions.filter(r => !r.ending && r.state === "running");
	const mains = live.filter(r => r.on_loss === "restore" && r.labels.group);
	const command = (key: string) => attach(bin, home, key);
	if (action === "status") return tell([w.status(hello.version ?? `v${hello.generation}`, live.length), setting, ...mains.map(r => command(r.id))].join("\n"));
	const matches = mains.filter(r => id ? r.id === id || paneId(r.id) === id : settings?.self ? r.id === settings.self : r.labels.group === s.at?.workspaceId);
	let row = matches[0];
	if (matches.length !== 1 || !row) return tell(w.pick, "warning");
	if (action === "attach") return tell(command(row.id));
	const bare = cfg.run.herdr ?? cfg.run, open = await workspaces(bare), group = row.labels.group;
	let moved = 0;
	if (!open.some(x => x.workspace_id === group)) {
		if (!open.length) return tell(w.unlisted, "warning");
		if (!(await confirm(w.rehome, w.rehomeWhy))) return tell(w.notShown);
		({ row, mains: moved } = await rehome(bare, core, row));
	}
	await showCore(bare, bin, core, row, true);
	tell(moved ? w.rehomed(moved) : w.shown);
}
