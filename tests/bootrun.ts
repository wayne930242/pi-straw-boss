import { readFileSync } from "node:fs";
import { manifests } from "./theme-fixture.ts";
import vm from "node:vm";

// gui/boot.js run in a page of plain objects (tests/view.test.ts, tests/zen-mode.test.ts): what it did to <html>, the theme-color, the icon, and what it wrote.
const BOOT = readFileSync(new URL("../gui/boot.js", import.meta.url), "utf8");
/** The build's map as the build writes it: Zen is a mode (`mode: true`), built as a theme. */
export const MAP = JSON.stringify({ standard: manifests.standard, geek: { ...manifests.geek, css: "themes/geek/geek-x.css", icon: "icon.svg" }, raven: { ...manifests.raven, css: "themes/raven/raven-x.css", icon: "themes/raven/favicon-x.svg" }, quiet: { ...manifests.quiet, css: "themes/quiet/quiet-x.css", icon: "icon.svg" }, storybook: { ...manifests.storybook, css: "themes/storybook/storybook-x.css", icon: "themes/storybook/favicon-x.svg" }, zen: { ...manifests.zen, css: "themes/zen/zen-x.css", icon: "themes/zen/favicon-x.svg", mode: true } });

export interface BootOptions { /** `sb.zen` as stored (none: null). */ zen?: string | null; /** `sb.view.ade` as stored. */ ade?: string | null; linked?: boolean; refuse?: boolean; standardMark?: string; icon?: string; map?: string; /** The device clock's hour (default 12). */ hours?: number; /** The page's path under the base `/t/` (default the map). */ path?: string; /** The device asks for a light appearance. */ light?: boolean }
export interface SbBoot { resolve(stored: unknown, contrast: boolean, server: unknown): string; face(stored: unknown, zen: unknown, contrast: boolean, server: unknown): string; phase(hours: number): string; route(rel: string): string }

/** `stored` is `sb.view`, `server` the `<meta name="sb-view">` (none: null). */
export function boot(stored: string | null, contrast: boolean, server: string | null, o: BootOptions = {}) {
	const metas: Record<string, { content: string; attrs?: Map<string, string> } | undefined> = { "sb-themes": { content: o.map ?? MAP }, "theme-color": { content: "#1a1b26" }, ...(server !== null ? { "sb-view": { content: server } } : {}) };
	const attrs = new Map<string, string>([["href", o.icon ?? "./icon.svg"], ...(o.standardMark ? [["data-standard", o.standardMark] as [string, string]] : [])]);
	const wrote: string[] = [];
	const dataset: Record<string, string> = {}, classes = new Set<string>();
	const parsed: (() => void)[] = [], body = { dataset: {} as Record<string, string> };
	const document = {
		baseURI: "http://sb.test/t/", body: undefined as typeof body | undefined,
		documentElement: { dataset, classList: { toggle: (name: string, on: boolean) => void (on ? classes.add(name) : classes.delete(name)) } },
		querySelector: (sel: string) => {
			const meta = /^meta\[name="([\w-]+)"\]$/.exec(sel);
			const one = meta && metas[meta[1]!];
			if (one) {
				const attrs = (one.attrs ??= new Map());
				return { getAttribute: (k: string) => (k === "content" ? one.content : (attrs.get(k) ?? null)), hasAttribute: (k: string) => k === "content" || attrs.has(k), setAttribute: (k: string, v: string) => void (k === "content" ? (one.content = v) : attrs.set(k, v)) };
			}
			if (meta) return null;
			if (sel === 'link[rel="icon"]') return { getAttribute: (k: string) => attrs.get(k) ?? null, hasAttribute: (k: string) => attrs.has(k), setAttribute: (k: string, v: string) => void attrs.set(k, v) };
			return /^link\[data-theme=/.test(sel) && o.linked ? {} : null;
		},
		write: (markup: string) => void wrote.push(markup),
	};
	const getItem = (key: string) => {
		if (o.refuse) throw new Error("denied");
		return key === "sb.view" ? stored : key === "sb.zen" ? (o.zen ?? null) : key === "sb.view.ade" ? (o.ade ?? null) : null;
	};
	const hours = o.hours ?? 12;
	class FakeDate { getHours() { return hours; } }
	const context: Record<string, unknown> = { document, matchMedia: (query: string) => ({ matches: /prefers-color-scheme: light/.test(query) ? Boolean(o.light) : contrast }), localStorage: { getItem }, Date: FakeDate, URL, location: { pathname: `/t/${o.path ?? ""}` }, MutationObserver: class { on = true; f; constructor(f: (all: unknown[], o: unknown) => void) { this.f = f; } observe() { parsed.push(() => this.on && this.f([], this)); } disconnect() { this.on = false; } } };
	context.globalThis = context;
	vm.runInNewContext(BOOT, context);
	for (const tell of parsed) tell(); // the parser is still in the head
	document.body = body;
	for (const tell of [...parsed, ...parsed]) tell();
	return { route: body.dataset.route, view: dataset.view, mode: dataset.mode, ade: classes.has("ade"), phase: dataset.phase, color: metas["theme-color"]!.content, colorStandard: metas["theme-color"]!.attrs?.get("data-standard"), icon: attrs.get("href"), standard: attrs.get("data-standard"), wrote, resolve: context.sbBoot as SbBoot };
}
