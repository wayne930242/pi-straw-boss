// Copied from pi-herdr-agents f1590cb (MIT, Copyright (c) 2026 Giuseppe Rodriguez); see NOTICE.md. Split from herdr.ts.
import {
	DEFAULT_MIN_SPLIT_COLS,
	parsePaneConfig,
} from "@weihung1017/maestro/core/config/pane-config";
import { where } from "../../where.ts";
import { canSplitParent } from "./split-capacity.ts";
import { placement, withPlacement } from "./placement-queue.ts";
import { resolve, relative, isAbsolute, sep } from "node:path";
import { isNonEmptyString, isString } from "@weihung1017/maestro/core/config/type-guards";
import { Deadline } from "@weihung1017/maestro/core/deadline";
import {
	realpathWithoutOpening,
} from "@weihung1017/maestro/core/realpath-without-opening";
import {
	AcquisitionUncertainError,
	isAcquisitionUncertainError,
	type AcquisitionControl,
	type RecoveredWorktreeProvisioning,
	type UncertainAcquisition,
} from "@weihung1017/maestro/core/surface-provider";
import {
	herdrExecAsync,
	HerdrClientError,
	HERDR_PLACEMENT_TIMEOUT_MS,
	HERDR_COSMETIC_TIMEOUT_MS,
	parseHerdrJson,
} from "./herdr-cli.ts";

function extractHerdrPaneId(output: string, context: string): string {
	const parsed = parseHerdrJson(output);
	const paneId = parsed?.result?.pane?.pane_id;
	if (!isString(paneId) || !paneId) {
		throw new Error(
			`Unexpected herdr ${context} output: ${output.trim() || "(empty)"}`,
		);
	}
	return paneId;
}

function extractHerdrRootPaneId(output: string, context: string): string {
	const parsed = parseHerdrJson(output);
	const paneId = parsed?.result?.root_pane?.pane_id;
	if (!isString(paneId) || !paneId) {
		throw new Error(
			`Unexpected herdr ${context} output: ${output.trim() || "(empty)"}`,
		);
	}
	return paneId;
}

function buildCurrentPaneArgs(): string[] {
	return ["pane", "current", "--current"];
}

interface HerdrCurrentPaneInfo {
	pane_id: string;
	tab_id: string;
	workspace_id: string;
	/** Directories the caller pane reports; absent when Herdr omits them. */
	cwds: string[];
}

export async function getHerdrCurrentPaneInfo(
	timeout?: number,
): Promise<HerdrCurrentPaneInfo> {
	// Inherited IDs go stale after a pane moves. Herdr resolves the calling
	// terminal's original identity to its live pane, tab, and workspace.
	const output = await herdrExecAsync(buildCurrentPaneArgs(), timeout);
	const parsed = parseHerdrJson(output);
	const pane = parsed?.result?.pane;
	if (
		!isString(pane?.pane_id) ||
		!isString(pane?.tab_id) ||
		!isString(pane?.workspace_id)
	) {
		throw new Error(
			`Unexpected herdr pane current output: ${output.trim() || "(empty)"}`,
		);
	}
	return {
		pane_id: pane.pane_id,
		tab_id: pane.tab_id,
		workspace_id: pane.workspace_id,
		cwds: [pane.cwd, pane.foreground_cwd].filter(isNonEmptyString),
	};
}

function buildTabCreateArgs(
	name: string,
	cwd: string,
	workspaceId: string,
): string[] {
	return [
		"tab",
		"create",
		"--workspace",
		workspaceId,
		"--label",
		name,
		"--cwd",
		cwd,
		"--no-focus",
	];
}

function buildPaneSplitArgs(
	parentPaneId: string,
	direction: "right" | "down",
	cwd: string,
): string[] {
	return [
		"pane",
		"split",
		parentPaneId,
		"--direction",
		direction,
		"--no-focus",
		"--cwd",
		cwd,
	];
}

export async function mutate<T>(
	args: string[],
	deadline: Deadline,
	uncertainty: UncertainAcquisition,
	parse: (output: string) => T,
	signal?: AbortSignal,
): Promise<T> {
	signal?.throwIfAborted();
	const timeout = deadline.remainingMs();
	let output: string | undefined;
	try {
		output = await herdrExecAsync(args, timeout);
		return parse(output);
	} catch (error) {
		if (error instanceof HerdrClientError) {
			if (error.kind === "not-spawned") throw error;
			output ??= error.stdout;
		}
		// Untimely/partial receipts can name retained resources, never authorize
		// late dispatch, adoption by label, or automatic deletion.
		const result = parseHerdrJson(output ?? "")?.result;
		const paneId = result?.root_pane?.pane_id ?? result?.pane?.pane_id;
		if (uncertainty.kind === "surface-create" && isNonEmptyString(paneId))
			uncertainty = { ...uncertainty, observedSurfaceId: paneId };
		if (
			uncertainty.kind === "worktree-create" &&
			isNonEmptyString(result?.worktree?.path) &&
			isNonEmptyString(result?.worktree?.branch)
		) {
			const recovered: RecoveredWorktreeProvisioning = {
				path: result.worktree.path,
				branch: result.worktree.branch,
			};
			if (isNonEmptyString(result.workspace?.workspace_id))
				recovered.workspaceId = result.workspace.workspace_id;
			if (isNonEmptyString(paneId)) {
				recovered.paneId = paneId;
				placement.retained.add(paneId);
			}
			uncertainty = { ...uncertainty, recovered };
		}
		throw new AcquisitionUncertainError(
			`Herdr acquisition uncertain; no fallback is safe. Observed acquisition: ${JSON.stringify(uncertainty)}. ${error instanceof Error ? error.message : String(error)}`,
			uncertainty,
			{ cause: error },
		);
	}
}

async function renamePane(paneId: string, name: string): Promise<void> {
	try {
		await herdrExecAsync(
			["pane", "rename", paneId, name],
			HERDR_COSMETIC_TIMEOUT_MS,
		);
	} catch {
		/* cosmetic; never lose returned ownership */
	}
}

export async function createHerdrSurface(
	name: string,
	cwd = process.cwd(),
	control?: AcquisitionControl,
): Promise<string> {
	const deadline = Deadline.after(HERDR_PLACEMENT_TIMEOUT_MS);
	const paneId = await withPlacement(deadline, control?.signal, async () => {
		const { workspace_id: workspaceId } = await getHerdrCurrentPaneInfo(
			deadline.remainingMs(),
		);
		return mutate(
			buildTabCreateArgs(name, cwd, workspaceId),
			deadline,
			{ kind: "surface-create", placement: "tab", workspaceId },
			(output) => extractHerdrRootPaneId(output, "tab create"),
			control?.signal,
		);
	});
	await renamePane(paneId, name);
	return paneId;
}

interface OwnedAgentsTab {
	workspaceId: string;
	panes: Set<string>;
	retainedPaneId?: string;
	/** An unproven split may still consume capacity; never reuse this tab. */
	uncertainSplit?: AcquisitionUncertainError;
}

// In-memory ownership survives /reload, not process restart. Separate parent
// processes never adopt tabs by label or share a capacity reservation.
const agentsTabsKey = Symbol.for("pi-herdr-subagents:agents-tabs");
// SAFETY: this extension alone writes this process-local symbol.
const placementGlobal = globalThis as typeof globalThis & {
	[agentsTabsKey]?: Map<string, OwnedAgentsTab>;
};
export const agentsTabs = (placementGlobal[agentsTabsKey] ??= new Map<
	string,
	OwnedAgentsTab
>());

function canonicalPath(path: string): string {
	try {
		return realpathWithoutOpening(path);
	} catch {
		return resolve(path);
	}
}

function containsCwd(root: string, cwd: string): boolean {
	const child = relative(root, cwd);
	return (
		child === "" ||
		(child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child))
	);
}

export async function placementPanes(timeout?: number): Promise<
	Array<{
		pane_id: string;
		tab_id: string;
		workspace_id: string;
	}>
> {
	const parsed = parseHerdrJson(
		await herdrExecAsync(["pane", "list"], timeout),
	);
	const panes = parsed?.result?.panes;
	if (
		parsed?.result?.type !== "pane_list" ||
		!Array.isArray(panes) ||
		panes.some(
			(pane) =>
				!isString(pane?.pane_id) ||
				!isString(pane?.tab_id) ||
				!isString(pane?.workspace_id),
		)
	) {
		throw new Error("Unexpected herdr pane list output for placement");
	}
	return panes;
}

/**
 * Pick the workspace for a grouped child. The longest checkout containing the
 * child's cwd is the project's home. The caller stays put when it is that
 * workspace or is itself working inside that checkout, so a pane in an
 * unbound workspace keeps its children beside it; only a different project
 * moves the child. No matching checkout means the caller's workspace.
 */
function chooseGroupedWorkspace(
	callerWorkspace: string,
	callerCwds: readonly string[],
	target: string,
	workspaces: ReadonlyArray<{ workspaceId: string; checkoutPath?: string }>,
): string {
	let match: { workspaceId: string; checkoutPath: string } | undefined;
	for (const { workspaceId, checkoutPath } of workspaces) {
		if (!checkoutPath || !containsCwd(checkoutPath, target)) continue;
		if (
			!match ||
			checkoutPath.length > match.checkoutPath.length ||
			(checkoutPath.length === match.checkoutPath.length &&
				workspaceId === callerWorkspace)
		) {
			match = { workspaceId, checkoutPath };
		}
	}
	if (!match || match.workspaceId === callerWorkspace) return callerWorkspace;
	const matchedCheckout = match.checkoutPath;
	return callerCwds.some((callerCwd) =>
		containsCwd(matchedCheckout, canonicalPath(callerCwd)),
	)
		? callerWorkspace
		: match.workspaceId;
}

export async function createHerdrGroupedSurface(
	name: string,
	cwd: string,
	maxPerTab: number,
	direction: "right" | "down",
	control?: AcquisitionControl,
	deadline = Deadline.after(HERDR_PLACEMENT_TIMEOUT_MS),
	protectCallerTab = false,
): Promise<string> {
	const acquired = await withPlacement(deadline, control?.signal, async () => {
		const caller = await getHerdrCurrentPaneInfo(deadline.remainingMs());
		const callerWorkspace = caller.workspace_id;
		const parsed = parseHerdrJson(
			await herdrExecAsync(["workspace", "list"], deadline.remainingMs()),
		);
		const workspaces = parsed?.result?.workspaces;
		if (
			parsed?.result?.type !== "workspace_list" ||
			!Array.isArray(workspaces)
		) {
			throw new Error("Unexpected herdr workspace list output for placement");
		}
		const panes = await placementPanes(deadline.remainingMs());
		const workspaceId = chooseGroupedWorkspace(
			callerWorkspace,
			caller.cwds,
			canonicalPath(cwd),
			workspaces.map((workspace) => {
				if (!isString(workspace?.workspace_id))
					throw new Error("Unexpected herdr workspace identity");
				// Herdr exposes checkout ownership, but no stable non-Git workspace
				// root. A shell's incidental cwd is not a workspace association.
				const checkout = workspace.worktree?.checkout_path;
				return {
					workspaceId: workspace.workspace_id,
					checkoutPath: isString(checkout)
						? canonicalPath(checkout)
						: undefined,
				};
			}),
		);

		// Only inspect/create/record holds the reload-shared placement reservation.
		let paneId: string | undefined;
		for (const [tabId, owned] of agentsTabs) {
			if (
				owned.workspaceId !== workspaceId ||
				owned.uncertainSplit ||
				(protectCallerTab && tabId === caller.tab_id)
			)
				continue;
			const live = panes.filter(
				(pane) => pane.tab_id === tabId && pane.workspace_id === workspaceId,
			);
			if (live.length === 0) {
				agentsTabs.delete(tabId);
				continue;
			}
			if (live.length >= maxPerTab) continue;
			// The tab ID remains ours even when only user-added panes survive.
			const anchor =
				live.find((pane) => owned.panes.has(pane.pane_id)) ?? live[0];
			try {
				paneId = await mutate(
					buildPaneSplitArgs(anchor.pane_id, direction, cwd),
					deadline,
					{
						kind: "surface-create",
						placement: "split",
						workspaceId,
						anchorSurfaceId: anchor.pane_id,
					},
					(output) => extractHerdrPaneId(output, "pane split"),
					control?.signal,
				);
			} catch (error) {
				if (isAcquisitionUncertainError(error)) owned.uncertainSplit = error;
				throw error;
			}
			owned.panes.add(paneId);
			break;
		}
		if (!paneId) {
			const count = [...agentsTabs.values()].filter(
				(tab) => tab.workspaceId === workspaceId,
			).length;
			const label = count === 0 ? "Agents" : `Agents ${count + 1}`;
			const created = await mutate(
				buildTabCreateArgs(label, cwd, workspaceId),
				deadline,
				{ kind: "surface-create", placement: "tab", workspaceId },
				(output) => ({
					paneId: extractHerdrRootPaneId(output, "tab create"),
					tabId: parseHerdrJson(output)?.result?.tab?.tab_id,
				}),
				control?.signal,
			);
			paneId = created.paneId;
			// A known pane remains owned even when optional grouping metadata is absent.
			if (isString(created.tabId) && created.tabId)
				agentsTabs.set(created.tabId, {
					workspaceId,
					panes: new Set([paneId]),
				});
		}
		return paneId;
	});
	await renamePane(acquired, name);
	return acquired;
}

export async function createHerdrSurfaceSplit(
	name: string,
	direction: "right" | "down",
	cwd = process.cwd(),
	control?: AcquisitionControl,
	config = parsePaneConfig({}),
): Promise<string> {
	const deadline = Deadline.after(HERDR_PLACEMENT_TIMEOUT_MS);
	const paneId = await withPlacement(deadline, control?.signal, async () => {
		const parentPaneId = where(process.env).paneId;
		if (!parentPaneId && direction === "down")
			throw new Error("HERDR_PANE_ID not set");
		if (
			!parentPaneId ||
			!(await canSplitParent(
				parentPaneId,
				direction,
				config.minSplitCols ?? DEFAULT_MIN_SPLIT_COLS,
				deadline.remainingMs(),
			))
		)
			return undefined;
		return mutate(
			buildPaneSplitArgs(parentPaneId, direction, cwd),
			deadline,
			{
				kind: "surface-create",
				placement: "split",
				anchorSurfaceId: parentPaneId,
			},
			(output) => extractHerdrPaneId(output, "pane split"),
			control?.signal,
		);
	});
	if (!paneId)
		return createHerdrGroupedSurface(
			name,
			cwd,
			config.maxPerTab,
			direction,
			control,
			deadline,
			true,
		);
	await renamePane(paneId, name);
	return paneId;
}
