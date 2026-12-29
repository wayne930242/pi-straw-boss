import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { coreClient } from "../sbcore/client.ts";
import { coreSettings } from "../sbcore/config.ts";
import { located } from "../sbcore/location.ts";
import { findIntercom } from "./paths.ts";
import type { IntercomLike } from "./kit.ts";
import { newer } from "../semver.ts";

// The server's way to pi-intercom (docs/specs/2026-10-26-sb-backend.md, What the server runs from). pi-intercom ships TypeScript only, so its client needs a loader; the
// server loads that and nothing else through tsx's scoped `tsImport()`, so its own prebuilt code is never transformed. tsx is resolved from this package, never from
// beside pi-intercom, and pi-intercom 0.18.1 or newer is required (its mailbox keeps mail for a disconnected id, which the tower service relies on).

export const MIN_INTERCOM = "0.18.1";

export class LoaderError extends Error {
	/** `loader`: tsx is missing. `intercom`: pi-intercom is missing or older than MIN_INTERCOM. */
	code: "loader" | "intercom";
	constructor(code: "loader" | "intercom", message: string) {
		super(message);
		this.code = code;
	}
}

type TsImport = (specifier: string, parent: string) => Promise<Record<string, unknown>>;
interface ClientModule { IntercomClient: new () => IntercomLike }
interface SpawnModule { spawnBrokerIfNeeded(command: string, args: string[]): Promise<unknown>; getTsxLoaderPath?(): string }
interface ConfigModule { loadConfig(): { brokerCommand: string; brokerArgs: string[] } }

/**
 * Where tsx's API is, found from this package (`from`: a file URL or path inside it): the ESM entry of `tsx/esm/api`, read from tsx's `exports` map. `require.resolve`
 * would give the CommonJS entry, and on Node 22.22.x a `tsImport` run from that file cannot find its own ESM sibling. Throws a LoaderError naming the place it looked from.
 */
export function findTsx(from: string = import.meta.url): string {
	const place = from.startsWith("file:") ? fileURLToPath(from) : from;
	let manifest: string;
	try {
		manifest = createRequire(place).resolve("tsx/package.json");
	} catch {
		throw new LoaderError("loader", `tsx was not found from ${place}: it is a dependency of pi-straw-boss, so reinstall the package`);
	}
	let exp: unknown;
	try {
		exp = (JSON.parse(readFileSync(manifest, "utf8")) as { exports?: Record<string, unknown> }).exports?.["./esm/api"];
	} catch {}
	// The nested {import: {default}} shape of every tsx 4.15+, or a plain string.
	const entry = typeof exp === "string" ? exp : (exp as { import?: { default?: unknown } } | undefined)?.import?.default;
	const file = typeof entry === "string" ? join(dirname(manifest), entry) : undefined;
	if (file && existsSync(file)) return file;
	throw new LoaderError("loader", `tsx at ${dirname(manifest)} has no ESM entry for tsx/esm/api: pi-straw-boss needs tsx ^4.23.15`);
}
/** The version of the pi-intercom in `dir`. */
export function intercomVersion(dir: string): string | undefined {
	try {
		const version = (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { version?: unknown }).version;
		return typeof version === "string" ? version : undefined;
	} catch {
		return undefined;
	}
}
/** pi-intercom's folder, which must hold a version that is at least MIN_INTERCOM. */
export function findIntercomDir(env: NodeJS.ProcessEnv, root: string): { dir: string; version: string } {
	let dir: string;
	try {
		// `findIntercom` looks beside the package that holds the code under `<root>/src/server`, which is where pi installs both.
		dir = findIntercom(env, join(root, "src", "server"));
	} catch (error) {
		throw new LoaderError("intercom", `${(error as Error).message}; the sb server needs pi-intercom ${MIN_INTERCOM} or newer`);
	}
	const version = intercomVersion(dir);
	if (!version) throw new LoaderError("intercom", `pi-intercom's version could not be read from ${dir}; the sb server needs ${MIN_INTERCOM} or newer`);
	if (newer(MIN_INTERCOM, version)) throw new LoaderError("intercom", `pi-intercom ${version} (${dir}) is older than ${MIN_INTERCOM}, which the sb server needs: update it`);
	return { dir, version };
}

/**
 * How long the server's own clients give the broker to answer a heartbeat (pi-intercom reads `PI_INTERCOM_LIVENESS_TIMEOUT_MS` at each beat and caps it at its 30 s interval; its own default is 5 s).
 * A loaded machine answered 5 to 20 s late and every identity dropped at once (S4 of docs/specs/2026-12-03-priority-load.md). A value the user set is kept.
 */
export const LIVENESS_TIMEOUT_MS = 20_000;
/** Set beside the window when the server set it itself: a tower run drops both (runchild.ts `runEnv`) and keeps pi-intercom's own default. */
export const LIVENESS_SET = "STRAW_BOSS_LIVENESS_SET";
export function heartbeatWindow(env: NodeJS.ProcessEnv = process.env): void {
	if (env.PI_INTERCOM_LIVENESS_TIMEOUT_MS) return;
	env.PI_INTERCOM_LIVENESS_TIMEOUT_MS = String(LIVENESS_TIMEOUT_MS);
	env[LIVENESS_SET] = "1";
}
/** Why a broker connection dropped, from the error pi-intercom's client gives its `disconnected` event: a heartbeat that was not answered, a socket error, or a close. */
export function dropReason(error: unknown): { why: string; text: string } {
	const e = error as { code?: unknown; message?: unknown } | undefined, text = String(e?.message ?? error ?? "").replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").slice(0, 160);
	const why = /timeout/i.test(text) ? "heartbeat-timeout" : typeof e?.code === "string" ? `socket-${e.code}` : /refused/i.test(text) ? "refused" : "closed";
	return { why, text };
}

export interface IntercomModule {
	dir: string;
	version: string;
	/** A client of the broker, with the broker started first when none runs. */
	connect(): Promise<IntercomLike>;
}
export interface LoadOptions {
	env: NodeJS.ProcessEnv;
	stateDir?: string;
	/** The package folder (version.ts `packageRoot`). */
	root: string;
	/** Where tsx is looked for from; this module's own file by default. */
	from?: string;
	tsImport?: TsImport;
	/** A dry-run may contact a broker already up but must not start one. */
	startBroker?: boolean;
	/** The environment pi-intercom's client reads its heartbeat window from: this process's. */
	clientEnv?: NodeJS.ProcessEnv;
}
/** Checks that the server can reach pi-intercom, and returns the way to. Throws a LoaderError when it cannot; nothing is loaded yet. */
export async function loadIntercom({ env, stateDir, root, from, tsImport, startBroker = true, clientEnv = process.env }: LoadOptions): Promise<IntercomModule> {
	const api = findTsx(from);
	const { dir, version } = findIntercomDir(env, root);
	let load = tsImport;
	// SAFETY: each file is one of pi-intercom's modules at the version checked above; the interfaces name only the members the server uses.
	const needed = async <T>(file: string) => {
		try {
			load ??= ((await import(pathToFileURL(api).href)) as { tsImport: TsImport }).tsImport;
			return (await load(pathToFileURL(join(dir, file)).href, import.meta.url)) as T;
		} catch (error) {
			// One line, and the Node version in it: a tsx that works on one Node and not another is told apart from a broken install by this.
			throw new Error(`tsx could not load pi-intercom's ${file} on Node ${process.version}: ${((error as Error).message ?? String(error)).split("\n")[0]}`, { cause: error });
		}
	};
	// Each tsImport registers a loader hook and makes a fresh copy of what it loads (tsx 4), so a connect that loaded again at every retry would leak both while the broker is down:
	// the three modules are loaded once. A load that failed is not kept, so the next attempt tries again.
	let modules: Promise<{ client: ClientModule; spawn: SpawnModule; config: ConfigModule }> | undefined;
	const loaded = () => (modules ??= Promise.all([needed<ClientModule>("broker/client.ts"), needed<SpawnModule>("broker/spawn.ts"), needed<ConfigModule>("config.ts")]).then(
		([client, spawn, config]) => ({ client, spawn, config }),
		(error: unknown) => { modules = undefined; throw error; },
	));
	return {
		dir, version,
		async connect() {
			const { client, spawn, config } = await loaded();
			if (startBroker) {
				const { brokerCommand, brokerArgs } = config.loadConfig();
				// pi-intercom's default launch keeps the broker's stderr as a pipe to its starter. Once that process has ended (each restart of this server), the next client that fails makes the broker write there, and the write ends it with
				// the mail it holds (12/26, twice). The same program named outright gets no pipe.
				const loader = brokerCommand === "npx" && brokerArgs.join(" ") === "--no-install tsx" ? spawn.getTsxLoaderPath?.() : undefined;
				await (loader ? spawn.spawnBrokerIfNeeded(process.execPath, ["--import", pathToFileURL(loader).href]) : spawn.spawnBrokerIfNeeded(brokerCommand, brokerArgs));
			}
			heartbeatWindow(clientEnv);
			const connection = new client.IntercomClient(), settings = coreSettings({ env, stateDir });
			if (settings) connection.listSessions = located(connection, coreClient(settings.home));
			return connection;
		},
	};
}
