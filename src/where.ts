import { paneId as corePane } from "./sbcore/ids.ts";
import { orcaContext as orcaSigns, type OrcaContext } from "./host/orca-context.ts";

type Host = { kind: "herdr" | "core" | "none" } | { kind: "orca"; context: OrcaContext };

/** The starter's identity, not the routing a detached server must keep. */
export const isLocationKey = (key: string) => /^(HERDR_PANE_ID|HERDR_TAB_ID|HERDR_WORKSPACE_ID|SBCORE_ID)$/.test(key);

/** Raw ids stay distinct from host detection: HERDR_ENV alone is not a pane, nor is a core session. */
export function where(env: NodeJS.ProcessEnv) {
	const paneId = env.HERDR_PANE_ID, herdrEnv = env.HERDR_ENV === "1", coreId = env.SBCORE_ID;
	return {
		paneId, tabId: env.HERDR_TAB_ID, workspaceId: env.HERDR_WORKSPACE_ID, herdrEnv, coreId,
		get sbPane() { return paneId || (coreId && this.host.kind === "core" ? corePane(coreId) : undefined); },
		// Reading a pane id must not consult the working directory of an Orca chat.
		get host(): Host {
			if (paneId || herdrEnv) return { kind: "herdr" };
			const context = orcaSigns(env);
			if (context) return { kind: "orca", context };
			return { kind: coreId ? "core" : "none" };
		},
	};
}

/** Provider selection and later checks of the parent must apply the same precedence. */
export function orcaContext(env = process.env): OrcaContext | undefined {
	const { host } = where(env);
	return host.kind === "orca" ? host.context : undefined;
}
