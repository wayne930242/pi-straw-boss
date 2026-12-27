import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { El, page } from "./fake-dom.ts";
import { MAKE } from "../gui/settings.ts";
import { settingsAllowed } from "../gui/desk.ts";
import { mountLinkBar } from "../gui/linkbar.ts";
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
type Reply = ReturnType<typeof reply>;
async function open(t: TestContext, view: LinkView, responses = new Map<string, Reply | Promise<Reply>>(), local = true) {
	const panel = await MAKE.teams(() => "tailscale", local);
	t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: 100_000 });
	const calls: [string, Record<string, unknown>][] = [];
	const fetch = async (url: string, init: { body: string }) => {
		const name = url.replace(/^api\//, ""), body = JSON.parse(init.body);
		calls.push([name, body]);
		if (responses.has(name)) return responses.get(name);
		if (name === "dirs/places") return reply({ home: "/h", places: [], recent: [] });
		if (name === "dirs") return reply({ home: "/h", path: body.path === "/h/alias" ? "/h/app" : (body.path ?? "/h"), parent: body.path && body.path !== "/h" ? "/h" : null, sep: "/", dirs: ["app"], truncated: false });
		return reply(name === "link/state" ? { view: structuredClone(view) } : {});
	};
	t.mock.method(globalThis, "fetch", fetch);
	const root = panel.body() as unknown as El;
	page.body.replaceChildren(root);
	const close = () => { panel.closed?.(); root.remove(); };
	t.after(close);
	await settle();
	return { root, calls, close, tick: async (ms = 2000) => { t.mock.timers.tick(ms); await settle(); } };
}

for (const host of ["box.tail1.ts.net", "192.168.1.12"]) test(`Paired Teams via ${host} renders status, requests and trust without forms, decisions or picker work`, async (t) => {
	const view = snapshot();
	view.teams[0]!.secondAdmin = ["peer"];
	view.teams[0]!.members[1]!.trust = "dispatch";
	view.teams.push({ ...team(), team: "other", status: "stopped", stoppedWhy: "stopped here" });
	view.joinRequests.push({ id: "j", team: "team-id", teamName: "Lab", label: "<Laptop>", short: "laptop", sets: [["not-for-review"]], unattended: false, expires: 150_000 });
	view.join = { id: "j", state: "waiting", words: ["private-words"], label: "box", pinned: false, expires: 120_000, needsProject: true };
	view.prefill = { session: "s", kind: "join", reason: "draft reason", project: "/h/app", label: "private-label" };
	view.invites = [{ hash: "h", team: "team-id", teamName: "Lab", forDevice: "", created: 100_000, expires: 150_000 }];
	const { root, calls, tick } = await open(t, view, undefined, settingsAllowed(host).server);
	await tick();
	assert.deepEqual(calls.map(([name]) => name), ["link/state", "link/state"]);
	assert.equal(root.querySelector("form, details, input, button, select, textarea, .picker, .link-invite"), null);
	assert.match(root.textContent, /Paired · Read only/);
	assert.match(root.querySelector(".link-roster")!.textContent, /dispatch/);
	assert.match(root.querySelector(".link-request")!.textContent, /<Laptop>.*Review on the host computer/);
	assert.match(root.textContent, /stopped here/);
	assert.doesNotMatch(root.dump(), /private-words|not-for-review|private-label|draft reason/);
});

for (const local of [true, false]) test(`Teams explicitly not configured: only a local page offers setup; no forms start (local=${local})`, async (t) => {
	const { root, calls } = await open(t, snapshot(), new Map([["link/state", reply({ error: "no_holder", linkStatus: { state: "not_configured" } }, 409)]]), local);
	assert.deepEqual(calls.map(([name]) => name), ["link/state"]);
	assert.deepEqual(root.querySelectorAll("button").map((b) => b.textContent), local ? ["Set up Straw Link"] : []);
	assert.match(root.textContent, local ? /primary sb server/ : /host computer/);
});

test("Teams distinguishes legacy no_holder, startup, refusal and unavailable; none offers setup or leaves an earlier setup button", async (t) => {
	const responses = new Map([["link/state", reply({ error: "no_holder", linkStatus: { state: "not_configured" } }, 409)]]);
	const { root, calls, tick } = await open(t, snapshot(), responses);
	button(root, "Set up Straw Link");
	for (const [state, text] of [[undefined, /Unknown/], ["waiting", /Waiting for the primary sb server/], ["refused", /Policy refused/], ["unavailable", /Unavailable/], ["unknown", /Unknown/]] as const) {
		responses.set("link/state", reply({ error: "no_holder", reason: "Server explanation", ...(state && { linkStatus: { state } }) }, 409));
		await tick();
		assert.match(root.textContent, text);
		assert.equal(root.querySelector("button, form"), null);
		if (state === "refused") assert.match(root.textContent, /Server explanation/);
	}
	assert.ok(calls.every(([name]) => name === "link/state"));
});

const active = { state: "active", teams: 1, online: 0, known: 0, pending: 0, joins: 0, notices: 0, outages: [] };
for (const local of [true, false]) test(`Effective host policy, not the roster, determines Teams controls and side effects (local=${local})`, async (t) => {
	const view = snapshot();
	view.prefill = { kind: "join", session: "s", text: "hidden invite", reason: "private draft" };
	const responses = new Map([["link/state", reply({ view, linkStatus: local ? { ...active, policy: "unattended" } : active })]]);
	const { root, tick, calls } = await open(t, view, responses, local);
	const readonly = () => {
		assert.ok(root.querySelector(".link-roster"));
		assert.equal(root.querySelector("button, form, input, textarea, select, .picker"), null);
		assert.doesNotMatch(root.dump(), /hidden invite|private draft/);
	};
	readonly();
	assert.match(root.textContent, local ? /infrastructure policy/ : /Paired · Read only/);
	responses.set("link/state", reply({ view, linkStatus: { state: "refused" } }));
	await tick();
	readonly();
	assert.match(root.textContent, /Policy refused/);
	assert.deepEqual(calls.map(([name]) => name), ["link/state", "link/state"]);
	view.teams[0]!.self.attended = false;
	responses.set("link/state", reply({ view, linkStatus: { ...active, policy: "attended" } }));
	await tick();
	if (local) {
		assert.ok(root.querySelector(".link-form"));
		assert.equal(calls.filter(([name]) => name === "link/prefill-clear").length, 1);
	} else readonly();
	responses.set("link/state", reply({ view, linkStatus: { ...active, policy: "unattended" } }));
	await tick();
	readonly();
});

test("Teams identifies only an authorized local admin and puts the roster before request forms", async (t) => {
	const view = snapshot();
	const { root, tick } = await open(t, view);
	assert.match(root.querySelector(".link-mode")!.textContent, /Local admin/);
	view.teams[0]!.self.role = "member";
	await tick();
	assert.doesNotMatch(root.textContent, /Local admin/);
});

test("holder timeouts and typed refusals show translated categories with the host's original diagnostic folded away", async (t) => {
	const timeout = "The link holder did not answer within 60 s";
	const responses = new Map([["link/state", reply({ error: "link_failed", reason: timeout }, 409)]]);
	const { root, tick } = await open(t, snapshot(), responses);
	const line = root.querySelector(".link-read")!;
	assert.match(line.textContent, /Waiting for update.*timed out.*60/);
	assert.doesNotMatch(line.textContent, /did not answer/);
	assert.match(root.querySelector("details.link-diagnostic")!.textContent, /did not answer within 60 s/);
	responses.set("link/state", reply({ error: "no_holder", reason: "Host policy detail", linkStatus: { state: "refused" } }, 409));
	await tick();
	assert.equal(line.textContent, "");
	assert.match(root.querySelector("details.link-diagnostic")!.textContent, /Host policy detail/);
	responses.clear(); await tick();
	assert.doesNotMatch(root.textContent, /Host policy detail/);
});

test("paired no_link keeps its existing server detail in a disclosure, not in the live warning", async (t) => {
	const reason = "Straw Link runs in the sb server of the default Herdr only";
	const { root } = await open(t, snapshot(), new Map([["link/state", reply({ error: "no_link", reason }, 409)]]), false);
	assert.match(root.textContent, /Unavailable/);
	assert.equal(root.querySelector(".link-read")!.textContent, "");
	assert.match(root.querySelector("details.link-diagnostic")!.textContent, /default Herdr only/);
});

test("a paired no_holder policy refusal never displays a host path or diagnostic", async (t) => {
	const rejection = { error: "no_holder", reason: "invalid policy at /Users/example/.pi/host-policy.json", linkStatus: { state: "refused" } };
	const { root, calls } = await open(t, snapshot(), new Map([["link/state", reply(rejection, 409)]]), false);
	assert.match(root.textContent, /Policy refused/);
	assert.doesNotMatch(root.dump(), /invalid policy|Users|host-policy/);
	assert.deepEqual(calls.map(([name]) => name), ["link/state"]);
});

test("missed Teams polls keep the unattended reading and mark it stale without repeating announcements", async (t) => {
	const view = snapshot(), ok = reply({ view, linkStatus: { ...active, policy: "unattended" } });
	const responses = new Map([["link/state", ok]]);
	const { root, tick } = await open(t, view, responses);
	const badge = root.querySelector(".link-usage")!, note = root.querySelector(".link-mode")!, read = root.querySelector(".link-read")!;
	const last = () => {
		assert.equal(badge.textContent, "Running");
		assert.match(note.textContent, /infrastructure policy/);
		assert.equal(root.querySelector("button, form"), null);
	};
	last();
	responses.set("link/state", reply({ reason: "temporary timeout" }, 502));
	await tick();
	last();
	assert.match(read.textContent, /Waiting for update.*temporary timeout/);
	const unchanged = read.textContent;
	const write = t.mock.setter(read, "textContent");
	await tick();
	responses.set("link/state", reply({})); // a truncated JSON response is not a new reading
	await tick();
	last();
	assert.equal(write.mock.callCount(), 0);
	assert.equal(read.textContent, unchanged);
	responses.set("link/state", ok);
	await tick();
	last();
	assert.equal(read.textContent, "");
});

test("a missed Teams reading retains the last setup state but not a stale setup action", async (t) => {
	const responses = new Map([["link/state", reply({ error: "no_holder", linkStatus: { state: "not_configured" } }, 409)]]);
	const { root, tick } = await open(t, snapshot(), responses);
	button(root, "Set up Straw Link");
	responses.set("link/state", reply({ reason: "timeout" }, 502));
	await tick();
	assert.match(root.textContent, /Not set up.*Waiting for update/);
	assert.equal(root.querySelector("button"), null);
});

test("A temporary Teams read failure keeps both drafts, selection and focus through recovery without reapplying a prefill", async (t) => {
	const view = snapshot(), responses = new Map<string, Reply>();
	view.prefill = { kind: "create", session: "s", reason: "sample request", project: "/h/app", label: "default" };
	const { root, calls, tick } = await open(t, view, responses);
	const form = root.querySelector(".link-form")!, token = form.querySelector('input[type="password"]')!;
	const relay = form.querySelector('input[type="url"]')!, label = form.querySelector('input[type="text"]')!, paste = root.querySelector(".link-form textarea")!;
	relay.type("https://example.test"); token.type("sample token"); label.type("edited label"); paste.type("sample invite");
	button(form, "Select current folder").click();
	token.focus();
	const kept = () => {
		assert.ok(form.isConnected && paste.isConnected && page.activeElement === token, "original inputs stay mounted and focused");
		assert.deepEqual([relay.value, token.value, label.value, paste.value], ["https://example.test", "sample token", "edited label", "sample invite"]);
		assert.equal(button(form, "Create team").disabled, false);
		assert.match(form.querySelector(".link-project")!.textContent, /\/h\/app/);
		assert.match(root.textContent, /sample request/, "a refresh does not erase the existing form status");
	};
	const before = calls.length;
	responses.set("link/state", reply({ error: "link_failed", reason: "Sample read timeout" }, 409));
	await tick();
	assert.match(root.textContent, /Sample read timeout/);
	kept();
	responses.clear();
	await tick();
	assert.doesNotMatch(root.textContent, /Sample read timeout/);
	kept();
	assert.deepEqual(calls.slice(before), [["link/state", {}], ["link/state", {}]]);
});

test("Recovery clears only the Teams read error, not an action refusal that arrived while the read was failing", async (t) => {
	const responses = new Map<string, Reply>();
	const { root, tick } = await open(t, snapshot(), responses);
	responses.set("link/state", reply({ reason: "Temporary read error" }, 502));
	responses.set("link/remove", reply({ reason: "Removal refused" }, 409));
	const remove = button(root, "Remove");
	remove.click(); remove.click();
	await settle();
	assert.match(root.textContent, /Temporary read error/);
	assert.match(root.textContent, /Removal refused/);
	responses.clear();
	await tick();
	assert.doesNotMatch(root.textContent, /Temporary read error/);
	assert.match(root.textContent, /Removal refused/);
});

test("A failed network read on paired Teams keeps the read-only roster and never opens local controls on recovery", async (t) => {
	const responses = new Map<string, Reply | Promise<Reply>>();
	const { root, calls, tick } = await open(t, snapshot(), responses, false);
	const roster = root.querySelector(".link-roster")!;
	let reject!: () => void;
	responses.set("link/state", new Promise<Reply>((_, fail) => { reject = () => fail(new Error("offline")); }));
	await tick();
	reject();
	await settle();
	assert.match(root.textContent, /The server did not answer/);
	assert.ok(roster.isConnected);
	responses.clear();
	await tick();
	assert.doesNotMatch(root.textContent, /The server did not answer/);
	assert.ok(roster.isConnected);
	assert.equal(root.querySelector("form, input, button, select, textarea, .picker"), null);
	assert.deepEqual(calls.map(([name]) => name), ["link/state", "link/state", "link/state"]);
});

test("A local desk keeps Teams controls; an unavailable reading drops them, and a later identical roster comes back", async (t) => {
	const responses = new Map<string, ReturnType<typeof reply>>();
	const { root, tick } = await open(t, snapshot(), responses, settingsAllowed("127.0.0.1", true).server);
	assert.ok(root.querySelector(".link-roster select"));
	responses.set("link/state", reply({ error: "no_link", reason: "Not supported" }, 409));
	await tick();
	assert.equal(root.querySelector("button, select, .link-form"), null);
	assert.match(root.textContent, /Not supported/);
	responses.clear();
	await tick();
	assert.ok(root.querySelector(".link-roster select"));
	assert.doesNotMatch(root.textContent, /Not supported/);
});

for (const local of [false, true]) test(`Join notice keeps confirms and chimes but offers Review only on the local page (local=${local})`, () => {
	Object.assign(globalThis, { HTMLButtonElement: El });
	const btn = new El("button"), pop = new El("div"), list = new El("ul");
	[btn.id, pop.id, list.id] = ["link-alerts", "link-alerts-pop", "link-alerts-list"];
	pop.append(list);
	page.body.replaceChildren(btn, pop);
	const news: number[] = [], bar = mountLinkBar(local, (n) => news.push(n)), view = snapshot();
	view.confirms.push({ from: "peer", fromLabel: "Peer", fromShort: "abcdef", team: "t", args: "display only", tool: "read", dialogId: "D1", digest: "a".repeat(64), tower: "Lab", at: 1 });
	bar.net(view);
	view.alerts.push({ kind: "join-request", id: "join/01", team: "t", teamName: "Lab", level: "warning", data: { label: "Laptop", short: "abc" } });
	bar.net(view);
	bar.net(view);
	assert.deepEqual(news, [1]);
	assert.equal(btn.querySelector(".link-wide")?.textContent, "Link alerts 2");
	assert.equal(btn.querySelector(".link-compact")?.textContent, "Link 2");
	assert.deepEqual(btn.querySelector(".link-ade")?.children.map((x) => x.textContent), ["Link", "2", "Notices 2"], "ADE's foot and its phone sheet say it in plain words");
	assert.ok(!btn.hasAttribute("aria-label") && !btn.hasAttribute("aria-labelledby"), "the visible count and label name the button on each route and viewport");
	assert.deepEqual(list.querySelectorAll("button").map((b) => b.textContent), ["Allow", "Deny"]);
	const join = list.querySelector('[data-kind="join-request"]')!;
	assert.match(join.textContent, local ? /Review$/ : /Review on the host computer\./);
	assert.equal(join.querySelector("a")?.getAttribute("href"), local ? "settings/teams" : undefined);
});

test("paired Link keeps the same confirm across status repaints and sends the digest shown on the Zen card", async (t) => {
	const { cardAlerts } = await import("../gui/cardalerts.ts"), { alertsOf } = await import("../gui/alerts.ts");
	Object.assign(globalThis, { HTMLButtonElement: El });
	const btn = new El("button"), pop = new El("div"), list = new El("ul");
	[btn.id, pop.id, list.id] = ["link-alerts", "link-alerts-pop", "link-alerts-list"];
	pop.append(list);
	page.body.replaceChildren(btn, pop);
	const news: number[] = [], bar = mountLinkBar(false, (n) => news.push(n)), link = snapshot();
	link.alerts.push({ kind: "unreachable", id: "down/t", team: "t", teamName: "Lab", level: "warning", data: { minutes: 17 } });
	bar.net(link);
	const confirm = { from: "peer", fromLabel: "Peer", fromShort: "abcdef", team: "t", args: "display only", tool: "read", dialogId: "D1", digest: "a".repeat(64), tower: "Lab", at: 1 };
	link.confirms.push(confirm);
	bar.net(link);
	const allow = button(list, "Allow");
	for (const state of ["waiting", "unknown", "refused"] as const) {
		const net = { bases: [], link: structuredClone(link), linkStatus: { state } };
		bar.net(net.link);
		assert.equal(alertsOf(net, 2).size, 0);
		assert.deepEqual(cardAlerts(net, 2, {}).map((a) => a.card), [{ kind: "confirm", confirm }]);
		assert.equal(button(list, "Allow"), allow);
	}
	assert.deepEqual(news, [1]);
	const sent = Promise.withResolvers<[string, object]>();
	t.mock.method(globalThis, "fetch", async (url: string, init: { body: string }) => { sent.resolve([url, JSON.parse(init.body)]); return reply({}); });
	allow.click();
	assert.deepEqual(await sent.promise, ["api/link/confirm-answer", { dialogId: confirm.dialogId, digest: confirm.digest, allow: true }]);
	await settle();
});

test("Teams polls once per two seconds until detached; a same-minute poll keeps the invite draft and focus, a new notice redraws with the draft", async (t) => {
	const view = snapshot(), { root, calls, tick } = await open(t, view);
	assert.deepEqual(calls.map(([name]) => name), ["link/state", "dirs/places", "dirs", "dirs/places", "dirs"]);
	assert.deepEqual(root.children.map((el) => el.className), ["link-head", "link-status", "link-status link-read", "link-teams", "link-requests", "link-invite", "link-invites", "link-form", "link-form"]);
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

test("local Teams header opens the existing Create and Join drafts by keyboard without an action or picker reload", async (t) => {
	const { root, calls, tick } = await open(t, snapshot());
	const header = root.querySelector(".link-head")!, forms = root.querySelectorAll(".link-form");
	const before = calls.length;
	for (const form of forms) {
		const summary = form.querySelector("summary")!;
		button(header, summary.textContent).click();
		assert.equal((form as El & { open: boolean }).open, true);
		assert.equal(page.activeElement, summary);
	}
	assert.equal(calls.length, before);
	await tick();
	assert.equal(page.activeElement, forms[1]!.querySelector("summary"));
});

test("Teams presents invitations only to an attended member of that team", async (t) => {
	const view = snapshot();
	view.teams[0]!.self = { role: "member", attended: false };
	view.teams[0]!.members[0] = { ...member("me", false), role: "member" };
	const { root } = await open(t, view);
	assert.doesNotMatch(root.querySelector(".link-team")!.textContent, /Invite/);
	assert.equal(root.querySelector(".link-inline"), null);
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

for (const onlyAdmin of [false, true]) test(`Teams confirms leave and sends force=${onlyAdmin} when onlyAdmin=${onlyAdmin}`, async (t) => {
	const view = snapshot();
	view.teams[0]!.onlyAdmin = onlyAdmin;
	if (!onlyAdmin) view.teams[0]!.members[1]!.role = "admin";
	const { root, calls } = await open(t, view);
	const leave = button(root, "Leave");
	leave.click();
	assert.match(leave.textContent, onlyAdmin ? /You are the only admin/ : /^Leave\? Press again$/);
	assert.ok(!calls.some(([name]) => name === "link/leave"));
	leave.click();
	await settle();
	assert.deepEqual(calls.slice(-2), [["link/leave", { team: "team-id", force: onlyAdmin }], ["link/state", {}]]);
});

test("Teams matches outages by team ID, updates a minute without losing focus and never invents a duration", async (t) => {
	const view = snapshot(), replies = new Map<string, Reply>();
	view.teams[0]!.relayDown = true;
	view.teams.push({ ...team(), team: "other-id", relayDown: true }, { ...team(), team: "healthy" });
	view.alerts = [{ kind: "unreachable", id: "outage", level: "warning", team: "team-id", teamName: "Lab", data: { minutes: 8 } }];
	const { root, tick } = await open(t, view, replies);
	const warnings = () => root.querySelectorAll(".link-team .link-warn").map((el) => el.textContent);
	assert.deepEqual(warnings(), ["The relay of team Lab has been unreachable for 8 minutes", "The relay of team Lab is unreachable"]);
	button(root, "Invite an unattended device").click();
	const input = root.querySelector(".link-inline input")!;
	view.alerts[0]!.data.minutes = 9;
	await tick();
	assert.match(warnings()[0]!, /9 minutes/);
	assert.equal(page.activeElement, input);
	replies.set("link/state", reply({ view, linkStatus: { ...active, policy: "attended", outages: [{ team: "other-id", minutes: 17 }, { team: "team-id" }] } }));
	await tick();
	assert.deepEqual(warnings(), ["The relay of team Lab is unreachable", "The relay of team Lab has been unreachable for 17 minutes"]);
});

test("Teams shows the stopped reason instead of a roster and always forces leave from a stopped team", async (t) => {
	const view = snapshot();
	view.teams = [{ ...team(), status: "stopped", stoppedWhy: "divergent entries", onlyAdmin: false }];
	const { root, calls } = await open(t, view);
	const card = root.querySelector('.link-team[data-status="stopped"]')!;
	assert.equal(card.querySelector(".link-warn")?.textContent, "Team Lab stopped: divergent entries");
	assert.equal(card.querySelector(".link-roster"), null);
	assert.deepEqual(card.querySelectorAll("button").map((b) => b.textContent), ["Leave"]);
	const leave = button(card, "Leave");
	leave.click();
	assert.equal(leave.textContent, "Leave? Press again");
	leave.click();
	await settle();
	assert.deepEqual(calls.slice(-2), [["link/leave", { team: "team-id", force: true }], ["link/state", {}]]);
});

test("Teams posts changed trust by device, not by team or display label", async (t) => {
	const view = snapshot();
	view.teams[0]!.members[1]!.label = "Laptop";
	const { root, calls } = await open(t, view);
	const trust = root.querySelector(".link-roster select") as El & { onchange?: () => void };
	assert.equal(trust.getAttribute("aria-label"), "Trust for Laptop");
	assert.deepEqual(trust.children.map((opt) => opt.value), ["reply", "forward", "dispatch"]);
	trust.value = "forward";
	trust.onchange?.();
	await settle();
	assert.deepEqual(calls.slice(-2), [["link/trust", { device: "peer", level: "forward" }], ["link/state", {}]]);
});

test("Teams offers each second admin by label and promotes the selected device on this team", async (t) => {
	const view = snapshot(), lab = view.teams[0]!;
	lab.members.push({ ...member("other"), label: "Another laptop" });
	lab.secondAdmin = ["peer", "other"];
	const { root, calls } = await open(t, view);
	const warning = root.querySelector(".link-team .link-warn")!;
	assert.match(warning.textContent, /only attended admin/);
	assert.deepEqual(warning.querySelectorAll("button").map((b) => b.textContent), ["Make peer an admin", "Make Another laptop an admin"]);
	button(warning, "Make Another laptop an admin").click();
	await settle();
	assert.deepEqual(calls.slice(-2), [["link/role", { team: "team-id", device: "other", role: "admin" }], ["link/state", {}]]);
});

for (const via of ["button", "submit"]) test(`Teams sends a pinned invite via ${via} and cancels the shown invitation by hash`, async (t) => {
	const view = snapshot(), device = via === "button" ? "abcdef234567abcdef234567ab" : "abcdef23";
	const answer = { hash: "pinned", text: "sample", rows: ["1"], expires: 112_000 };
	const { root, calls } = await open(t, view, new Map([["link/invite", reply(answer)]]));
	button(root, "Invite an unattended device").click();
	const form = root.querySelector(".link-inline") as El & { onsubmit?: (event: { preventDefault(): void }) => void };
	form.querySelector("input")!.type(via === "button" ? device : ` ${device} `);
	// The action's refresh sees the new invite. Keep listing it after cancel to distinguish local clearing from a later poll.
	view.invites = [{ hash: answer.hash, team: "team-id", teamName: "Lab", forDevice: device, created: 100_000, expires: answer.expires }];
	if (via === "button") button(form, "Invite").click();
	else {
		let prevented = false;
		form.onsubmit?.({ preventDefault() { prevented = true; } });
		assert.ok(prevented, "submitting the form does not navigate away");
	}
	await settle();
	assert.deepEqual(calls.slice(-2), [["link/invite", { team: "team-id", forDevice: device }], ["link/state", {}]]);
	const shown = root.querySelector(".link-invite")!;
	assert.equal(shown.hidden, false);
	assert.equal(shown.querySelector("h4")!.textContent, "Invite for unattended device abcdef");
	assert.equal(shown.querySelector("textarea")!.value, answer.text);
	button(shown, "Cancel invite").click();
	await settle();
	assert.deepEqual(calls.slice(-2), [["link/invite-cancel", { hash: answer.hash }], ["link/state", {}]]);
	assert.equal(shown.hidden, true);
	assert.equal(shown.children.length, 0);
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
	assert.deepEqual(calls.slice(-2), [["link/join-start", { text: "edited", label: "box" }], ["link/state", {}]]);
	assert.equal(button(root, "Use this folder").disabled, true);
	const cols = root.querySelectorAll(".picker-cols")[1]!;
	cols.bubble("keydown", { key: "ArrowDown" });
	await settle();
	assert.equal(button(root, "Use this folder").disabled, true, "browsing is not a selection");
	cols.bubble("keydown", { key: "Enter" });
	await settle();
	await tick();
	assert.ok(!calls.some(([name]) => name === "link/join-project"), "neither Enter nor a poll commits the choice");
	assert.equal(button(root, "Use this folder").disabled, false);
	button(root, "Use this folder").click();
	await settle();
	assert.deepEqual(calls.slice(-2), [["link/join-project", { project: "/h/app", share: "presence" }], ["link/state", {}]]);
	view.join = undefined;
	await tick();
	assert.equal(root.querySelector(".link-join-progress")!.children.length, 0);
});

test("a picker first drawn inside a closed disclosure does not collapse its desktop columns", async (t) => {
	t.mock.method(globalThis, "requestAnimationFrame", (run: FrameRequestCallback) => { run(0); return 0; });
	const { root } = await open(t, snapshot());
	for (const cols of root.querySelectorAll(".picker-cols")) assert.notEqual(cols.style["--pw"], "0px");
});

test("Home is only a starting point; the project selection clears on navigation and history never restores it", async (t) => {
	const { root, calls, tick } = await open(t, snapshot());
	const form = root.querySelector(".link-form")!, create = button(form, "Create team");
	assert.equal(create.disabled, true);
	assert.match(form.textContent, /Home cannot be a project/);
	const select = button(form, "Select current folder");
	assert.equal(select.disabled, true);
	button(form, "app").click();
	await settle();
	assert.equal(create.disabled, true);
	select.click();
	assert.equal(create.disabled, false);
	assert.match(form.querySelector(".link-project")!.textContent, /\/h\/app/);
	await tick();
	assert.equal(create.disabled, false);
	button(form, "Home").click();
	assert.equal(create.disabled, true, "pending navigation invalidates the selection immediately");
	await settle();
	assert.equal(select.disabled, true);
	form.querySelector('[aria-label="Back"]')!.click();
	await settle();
	assert.equal(select.disabled, false);
	assert.equal(create.disabled, true);
	create.click();
	assert.ok(!calls.some(([name]) => name === "link/create"));
});

test("A refused project prefill cannot keep a previous project, even while the response is pending", async (t) => {
	const view = snapshot(), responses = new Map<string, ReturnType<typeof reply>>();
	const { root, tick, calls } = await open(t, view, responses);
	const form = root.querySelector(".link-form")!, create = button(form, "Create team");
	button(form, "app").click();
	await settle();
	button(form, "Select current folder").click();
	assert.equal(create.disabled, false);
	view.prefill = { kind: "create", session: "s", reason: "new team", project: "/outside" };
	responses.set("dirs", reply({ reason: "Outside home" }, 403));
	await tick();
	assert.equal(create.disabled, true);
	assert.equal(button(form, "Select current folder").disabled, true);
	assert.match(form.textContent, /Outside home/);
	assert.ok(calls.some(([name, body]) => name === "dirs" && body.path === "/outside"));
	assert.equal(calls.filter(([name]) => name === "link/prefill-clear").length, 1);
});

test("Join with a confirmed project still posts join-start before join-project and uses the resolved path", async (t) => {
	const view = snapshot();
	view.prefill = { kind: "join", session: "s", reason: "join Lab", project: "/h/alias", text: "example", share: "status" };
	const { root, calls } = await open(t, view);
	const form = root.querySelectorAll(".link-form")[1]!;
	button(form, "Select current folder").click();
	button(form, "Join").click();
	await settle();
	assert.deepEqual(calls.slice(-4), [["link/join-start", { text: "example" }], ["link/state", {}], ["link/join-project", { project: "/h/app", share: "status" }], ["link/state", {}]]);
});

test("Teams creates only after confirming a valid prefill, clears the token only on success and closes the form", async (t) => {
	const view = snapshot(), responses = new Map([["link/create", reply({ reason: "Try again" }, 409)]]);
	view.prefill = { kind: "create", session: "s", reason: "new team", project: "/h/app", label: "me", share: "status" };
	const { root, calls, tick } = await open(t, view, responses);
	const form = root.querySelector(".link-form")! as El & { open: boolean }, token = form.querySelector('input[type="password"]')!;
	assert.equal(form.open, true);
	token.type(" test ");
	await tick();
	assert.equal(button(form, "Create team").disabled, true, "showing a prefill is not consent");
	button(form, "Select current folder").click();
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

for (const leave of ["close", "detach", "no holder", "pending"] as const) test(`Teams stops the invitation countdown and discards its text on ${leave}`, async (t) => {
	const view = snapshot(), answer = reply({ hash: "h", text: "test only", rows: ["1"], expires: 120_000 });
	view.invites.push({ hash: "h", created: 100_000, expires: 120_000, team: "team-id", teamName: "Lab", forDevice: "" });
	let finish!: (value: Reply) => void;
	const pending = new Promise<Reply>((resolve) => { finish = resolve; });
	const responses = new Map<string, Reply | Promise<Reply>>([["link/invite-text", leave === "pending" ? pending : answer]]);
	const { root, close, calls, tick } = await open(t, view, responses);
	const shown = root.querySelector(".link-invite")!;
	button(root, "Show").click();
	await settle();
	if (leave !== "pending") assert.equal(shown.hidden, false);
	const count = shown.querySelector(".link-count"), before = calls.length;
	if (leave === "no holder") responses.set("link/state", reply({ error: "no_holder" }, 409));
	else if (leave === "detach") root.remove();
	else close();
	finish(answer);
	await tick();
	assert.equal(shown.hidden, true);
	assert.equal(shown.children.length, 0);
	const atStop = count?.textContent;
	await tick();
	assert.equal(count?.textContent, atStop, "the original timer is gone");
	if (leave !== "no holder") assert.equal(calls.length, before, "no late refresh after leaving");
});

for (const phase of ["live", "opening", "playing", "failed", "join folded", "detach", "no holder"] as const) test(`Teams releases camera tracks and ignores late scans: ${phase}`, async (t) => {
	let stops = 0, scans = 0, play!: () => void, permit!: () => void, found!: () => void;
	const stream = { getTracks: () => [{ stop: () => { stops++; } }] };
	const permission = new Promise<void>((done) => { permit = done; }), playing = new Promise<void>((done) => { play = done; });
	const detection = new Promise<{ rawValue: string }[]>((done) => { found = () => done([{ rawValue: "strawlink1:test" }]); });
	class Detector { detect() { scans++; return detection; } }
	Object.assign(globalThis, { BarcodeDetector: Detector });
	Object.assign(navigator, { mediaDevices: { async getUserMedia() { if (phase === "opening") await permission; return stream; } } });
	t.after(() => { Reflect.deleteProperty(globalThis, "BarcodeDetector"); Reflect.deleteProperty(navigator, "mediaDevices"); });
	t.mock.method(page, "createElement", (tag: string) => tag !== "video" ? new Element(tag) : Object.assign(new Element(tag), { async play() {
		if (phase === "playing") await playing;
		if (phase === "failed") throw new Error("no camera playback");
	} }));
	const responses = new Map<string, Reply>();
	const { root, tick, close } = await open(t, snapshot(), responses);
	const join = root.querySelectorAll(".link-form")[1]!, paste = join.querySelector("textarea")!, box = join.querySelector(".link-scan")!;
	button(join, "Scan with the camera").click();
	await settle();
	await tick(300);
	if (!["opening", "playing", "failed"].includes(phase)) assert.equal(scans, 1);
	if (phase === "failed") assert.match(root.textContent, /no camera playback/);
	else if (phase === "join folded") join.bubble("toggle");
	else if (phase === "detach") { root.remove(); await tick(); }
	else if (phase === "no holder") { responses.set("link/state", reply({ error: "no_holder" }, 409)); await tick(); }
	else close();
	if (phase !== "opening") assert.equal(stops, 1);
	permit(); play(); found();
	await settle();
	const before = scans;
	await tick();
	assert.equal(stops, 1);
	assert.equal(scans, before);
	assert.equal(paste.value, "", "a result from the closed stream never fills the form");
	assert.equal(box.hidden, true);
	assert.equal(box.children.length, 0);
});

test("Teams setup waits for the next poll; a shown invitation counts down and clears when the holder drops it", async (t) => {
	const view = snapshot(), responses = new Map([["link/state", reply({ error: "no_holder", linkStatus: { state: "not_configured" } }, 409)]]);
	const { root, calls, tick } = await open(t, view, responses);
	button(root, "Set up Straw Link").click();
	await settle();
	assert.deepEqual(calls.slice(1), [["link/enable", {}]]);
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
