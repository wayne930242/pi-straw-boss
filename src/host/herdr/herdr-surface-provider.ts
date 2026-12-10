// Copied from pi-herdr-agents f1590cb (MIT, Copyright (c) 2026 Giuseppe Rodriguez); see NOTICE.md.
import type {
	CreateSurfaceOptions,
	CreateWorktreeSurfaceOptions,
	ReportOpenedPrimaryWorkspaceInput,
	SurfaceInfo,
	SurfaceProcessInfo,
	SurfaceProvider,
	WorktreeSurface,
	WorktreeSurfaceInfo,
} from "@weihung1017/maestro/core/surface-provider";
import type { OpenedPrimaryWorkspaceReport } from "@weihung1017/maestro/core/opened-primary-workspace";
import type { PaneInspection, SurfaceHandle } from "@weihung1017/maestro/core/types";
import type { PaneConfig } from "@weihung1017/maestro/core/config/pane-config";
import type { ScriptShellResolver } from "@weihung1017/maestro/core/script-launch";
import {
	closeHerdrSurface,
	focusHerdrWorkspace,
	readHerdrScreenAsync,
	renameHerdrTab,
	renameHerdrWorkspace,
	sendHerdrCommand,
	sendHerdrKeys,
} from "./herdr.ts";
import {
	createHerdrGroupedSurface,
	createHerdrSurface,
	createHerdrSurfaceSplit,
} from "./herdr-tabs.ts";
import {
	createHerdrWorktree,
	listHerdrWorktrees,
	removeHerdrWorktree,
} from "./herdr-worktree.ts";
import {
	reportOpenedPrimaryWorkspace as reportHerdrOpenedPrimaryWorkspace,
} from "./herdr-primary.ts";
import {
	getHerdrPaneProcessInfoAsync,
	inspectHerdrPane,
	listHerdrPanes,
	waitForHerdrPaneAbsence,
	waitForHerdrShellReady,
} from "./herdr-pane.ts";
import { isHerdrAvailable } from "./herdr-cli.ts";
import { runScriptInPane, terminalSetupHint } from "./terminal.ts";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { admittedExports, jobExports, readJobThreads } from "../jobenv.ts";
import { parentExports } from "../parentlink.ts";
import { agentOf, niceLine, readWorkerNice } from "../workernice.ts";

export class HerdrSurfaceProvider implements SurfaceProvider {
	readonly name = "herdr";
	readonly #paneConfig: PaneConfig;

	readonly #resolveScriptShell: ScriptShellResolver | undefined;
	readonly #platform: NodeJS.Platform | undefined;
	readonly #workerNice: () => number;
	readonly #jobThreads: () => number;

	constructor(options: {
		paneConfig: PaneConfig;
		/** Absolute bash path for launch scripts on Windows. */
		resolveScriptShell?: ScriptShellResolver;
		/** Defaults to the host platform; injected by tests. */
		platform?: NodeJS.Platform;
		/** sb: the niceness of a worker's launch (`capacity.workerNice` of sb's config.json, read at each launch); injected by tests. */
		workerNice?: () => number;
		jobThreads?: () => number;
	}) {
		this.#paneConfig = options.paneConfig;
		this.#resolveScriptShell = options.resolveScriptShell;
		this.#platform = options.platform;
		this.#jobThreads = options.jobThreads ?? (() => readJobThreads(join(getAgentDir(), "straw-boss")));
		this.#workerNice = options.workerNice ?? (() => readWorkerNice(join(getAgentDir(), "straw-boss")));
	}

	isAvailable(): boolean {
		return isHerdrAvailable();
	}

	createSurface(opts: CreateSurfaceOptions): Promise<string> {
		const placement = opts.placement ?? { kind: "grouped" };
		if (placement.kind === "grouped") {
			return createHerdrGroupedSurface(
				opts.name,
				opts.cwd,
				this.#paneConfig.maxPerTab,
				this.#paneConfig.direction,
				opts,
			);
		}
		if (placement.kind === "split") {
			return createHerdrSurfaceSplit(
				opts.name,
				placement.direction,
				opts.cwd,
				opts,
				this.#paneConfig,
			);
		}
		return createHerdrSurface(opts.name, opts.cwd, opts);
	}

	runCommand(surfaceId: string, command: string): Promise<void> {
		return sendHerdrCommand(surfaceId, command);
	}

	runScript(
		surfaceId: string,
		command: string,
		options: { scriptPath: string; scriptPreamble: string },
	): Promise<string> {
		return runScriptInPane(surfaceId, command, {
			...options,
			resolveShell: this.#resolveScriptShell,
			platform: this.#platform,
			before: this.launchLines(command),
		});
	}

	launchLines(command: string): string | undefined {
		if (!agentOf(command) && !/(?:^|\s)PI_SUBAGENT_NAME='/.test(command)) return undefined;
		return [this.workerLine(command), jobExports(this.#jobThreads()), admittedExports(command), parentExports(command)].filter(Boolean).join("\n") || undefined; // SB_TIER and SB_TODO: a worker the admission noted; the parent link of a launch with item (parentlink.ts)
	}

	/** sb: a worker's launch runs below normal priority (workernice.ts); none for other agents, at 0, on Windows, or when the setting cannot be read. */
	workerLine(command: string): string | undefined {
		try {
			return niceLine(command, this.#workerNice(), this.#platform ?? process.platform);
		} catch {
			return undefined;
		}
	}

	readScreen(surfaceId: string, lines?: number): Promise<string> {
		return readHerdrScreenAsync(surfaceId, lines);
	}

	closeSurface(surfaceId: string): Promise<void> {
		return closeHerdrSurface(surfaceId);
	}

	async listSurfaces(opts?: { timeoutMs?: number }): Promise<SurfaceInfo[]> {
		const panes = await listHerdrPanes(opts?.timeoutMs);
		if (panes === null) throw new Error("Unable to list Herdr panes");
		return panes.map((pane) => {
			const surface: SurfaceInfo = { id: pane.paneId };
			if (pane.name) surface.name = pane.name;
			if (pane.cwd) surface.cwd = pane.cwd;
			if (pane.tabId) surface.group = pane.tabId;
			surface.workspaceId = pane.workspaceId;
			return surface;
		});
	}

	attachSurface(id: string): SurfaceHandle {
		return {
			id,
			runCommand: (command) => this.runCommand(id, command),
			readScreen: (lines) => this.readScreen(id, lines),
			sendKeys: (keys) => this.sendKeys(id, keys),
			close: () => this.closeSurface(id),
		};
	}

	async createWorktreeSurface(
		opts: CreateWorktreeSurfaceOptions,
	): Promise<WorktreeSurface> {
		const worktree = await createHerdrWorktree(
			opts.name,
			opts.cwd,
			opts.branch,
			opts.base,
			undefined,
			opts,
		);
		const surface: WorktreeSurface = {
			path: worktree.path,
			branch: worktree.branch,
			workspaceId: worktree.workspaceId,
			surfaceId: worktree.paneId,
		};
		if (worktree.diagnostics) surface.diagnostics = worktree.diagnostics;
		return surface;
	}

	reportOpenedPrimaryWorkspace(
		input: ReportOpenedPrimaryWorkspaceInput,
	): Promise<OpenedPrimaryWorkspaceReport | undefined> {
		return reportHerdrOpenedPrimaryWorkspace(input.sourceRepo, input.claims);
	}

	removeWorktreeSurface(
		workspaceId: string,
		opts?: { timeoutMs?: number },
	): Promise<void> {
		return removeHerdrWorktree(workspaceId, opts?.timeoutMs);
	}

	setupHint(): string {
		return terminalSetupHint();
	}

	async inspectSurface(surfaceId: string): Promise<PaneInspection> {
		const result = await inspectHerdrPane(surfaceId);
		if (result.kind === "present") return { ...result, observedAt: Date.now() };
		return result;
	}

	sendKeys(surfaceId: string, keys: string): Promise<void> {
		return sendHerdrKeys(surfaceId, keys);
	}

	async getProcessInfo(
		surfaceId: string,
		opts?: { timeoutMs?: number },
	): Promise<SurfaceProcessInfo> {
		const info = await getHerdrPaneProcessInfoAsync(surfaceId, opts?.timeoutMs);
		return {
			shellPid: info.shellPid,
			foregroundProcessGroupId: info.foregroundProcessGroupId,
			pids: [...info.pids],
			foregroundProcesses: info.foregroundProcesses.map((process) => ({
				...process,
				argv: process.argv ? [...process.argv] : undefined,
			})),
		};
	}

	async waitForShellReady(
		surfaceId: string,
		opts?: { timeoutMs?: number },
	): Promise<void> {
		await waitForHerdrShellReady(surfaceId, opts);
	}

	async waitForSurfaceAbsence(
		surfaceId: string,
		opts?: { timeoutMs?: number },
	): Promise<void> {
		const absent = await waitForHerdrPaneAbsence(surfaceId, opts);
		if (!absent) {
			throw new Error(
				`Herdr pane absence unconfirmed after ${opts?.timeoutMs ?? 5_000}ms: ${surfaceId}`,
			);
		}
	}

	async listWorktreeSurfaces(opts?: {
		cwd?: string;
		timeoutMs?: number;
	}): Promise<WorktreeSurfaceInfo[]> {
		return (await listHerdrWorktrees(opts?.cwd, opts?.timeoutMs)).map(
			(worktree) => ({
				...worktree,
			}),
		);
	}

	focusWorkspace(workspaceId: string): Promise<void> {
		return focusHerdrWorkspace(workspaceId);
	}

	setTitle(target: "tab" | "workspace", title: string): Promise<void> {
		return target === "tab"
			? renameHerdrTab(title)
			: renameHerdrWorkspace(title);
	}
}
