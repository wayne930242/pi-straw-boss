import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { createPiScriptShellResolver } from "@weihung1017/maestro/adapters/pi/script-shell";
import type { HerdrBinding } from "@weihung1017/maestro/core/config/herdr-config";
import type { PaneConfig } from "@weihung1017/maestro/core/config/pane-config";
import type { ScriptShellResolver } from "@weihung1017/maestro/core/script-launch";
import type { HostSurfaceBinding } from "@weihung1017/maestro/runtime/host-surface-binding";
import type { PiLaunchSnapshot } from "@weihung1017/maestro/runtime/pi-run-session-types";
import { herdrApi, herdrCall, herdrRun, herdrWorld, socketRun, worldOf, type HerdrCall } from "./herdr.ts";
import type { HerdrSurfaceProvider } from "./host/herdr/herdr-surface-provider.ts";
import type { herdrMarkerWriter, herdrMarkerSessionReader } from "./host/marker-transport.ts";
import type { OrcaProvider } from "./host/orca.ts";
import { herdrEvents, herdrWatch } from "./server-watch.ts";
import type { Deps } from "./state.ts";
import { coreSettings, defaultBin } from "./sbcore/config.ts";
import { coreClient } from "./sbcore/client.ts";
import { routeCore } from "./sbcore/router.ts";
import { paneRows } from "./sbcore/facts.ts";
import { orcaContext, where } from "./where.ts";
import type { CoreProvider } from "./sbcore/surface.ts";

type Access = Pick<Deps, "run" | "world" | "api" | "call" | "watch" | "events">;

/** A supplied run answers even the listings; the real host reads one snapshot instead. */
export const worldFor = (d: Pick<Access, "run" | "world">, call: HerdrCall) => d.world ?? (d.run ? worldOf(d.run) : herdrWorld(call));

// Only the pi entry loads these constructors. Importing them here would pull pi into the standalone server.
interface Workers {
	HerdrSurfaceProvider: typeof HerdrSurfaceProvider;
	OrcaProvider: typeof OrcaProvider;
	CoreProvider: typeof CoreProvider;
	createPiScriptShellResolver: typeof createPiScriptShellResolver;
	herdrMarkerWriter: typeof herdrMarkerWriter;
	herdrMarkerSessionReader: typeof herdrMarkerSessionReader;
}

type Options = Access & Pick<Deps, "env" | "stateDir"> & { socket?: string; coreWorkers?: boolean };
/** Core is opt-in. The base transport stays intact when there is nothing to route. */
export function hostFor(d: { workers: Workers }): ReturnType<typeof workerHost>;
export function hostFor(d: "cli"): typeof herdrRun;
export function hostFor(d?: Options): Required<Access>;
export function hostFor(d: Options | { workers: Workers } | "cli" = {}): Required<Access> | ReturnType<typeof workerHost> | typeof herdrRun {
	if (d === "cli") return coreSettings() ? hostFor({ run: herdrRun }).run : herdrRun;
	if ("workers" in d) return workerHost(d.workers);
	const call = d.call ?? herdrCall(d.socket);
	const base = {
		call, run: d.run ?? socketRun(herdrRun, call), world: worldFor(d, call),
		api: d.api ?? herdrApi(d.socket), watch: d.watch ?? herdrWatch(d.socket), events: d.events ?? herdrEvents(d.socket),
	};
	const settings = coreSettings(d);
	if (!settings || d.run?.core) return base;
	const router = routeCore(base, coreClient(settings.home), {
		self: settings.self, bin: settings.bin ?? defaultBin(), splits: !!d.coreWorkers, herdrSocket: d.socket ?? (d.env ?? process.env).HERDR_SOCKET_PATH,
		newMains: cwd => !!coreSettings(d)?.scope?.usesCore(cwd),
	});
	const world = d.world ? async (tabsOf?: string) => {
		const merged = await router.merge(await base.world(tabsOf));
		return { ...merged, panes: paneRows(merged), tabs: tabsOf ? merged.tabs.filter(t => t.workspace_id === tabsOf) : [] };
	} : d.run ? worldOf(router.run) : herdrWorld(router.call);
	return { ...router, watch: base.watch, world };
}

// Adapted from pi-herdr-agents f1590cb (MIT, Copyright (c) 2026 Giuseppe Rodriguez); see NOTICE.md.
function workerHost({ HerdrSurfaceProvider, OrcaProvider, CoreProvider, createPiScriptShellResolver, herdrMarkerWriter, herdrMarkerSessionReader }: Workers) {
	// Maestro retains the owner on /reload but calls the new binding for each launch. Cancellation needs that same owner.
	const OWNER = Symbol.for("pi-straw-boss/orca-owner/v1");
	const CORE = Symbol.for("pi-straw-boss/core-owner/v1");
	const owners = globalThis as typeof globalThis & { [OWNER]?: OrcaProvider; [CORE]?: CoreProvider };
	function registerOrcaQuit(pi: ExtensionAPI) {
		const stop = owners[OWNER]?.stopLinks; // A retired API cannot stop a new owner.
		if (stop) pi.on("session_shutdown", event => { if (event.reason === "quit") stop(); });
	}
	function resolveHerdrBinding(): HerdrBinding {
		return { backend: "legacy" }; // Both providers use Maestro's non-native launch path, never Herdr Core.
	}
	function createHerdrProvider(_binding: HerdrBinding, paneConfig: PaneConfig, resolveScriptShell?: ScriptShellResolver) {
		return new HerdrSurfaceProvider({ paneConfig, resolveScriptShell });
	}
	function createLaunchSurfaceProvider(snapshot: PiLaunchSnapshot) {
		return new HerdrSurfaceProvider({
			paneConfig: snapshot.paneConfig,
			// On Windows resolve bash from the launching session's settings and trust decision, never assume trust.
			resolveScriptShell: createPiScriptShellResolver(snapshot.scriptShell ?? { cwd: snapshot.parent.cwd, projectTrusted: false }),
		});
	}
	const hostSurfaceBinding: HostSurfaceBinding = {
		resolve: resolveHerdrBinding,
		createProvider(binding, paneConfig, resolveScriptShell) {
			owners[OWNER]?.stopLinks?.(); // An owner from before this feature may still occupy the global slot.
			delete owners[CORE];
			const at = where(process.env);
			if (at.host.kind === "orca") return owners[OWNER] = new OrcaProvider(at.host.context, paneConfig.maxPerTab);
			delete owners[OWNER];
			if (at.host.kind === "core") {
				const { run, call } = hostFor({ coreWorkers: true });
				return owners[CORE] = new CoreProvider(at.sbPane!, run.core!, call);
			}
			return createHerdrProvider(binding, paneConfig, resolveScriptShell);
		},
		createLaunchProvider(snapshot) {
			const context = orcaContext();
			if (owners[OWNER]) {
				if (context && "sessionId" in context && snapshot.parent.cwd !== context.cwd)
					throw new Error("Orca chat launch requires the original worktree as the parent cwd");
				return owners[OWNER];
			}
			if (context) throw new Error("Restart Pi to switch the terminal host to Orca");
			return owners[CORE] ?? createLaunchSurfaceProvider(snapshot);
		},
		markers() {
			if (owners[OWNER] || owners[CORE] || orcaContext() || where(process.env).host.kind === "core") return undefined;
			const path = process.env.HERDR_SOCKET_PATH;
			return path ? { write: herdrMarkerWriter(path), readSession: herdrMarkerSessionReader(path) } : undefined;
		},
	};
	return { hostSurfaceBinding, registerOrcaQuit, resolveHerdrBinding, createHerdrProvider, createLaunchSurfaceProvider };
}
