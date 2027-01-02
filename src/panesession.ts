import { where } from "./where.ts";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { retryTurns } from "./retryturn.ts";
import { startBridge } from "./bridge.ts";
import { registerProgress } from "./activity/progress.ts";
import { interceptUi } from "./intercept.ts";
import { registerDeclined } from "./declined.ts";
import { createAuto } from "./auto.ts";
import { serverAsk } from "./autoask.ts";
import { registerChildKind } from "./childkind.ts";
import { afterExit } from "./closing.ts";
import { adoptedSource } from "./closeout.ts";
import { GUARD_MS, RESTORE_WAIT_MS } from "./guard.ts";
import { openBrowser } from "./openbrowser.ts";
import { VERSION } from "./server/version.ts";
import { copyText } from "./pairing.ts";
import type { Ask } from "./host.ts";
import { hostFor } from "./hostpick.ts";
import { slotOf } from "./server/record.ts";
import { noteChildren } from "./host/notes.ts";
import { registerDelegated } from "./workercap.ts";
import { type Config, createKit, type Deps, type Kit } from "./state.ts";
import { registerTrust } from "./trust/ask.ts";
import { registerThreadTools } from "./threadtools.ts";
import { registerDoctor } from "./doctorlive.ts";
import { handedTasks } from "./carry.ts";
import { recordTopicInput } from "./topicinput.ts";
import { registerPriority } from "./todoledger.ts";
import { registerLinkGuard } from "./pool/linkguard.ts";
import {callServer} from './hygiene.ts';
import {watchClaims} from './pool/claimwatch.ts';
import { registerChildPool } from "./pool/waittool.ts";
import { registerChildPoolGuard } from "./pool/fence.ts";
import { registerTicketClaims } from "./pool/teamwork.ts";
import { registerRules } from "./rules/hook.ts";
import { startedAs, type TabKind, tabSession } from "./ship/events.ts";
import { registerShipTab, registerShipVerdict } from "./shiptool.ts";
import { registerHeavy } from "./heavyguard.ts";
import { registerLineEnd } from "./lineend.ts";
import { registerHookGuard } from "./hookgrants.ts";
import { registerHelp } from './toolhelp.ts';
import { registerDeferred } from './deferred.ts';
import { readPolicy } from './link/policy.ts';
import { linkSetUp, registerJobTool, viaServer } from "./link/jobtool.ts";

import { partial } from "./sbcore/client.ts";
import { displaced, moveReceipt, runningInCore } from "./sbcore/moved.ts";
import { localeOf } from "./locale.ts";
import { tellOnce } from "./sbcore/recovery.ts";

const NUDGE_MS = 15_000;
const DETECT_MS = 1_000;
const ADOPT_MS = 2_000;
const INTEGRATION_MS = 20_000;
const JOIN_RETRY_MS = [1_000, 2_000, 5_000, 15_000];

export function sessionConfig(deps: Deps = {}): Config {
	const { run, world, api, call, watch, events } = hostFor(deps);
	const { rotation, copy = copyText, env = process.env, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), promptDir = fileURLToPath(new URL("../prompts", import.meta.url)), openUrl = openBrowser, stateDir, autoTower = true, nudgeMs = NUDGE_MS, version = VERSION, guardMs = GUARD_MS, couple = true, detectMs = DETECT_MS, now = Date.now, later = afterExit, adoptMs = ADOPT_MS, restoreMs = RESTORE_WAIT_MS, integrationMs = INTEGRATION_MS, joinRetryMs = JOIN_RETRY_MS, link, server = deps.run ? null : {}, ask, startRead, runSide, face, cwd = () => process.cwd(), idleLook, leadAskMs, memoryCritical } = deps;
	return { rotation, run, world, api, call, copy, env, sleep, promptDir, openUrl, watch, stateDir, autoTower, nudgeMs, version, guardMs, couple, events, detectMs, now, later, adoptMs, restoreMs, integrationMs, joinRetryMs, link, server, ask, startRead, runSide, face, cwd, idleLook, leadAskMs, memoryCritical };
}

type Parent = Pick<Parameters<typeof startBridge>[1], "close" | "park" | "reload"> & { silent(): boolean; ask: Ask; rotating(): boolean };

/** Pi still calls the remaining handlers of a start after shutdown, and loads the extension anew for each conversation. Guard only sb's later starts. */
export function guardPaneStart({ pi, cfg, guiDir, s }: Kit): ExtensionAPI {
	const { env } = cfg, core = cfg.run.core;
	if (core && where(env).paneId && !env.PI_SUBAGENT_ID) {
		let live = false;
		pi.on("session_shutdown", () => { live = false; });
		pi.on("session_start", async (_, ctx) => {
			live = true;
			s.displaced = false;
			const file = ctx.sessionManager.getSessionFile(), session = ctx.sessionManager.getSessionId(), until = cfg.now() + 60_000;
			if (!file) return;
			const zh = localeOf(env, guiDir) === "zh-TW";
			// After a login core can settle its row later than Herdr brings this pi back. Until then this one must not join: it could take the role.
			for (let first = true; live; first = false) {
				const pane = await runningInCore(guiDir, core, file, session);
				if (!live || pane === false) return;
				if (pane) {
					live = false;
					s.displaced = true;
					ctx.ui.notify(zh ? `這段對話已在核心的 ${pane} 執行。這裡的 pi 將結束。` : `This conversation is already running in ${pane}. This copy of pi will quit.`, "warning");
					return ctx.shutdown();
				}
				if (cfg.now() >= until) return;
				if (first) ctx.ui.notify(zh ? "正在確認這段對話是否已在核心執行，最多等 1 分鐘。" : "Checking whether core already runs this conversation. This takes up to 1 minute.", "info");
				await cfg.sleep(1000);
			}
		});
		type Handler = (...args: unknown[]) => unknown;
		const on = (event: string, handler: Handler) => (pi.on as (event: string, handler: Handler) => () => void)(event,
			event === "session_start" ? (...args) => live ? handler(...args) : undefined : handler);
		return Object.assign(Object.create(pi) as ExtensionAPI, { on });
	}
	return pi;
}

/** Common to every pane. The parent's train sign and rotation fence must precede even the bridge. */
export function registerPane(kit: Kit, parent?: Parent) {
	const { pi, cfg, guiDir, s } = kit, { env } = cfg;
	const at = where(env), core = cfg.run.core, id = at.coreId;
	if (core && id && at.host.kind === "core" && !env.PI_SUBAGENT_ID && !startedAs()) { // core brings back what it has the file of; a tab of the ship list is the server's to start again
		let retryNotice: NodeJS.Timeout | undefined;
		let generation = 0, timer: NodeJS.Timeout | undefined, writing: Promise<void> | undefined;
		// Drain a write already sent before the next session can label this same row.
		const stop = () => { generation++; s.coreMainReady = undefined; clearTimeout(retryNotice); clearTimeout(timer); return writing; };
		pi.on("session_shutdown", () => { stop(); });
		pi.on("session_start", async (_, ctx) => {
			const previous = stop(), mine = generation;
			await previous;
			if (ctx.mode !== "tui" || mine !== generation) return;
			// Do not label, join, or deliver a turn to a restored copy while its owner is being verified.
			s.displaced = moveReceipt(guiDir, core.home, id);
			const file = ctx.sessionManager.getSessionFile() ?? null;
			// Core also calls work that ended in its last 5 s cut. A complete last reply leaves nothing to check.
			const last = ctx.sessionManager.getBranch().findLast(e => e.type === "message" || e.type === "custom_message");
			const closed = last?.type === "message" && last.message.role === "assistant" && last.message.stopReason === "stop";
			// The role and the launch can arrive in either order if the first list failed.
			let delay = 1000, rearm: string | undefined, notify: (() => void) | undefined;
			s.coreMainReady = extra => { rearm = extra; notify?.(); };
			const label = async (): Promise<void> => {
				try {
					const list = await core.list(1000);
					if (partial(list)) throw new Error("incomplete core list");
					const row = list.sessions.find(s => s.id === id);
					if (mine !== generation || row?.ending || row?.state === "ended") return;
					if (row?.state !== "running" || !row.pid) throw new Error("launch not yet visible");
					if (row.pid !== process.pid || basename(row.argv[0]!) !== "pi") return;
					if (s.displaced && displaced(guiDir, core.home, row)) {
						await core.request({ op: "end", id }); return;
					}
					s.displaced = false;
					notify = () => {
						clearTimeout(retryNotice);
						if (mine !== generation) return;
						const pending = tellOnce(guiDir, closed ? { ...row, life: { ...row.life, restored: false } } : row, "pi", text => {
							pi.sendMessage({ customType: "sb_core_restored", content: text, display: true }, { triggerTurn: true });
							return true;
						}, rearm);
						if (pending) retryNotice = setTimeout(() => notify?.(), 1000).unref();
					};
					if (rearm !== undefined) notify();
					await core.request({ op: "label", id, set: { file } });
				} catch (error) {
					if (mine !== generation) return;
					if (s.displaced) {
						await cfg.sleep(delay);
						delay = Math.min(30_000, delay * 2);
						if (mine === generation) return label();
						return;
					}
					if (delay === 1000) kit.tell(`Retrying the session file label in core: ${(error as Error).message}`, "warning");
					timer = setTimeout(() => { writing = label(); }, delay).unref();
					delay = Math.min(30_000, delay * 2);
				}
			};
			return writing = label();
		});
	}
	const retry = retryTurns();
	const bridge = startBridge(pi, {
		rest: { loopsDir: join(homedir(), ".pi", "loops"), gone: () => Boolean(s.saved.successor), moving: () => Boolean(s.rotating || s.fence || s.saved.pendingTransfer || s.saved.pendingRotation || parent?.rotating() || parent?.reload?.pending?.()) }, todoChanged: () => progress.changed(), verifyRetry: retry.take, env, dir: slotOf(guiDir, env).dir, local: () => undefined,
		close: parent?.close ?? (() => "A subagent is closed by the session that launched it."), park: parent?.park, reload: parent?.reload,
	});
	const progress = registerProgress(kit);
	const declined = registerDeclined(pi);
	const auto = createAuto(kit, { declined, bridge, silent: parent?.silent ?? (() => false), ask: cfg.ask ?? parent?.ask ?? serverAsk(kit) });
	s.autoOn = auto.on;
	registerTrust(pi, kit, undefined, auto.trust);
	interceptUi(pi, auto);
	const childSubmit = env.PI_SUBAGENT_ID ? recordTopicInput(pi, guiDir, at.sbPane, "turn-only").takeSubmit : undefined;
	const priorityProof = registerPriority(pi, { childSubmit, handed: c => handedTasks(guiDir, c, (file, to) => adoptedSource(guiDir, file, to)) });
	return { retry, bridge, auto, priorityProof };
}

/** A tab that sb opened for its ship list (src/ship/tabs.ts): no main and nobody's child, so it does not join the net. It has the guards of every pane, the boss's rules, and its own verbs of `ship`. */
export function registerTab(pi: ExtensionAPI, cfg: Config, tab: { kind: TabKind; run: string }) {
	const kit = createKit(pi, cfg);
	registerShipTab(pi, cfg.env, tab.kind);
	registerRules(kit, { child: true });
	const { auto, priorityProof } = registerPane(kit);
	auto.attach();
	registerHookGuard(kit);
	registerHeavy(kit, priorityProof);
	registerLineEnd(pi, { run: tabSession(tab), stateDir: kit.guiDir, env: cfg.env });
}

/** A child never joins a tab's net. Even without a pane it serves threads and the pool. */
export function registerChild(pi: ExtensionAPI, cfg: Config) {
	const { env } = cfg, id = env.PI_SUBAGENT_ID;
	if (!id) throw new Error("A child needs PI_SUBAGENT_ID");
	const kit = createKit(pi, cfg), { guiDir } = kit;
	if (where(env).sbPane || !env.STRAW_BOSS_RUN_NONCE) registerLinkGuard(pi.events);
	registerThreadTools(pi, env);
	registerShipVerdict(pi, env); // a reviewer child's word on a commit (shiptool.ts)
	registerRules(kit, { child: true }); // the boss's rules hold for a child too, linked or not
	if (!env.STRAW_BOSS_RUN_NONCE) {
		registerChildPool(kit);registerTicketClaims(kit);
		if(env.PI_SUBAGENT_ACTIVITY_FILE&&env.PI_SUBAGENT_SESSION&&linkSetUp(cfg.stateDir??guiDir,env))watchClaims(kit,()=>true,async ticket=>{
			const body={op:'box-self',ticket,child:id,activityFile:env.PI_SUBAGENT_ACTIVITY_FILE,session:env.PI_SUBAGENT_SESSION};
			const reply=await callServer(env,{cmd:'link',from:id,body},15000);
			return (reply?.answer as {text?:string}|undefined)?.text;
		});
	}
	if (!where(env).sbPane) {
		if (!env.STRAW_BOSS_RUN_NONCE) registerHelp(pi, 'child');
		return;
	}
	const { auto, priorityProof } = registerPane(kit);
	if (linkSetUp(cfg.stateDir ?? guiDir, env)) registerJobTool({ pi, env, remote: () => false, ask: viaServer(serverAsk(kit), kit.me) });
	registerDoctor(pi, { env, role: () => "child", tell: kit.tell });
	registerChildKind(pi, env);
	registerChildPoolGuard(pi);
	registerDelegated(pi, guiDir, id, env.SB_TIER);
	noteChildren(pi, cfg, guiDir);
	auto.attach();
	registerHookGuard(kit);
	registerHeavy(kit, priorityProof);
	registerLineEnd(pi, { run: id, stateDir: guiDir, env });
	registerHelp(pi, 'child');
	registerDeferred(pi, () => readPolicy({ agentDir: env.PI_CODING_AGENT_DIR, ...cfg.link?.policy }).mode === 'unattended', env);
}
