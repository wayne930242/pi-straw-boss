import { readFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import type { Plugin } from "vite";

// The service worker of the phone's notices (gui/sw.ts) as one script at the top of the build, `sw.js`: a worker's folder is its scope, and the page's own is the top one. Its name has no hash and it is not in `.wire/list.json`
// (vite-wire.ts), so the server sends it with no-store and a browser finds a newer one. What it needs is written into it, its sentences (`sw_*` of gui/messages) and its picture: it fetches nothing to show a notice.

/** The worker's script, from the page's folder. */
export async function workerFile(gui: string): Promise<string> {
	const words = Object.fromEntries(["zh-TW", "en"].map((locale) => [locale, Object.fromEntries(Object.entries(JSON.parse(readFileSync(join(gui, "messages", `${locale}.json`), "utf8")) as Record<string, string>).filter(([id]) => id.startsWith("sw_")))]));
	const made = await build({
		entryPoints: [join(gui, "sw.ts")], bundle: true, write: false, minify: true, format: "iife", target: "chrome100", charset: "utf8", logLevel: "silent",
		define: { __WORDS__: JSON.stringify(words), __BADGE__: JSON.stringify(`data:image/png;base64,${readFileSync(join(gui, "notice.png")).toString("base64")}`) },
	});
	return made.outputFiles[0]!.text;
}
export const pushWorker = (gui: string): Plugin => ({
	name: "sb-push-worker", apply: "build",
	async generateBundle() { this.emitFile({ type: "asset", fileName: "sw.js", source: await workerFile(gui) }); },
});
