import { execFile, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { system32Path } from "../winpath.ts";
import { readTowerRuns } from "../server/towerruns.ts";
import type { PackagePreview } from "../contracts/toolbox.ts";
import { resolvePi } from "../server/runchild.ts";
import { plain, record, strings, ToolboxFailure, type Settings } from "./files.ts";
import { purpose } from "./purposes.ts";

export const exact = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;
export function npmSpec(value: string) {
	const m = /^(?:npm:)?((?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*)(?:@([^@\s]+))?$/.exec(value);
	if (!m || value.length > 260 || (m[2] && !exact.test(m[2]))) throw new ToolboxFailure(400, "invalid", "Use an npm name, optionally with an exact version.");
	return { name: m[1], version: m[2] };
}
export const author = (v: unknown) => typeof v === "string" ? v.split(/[<(]/)[0].trim() : record(v) && typeof v.name === "string" ? v.name : undefined;
export function installError(error: unknown) {
	const message = error instanceof Error ? error.message : String(error);
	const reason = message.replace(/^Command failed:.*$|^.* failed with code \d+\s*$/gm, "").replace(/npm:[^\s]+/g, "");
	const code = /ENOSPC|no space left|disk full/i.test(reason) ? "space" : /E404|\b404\b|not found|ETARGET/i.test(reason) ? "not_found"
		: /EBADENGINE|unsupported engine|requires (?:a newer )?pi|peer .*pi-coding-agent/i.test(reason) ? "pi_version"
		: /(?:^|\s)network\b|fetch failed|ECONN|EAI_AGAIN|ENOTFOUND|ETIMEDOUT|\btimeout\b|timed out|EPIPE|socket hang up/i.test(reason) ? "network" : "install";
	return new ToolboxFailure(502, code, message);
}
async function get(url: string) {
	const r = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(10_000) });
	if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
	const result: unknown = await r.json();
	if (!record(result)) throw new Error("Unexpected npm response.");
	return result;
}
export interface Registry {
	lookup(name: string, version?: string): Promise<PackagePreview>;
	search(query: string): Promise<PackagePreview[]>;
	install(source: string, base: string, user: Settings): Promise<void>;
}
export function registry(env: NodeJS.ProcessEnv, dir: string, stateDir = dir): Registry {
	return {
		async lookup(name, version) {
			const [pkg, count] = await Promise.all([
				get(`https://registry.npmjs.org/${encodeURIComponent(name)}/${version ?? "latest"}`),
				get(`https://api.npmjs.org/downloads/point/last-month/${name.split("/").map(encodeURIComponent).join("/")}`).catch(() => undefined),
			]);
			if (pkg.name !== name || typeof pkg.version !== "string" || !exact.test(pkg.version) || (version && pkg.version !== version)) throw new Error("Unexpected npm package or version.");
			return { name, version: pkg.version, author: author(pkg.author), purpose: purpose(name, pkg.description), downloads: typeof count?.downloads === "number" ? count.downloads : null };
		},
		async search(query) {
			const found = await get(`https://registry.npmjs.org/-/v1/search?size=20&text=${encodeURIComponent(`keywords:pi-package ${query}`)}`);
			return (Array.isArray(found.objects) ? found.objects : []).flatMap((item: unknown) => {
				if (!record(item) || !record(item.package)) return [];
				const { name, version, author: by, description } = item.package;
				if (typeof name !== "string" || typeof version !== "string" || !exact.test(version)) return [];
				return [{ name, version, author: author(by), purpose: purpose(name, description), downloads: record(item.downloads) && typeof item.downloads.monthly === "number" ? item.downloads.monthly : null }];
			});
		},
		async install(source, base, user) {
			// Pi writes its settings in place. Give that write a private file and point only its npm
			// directory at the destination. The real declaration is published by replace(), once.
			const { name, version } = npmSpec(source);
			if (!version || source !== `npm:${name}@${version}`) throw new ToolboxFailure(400, "invalid", "An exact npm version is required.");
			const pi = resolvePi(env, readTowerRuns(stateDir).pi), npm = join(base, "npm");
			plain(base); plain(npm);
			mkdirSync(npm, { recursive: true, mode: 0o700 });
			mkdirSync(dir, { recursive: true, mode: 0o700 });
			const stage = mkdtempSync(join(dir, "install-"));
			try {
				symlinkSync(npm, join(stage, "npm"), "junction");
				writeFileSync(join(stage, "settings.json"), JSON.stringify({ npmCommand: strings(user.npmCommand) ? user.npmCommand : undefined }), { mode: 0o600 });
				await new Promise<void>((resolve, reject) => {
					const windows = process.platform === "win32";
					const child = spawn(pi.node, [pi.cli, "install", source, "--no-approve"], {
						cwd: stage, env: { ...env, PI_CODING_AGENT_DIR: stage }, detached: !windows, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
					});
					let detail = "", expired = false;
					for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", chunk => { detail = (detail + chunk).slice(-65536); });
					const timer = setTimeout(() => {
						if (!child.pid) return;
						expired = true;
						if (windows) execFile(system32Path("taskkill.exe"), ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }, () => {});
						else try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
					}, 180_000);
					child.once("error", e => { clearTimeout(timer); reject(e); });
					child.once("close", code => {
						clearTimeout(timer);
						if (expired) reject(new Error("Install timed out."));
						else if (code !== 0) reject(new Error(detail.trim() || `Install failed (${code}).`)); else resolve();
					});
				});
			} finally { rmSync(stage, { recursive: true, force: true }); }
		},
	};
}
