import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { El, page } from "./fake-dom.ts";
import { MAKE } from "../gui/settings.ts";
import type { LinkView } from "../src/link/holdertypes.ts";
import type { MemberView, TeamView } from "../src/link/admin.ts";

// Exercise Settings' real lazy panel, picker, buttons and POST client. The test owns the clock, the holder's replies and the two browser primitives the shared DOM lacks.
class Option extends El {
	constructor(text: string, value: string) { super("option"); this.textContent = text; this.value = value; }
}
class Element extends El {
	override setAttribute(name: string, value: string) {
		super.setAttribute(name, value);
		if (name === "hidden") this.hidden = true;
	}
}
page.createElement = (tag: string) => new Element(tag);
Object.assign(globalThis, { Option, requestAnimationFrame: () => 0 });
const settle = () => new Promise<void>((done) => setImmediate(done));
const member = (id: string, attended = true): MemberView => ({ id, short: id.slice(0, 6), label: id, labelKnown: true, duplicate: false, role: id === "me" ? "admin" : "member", attended, self: id === "me", online: false, seenAgoMs: 1000, headSeq: 1, trust: "reply" });
const team = (): TeamView => ({ team: "team-id", name: "Lab", project: "/h/app", share: "status", relay: "https://relay.test", epoch: 2, headSeq: 1, self: { role: "admin", attended: true }, members: [member("me"), member("peer"), member("box", false)], status: "running", relayDown: false, secondAdmin: [], onlyAdmin: true });
const snapshot = (): LinkView => ({ label: "my device", deviceId: "me", short: "me", relay: "https://relay.test", teams: [team()], invites: [], joinRequests: [], join: undefined, prefill: undefined, alerts: [], confirms: [], units: [], allies: [] });
const button = (root: El, word: string) => {
	const b = root.querySelectorAll("button").find((x) => x.textContent === word);
	assert.ok(b, `button: ${word}`);
	return b;
};
const reply = (body: object, status = 200) => ({ ok: status < 400, status, json: async () => body });
async function open(t: TestContext, view: LinkView, responses = new Map<string, ReturnType<typeof reply>>()) {
	const panel = await MAKE.teams(() => "tailscale");
	t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: 100_000 });
	const calls: [string, Record<string, unknown>][] = [];
	const fetch = async (url: string, init: { body: string }) => {
		const name = url.replace(/^api\//, ""), body = JSON.parse(init.body);
		calls.push([name, body]);
		if (responses.has(name)) return responses.get(name);
		if (name === "dirs/places") return reply({ home: "/h", places: [], recent: [] });
		if (name === "dirs") return reply({ home: "/h", path: body.path ?? "/h", parent: body.path ? "/h" : null, sep: "/", dirs: ["app"], truncated: false });
		return reply(name === "link/state" ? { view: structuredClone(view) } : {});
	};
	t.mock.method(globalThis, "fetch", fetch);
	const root = panel.body() as unknown as El;
	page.body.replaceChildren(root);
	t.after(() => { panel.closed?.(); root.remove(); });
	await settle();
	return { root, calls, tick: async (ms = 2000) => { t.mock.timers.tick(ms); await settle(); } };
}

test("Teams polls once per two seconds until detached; a same-minute poll keeps the invite draft and focus, a new notice redraws with the draft", async (t) => {
	const view = snapshot(), { root, calls, tick } = await open(t, view);
	assert.deepEqual(calls.map(([name]) => name), ["dirs/places", "dirs", "dirs/places", "dirs", "link/state"]);
	assert.deepEqual(root.children.map((el) => el.className), ["link-head", "link-status", "link-requests", "link-teams", "link-invite", "link-invites", "link-form", "link-form"]);
	button(root, "Invite an unattended device").click();
	const input = root.querySelector(".link-inline input")!;
	assert.equal(page.activeElement, input);
	input.type("box-123");
	view.teams[0]!.members[1]!.seenAgoMs = 5000;
	await tick(1999);
	assert.equal(calls.length, 5);
	await tick(1);
	assert.equal(calls.length, 6);
	assert.equal(page.activeElement, input);
	assert.equal(root.querySelector(".link-inline input"), input);
	view.alerts.push({ kind: "unreachable", id: "outage", level: "warning", team: "team-id", teamName: "Lab", data: { minutes: 8 } });
	await tick();
	assert.equal(input.isConnected, false);
	assert.equal(root.querySelector(".link-inline")!.hidden, false);
	assert.equal(root.querySelector(".link-inline input")!.value, "box-123");
	root.remove();
	await tick();
	page.body.append(root);
	await tick();
	assert.equal(calls.length, 7, "detaching stopped the poll, even if the old tree is attached again");
});

test("Teams preserves role, attendance and self controls, two presses for removal, and the holder's refusal after refresh", async (t) => {
	const view = snapshot(), { root, calls, tick } = await open(t, view, new Map([["link/remove", reply({ reason: "Local page only" }, 403)]]));
	const rows = () => root.querySelectorAll(".link-roster tbody tr").map((row) => [row.querySelectorAll("select").length, row.querySelectorAll("button").map((b) => b.textContent)]);
	assert.deepEqual(rows(), [[0, []], [1, ["Make admin", "Remove"]], [1, ["Remove"]]]);
	const remove = button(root, "Remove");
	remove.click();
	assert.equal(remove.dataset.armed, "true");
	assert.equal(calls.length, 5);
	remove.click();
	assert.equal(remove.disabled, true);
	await settle();
	assert.deepEqual(calls.slice(5), [["link/remove", { team: "team-id", device: "peer" }], ["link/state", {}]]);
	assert.equal(remove.disabled, false);
	assert.equal(root.querySelector(".link-status")!.textContent, "Local page only");
	view.teams[0]!.self.role = view.teams[0]!.members[0]!.role = "member";
	await tick();
	assert.deepEqual(rows(), [[0, []], [1, []], [1, []]]);
	assert.ok(!root.textContent.includes("Rotate key"));
});

test("Teams sends the word set index for an attended request and the approval bit for an unattended one", async (t) => {
	const view = snapshot();
	const common = { team: "team-id", teamName: "Lab", expires: 110_000 };
	view.joinRequests = [
		{ ...common, id: "a", label: "Laptop", short: "laptop", unattended: false, sets: [["one"], ["two"]] },
		{ ...common, id: "b", label: "Worker", short: "worker", unattended: true, sets: [] },
	];
	const { root, calls } = await open(t, view);
	const [laptop, worker] = root.querySelectorAll(".link-request");
	assert.deepEqual(laptop!.querySelectorAll("button").map((b) => b.textContent), ["one", "two", "None of these: refuse"]);
	assert.deepEqual(worker!.querySelectorAll("button").map((b) => b.textContent), ["Approve", "Refuse"]);
	button(laptop!, "two").click();
	await settle();
	button(worker!, "Approve").click();
	await settle();
	assert.deepEqual(calls.filter(([name]) => name === "link/decide"), [["link/decide", { id: "a", pick: 1 }], ["link/decide", { id: "b", approve: true }]]);
});

test("Teams applies a prefill once, keeps edits, updates join progress independently and posts the two join steps in order", async (t) => {
	const view = snapshot();
	view.prefill = { kind: "join", session: "s", reason: "join Lab", text: "sample", label: "box", share: "presence" };
	const { root, calls, tick } = await open(t, view);
	const paste = root.querySelector(".link-form textarea")!;
	assert.equal(paste.value, "sample");
	paste.type("  edited  ");
	view.join = { id: "j", state: "waiting", words: ["one", "two"], label: "box", pinned: false, expires: 120_000, needsProject: true };
	await tick();
	assert.equal(root.querySelector(".link-bigwords")!.textContent, "one two");
	assert.equal(calls.filter(([name]) => name === "link/prefill-clear").length, 1);
	button(root, "Join").click();
	await settle();
	assert.deepEqual(calls.slice(-4), [["link/join-start", { text: "edited", label: "box" }], ["link/state", {}], ["link/join-project", { project: "/h", share: "presence" }], ["link/state", {}]], "the initial folder currently counts as selected");
	view.join = undefined;
	await tick();
	assert.equal(root.querySelector(".link-join-progress")!.children.length, 0);
});

test("Teams creates from the prefilled project, clears the token only on success and closes the form", async (t) => {
	const view = snapshot(), responses = new Map([["link/create", reply({ reason: "Try again" }, 409)]]);
	view.prefill = { kind: "create", session: "s", reason: "new team", project: "/h/app", label: "me", share: "status" };
	const { root, calls } = await open(t, view, responses);
	const form = root.querySelector(".link-form")! as El & { open: boolean }, token = form.querySelector('input[type="password"]')!;
	assert.equal(form.open, true);
	token.type(" test ");
	button(form, "Create team").click();
	await settle();
	assert.deepEqual(calls.at(-2), ["link/create", { relay: view.relay, token: "test", project: "/h/app", label: "me", share: "status" }]);
	assert.equal(token.value, " test ");
	responses.set("link/create", reply({ name: "Lab" }));
	button(form, "Create team").click();
	await settle();
	assert.equal(token.value, "");
	assert.equal(form.open, false);
	assert.equal(root.querySelector(".link-status")!.textContent, "Team Lab created");
});

test("Teams setup waits for the next poll; a shown invitation counts down and clears when the holder drops it", async (t) => {
	const view = snapshot(), responses = new Map([["link/state", reply({ error: "no_holder" }, 409)]]);
	const { root, calls, tick } = await open(t, view, responses);
	button(root, "Set up Straw Link").click();
	await settle();
	assert.deepEqual(calls.slice(5), [["link/enable", {}]]);
	assert.ok(root.querySelector(".link-status")!.textContent);
	responses.delete("link/state");
	view.invites.push({ hash: "h", created: 100_000, expires: 112_000, team: "team-id", teamName: "Lab", forDevice: "" });
	responses.set("link/invite-text", reply({ hash: "h", text: "sample", rows: ["1"], expires: 112_000 }));
	await tick();
	assert.equal(root.querySelector(".link-status")!.textContent, "");
	button(root, "Show").click();
	await settle();
	assert.deepEqual(calls.at(-2), ["link/invite-text", { hash: "h" }]);
	const shown = root.querySelector(".link-invite")!;
	assert.equal(shown.querySelector("textarea")!.value, "sample");
	assert.match(shown.textContent, /0:10/);
	await tick(1000);
	assert.match(shown.textContent, /0:09/);
	view.invites = [];
	await tick(1000);
	assert.equal(shown.hidden, true);
	assert.equal(shown.children.length, 0);
});
