import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// gui/main.ts builds the page and cannot be imported (a document, the stream, lazy chunks, a top-level await), so its one-line bindings to the page core (gui/pagecore.ts) are read as text: a mutation of any of them
// passes the type check and every behaviour test of the core, which runs against fakes (VC3-F003). Each line is the binding as written, and the order in `report()` is the one the connect overlay needs (VC3-F002).
const main = readFileSync(new URL("../gui/main.ts", import.meta.url), "utf8");
const body = (name: string) => {
	const at = main.indexOf(`function ${name}(`), end = main.indexOf("\n}\n", at);
	assert.ok(at >= 0 && end > at, `${name} is in main.ts`);
	return main.slice(at, end);
};

test("an overlay's Show terminal and the step an answer left go to the core: the session's terminal mode, and the step's registration", () => {
	assert.match(main, /showTerminal: \(ws, key\) => core\.openSession\(ws, key, \{ mode: "term" \}\)/);
	assert.match(main, /^onStep\(core\.openStep\);/m);
	assert.match(main, /withPanels\(\(p\) => p\.alerts\(fresh, now, net\)\)/, "the dock's card follows each snapshot");
});

test("the demo fixture's routes reach both overlays: the dock's answer and trust and Zen's answer and trust go to the fixture, never to the server (VC4-F003, M42)", () => {
	const dock = main.slice(main.indexOf("const withPanels"), main.indexOf("showTerminal:")), zen = main.slice(main.indexOf("mountZen(el(\"zen\")"), main.indexOf("leave: core.leaveZen"));
	assert.ok(dock.includes("post: (key) => fixture && ((action, body) => fixture.data(key).post!(action as Parameters<Post>[0], body)), trust: fixture && fixture.trust,"), "the dock");
	assert.ok(zen.includes("post: (key) => fixture && ((action, body) => fixture.data(key).post!(action, body)), trust: fixture && fixture.trust,"), "Zen");
});

test("Escape reaches the core twice: the capture phase with its flag true (Zen takes the key first), the bubble phase with false", () => {
	assert.match(main, /addEventListener\("keydown", \(event\) => core\.escape\(event, true\), true\)/);
	assert.match(main, /addEventListener\("keydown", \(event\) => core\.escape\(event, false\)\);/);
});

test("the mode switch goes through the core and follows the face, the view's face reads the core's own, and the Zen layer's exits and watch are the core's and its terminals the overlay chunk's", () => {
	assert.match(main, /mountModes\(el\("mode-switch"\), \{ root: document\.documentElement, now: mode\.now, said: el\("mode-said"\), pick: \(name\) => core\.pickMode\(name\) \}\)/);
	assert.match(main, /faced: \(\) => \(modes\.sync\(\), showFace\(\)\)/);
	assert.match(main, /^own = core\.own;$/m);
	assert.match(main, /leave: core\.leaveZen, terminals, watch: core\.watchLog/);
	assert.match(main, /embedTerminal: \(key, name, host\) => embed\(key, name, host, \{ keys: false \}\)/, "the session view's terminal mode keeps its own focus rule");
	assert.ok(main.includes("done(p.terminal.embed(key, name, host, o))"), "the one embed hands the options (keys, end) to the terminals");
	assert.ok(main.includes("withPanels((p) => done(p.kit))"), "Zen's card and full terminal are the overlay chunk's terminals");
});

test("main.ts hands the keymap the core's face reader, so Zen reads its own rows (VC8R-F002)", () => {
	assert.match(main, /^mountHotkeys\(core\.hotkey, core\.modal, window, core\.keys\);/m);
});

test("report() opens or closes the connect overlay before the core tells Zen the state (the overlay notes and restores the focus Zen's card moves)", async () => {
	const report = body("report");
	assert.match(report, /^function report\(next: Status\) \{\s*linkHome\.status\(next, connect\);[^\n]*\s*settings\.live\(next.state === "live"\);\s*core\.status\(next\);/);
	assert.match(report, /const turned = [^\n]*String\(stale\);\n\tdocument\.body\.dataset\.stale = [^\n]*\n\tif \(turned\) showAde\(\);/, "ADE's page is drawn again when the link turns, once the page says so");
	// The first call must actually run the guard before returning to report, before moving the focused entry.
	const { page, El } = await import("./fake-dom.ts");
	const { mountLinkHome } = await import("../gui/linkhome.ts");
	const slot = new El("div"), guard = new El("div");
	page.body.replaceChildren(slot, guard);
	const home = mountLinkHome(slot as unknown as HTMLElement, guard as unknown as HTMLElement, () => {});
	const calls: string[] = [];
	for (const state of ["live", "reconnecting", "offline", "live"] as const) {
		const next = { state, attempt: 1 }, before = page.body.querySelector(".link-summary")?.parent;
		home.status(next, (received) => {
			assert.equal(received, next);
			assert.equal(page.body.querySelector(".link-summary")?.parent, before);
			calls.push(received.state);
		});
		assert.deepEqual(calls.splice(0), [state], "the guard ran once before core.status can run");
		assert.equal(page.body.querySelector(".link-summary")?.parent, state === "live" ? slot : guard);
	}
});

test("the phone's notices hear of the settings, the page he has, the link that came back, and the notice he pressed", () => {
	assert.match(main, /settings\.show\(next\.section\);\n\t\tphoneNotices\.visit\(\);/);
	assert.match(main, /\n\tif \(next\.view !== "settings"\) phoneNotices\.route\(formatRoute\(next\)\);/);
	assert.match(body("report"), /\n\tif \(next\.state === "live" && linkNow\.state !== "live"\) phoneNotices\.live\(\);/);
	assert.match(main, /^core\.route\(router\.route\(\)\);\ncore\.sync\(\);[^\n]*\nif \(pressed !== undefined\) arrived\(pressed\);$/m, "once the page stands on its route");
});

test("the overlay layer's dock holds the terminal card through the step slot, and a dialog that sent the user to a terminal gives the focus to the card it opened, not back to where the closing dialog was", () => {
	const layer = readFileSync(new URL("../gui/layer.ts", import.meta.url), "utf8");
	assert.match(layer, /mountStepSlot\(\{ dock, kit, showTerminal: deps\.showTerminal, openPane: \(key, name\) => terminal\.open\(key, name, true\), conversation: deps\.conversation \}\)/);
	// ADE: the card is its agent's, so the slot asks which conversation is open, and hears of a route change (stepslot.ts).
	assert.match(main, /function conversation\(\) \{\n\tconst r = inAde\(\) \? core\.drawn\(\) : undefined;/);
	assert.match(main, /panels\?\.turn\(\);/);
	assert.match(layer, /stack\.close\(opened \? "go" : "close"\), opened && slot\.focus\(\)\)/);
	assert.match(layer, /step: slot\.step,/);
	assert.match(layer, /if \(net\) slot\.follow\(net\);/);
});

test("Zen's visit starts at the circle in the page: only the demo fixture names a start (Z-D16)", () => {
	assert.equal((main.match(/\bstart:/g) ?? []).length, 1, "one start in main.ts");
	assert.match(main, /\bstart: fixture\?\.start\b/, "and it is the fixture's, undefined in the live build");
});
