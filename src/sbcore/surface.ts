import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute } from "node:path";
import { AcquisitionUncertainError, type CreateSurfaceOptions, type SurfaceProvider } from "@weihung1017/maestro/core/surface-provider";
import type { PaneInspection, SurfaceHandle } from "@weihung1017/maestro/core/types";
import { HerdrError, type HerdrCall } from "../herdrmodel.ts";
import { scriptText } from "../host/herdr/terminal.ts";
import { LaunchPolicy, type LaunchScript } from "../host/launch-policy.ts";
import { partial, type CoreClient } from "./client.ts";
import { paneId } from "./ids.ts";
import { localeOf } from "../locale.ts";
import { stateDirOf } from "../server/paths.ts";

/** A reservation and its launch must use the same router. Only the launcher
 * can operate its workers; a stale list never proves that one has exited. */
export class CoreProvider extends LaunchPolicy implements SurfaceProvider {
	readonly name = "core";
	readonly #owned = new Map<string, "reserved" | "sent" | "unknown" | "refused">();
	readonly #parent: string;
	readonly #core: CoreClient;
	readonly #call: HerdrCall;
	constructor(parent: string, core: CoreClient, call: HerdrCall) {
		super({}); this.#parent = parent; this.#core = core; this.#call = call;
	}
	isAvailable() { return true; }
	setupHint() { return "Check /boss core."; }
	protected async placeSurface(opts: CreateSurfaceOptions) {
		opts.signal?.throwIfAborted();
		const { pane } = await this.#call("pane.split", { pane_id: this.#parent, args: ["--cwd", opts.cwd, "--label", opts.name] }) as { pane: { pane_id: string } };
		this.#owned.set(pane.pane_id, "reserved"); return pane.pane_id;
	}
	async waitForShellReady(id: string) {
		if (this.#owned.get(id) !== "reserved") throw new Error("No core reservation for this launch");
	}
	protected async dispatchScript(id: string, command: string, script: LaunchScript) {
		const { scriptPath, scriptPreamble } = script;
		const worker = /^# (codex|agy) subagent launch script for /.exec(scriptPreamble)?.[1];
		const file = /^# Session: (.+)$/m.exec(scriptPreamble)?.[1];
		if (!isAbsolute(scriptPath) || (!worker && (!file || !isAbsolute(file)))) throw new Error("Missing absolute launch or session path");
		if (this.#owned.get(id) !== "reserved") throw new Error("No core reservation for this launch");
		mkdirSync(dirname(scriptPath), { recursive: true });
		writeFileSync(scriptPath, scriptText(command, script), { flag: "wx", mode: 0o600 });
		this.#owned.set(id, "sent");
		try { await this.#call("pane.run", { pane_id: id, script: scriptPath, file, worker }); }
		catch (e) {
			if (!(e instanceof HerdrError && e.code === "open_unknown")) {
				// An id collision belongs to the prior opener, not to Maestro's failure cleanup.
				this.#owned.set(id, "refused");
				throw e;
			}
			this.#owned.set(id, "unknown");
			throw new AcquisitionUncertainError(e.message, { kind: "command-dispatch", surfaceId: id });
		}
		return scriptPath;
	}
	async #live(ms?: number): Promise<import("./protocol.ts").Session[]> {
		const list = await this.#core.list(ms);
		if (partial(list)) throw new Error("Incomplete core list");
		for (const [id, state] of this.#owned) if (state === "unknown") {
			try { await this.#call("pane.get", { pane_id: id }); }
			catch (e) { if (!(e instanceof HerdrError && e.code === "pane_not_found")) throw e; }
			this.#owned.set(id, "sent");
			return this.#live(ms);
		}
		return list.sessions.filter(s => s.on_loss === "tell" && this.#owned.get(paneId(s.id)) === "sent" && !["ended", "stuck", "lost"].includes(s.state));
	}
	async listSurfaces(opts?: { timeoutMs?: number }) {
		return (await this.#live(opts?.timeoutMs)).map(s => ({ id: paneId(s.id), group: s.labels.tab, workspaceId: s.labels.group, cwd: s.cwd }));
	}
	async inspectSurface(id: string): Promise<PaneInspection> {
		try {
			const row = (await this.#live()).find(s => paneId(s.id) === id);
			if (!row) return { kind: "missing" };
			return { kind: "present", agentStatus: row.status === "error" ? "unknown" : row.status ?? "unknown", observedAt: Date.now() };
		} catch { return { kind: "unavailable" }; }
	}
	async getProcessInfo(id: string) {
		const row = (await this.#live()).find(s => paneId(s.id) === id);
		const foregroundProcesses = row?.pid ? [{ pid: row.pid, name: basename(row.argv[0]!), argv: row.argv }] : [];
		return { pids: foregroundProcesses.map(p => p.pid), foregroundProcesses };
	}
	async closeSurface(id: string) {
		const state = this.#owned.get(id);
		if (!state) throw new Error("Not this main’s worker");
		if (state === "refused") { this.#owned.delete(id); return; }
		if (state !== "reserved") await this.#live();
		await this.#call("pane.close", { pane_id: id }); this.#owned.delete(id);
	}
	async waitForSurfaceAbsence(id: string) {
		if ((await this.inspectSurface(id)).kind !== "missing") throw new Error("Core has not confirmed exit");
	}
	async readScreen(id: string, lines?: number) {
		if (this.#owned.get(id) !== "sent") throw new Error("Not this main’s worker");
		const { read } = await this.#call("pane.read", { pane_id: id }) as { read: { text: string } };
		return lines ? read.text.split("\n").slice(-lines).join("\n") : read.text;
	}
	async sendKeys(id: string, key: string) {
		if (this.#owned.get(id) !== "sent" || key !== "Escape") throw new Error("Core workers accept only Escape");
		await this.#call("pane.send_keys", { pane_id: id, keys: ["esc"] });
	}
	attachSurface(id: string): SurfaceHandle {
		return { id, runCommand: () => this.runCommand(), readScreen: n => this.readScreen(id, n), close: () => this.closeSurface(id) };
	}
	runCommand(): never {
		throw new Error(localeOf(process.env, stateDirOf()) === "zh-TW"
			? "無法在核心裡直接輸入新指示。請先用 subagent_cancel 取消，再用 subagent_resume 附上新指示接續工作。"
			: "Core cannot type into a running worker. Cancel it with subagent_cancel, then use subagent_resume with the new instructions.");
	}
	createWorktreeSurface(): never { throw new Error("Core workers need an existing checkout"); }
	removeWorktreeSurface(): never { throw new Error("Core workers do not manage worktrees"); }
	async listWorktreeSurfaces() { return []; }
	reportOpenedPrimaryWorkspace() { return undefined; }
	focusWorkspace(): never { throw new Error("Core has no workspaces"); }
	setTitle(): never { throw new Error("Core workers share their main's tab"); }
}
