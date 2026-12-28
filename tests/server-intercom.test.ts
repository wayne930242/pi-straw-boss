import { fakeCore } from "./fake-core.ts";
import { coreClient } from "../src/sbcore/client.ts";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { findIntercomDir, findTsx, loadIntercom, LoaderError, MIN_INTERCOM } from "../src/server/intercom.ts";

// docs/specs/2026-10-26-sb-backend.md, What the server runs from: the server finds tsx from its own package and pi-intercom beside it, and loads pi-intercom's client through
// tsx's scoped tsImport. These tests use a real layout in a temp folder, and tsx for real.

let base = "";
beforeEach(() => void (base = mkdtempSync(join(tmpdir(), "psb-ic-"))));
afterEach(() => rmSync(base, { recursive: true, force: true }));

const put = (file: string, text: string) => (mkdirSync(join(file, ".."), { recursive: true }), writeFileSync(file, text));
/** pi's npm layout: pi-straw-boss and pi-intercom side by side in node_modules; pi-intercom's modules are TypeScript, as it ships them. */
function layout(version = MIN_INTERCOM) {
	const nodeModules = join(base, "agent", "npm", "node_modules"), root = join(nodeModules, "pi-straw-boss"), intercom = join(nodeModules, "pi-intercom");
	put(join(root, "package.json"), JSON.stringify({ name: "pi-straw-boss", version: "0.0.0" }));
	put(join(intercom, "package.json"), JSON.stringify({ name: "pi-intercom", version }));
	put(join(intercom, "broker", "client.ts"), "let made: number = 0;\nexport class IntercomClient { id: number = ++made; }\n");
	put(join(intercom, "broker", "spawn.ts"), "export const spawned: string[][] = [];\nexport async function spawnBrokerIfNeeded(command: string, args: string[]): Promise<void> { spawned.push([command, ...args]); }\n");
	put(join(intercom, "config.ts"), "export function loadConfig(): { brokerCommand: string; brokerArgs: string[] } { return { brokerCommand: 'broker', brokerArgs: ['--x'] }; }\n");
	return { root, intercom, env: { PI_CODING_AGENT_DIR: join(base, "agent") } as NodeJS.ProcessEnv };
}

test("findIntercomDir finds pi-intercom beside the package, and STRAW_BOSS_INTERCOM first", () => {
	const l = layout();
	assert.deepEqual(findIntercomDir(l.env, l.root), { dir: l.intercom, version: MIN_INTERCOM });
	const other = join(base, "elsewhere");
	put(join(other, "package.json"), JSON.stringify({ version: "0.19.0" }));
	put(join(other, "broker", "client.ts"), "");
	assert.deepEqual(findIntercomDir({ ...l.env, STRAW_BOSS_INTERCOM: other }, l.root), { dir: other, version: "0.19.0" });
});

test("findIntercomDir refuses a pi-intercom older than the minimum, one without a readable version, and one that is not there, as an intercom LoaderError", () => {
	const old = layout("0.17.1");
	assert.throws(() => findIntercomDir(old.env, old.root), (e: unknown) => e instanceof LoaderError && e.code === "intercom" && /0\.17\.1.*older than 0\.18\.1/.test(e.message));
	writeFileSync(join(old.intercom, "package.json"), "not json");
	assert.throws(() => findIntercomDir(old.env, old.root), (e: unknown) => e instanceof LoaderError && e.code === "intercom" && /version could not be read/.test(e.message));
	rmSync(join(old.intercom, "broker"), { recursive: true });
	assert.throws(() => findIntercomDir(old.env, old.root), (e: unknown) => e instanceof LoaderError && e.code === "intercom" && /was not found/.test(e.message));
});

test("findTsx resolves tsx/esm/api from the package's own place, and a place with no tsx above it is a loader LoaderError naming it", () => {
	assert.match(findTsx(), /tsx[\\/]dist[\\/]esm[\\/]api[\\/]index\.mjs$/, "the ESM entry: Node 22.22.x cannot tsImport from the CommonJS one");
	const lonely = join(base, "no", "tsx", "here", "file.mjs");
	assert.throws(() => findTsx(lonely), (e: unknown) => e instanceof LoaderError && e.code === "loader" && e.message.includes(lonely));
});

test("findTsx takes a plain string export too, and a tsx without an ESM entry says so instead of asking for a reinstall", () => {
	const pkg = join(base, "p"), tsx = join(pkg, "node_modules", "tsx"), from = join(pkg, "file.mjs");
	put(join(tsx, "dist", "esm", "api", "index.mjs"), "");
	put(join(tsx, "package.json"), JSON.stringify({ name: "tsx", exports: { "./esm/api": "./dist/esm/api/index.mjs", "./package.json": "./package.json" } }));
	assert.equal(realpathSync(findTsx(from)), realpathSync(join(tsx, "dist", "esm", "api", "index.mjs")));
	put(join(tsx, "package.json"), JSON.stringify({ name: "tsx", exports: { "./package.json": "./package.json" } }));
	assert.throws(() => findTsx(from), (e: unknown) => e instanceof LoaderError && /has no ESM entry/.test(e.message) && !/reinstall/.test(e.message));
});

test("loadIntercom loads pi-intercom's three modules through tsx once, however often it connects; each connect starts the broker and makes a new client", async () => {
	const l = layout();
	const mod = await loadIntercom({ env: l.env, root: l.root });
	assert.equal(mod.version, MIN_INTERCOM);
	const first = await mod.connect(), second = await mod.connect(), third = await mod.connect();
	assert.notEqual(first, second);
	assert.equal(Object.getPrototypeOf(first), Object.getPrototypeOf(second), "the same module instance, so no hook and no copy per attempt");
	assert.equal(Object.getPrototypeOf(second), Object.getPrototypeOf(third));
	assert.deepEqual([first, second, third].map((c) => (c as unknown as { id: number }).id), [1, 2, 3], "one module instance counted all three");
});

test("loadIntercom with a counting loader: three modules once, the broker started at every connect, and a failed load is tried again", async () => {
	const l = layout();
	const loads: string[] = [];
	let started = 0, fail = true;
	const tsImport = async (specifier: string) => {
		loads.push(specifier.replace(/^.*pi-intercom\//, ""));
		if (fail) throw new Error("disk hiccup");
		if (specifier.endsWith("client.ts")) return { IntercomClient: class {} };
		if (specifier.endsWith("spawn.ts")) return { spawnBrokerIfNeeded: async () => void started++ };
		return { loadConfig: () => ({ brokerCommand: "b", brokerArgs: [] }) };
	};
	const mod = await loadIntercom({ env: l.env, root: l.root, tsImport });
	await assert.rejects(mod.connect(), /disk hiccup/);
	fail = false;
	loads.length = 0;
	await mod.connect();
	await mod.connect();
	await mod.connect();
	assert.deepEqual([...loads].sort(), ["broker/client.ts", "broker/spawn.ts", "config.ts"], "each module loaded once");
	assert.equal(started, 3);
});

test("a private server client fills a missing location without losing the client receiver or timeout", async t => {
	const l = layout(), server = await fakeCore(base);
	t.after(() => server.close());
	put(join(base, "agent", "straw-boss", "config.json"), JSON.stringify({ core: { home: base } }));
	await coreClient(base).request({ op: "open", id: "a", key: "a", cwd: base, argv: ["pi"], labels: { group: "wA" } });
	class IntercomClient {
		#pid = server.rows.get("a")!.pid;
		async listSessions(options: { timeoutMs: number }) { assert.equal(options.timeoutMs, 4321); return [{ id: "s", pid: this.#pid }]; }
	}
	const mod = await loadIntercom({ ...l, startBroker: false, tsImport: async () => ({ IntercomClient }) });
	const sessions = await (await mod.connect()).listSessions({ timeoutMs: 4321 });
	assert.equal(sessions[0]?.herdrLocation?.paneId, "core:a");
});

test("a load that fails names the Node version in its one error line", async () => {
	const l = layout();
	const tsImport = async () => { throw new Error("Cannot find module '/x/index.mjs'\n    at somewhere"); };
	const mod = await loadIntercom({ env: l.env, root: l.root, tsImport });
	await assert.rejects(mod.connect(), (e: unknown) => {
		const m = (e as Error).message;
		return !m.includes("\n") && m.includes(`Node ${process.version}`) && m.includes("Cannot find module '/x/index.mjs'") && m.includes("broker/client.ts");
	});
});

test("the broker sb starts keeps no pipe to sb: pi-intercom's default launch ties its stderr to the starter, and after the starter's end one failed client ends the broker with the mail it holds", async () => {
	const l = layout(), started: [string, string[]][] = [];
	let config = { brokerCommand: "npx", brokerArgs: ["--no-install", "tsx"] };
	const tsImport = async (specifier: string) => {
		if (specifier.endsWith("client.ts")) return { IntercomClient: class {} };
		if (specifier.endsWith("spawn.ts")) return { spawnBrokerIfNeeded: async (command: string, args: string[]) => void started.push([command, args]), getTsxLoaderPath: () => "/pkg/tsx/loader.mjs" };
		return { loadConfig: () => config };
	};
	const mod = await loadIntercom({ env: l.env, root: l.root, tsImport });
	await mod.connect();
	config = { brokerCommand: "mine", brokerArgs: ["--x"] };
	await mod.connect();
	assert.deepEqual(started, [[process.execPath, ["--import", pathToFileURL("/pkg/tsx/loader.mjs").href]], ["mine", ["--x"]]], "the same program, named outright, runs without the pipe; his own command stays");
});
