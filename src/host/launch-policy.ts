import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { CreateSurfaceOptions, SurfaceProvider } from "@weihung1017/maestro/core/surface-provider";
import { checkReview } from "../review/start.ts";
import { admittedExports, jobExports, projectExports, readJobThreads, topExports } from "./jobenv.ts";
import { parentExports } from "./parentlink.ts";
import { agentOf, niceLine, readWorkerNice } from "./workernice.ts";

export interface LaunchSettings {
	/** Defaults to the host platform; injected by tests. */
	platform?: NodeJS.Platform;
	workerNice?: () => number;
	jobThreads?: () => number;
}

type ScriptOptions = Parameters<SurfaceProvider["runScript"]>[2];
export interface LaunchScript extends ScriptOptions {
	platform: NodeJS.Platform | undefined;
	before: string | undefined;
}

/** The two Maestro calls that revalidate a review. Worktree creation and direct commands on an attached surface are not dispatches. */
export abstract class LaunchPolicy implements Pick<SurfaceProvider, "createSurface" | "runScript"> {
	readonly #platform: NodeJS.Platform | undefined;
	readonly #workerNice: () => number;
	readonly #jobThreads: () => number;

	protected constructor(options: LaunchSettings) {
		this.#platform = options.platform;
		this.#jobThreads = options.jobThreads ?? (() => readJobThreads(join(getAgentDir(), "straw-boss")));
		this.#workerNice = options.workerNice ?? (() => readWorkerNice(join(getAgentDir(), "straw-boss")));
	}

	protected abstract placeSurface(opts: CreateSurfaceOptions): Promise<string>;
	protected abstract dispatchScript(surfaceId: string, command: string, script: LaunchScript): Promise<string>;

	async createSurface(opts: CreateSurfaceOptions): Promise<string> {
		await checkReview(false);
		return this.placeSurface(opts);
	}

	async runScript(surfaceId: string, command: string, options: ScriptOptions): Promise<string> {
		// Claim dispatch before any setup: even a failed attempt can consume the one-shot parent link.
		await checkReview(true);
		return this.dispatchScript(surfaceId, command, {
			...options,
			platform: this.#platform,
			before: this.launchLines(command),
		});
	}

	launchLines(command: string): string | undefined {
		if (!agentOf(command) && !/(?:^|\s)PI_SUBAGENT_NAME='/.test(command)) return undefined;
		return [
			this.workerLine(command),
			jobExports(this.#jobThreads()),
			admittedExports(command),
			parentExports(command),
			projectExports(),
			topExports(),
		].filter(Boolean).join("\n") || undefined;
	}

	workerLine(command: string): string | undefined {
		try {
			return niceLine(command, this.#workerNice(), this.#platform ?? process.platform);
		} catch {
			return undefined;
		}
	}
}
