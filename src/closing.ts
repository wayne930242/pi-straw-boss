import { where } from "./where.ts";
import { spawn } from "node:child_process";
import { resolveExe } from "./exe.mjs";
import { report } from "./herdr.ts";
import type { Kit } from "./state.ts";
import { coreSettings, defaultBin } from "./sbcore/config.ts";
import { keepWorkspace } from "./sbcore/view.ts";

const MARK_MS = 1000, VIEW_MS = 5000, CLOSEOUT_MS = 20_000, EXIT_POLLS = 120;
export const RETIRE_WAIT_MS = EXIT_POLLS * 500 + 15_000; // afterExit plus shutdown and Herdr overhead, for each independent exit witness
/**
 * Closes a pane once the pi process `pid` has exited (at most 60 s), from a process of its own, so pi's shutdown runs to the end first. Windows has no sh, so there
 * the wait runs in node (pi runs on node there; a Bun-built pi would read `-e` as its own flag, so sh stays the waiter elsewhere).
 */
export const afterExit = (pid: number, args: string[]) => {
	if (args.some(arg => arg.startsWith("core:"))) return;
	// Both programs are found by absolute path (a `herdr.exe` or `sh` in the project folder is never run); one that is not found throws ExeNotFound, which the caller's catch reports.
	const herdr = resolveExe(process.env.HERDR_BIN_PATH || "herdr");
	const sh = `i=0; while kill -0 ${pid} 2>/dev/null && [ $i -lt ${EXIT_POLLS} ]; do sleep 0.5; i=$((i+1)); done; exec "$0" "$@"`;
	const node = `const [bin, ...args] = process.argv.slice(1); let i = 0; const alive = () => { try { return process.kill(${pid}, 0); } catch (e) { return e.code === "EPERM"; } };
	const t = setInterval(() => { if (alive() && ++i < ${EXIT_POLLS}) return; clearInterval(t); require("node:child_process").spawn(bin, args, { stdio: "ignore", windowsHide: true }).on("error", () => {}); }, 500);`;
	const [cmd, pre] = process.platform === "win32" ? [process.execPath, ["-e", node]] : [resolveExe("sh"), ["-c", sh]];
	spawn(cmd, [...pre, herdr, ...args], { detached: true, stdio: "ignore", windowsHide: true }).on("error", () => {}).unref();
};

/**
 * Closing: pi quits as /quit would (its shutdown clears this session's tokens; a tower's quit clears the mains), then its pane closes, which
 * closes an emptied tab and an emptied base with it. `keepPane` leaves the pane to a caller that closes the whole tab or base.
 * Closing is this session's own: the GUI asks its bridge, /boss close asks here, and only a session that runs this extension can (not a subagent).
 * Before it quits, the pane is marked `sb_closing` (kept until the pane is gone, and with the usual TTL if it is not): the session leaves intercom while pi is still shutting down,
 * and a pane Herdr still lists as a pi with no session would show in the net as an unjoined agent that finished (net.ts `outside`).
 */
/** A close that is a normal end (the boss: 「Wrap up or handoff 掉的，記得都要當成正常結束」): a wrap-up, a handover's close, a tower's close after a done report. It runs no close-out. */
export type NormalEnd = "wrap" | "handover" | "done" | "park";
export function createClosing({ cfg, s, me, guiDir }: Kit, closeout?: () => Promise<unknown>, wrappedGuard?: () => boolean) {
	return (keepPane: boolean, normal?: NormalEnd, beforeQuit?: () => boolean): string | undefined => {
		if (!s.quit) return "This session has not started yet.";
		if (s.handing || s.rotating || s.saved?.pendingTransfer || s.saved?.pendingRotation || s.saved?.rotation?.transferId) return 'Unresolved handoff: check MonitorList and LoopList before closing.';
		if (s.closing) return undefined; // a close under way already waits for its close-out and quits once (SR-F001)
		// A standing main can request the close of a previously wrapped pane after reload.
		const ready = beforeQuit ?? (normal === 'wrap' || normal === 'done' ? wrappedGuard : undefined);
		if (ready && !ready()) return 'Stay open: unanswered message from the boss';
		const close = s.closing = { keepPane, ...(normal === 'park' ? { keepRole: true as const, parking: true } : normal === "wrap" ? { wrapSession: me() } : {}) };
		const out = Promise.race([Promise.resolve().then(() => (normal ? undefined : closeout?.())).catch(() => {}), cfg.sleep(CLOSEOUT_MS)]);
		void out.then(() => {
			if (close !== s.closing) return;
			const pane = where(cfg.env).paneId, marked = pane ? report(cfg.run, "pane", pane, { sb_closing: "1" }).catch(() => {}) : undefined;
			return Promise.race([marked, cfg.sleep(MARK_MS)]);
		}).then(() => {
			if (close !== s.closing || keepPane || !cfg.run.core || !s.at?.workspaceId) return;
			const bin = coreSettings({ env: cfg.env, stateDir: guiDir })?.bin ?? defaultBin();
			return Promise.race([keepWorkspace(cfg.run, bin, s.at.workspaceId, s.at.paneId).catch(() => {}), cfg.sleep(VIEW_MS)]);
		}).then(() => setTimeout(() => {
			if (close !== s.closing || !s.quit) return;
			if (ready && !ready()) {
				if (close === s.closing) {
					s.closing = undefined;
					if (s.at.paneId) void report(cfg.run, 'pane', s.at.paneId, { sb_closing: null }).catch(() => {});
				}
				return;
			}
			s.closing.quitRequested = true; s.quit();
		}, 50)); // after the answer has gone out, and the mark has (a Herdr that does not answer holds the quit for MARK_MS at most)
		return undefined;
	};
}
