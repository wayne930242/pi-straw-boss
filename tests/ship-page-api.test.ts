import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { type IncomingMessage, request } from "node:http";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { stands } from "../gui/shiplines.ts";
import type { ShipNet } from "../src/contracts/ship.ts";
import { type Gui, startGui } from "../src/gui.ts";
import type { Net } from "../src/net.ts";
import { sliceNet } from "../src/operateslice.ts";
import { UNATTENDED } from "../src/server/autoops.ts";
import type { ListedApps } from "../src/ship/ops.ts";
import { slotOf } from "../src/server/record.ts";
import { startShip } from "../src/server/shiphost.ts";
import { createShipPage, withoutShip } from "../src/server/shippage.ts";
import type { Yards } from "../src/train/yardview.ts";
import { World } from "./fakes.ts";
import { scratch } from "./gui-fakes.ts";
import { bundle, startHosted, stopHosted } from "./gui-world.ts";
import { commit, git, MIN, ShipWorld, write } from "./ship-world.ts";

// 「上線清單」 over the page's own door (src/server/shippage.ts): who gets the list, a log and a press, and what every other door gets. What a press does: tests/ship-press.test.ts.

const guis: Gui[] = [], worlds: ShipWorld[] = [];
afterEach(async () => { await Promise.all(guis.splice(0).map((g) => g.stop())); await stopHosted(); for (const w of worlds.splice(0)) w.close(); });
const HOST = "box.tail1.ts.net:8443", LOGIN = "me@example.com", TAILNET: Record<string, string> = { host: HOST, "tailscale-user-login": LOGIN, "x-forwarded-for": "100.87.7.97" };
type Door = "page" | "phone" | "unpaired";
interface Got { status: number; body: Record<string, unknown> & { error?: string; reason?: string; text?: string; ship?: ShipNet } }
const id = () => randomUUID();

/** A repository that is on, with one run that is over, and the page's server over it. */
async function rig(o: { off?: true } = {}) {
	const w = new ShipWorld({ ship: { gate: ["true"] } });
	worlds.push(w);
	if (!o.off) { await w.on(); await w.entry("fix/a", { "a.txt": "two\n" }); await w.settle(); }
	const at = { unattended: false }, page = createShipPage({ net: () => w.ship.net(), apps: () => w.ship.apps(), log: (r, x) => w.ship.log(r, x), press: (p, d) => w.ship.press(p, d) }, { unattended: () => at.unattended });
	const gui = await startGui({ read: async () => page.beside({ bases: [] }), dir: bundle, pollMs: 20, ship: page });
	guis.push(gui);
	gui.access.enable({ host: HOST, login: LOGIN });
	const pair = request({ host: "127.0.0.1", port: gui.remotePort, path: `/${gui.token}/pair/${gui.access.pair()}`, headers: TAILNET, agent: false }).end(), [res] = (await once(pair, "response")) as [IncomingMessage];
	res.resume();
	const cookie = String(res.headers["set-cookie"]).split(";")[0]!;
	const headersOf = (door: Door): Record<string, string> => (door === "page" ? { host: `127.0.0.1:${gui.port}` } : { ...TAILNET, ...(door === "phone" ? { cookie } : {}) }), portOf = (door: Door) => (door === "page" ? gui.port : gui.remotePort);
	const http = async (door: Door, method: "GET" | "POST", path: string, body?: unknown, over: Record<string, string> = {}): Promise<Got> => {
		const headers = { ...headersOf(door), ...(body === undefined ? {} : { origin: door === "page" ? `http://127.0.0.1:${gui.port}` : `https://${HOST}`, "content-type": "application/json", "x-sb-csrf": gui.csrf }), ...over };
		const req = request({ host: "127.0.0.1", port: portOf(door), path: `/${gui.token}/api/${path}`, method, agent: false, headers }).end(body === undefined ? undefined : JSON.stringify(body)), [reply] = (await once(req, "response")) as [IncomingMessage];
		let text = "";
		for await (const chunk of reply.setEncoding("utf8")) text += chunk;
		return { status: reply.statusCode!, body: text.startsWith("{") ? JSON.parse(text) : {} };
	};
	const repo = o.off ? "web-00000000" : w.ship.net()!.repos[0]!.id, run = w.ran.at(-1)?.run ?? "r1";
	const mine = () => w.events.filter((e) => e.by === "boss" && (e.ev === "hold" || e.ev === "go"));
	/** Every press there is, each in its right form. */
	const presses = (): [path: string, body: object][] => [[`ship/${repo}/hold`, { press: id(), on: "lane" }], [`ship/${repo}/go`, { press: id(), on: "lane", since: w.now }], [`ship/${repo}/allow`, { press: id(), id: "y1" }], ["ship/plan", { press: id() }], ["ship/answer", { press: id(), id: "p1", yes: true }]];
	return { w, at, page, gui, http, repo, run, mine, presses, snapshot: (door: Door) => snapshot(gui, headersOf(door), portOf(door)) };
}
/** The first snapshot of a stream. */
async function snapshot(gui: Gui, headers: Record<string, string>, port: number): Promise<{ status: number; net?: Net }> {
	const req = request({ host: "127.0.0.1", port, path: `/${gui.token}/events`, agent: false, headers }).end(), [res] = (await once(req, "response")) as [IncomingMessage];
	if (res.statusCode !== 200) return (res.resume(), { status: res.statusCode! });
	let text = "";
	for await (const chunk of res.setEncoding("utf8")) {
		text += chunk;
		const data = /(?:^|\n\n)data: (.*)\n\n/.exec(text)?.[1];
		if (data) return (req.destroy(), { status: 200, net: JSON.parse(data) as Net });
	}
	return { status: 0 };
}

for (const [door, by] of [["page", "gui"], ["phone", "phone"]] as const) test(`the ${door} gets the list, a log and every press, and a press says its door`, async () => {
	const r = await rig(), net = (await r.snapshot(door)).net!;
	assert.deepEqual(net.ship, r.w.ship.net());
	assert.equal(net.ship!.repos[0]!.versions.length, 1);
	writeFileSync(join(r.w.home, "runs", r.run, "out.log"), "3 passed\n");
	assert.deepEqual(await r.http(door, "GET", `ship/${r.repo}/run/${r.run}`), { status: 200, body: { run: r.run, command: "true", lines: ["3 passed"] } });
	const press = id(), since = r.w.now, hold = () => r.http(door, "POST", `ship/${r.repo}/hold`, { press, on: "lane" }), said = { status: 200, body: { text: "Paused: a running join ends, and no new one starts." } };
	assert.deepEqual(await Promise.all([hold(), hold()]), [said, said], "a press sent twice counts once");
	assert.deepEqual(r.mine().map((e) => [e.ev, (e as { press?: string }).press, (e as { door?: string }).door]), [["hold", press, by]]);
	assert.equal((await r.snapshot(door)).net!.ship!.repos[0]!.lane.state, "stopped", "the next snapshot has it");
	assert.equal((await r.http(door, "POST", `ship/${r.repo}/go`, { press: id(), on: "lane", since })).status, 200);
	for (const [path, body] of r.presses().slice(3)) assert.deepEqual(await r.http(door, "POST", path, body), { status: 422, body: { error: "refused", reason: "This version of sb makes no customer plans yet." } }, path);
	assert.equal((await r.http(door, "POST", ...r.presses()[2]!)).status, 409, "nobody asks him that");
	assert.equal(r.mine().length, 2);
});

test("what he named is no longer so: 409 with the list as it is now, and nothing done", async () => {
	const r = await rig(), old = r.w.now;
	await r.http("page", "POST", `ship/${r.repo}/hold`, { press: id(), on: "lane" });
	r.w.now += MIN;
	await r.w.call({ do: "go", role: "boss" });
	await r.w.call({ do: "hold", role: "boss", on: "lane" });
	const n = r.w.events.length, got = await r.http("phone", "POST", `ship/${r.repo}/go`, { press: id(), on: "lane", since: old });
	assert.deepEqual([got.status, got.body.error, got.body.reason, r.w.events.length], [409, "changed", "It changed meanwhile, so nothing was done.", n]);
	assert.deepEqual(got.body.ship, r.w.ship.net());
	assert.equal(got.body.ship!.repos[0]!.lane.stop!.since, r.w.now);
});

test("an unpaired device gets nothing: no list, no log, no press", async () => {
	const r = await rig(), n = r.w.events.length;
	assert.equal((await r.snapshot("unpaired")).status, 401);
	assert.equal((await r.http("unpaired", "GET", `ship/${r.repo}/run/${r.run}`)).status, 401);
	for (const [path, body] of r.presses()) assert.equal((await r.http("unpaired", "POST", path, body)).status, 401, path);
	assert.equal(r.w.events.length, n);
});

test("a press without the page's own origin or its secret does nothing", async () => {
	const r = await rig(), [path, body] = r.presses()[0]!;
	for (const [door, over] of [["page", { origin: "https://evil.example" }], ["page", { "x-sb-csrf": "0".repeat(32) }], ["phone", { "x-sb-csrf": "0".repeat(32) }]] as const) assert.equal((await r.http(door, "POST", path, body, over)).status, 403);
	assert.equal((await r.http("page", "POST", path, body, { "content-type": "text/plain" })).status, 415);
	assert.equal(r.mine().length, 0);
});

test("an operate session gets nothing, whatever its scope: no list, no log, no press", async () => {
	const r = await rig(), scope = { box: true, has: () => true }, session = r.gui.operate.open(() => {}), query = new URLSearchParams(), n = r.w.events.length;
	assert.equal("ship" in (await r.gui.operate.snapshot(scope, true)), false);
	assert.equal("ship" in sliceNet({ bases: [], ship: r.w.ship.net()! }, scope), false);
	for (const [method, path, body] of [["GET", `ship/${r.repo}/run/${r.run}`, {}], ...r.presses().map(([p, b]) => ["POST", p, b] as const)] as const) {
		const got = await session.request(method, path.split("/"), query, body as Record<string, unknown>, scope);
		assert.deepEqual([got.status, (got.body as { error: string }).error], [403, "operate_refused"], path);
	}
	assert.equal(r.w.events.length, n);
	session.stop();
});

test("an unattended computer has no list, no log and no press, in the words auto mode's button gives", async () => {
	const r = await rig(), n = r.w.events.length;
	r.at.unattended = true;
	const shut = { status: 409, body: { error: "unattended", reason: UNATTENDED } };
	for (const door of ["page", "phone"] as const) {
		assert.equal("ship" in (await r.snapshot(door)).net!, false, door);
		assert.deepEqual(await r.http(door, "GET", `ship/${r.repo}/run/${r.run}`), shut, door);
		for (const [path, body] of r.presses()) assert.deepEqual(await r.http(door, "POST", path, body), shut, `${door} ${path}`);
	}
	assert.equal(r.w.events.length, n);
});

test("a route, a repository, a run or a press that does not read is refused, and opens no file", async () => {
	const r = await rig(), n = r.w.events.length;
	for (const path of ["ship", `ship/${r.repo}`, `ship/${r.repo}/run`, `ship/${r.repo}/log/${r.run}`, `ship/${r.repo}/run/${r.run}/out.log`, `ship/${r.repo}/run/nope`, `ship/nope/run/${r.run}`, `ship/${r.repo}/run/..%2F..%2Fevents.jsonl`, `ship/..%2F${r.repo}/run/${r.run}`, `ship/${r.repo}/run/%00`, `ship/__proto__/run/constructor`]) assert.equal((await r.http("page", "GET", path)).status, 404, path);
	for (const [path, body, status] of [["ship/nope/hold", { press: id(), on: "lane" }, 404], [`ship/..%2F${r.repo}/hold`, { press: id(), on: "lane" }, 404], [`ship/${r.repo}/merge`, { press: id() }, 404], ["ship/hold", { press: id(), on: "lane" }, 404], [`ship/${r.repo}/hold`, { on: "lane" }, 400], [`ship/${r.repo}/hold`, { press: id(), on: "lane", until: 1 }, 400], [`ship/${r.repo}/go`, { press: id(), on: "lane" }, 400], [`ship/${r.repo}/hold/lane`, { press: id(), on: "lane" }, 404]] as const) {
		const got = await r.http("page", "POST", path, body);
		assert.equal(got.status, status, `${path} ${JSON.stringify(body)} ${JSON.stringify(got.body)}`);
	}
	assert.equal(r.w.events.length, n);
});

test("where no repository uses ship the snapshot has no list, and a server that keeps none has no door", async () => {
	const r = await rig({ off: true });
	assert.equal("ship" in (await r.snapshot("page")).net!, false);
	const gui = await startGui({ read: async () => ({ bases: [] }), dir: bundle });
	guis.push(gui);
	const get = request({ host: "127.0.0.1", port: gui.port, path: `/${gui.token}/api/ship/x/run/y`, agent: false }).end(), [res] = (await once(get, "response")) as [IncomingMessage];
	res.resume();
	assert.equal(res.statusCode, 404);
});

// ---- beside the yards

const train = (code: string, app?: string) => ({ code, ...(app ? { app } : {}), state: "live" as const, steps: [], cars: [] }) as unknown as Yards["projects"][number]["trains"][number];
const forming = (code: string, app: string) => ({ code, app, status: "forming" as const, cars: [] });
const YARDS: Yards = { projects: [{ project: "acme", forming: [forming("a", "web"), forming("b", "api")], trains: [train("c", "web"), train("d", "api"), train("e")], waiting: ["c", "d"] }, { project: "harbor", forming: [forming("f", "web")], trains: [], waiting: [] }] };

/** A repository in the list, as its server tells it: one app of a project that has others. */
const listed = (project: string, app: string, over: Partial<ListedApps> = {}): ListedApps => ({ project, mine: [app], trains: false, others: [], whole: false, ...over });

test("the apps of a repository in the list leave the yards, and every other app and project stays as it was", () => {
	const left = withoutShip(YARDS, [listed("acme", "web")])!;
	assert.deepEqual(left.projects[0], { project: "acme", forming: [forming("b", "api")], trains: [train("d", "api"), train("e")], waiting: ["d"] });
	assert.equal(left.projects[1], YARDS.projects[1], "the same name in another project is another app");
	assert.deepEqual(withoutShip(YARDS, []), YARDS);
	const one: Yards = { projects: [YARDS.projects[1]!] };
	assert.equal(withoutShip(one, [listed("harbor", "web")]), undefined);
	assert.deepEqual(withoutShip(one, [listed("harbor", "web", { others: ["api"] })]), { projects: [{ project: "harbor", forming: [], trains: [], waiting: [] }] }, "idle, with an app on trains");
	assert.equal(withoutShip(one, [listed("harbor", "web", { others: ["api"] }), listed("harbor", "api", { others: ["web"] })]), undefined, "both are in the list");
	assert.deepEqual(withoutShip({ ...one, problems: ["x"] }, [listed("harbor", "web")]), { projects: [], problems: ["x"] }, "a problem is still told");
});

test("both are sent while a project is on trains; without ship the net stays as it was; with the last yard its load goes too", () => {
	const repos: ShipNet = { repos: [] }, page = (ship: ShipNet | undefined, apps: ListedApps[]) => createShipPage({ net: () => ship, apps: () => apps, log: () => undefined, press: async () => ({ text: "" }) }, { unattended: () => false });
	const net: Net = { bases: [], yards: YARDS, load: { now: 1, cores: 8 } };
	assert.equal(page(undefined, []).beside(net), net);
	const both = page(repos, [listed("acme", "web")]).beside(net);
	assert.ok(both.ship && both.yards?.projects.length === 2 && both.load);
	assert.deepEqual(page(repos, [listed("harbor", "web")]).beside({ ...net, yards: { projects: [YARDS.projects[1]!] } }), { bases: [], ship: repos });
});

// ---- where a repository stands: the list or the yards, one of them always and never both

type App = { name: string; dir?: string; integration?: object };
const RAIL = { integration: { base: "main" } }, OWN: App = { name: "web", dir: "." }, API: App = { name: "api", dir: "apps/api" };
const yardOf = (trains: [code: string, app?: string][], over: object = {}): Yards => ({ projects: [{ project: "acme", forming: [], trains: trains.map(([code, app]) => train(code, app)), waiting: [], ...over }] });
/** A world whose page is asked as the server asks it; `apps/api` in it is a repository of its own. */
async function yardRig(play?: () => "held") {
	const w = new ShipWorld({ ship: { gate: ["true"] }, ...(play ? { play } : {}) }), deps = { unattended: () => false }, api = join(w.root, "apps/api");
	worlds.push(w);
	mkdirSync(api, { recursive: true });
	git(api, "init", "-q", "-b", "main");
	commit(api, { "a.txt": "one\n" });
	return {
		w,
		/** Where it stands with this apps.json, and the trains that are left in the yards; undefined where no yard is. */
		async at(apps: App[] | string | undefined, yards: Yards) {
			if (apps === undefined) rmSync(join(w.root, ".straw-boss/apps.json"), { force: true });
			else write(w.root, { ".straw-boss/apps.json": typeof apps === "string" ? apps : JSON.stringify({ version: 1, integration: { project: "acme" }, apps }) });
			await w.settle();
			const net = createShipPage(w.ship, deps).beside({ bases: [], yards });
			return { ship: Boolean(net.ship?.repos.some((r) => r.repo === "web")), trains: net.yards?.projects[0]?.trains.map((t) => t.code) };
		},
		press: (action: string, json: Record<string, unknown>) => createShipPage(w.ship, deps).press(w.ship.net()!.repos[0]!.id, action, json, false),
	};
}
const SHIP = { ship: true, trains: undefined }, BOTH = yardOf([["a", "web"], ["b", "api"]]);

test("a repository that is on is in the list, and nothing of it is in the yards, whatever apps.json says of it", async () => {
	const r = await yardRig();
	await r.w.on();
	for (const [what, apps, yards, expected] of [
		["several apps of one repository", [{ name: "web", dir: "parts/web" }, { name: "desk", dir: "parts/desk" }], yardOf([["a", "web"], ["b", "desk"]]), SHIP],
		["the same, on trains still", [{ name: "web", dir: "parts/web", ...RAIL }, { name: "desk", dir: "parts/desk", ...RAIL }], yardOf([["a", "web"], ["b", "desk"]]), SHIP],
		["an app without dir", [{ name: "web" }], yardOf([["a", "web"]]), SHIP],
		["a train of an app that has another name now, and one that does not read", [OWN], yardOf([["a", "shop"], ["b"]]), SHIP],
		["no apps.json: the project is this repository", undefined, { projects: [{ ...yardOf([["a", "web"]]).projects[0]!, project: "web" }] }, SHIP],
		["another repository's app on trains", [OWN, { ...API, ...RAIL }], BOTH, { ship: true, trains: ["b"] }],
		["the same, idle, with a yard.json that does not read", [OWN, { ...API, ...RAIL }], yardOf([["a", "web"]], { problem: "yard.json: not JSON" }), { ship: true, trains: [] }],
		["another repository that left trains", [OWN, API], BOTH, { ship: true, trains: ["b"] }],
		["an apps.json that no longer reads: what was known stays", "{ nope", BOTH, { ship: true, trains: ["b"] }],
	] as [string, App[] | string | undefined, Yards, object][]) assert.deepEqual(await r.at(apps, yards), expected, what);
});

test("a repository that is off is in the yards while an app of its own is on trains, and in the list otherwise", async () => {
	const r = await yardRig();
	await r.w.on();
	await r.w.call({ do: "off", role: "boss" });
	for (const [what, apps, yards, expected] of [
		["on trains", [{ ...OWN, ...RAIL }], yardOf([["a", "web"]]), { ship: false, trains: ["a"] }],
		["an apps.json that no longer reads: what was known stays", "{ nope", yardOf([["a", "web"]]), { ship: false, trains: ["a"] }],
		["one of its two apps on trains", [{ name: "web", dir: "parts/web" }, { name: "desk", dir: "parts/desk", ...RAIL }], yardOf([["a", "web"], ["b", "desk"]]), { ship: false, trains: ["a", "b"] }],
		["it left trains, and its old ones are still told", [OWN], yardOf([["a", "web"]]), SHIP],
		["only another repository's app is on trains", [OWN, { ...API, ...RAIL }], BOTH, { ship: true, trains: ["b"] }],
		["no app names it", [{ ...API, ...RAIL }], yardOf([["b", "api"]]), { ship: true, trains: ["b"] }],
	] as [string, App[] | string, Yards, object][]) assert.deepEqual(await r.at(apps, yards), expected, what);
});

test("one that was only asked follows the same rule", async () => {
	const r = await yardRig(), { dir } = r.w.branch("fix/a", { "a.txt": "two\n" });
	await r.w.call({ cwd: dir });
	assert.deepEqual(await r.at([OWN], yardOf([["a", "web"]])), SHIP);
	assert.deepEqual(await r.at([{ ...OWN, ...RAIL }], yardOf([["a", "web"]])), { ship: false, trains: ["a"] });
});

test("switched off in a project on trains, it stays in the list until its join and its stop are over", async () => {
	const r = await yardRig(() => "held"), apps = [{ ...OWN, ...RAIL }], yards = yardOf([["a", "web"]]), lane = () => r.w.ship.net()!.repos[0]!.lane, drawn = () => stands(r.w.ship.net()!.repos[0]!, r.w.now);
	await r.w.on();
	await r.w.entry("fix/a", { "a.txt": "two\n" });
	await r.w.settle();
	await r.w.call({ do: "off", role: "boss" });
	assert.deepEqual(await r.at(apps, yards), SHIP);
	assert.deepEqual([lane().join?.version, drawn()], ["v1", true], "and the page draws it");
	r.w.play = () => ({ code: 1, out: "Error: red\n" });
	r.w.release("true", { code: 1 });
	assert.deepEqual(await r.at(apps, yards), SHIP);
	assert.deepEqual([lane().join, lane().stop?.why.is, drawn()], [undefined, "base-red", true]);
	assert.equal((await r.press("go", { press: id(), on: "lane", since: lane().stop!.since })).status, 200);
	assert.deepEqual(await r.at(apps, yards), { ship: false, trains: ["a"] });
});

test("the server's own registry knows a repository as the trains do: its project, and its app in apps.json", async () => {
	const w = new ShipWorld({ ship: { gate: [] } });
	worlds.push(w);
	const env = {}, ship = startShip({ slot: slotOf(w.stateDir, env), env: { HOME: w.dir }, now: () => w.now, run: (async () => { throw new Error("no herdr"); }) as never, log: () => {}, client: () => undefined, towers: () => undefined, unattended: () => false })!;
	await ship.request({ do: "on", role: "boss", session: "main-1", cwd: w.root, lang: "en" });
	write(w.root, { ".straw-boss/apps.json": JSON.stringify({ version: 1, integration: { project: "acme" }, apps: [{ name: "shop", dir: ".", integration: { base: "main" } }] }) });
	await ship.look();
	assert.deepEqual(ship.apps().map((a) => a.mine), [["shop"]]);
	ship.seen([{ id: "main-1", name: "dates" }] as never);
	assert.equal(ship.page.beside({ bases: [] }).ship!.repos[0]!.project, ship.apps()[0]!.project);
	rmSync(join(w.root, ".straw-boss/apps.json"));
	ship.close();
});

test("the whole server: a registry on the disk is in the snapshot, its press is done and the log is read over HTTP", async () => {
	const r = await rig(), world = new World();
	await r.w.call({ do: "hold", role: "boss", on: "lane" });
	r.w.ship.close();
	cpSync(join(r.w.stateDir, "ship"), join(world.stateDir, "ship"), { recursive: true });
	const h = await startHosted(world), url = new URL(h.url), get = async (path: string) => { const req = request({ host: "127.0.0.1", port: url.port, path: `${url.pathname}${path}`, agent: false }).end(); return ((await once(req, "response")) as [IncomingMessage])[0]; };
	let text = "", list = "";
	for await (const chunk of (await get("events")).setEncoding("utf8")) if (/data: \{"bases".*\n\n/.test((text += chunk))) break;
	const ship = (JSON.parse(/data: (\{"bases".*)\n\n/.exec(text)![1]!) as Net).ship!;
	assert.deepEqual([ship.repos.map((x) => x.id), ship.repos[0]!.lane.state], [[r.repo], "stopped"]);
	for await (const chunk of (await get(`api/ship/${r.repo}/run/${r.run}`)).setEncoding("utf8")) list += chunk;
	assert.deepEqual(JSON.parse(list), { run: r.run, command: "true", lines: [] });
	const done = await h.post(`ship/${r.repo}/go`, { press: id(), on: "lane", since: ship.repos[0]!.lane.stop!.since });
	assert.equal(done.status, 200, JSON.stringify(done.body));
	await world.stopAll();
});

test("the whole server: the list names the owners that are there now", async () => {
	const r = await rig(), world = new World();
	await r.w.call({ do: "hold", role: "boss", on: "lane" });
	await r.w.entry("fix/b", { "b.txt": "two\n" });
	r.w.ship.close();
	cpSync(join(r.w.stateDir, "ship"), join(world.stateDir, "ship"), { recursive: true });
	world.broker.connect({ id: "main-1", name: "dates", pane: "", regs: new Map() } as never);
	const url = new URL((await startHosted(world)).url), net = (await snapshot({ token: url.pathname.split("/")[1]! } as Gui, {}, Number(url.port))).net!;
	assert.deepEqual(net.ship!.repos[0]!.entries.find((e) => e.state === "ready")?.owner, { session: "main-1", name: "dates", is: "owner" });
	await world.stopAll();
});
