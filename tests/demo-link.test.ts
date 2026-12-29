import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { page } from "./fake-dom.ts";
import type { Net } from "../src/net.ts";
import type { LinkView } from "../src/link/holdertypes.ts";
import { createFixture } from "../gui/fixture.ts";
import { post } from "../gui/post.ts";

// Exercise the demo stream and the page's actual POST path, not a second set of test snapshots.
function visit(t: TestContext, search = "", hostname = "demo.example", resume = () => {}) {
	t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
	const original = globalThis.fetch;
	Object.assign(page, { documentElement: { lang: "en" } });
	Object.assign(globalThis, { location: { search, hostname }, innerWidth: 1440, fetch: async () => new Response(null, { status: 502 }) });
	t.after(() => { globalThis.fetch = original; page.body.replaceChildren(); });
	const fixture = createFixture({ resume }), source = fixture.open(null);
	t.after(() => source.close());
	let latest: Net;
	source.listen("message", (json) => { latest = JSON.parse(json); });
	t.mock.timers.tick(150);
	return Object.assign(() => latest, { fixture });
}

const state = () => post("link/state", {});

test("the published demo reports live activity and serves a matching read-only roster, not an HTTP fallback", async (t) => {
	const net = visit(t);
	assert.deepEqual(net().linkStatus, { state: "active", teams: 1, online: 1, known: 1, pending: 0, joins: 0, notices: 2, outages: [] });
	const r = await state();
	assert.equal(r.status, 200);
	assert.deepEqual(r.body.linkStatus, net().linkStatus);
	const v = r.body.view as LinkView;
	assert.deepEqual(v.allies, net().link!.allies);
	assert.deepEqual(v.teams[0]!.members.filter((m) => !m.self).map((m) => m.label), ["ci-box"]);
	assert.equal(v.teams[0]!.name, v.allies[0]!.teamName);
	assert.equal((await post("link/join-start", { text: "sample" })).status, 403);
});

test("local Teams has the host policy, two rosters but no double-counted teammates; demo writes stay in the fixture", async (t) => {
	const net = visit(t, "?ally=mate,teams,ask", "127.0.0.1");
	const r = await state();
	assert.equal(r.status, 200);
	assert.deepEqual(r.body.linkStatus, { ...net().linkStatus, policy: "attended" });
	assert.deepEqual(net().linkStatus, { state: "active", teams: 2, online: 2, known: 2, pending: 1, joins: 0, notices: 2, outages: [] });
	for (const team of (r.body.view as LinkView).teams) assert.deepEqual(team.members.map((m) => m.label), ["Harbor Mac", "ci-box", "Mei's Mac"]);
	assert.equal((await post("link/create", {})).body.error, "demo_only");
	assert.equal((await post("link/dialog-answer", { device: "d1", dialogId: "D1", digest: "0".repeat(64) })).status, 200);
	const answered = net().linkStatus;
	assert.equal(answered?.state === "active" && answered.pending, 0);
});

for (const [hostname, lang, reason] of [["demo.example", "en", "The demo cannot stop a main agent."], ["127.0.0.1", "zh-TW", "示範版無法停止主 agent。"]] as const) {
	test(`the ${lang} demo refuses Stop without calling it a team setting or changing the main`, async (t) => {
		const net = visit(t, "?ally=mains", hostname);
		document.documentElement.lang = lang;
		const { team, device, mains } = net().link!.units[0]!;
		const response = await post("link/unit-stop", { team, device, handle: mains![0]!.handle, mode: "quit", reason: "" });
		assert.equal(response.status, 403);
		assert.equal(response.body.reason, reason);
		assert.deepEqual(net().link!.units[0]!.mains, mains);
	});
}

test("the live example separates a confirm from a host-only join, and the roster lists the same three devices", async (t) => {
	const net = visit(t, "?link=live");
	assert.deepEqual(net().linkStatus, { state: "active", teams: 1, online: 2, known: 3, pending: 1, joins: 1, notices: 0, outages: [] });
	const { view } = (await state()).body as { view: LinkView };
	assert.equal(view.teams[0]!.members.length, 4);
	assert.equal(view.joinRequests.length, 1);
	assert.equal(view.confirms.length, 1);
	assert.equal(view.confirms[0]!.tower, "Harbor API", "Zen supplies the word tower in the page language");
	const { dialogId, digest } = view.confirms[0]!;
	assert.equal((await post("link/confirm-answer", { dialogId, digest, allow: true })).status, 200);
	assert.deepEqual(net().linkStatus, { state: "active", teams: 1, online: 2, known: 3, pending: 0, joins: 1, notices: 0, outages: [] });
});

test("an unattended host has no invented relay duration", async (t) => {
	const net = visit(t, "?link=unattended", "127.0.0.1");
	const { view, linkStatus } = (await state()).body as { view: LinkView; linkStatus: Net["linkStatus"] };
	assert.equal(linkStatus?.state, "active");
	assert.equal(linkStatus.policy, "unattended");
	assert.equal(view.teams[0]!.self.attended, false);
	assert.ok(view.teams[0]!.members.some((m) => m.attended && m.role === "admin"));
	assert.equal(net().linkStatus?.state, "active");
	assert.deepEqual(linkStatus.outages, [{ team: view.teams[0]!.team }]);
});

test("a live roster keeps an existing ally question open and answers only the chosen request", async (t) => {
	const net = visit(t, "?ally=ask&link=live");
	const initial = net().linkStatus;
	assert.equal(initial?.state === "active" && initial.pending, 2);
	const { dialogId, digest } = net().link!.confirms[0]!;
	assert.equal((await post("link/confirm-answer", { dialogId, digest, allow: false })).status, 200);
	assert.equal(net().link!.alerts.find((a) => a.kind === "dialog")!.data.closed, undefined);
	const next = net().linkStatus;
	assert.equal(next?.state === "active" && next.pending, 1);
});

test("the same reading tracks a Zen decision, its answer and a later arrival", async (t) => {
	const net = visit(t, "?zen=link-confirm&queued&box=500");
	const check = async (pending: number) => {
		const status = net().linkStatus;
		assert.equal(status?.state === "active" && status.pending, pending);
		assert.deepEqual((await state()).body.linkStatus, status);
	};
	await check(1);
	const { dialogId, digest } = net().link!.confirms[0]!;
	assert.equal((await post("link/confirm-answer", { dialogId, digest, allow: false })).status, 200);
	await check(0);
	t.mock.timers.tick(350);
	await check(1);
});

test("a tick during the dropped source's 300 ms connection attempt cannot reset the stream's retry count", (t) => {
	const { fixture } = visit(t);
	fixture.control.drop();
	t.mock.timers.tick(2200);
	const attempt = fixture.open(null), message = t.mock.fn();
	attempt.listen("message", message);
	t.mock.timers.tick(150); // first 2500 ms tick, before onError
	attempt.close();
	assert.equal(message.mock.callCount(), 0);
});

test("the offline demo keeps the drop through the retry window, then restores the fixture", (t) => {
	const resume = t.mock.fn();
	visit(t, "?link=offline", "demo.example", resume);
	page.body.find((node) => node.textContent === "drop stream")[0]!.onclick!();
	t.mock.timers.tick(160_000);
	assert.equal(resume.mock.callCount(), 0);
	t.mock.timers.tick(20_000);
	assert.equal(resume.mock.callCount(), 1);
});

for (const scene of ["empty", "none", "outage", "unknown", "waiting", "refused", "not_configured", "unavailable"]) {
	test(`Home and Teams agree on the ${scene} scene after another snapshot`, async (t) => {
		const net = visit(t, `?link=${scene}`);
		t.mock.timers.tick(5000);
		const r = await state(), status = net().linkStatus;
		assert.ok(status);
		assert.deepEqual(r.body.linkStatus, status);
		if (["empty", "none", "outage"].includes(scene)) {
			assert.equal(status.state, "active");
			const v = r.body.view as LinkView;
			assert.equal(v.teams.length, scene === "none" ? 0 : 1);
			if (scene === "empty") assert.deepEqual([net().bases.length, status.online, status.pending, status.notices], [0, 0, 0, 0]);
			if (scene === "outage") assert.deepEqual(status.outages, [{ team: v.teams[0]!.team, minutes: 17 }]);
		} else {
			assert.equal(status.state, scene);
			assert.equal(r.status, scene === "unavailable" ? 503 : 409);
			assert.equal(r.body.error, scene === "unavailable" ? "unavailable" : "no_holder");
			assert.equal(net().link, undefined);
			assert.equal(r.body.view, undefined);
		}
	});
}
