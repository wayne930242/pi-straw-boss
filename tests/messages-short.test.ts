import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { said, told } from "../gui/saidin.ts";
import { shortMessage, shortMessages } from "../scripts/messages-short.ts";
import "./fake-dom.ts";

// The build writes each of Paraglide's messages with one shared choice of the language (scripts/messages-short.ts): every message must say the same as before, in both languages, by its option and by the page's own.

const dir = new URL("../gui/paraglide/messages/", import.meta.url);
type Say = (inputs?: object, options?: { locale?: "en" | "zh-TW" }) => string;

test("every message of the page is shortened, and says what it said, in both languages", async () => {
	const { overwriteGetLocale } = await import("../gui/paraglide/runtime.js"), registry = await import("../gui/paraglide/registry.js");
	const before = (await import("../gui/paraglide/messages.js")).m as unknown as Record<string, Say>;
	const files = readdirSync(dir).filter((f) => f.endsWith(".js") && f !== "_index.js");
	assert.ok(files.length > 1000);
	for (const file of files) {
		const code = shortMessage(readFileSync(new URL(file, dir), "utf8"), "shared");
		assert.ok(code, `${file} has a shape the build does not know: scripts/messages-short.ts must learn it`);
		assert.match(code, /= \/\*\* @type[^\n]*\*\/ \/\* @__PURE__ \*\/ (said|told)\(/, `${file}: one the page does not use still drops out`);
		const name = /export const (\w+)/.exec(code)![1]!;
		const made = new Function("said", "told", "registry", `${code.replace(/^import .*$/gm, "").replace("export const", "const")}\nreturn ${name};`)(said, told, registry) as Say;
		const old = before[name]!;
		assert.ok(old, name);
		for (const n of ["1", "2", 1, 7]) {
			const inputs = new Proxy({}, { get: () => n });
			for (const locale of ["en", "zh-TW"] as const) {
				assert.equal(made(inputs, { locale }), old(inputs, { locale }), `${name} ${locale}`);
				overwriteGetLocale(() => locale);
				assert.equal(made(inputs), old(inputs), `${name}, the page in ${locale}`);
			}
		}
	}
});

test("a message of another shape stops the build and is named; other files pass untouched", () => {
	const { transform } = shortMessages(), odd = "export const x = () => \"x\";\n";
	assert.equal(shortMessage(odd), undefined);
	assert.throws(() => transform(odd, "/w/gui/paraglide/messages/x.js"), /messages\/x\.js.*messages-short/);
	assert.equal(transform(odd, "/w/gui/paraglide/messages/_index.js"), undefined);
	assert.equal(transform(odd, "/w/gui/ade.ts"), undefined);
});
