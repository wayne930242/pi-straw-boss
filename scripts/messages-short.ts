import { join } from "node:path";

// Paraglide writes each message out with its own choice of the language, some 45 bytes that repeat for every message in what a page loads. The build replaces that choice by a call of the shared one (gui/saidin.ts). Paraglide's files stay as they
// are, for the tests and the type check. A message of another shape than these two stops the build: a new Paraglide writes them differently, and this has to learn it.

const CHOICE = String.raw`const locale = experimentalStaticLocale \?\? options\.locale \?\? getLocale\(\)\s*if \(locale === "zh-TW"\) return `;
const NOTE = String.raw`(?:/\*\* @type \{LocalizedString\} \*/ )?`, TEXT = String.raw`("(?:[^"\\\n]|\\.)*")`;
const PLAIN = new RegExp(String.raw`\(\(inputs = \{\}, options = \{\}\) => \{\s*void inputs;\s*${CHOICE}${NOTE}\(${TEXT}\)\s*return ${NOTE}\(${TEXT}\)\s*\}\);\s*$`);
const FILLED = new RegExp(String.raw`\(\(inputs, options = \{\}\) => \{\s*${CHOICE}(\w+)\(inputs\)\s*return (\w+)\(inputs\)\s*\}\);\s*$`);
const SHARED = join(import.meta.dirname, "../gui/saidin.ts").replaceAll("\\", "/");

/** The message's module with the shared choice, or nothing when it has another shape. `from` is where the shared one is. */
export function shortMessage(code: string, from = SHARED): string | undefined {
	const swap = (shape: RegExp, name: string) => (shape.test(code) ? `import { ${name} } from ${JSON.stringify(from)};\n${code.replace(shape, (_, zh: string, en: string) => `/* @__PURE__ */ ${name}(${en}, ${zh});\n`)}` : undefined);
	return swap(PLAIN, "said") ?? swap(FILLED, "told");
}
export const shortMessages = () => ({
	name: "sb-messages-short",
	apply: "build" as const,
	transform(code: string, id: string) {
		if (!/\/gui\/paraglide\/messages\/(?!_)[^/]+\.js$/.test(id.replaceAll("\\", "/"))) return;
		const short = shortMessage(code);
		if (short === undefined) throw new Error(`${id}: Paraglide wrote this message in a shape scripts/messages-short.ts does not know`);
		return short;
	},
});
