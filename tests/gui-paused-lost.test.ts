import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { El, page, sessionGlobals } from "./fake-dom.ts";
import { pauseSamples } from "./pause-samples.ts";

// The foot of a paused conversation (gui/adeaway.ts) on a page that cannot load the words of a refusal: a file of its own, since a chunk once loaded stays.
sessionGlobals();
Object.assign(page, { createComment: () => new El("#comment") });
registerHooks({ resolve(specifier, context, next) {
	if (specifier.endsWith("/pauserefusal.ts")) throw new TypeError("Failed to fetch dynamically imported module");
	return next(specifier, context);
} });
const { wakeFoot } = await import("../gui/adeaway.ts");
const { m } = await import("../gui/paraglide/messages.js");

test("where the words of a refusal do not load, 繼續 can be pressed again, and an answer that never came is not called a refusal", async () => {
	const now = new Date(2027, 0, 14, 14, 20).getTime(), row = pauseSamples(now).his;
	let lost = true;
	const foot = wakeFoot(row, { live: true, at: now, post: async () => { if (lost) throw new TypeError("no answer"); return { ok: false, status: 409, body: { reason: "is open again" } }; } }) as unknown as El, go = foot.querySelector("button")!, say = () => foot.querySelector("span")!.textContent;
	for (const words of [m.pu_unsure(), "is open again"]) {
		go.click();
		for (let i = 0; i < 6; i++) await new Promise<void>((r) => setImmediate(r));
		assert.deepEqual([say(), go.disabled, go.textContent], [words, false, m.pu_go()]);
		lost = false;
	}
});
