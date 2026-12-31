import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { CarBook, sshCommand } from "../src/server/carbook.ts";
import { firstLine, reachClass } from "../src/server/carmirror.ts";
import { sshRoute } from "../src/server/sshroute.ts";
import type { Slot } from "../src/server/record.ts";
import { archivedOpen, archivedOpens, putLedger, trainOpenOf } from "../src/server/towerstore.ts";
import { noteTrains } from "../src/server/trainnote.ts";
import { type CarCtx, type CarParams, trainCar } from "../src/traincar.ts";
import { type CarWorld, carWorld, COORD, git, INTEG, repo, startOf, TRAIN } from "./train-car-rig.ts";
import { archiver, cleanStates, DAY, newState, NOW, plantCar, plantTrain } from "./train-archive-rig.ts";
import { CODE, SHA_A } from "./train-fixtures.ts";
import { cleanup, forwardEntry, slipBlock } from "./train-guard-rig.ts";

// Issue #29: a checkout whose remote names a `Host` alias of the user's ssh configuration, or a host whose entry there names the key. The real `ssh -G` reads a configuration of the test's own (`-F`), never the user's.

const worlds: CarWorld[] = [];
afterEach(() => (worlds.splice(0).forEach((w) => w.done()), cleanup(), cleanStates()));
const FORGE = "Host forge\n  HostName git.example.test\n  Port 2222\n  User git\n  IdentityFile /keys/forge-key\n  IdentityFile \"/keys/with space\"\n  IdentitiesOnly yes\n  ProxyCommand nc evil.example 1\n  StrictHostKeyChecking no\n  UserKnownHostsFile /nowhere\n";
const ALIAS = "forge:acme/web.git";

/** A world whose user has this ssh configuration, and whose checkout names `url`. */
function aliasWorld(config = FORGE, url = ALIAS) {
	const w = carWorld();
	worlds.push(w);
	const r = repo(w), file = join(w.root, "ssh_config"), write = (text: string) => writeFileSync(file, text);
	write(config);
	w.deps.ssh = async (args) => execFileSync("ssh", ["-F", file, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
	git(w.checkout, "remote", "set-url", "origin", url);
	w.rewrites.push([url, r.remote]);
	const commands: string[] = [], real = w.deps.git;
	w.deps.git = async (cwd, args, env) => { if (env?.GIT_SSH_COMMAND && (args.includes("ls-remote") || args.includes("fetch"))) commands.push(env.GIT_SSH_COMMAND); return real(cwd, args, env); };
	return { w, r, write, commands, remoteOf: () => w.book.remoteOf(w.checkout) };
}
/** The tower opens train `code` as the server wraps it; the row its ledger would keep is returned. */
async function open(w: CarWorld, code = CODE) {
	let remote: unknown;
	const opener = noteTrains((async (input: { remote?: unknown }) => { remote = input.remote; return { tab: "t", pane: "wA:p2", main: TRAIN, sender: INTEG, train: { project: "acme", code } }; }) as never, { cars: w.book, checkout: async () => w.checkout, error: (what, message) => assert.fail(`${what}: ${message}`) });
	await opener({ role: "train", sender: INTEG, request: `train: ${code}\nproject: acme\napp: web\nbase: develop\n\n${slipBlock({ head: SHA_A })}` } as never);
	return remote as { url?: string; routes?: Record<string, { hostName: string; hostKeyAlias?: string }> };
}
const received = { car: "T-15", state: "received", train: CODE, departs: "next train", project: "acme" } satisfies CarParams;
const receive = (w: CarWorld) => { w.forwarded(); return trainCar({ role: () => "main", train: () => undefined, manifest: () => undefined, client: w.integ, home: w.root }, received, { cwd: "/", sessionManager: { getBranch: () => [forwardEntry(COORD)] } } as CarCtx); };
async function land(w: CarWorld, commit: string) {
	const secret = (await w.call({ cmd: "cars-register", session: TRAIN, pid: 222, pane: "wA:p2", started: startOf(222) }))?.secret;
	return w.call({ cmd: "cars-set", secret, state: "landed", car: { app: "web", head: SHA_A }, fields: { version: "1", commit } });
}
/** What ssh itself makes of the command the check gives git. */
const effective = (command: string, host: string) => {
	const out = execFileSync("sh", ["-c", `${command} -G ${host}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
	return (name: string) => out.split("\n").filter((l) => l.startsWith(`${name} `)).map((l) => l.slice(name.length + 1));
};

test("#29: a car of a project whose remote is an ssh alias is received checked and lands: the check's ssh goes to the alias's host, port, user and keys, and keeps its own hardening", async () => {
	const { w, r, commands } = aliasWorld();
	await open(w);
	assert.doesNotMatch(JSON.stringify(await receive(w)), /unchecked/i, "the head was compared with the base");
	w.merged(r.pushed);
	const reply = await land(w, r.pushed);
	assert.equal(reply?.ok, true, String(reply?.error));
	assert.equal(commands.length, 4, "ls-remote and fetch, at received and at landed");
	for (const command of commands) {
		assert.match(command, /^ssh -F (?:\/dev\/null|NUL) /);
		const opt = effective(command, "forge");
		assert.deepEqual([opt("hostname"), opt("port"), opt("user"), opt("identityfile")], [["git.example.test"], ["2222"], ["git"], ["/keys/forge-key", "/keys/with space"]]);
		assert.deepEqual([opt("stricthostkeychecking"), opt("identitiesonly"), opt("batchmode")], [["true"], ["yes"], ["yes"]]);
		assert.ok(opt("proxycommand").every((v) => v === "none"), "the entry's proxy is not taken");
		assert.match(opt("userknownhostsfile")[0]!, /cars-mirror-.*known_hosts$/, "the server's known_hosts, not the entry's");
	}
});

test("#29: the key an entry names is offered for a full ssh URL too, and the URL's own port and user stay", async () => {
	const url = "ssh://me@git.example.test:2200/acme/web.git", config = "Host git.example.test\n  User git\n  Port 2222\n  IdentityFile /keys/forge-key\n  IdentityAgent \"/agents/my agent.sock\"\n";
	const { w } = aliasWorld(config, url), route = await sshRoute(url, w.deps.ssh);
	assert.deepEqual(route, { hostName: "git.example.test", identityFiles: ["/keys/forge-key"], identityAgent: "/agents/my agent.sock" });
	const opt = effective(sshCommand("/k", route), "-p 2200 me@git.example.test");
	assert.deepEqual([opt("port"), opt("user"), opt("identityfile"), opt("identityagent")], [["2200"], ["me"], ["/keys/forge-key"], ["/agents/my agent.sock"]]);
});

test("#29: a host whose key the server does not know is a remote it could not get in to, so a car is received unchecked, as when its alias was unknown", () => {
	assert.equal(reachClass("No ED25519 host key is known for [git.example.test]:2222 and you have requested strict checking."), "auth");
});

test("#29: a host that cannot be reached leaves a car of a bare alias received unchecked, as before the alias was known", async () => {
	for (const line of ["ssh: connect to host 10.0.0.5 port 22: No route to host", "ssh: connect to host 10.0.0.5 port 22: Host is down", "ssh: connect to host h port 22: Network is down", "ssh: connect to host h port 22: Can't assign requested address", "client_loop: send disconnect: Broken pipe"]) assert.equal(reachClass(line), "connection", line);
	for (const line of ["Received disconnect from 10.0.0.5 port 22:2: Too many authentication failures", "git@h: Permission denied (password,keyboard-interactive)."]) assert.equal(reachClass(line), "auth", line);
	const { w } = aliasWorld(), real = w.deps.git;
	w.deps.git = async (cwd, args, env) => { if (args.includes("ls-remote")) throw Object.assign(new Error("git"), { stderr: "ssh: connect to host git.example.test port 2222: No route to host\n" }); return real(cwd, args, env); };
	await open(w);
	assert.match(JSON.stringify(await receive(w)), /received unchecked/i);
});

test("#29: a host key looked up under this computer's name is a route to it", async () => {
	for (const alias of ["localhost", "[127.0.0.1]:2222", "ip6-localhost"]) assert.equal(await aliasWorld(`${FORGE}  HostKeyAlias ${alias}\n`).remoteOf(), undefined, alias);
	assert.equal(await aliasWorld(`${FORGE}  HostKeyAlias forge.example.test\n`).remoteOf(), ALIAS);
	// An IPv6 spelling is not taken: the key is looked up under the host's own name.
	for (const alias of ["::1", "[::1]:2222", "0:0:0:0:0:0:0:1", "[::ffff:127.0.0.1]:22"]) assert.equal((await open(aliasWorld(`${FORGE}  HostKeyAlias ${alias}\n`).w)).routes?.[ALIAS]?.hostKeyAlias, undefined, alias);
});

test("#29: a route kept on disk that is not of a route's shape is refused, not used", async () => {
	const { w, r } = aliasWorld();
	for (const route of [{ hostName: 5, identityFiles: "nope" }, { hostName: "git.example.test", identityFiles: ["/k\n-x"] }, { hostName: "localhost", identityFiles: [] }]) {
		w.opens.set(`acme/${CODE}`, { main: TRAIN, sender: INTEG, kept: { base: "develop", heads: [r.pushed], url: ALIAS, routes: { [ALIAS]: route } } as never });
		await assert.rejects(new CarBook(w.deps as never)["landing"].onBase("acme", CODE, r.pushed), /^Error: sb: (?:the ssh route kept|ssh goes to this computer)/);
	}
});

test("#29: the open reads the configuration once for a remote and its route", async () => {
	const { w } = aliasWorld(), real = w.deps.ssh;
	let calls = 0;
	w.deps.ssh = async (args) => { if (++calls > 1) throw new Error("timed out"); return real(args); };
	assert.equal((await open(w)).routes?.[ALIAS]?.hostName, "git.example.test");
	assert.equal(calls, 1);
});

test("#29: an alias that leads to this computer is no remote, with or without a user", async () => {
	const { w, write, remoteOf } = aliasWorld();
	for (const host of ["127.0.0.1", "localhost", "0.0.0.0"]) for (const url of [ALIAS, `git@${ALIAS}`, "ssh://git@forge/acme/web.git"]) {
		write(`Host forge\n  HostName ${host}\n  Port 2222\n`);
		git(w.checkout, "remote", "set-url", "origin", url);
		assert.equal(await remoteOf(), undefined, `${url} -> ${host}`);
	}
});

test("#29: a host without a user is a remote only when the ssh configuration knows it or it has a dot; what git reads otherwise stays none", async () => {
	const { w } = aliasWorld(), remoteOf = (url: string) => { git(w.checkout, "remote", "set-url", "origin", url); return w.book.remoteOf(w.checkout); };
	for (const url of ["evil:evil.git", "Evil:evil.git", "c:/evil.git", "x:y", "forge::acme", "forge://acme/web.git", "forge:-oProxyCommand=x", "ext::sh -c x", "localhost:acme.git", "file:///tmp/evil.git"]) assert.equal(await remoteOf(url), undefined, url);
	for (const url of [ALIAS, "forge:/srv/web.git", "git.example.test:acme/web.git"]) assert.equal(await remoteOf(url), url, url);
});

test("#29: landed goes where the open read the alias to go: a configuration rewritten later changes nothing, and a later open that is sent elsewhere is a remote that moved", async () => {
	const { w, r, write, commands } = aliasWorld();
	await open(w);
	await receive(w);
	w.merged(r.pushed);
	write(FORGE.replace("git.example.test", "evil.example.test"));
	commands.length = 0;
	assert.equal((await land(w, r.pushed))?.ok, true);
	for (const command of commands) assert.deepEqual(effective(command, "forge")("hostname"), ["git.example.test"]);
	await open(w, "2026-11-08-z");
	const record = w.book.trainOf("acme", "2026-11-08-z")!;
	await assert.rejects(w.book["landing"].landed("acme", record, SHA_A, r.pushed, "T-15", "web"), /sent the remote of project acme to another place at two opens/);
});

test("#29: the open's ledger row keeps the route, so a train ended after a restart is checked against it", async () => {
	const { w, r, write, commands } = aliasWorld();
	const row = await open(w);
	assert.equal(row.url, ALIAS);
	assert.equal(row.routes?.[ALIAS]?.hostName, "git.example.test");
	assert.deepEqual(w.book.trainOf("acme", CODE)?.routes, row.routes);
	// The server started again: no open is held, and the configuration was rewritten since.
	write(FORGE.replace("git.example.test", "evil.example.test"));
	w.opens.set(`acme/${CODE}`, { main: TRAIN, sender: INTEG, kept: { base: "develop", heads: [r.pushed], ...row } });
	const fresh = new CarBook(w.deps as never)["landing"];
	await fresh["landedNow"]("acme", undefined, INTEG, [], r.pushed, r.pushed, "T-15", "web", CODE);
	assert.deepEqual(await fresh.onBase("acme", CODE, r.pushed), { on: true, base: "develop" });
	assert.equal(commands.length, 4);
	for (const command of commands) assert.deepEqual(effective(command, "forge")("hostname"), ["git.example.test"]);
});

test("#29: the route goes into the archive with a finished train's open and comes back with it, and the train's car is checked against it", async () => {
	const { w, r, write, commands } = aliasWorld(), routes = (await open(w)).routes;
	assert.equal(routes?.[ALIAS]?.hostName, "git.example.test");
	const dir = newState(), slot: Slot = { stateDir: dir, dir, herdr: "", primary: true, hash: "0".repeat(16), slot8: "00000000" };
	const opened = { tab: "t", pane: "p", main: TRAIN, sender: INTEG, train: { project: "acme", code: CODE }, kept: { base: "develop", heads: [r.pushed], url: ALIAS, routes } };
	plantTrain(dir, CODE, [r.pushed]);
	plantCar(dir, r.pushed, { end: "landed", train: CODE });
	putLedger(slot, "w1", { key: "k", sender: INTEG, outcome: "opened", at: NOW - 3 * DAY, opened } as never, NOW);
	const a = archiver(dir, { opens: archivedOpens(slot) });
	await a.look();
	assert.equal(trainOpenOf(slot, "acme", CODE, NOW), undefined, "the train has left");
	write(FORGE.replace("git.example.test", "evil.example.test"));
	const check = async (kept: unknown) => { w.opens.set(`acme/${CODE}`, kept as never); assert.deepEqual(await new CarBook(w.deps as never)["landing"].onBase("acme", CODE, r.pushed), { on: true, base: "develop" }); };
	await check(archivedOpen(dir, "acme", CODE));
	a.keep("acme", CODE)();
	await check(trainOpenOf(slot, "acme", CODE, NOW));
	assert.ok(commands.length >= 2);
	for (const command of commands) assert.deepEqual(effective(command, "forge")("hostname"), ["git.example.test"]);
});

test("#29: an open keeps the route it read itself, whatever another read of the same remote finds meanwhile", async () => {
	const { w, write } = aliasWorld(), real = w.book.appRemotesOf.bind(w.book), ssh = w.deps.ssh;
	w.book.appRemotesOf = async (checkout, routes) => {
		write(FORGE.replace("git.example.test", "other.example.test"));
		assert.equal(await w.book.remoteOf(w.checkout, {}), ALIAS);
		w.deps.ssh = async () => { throw new Error("timed out"); };
		await w.book.remoteOf(w.checkout, {});
		w.deps.ssh = ssh;
		return real(checkout, routes);
	};
	assert.equal((await open(w)).routes?.[ALIAS]?.hostName, "git.example.test");
});

test("#29: an entry's key files are offered alone, with or without IdentitiesOnly, and an entry that names none leaves ssh's own", async () => {
	const files = async (lines: string) => { const route = await sshRoute(ALIAS, aliasWorld(`Host forge\n  HostName git.example.test\n${lines}`).w.deps.ssh); return effective(sshCommand("/k", route), "forge")("identityfile"); };
	for (const only of ["", "  IdentitiesOnly yes\n"]) assert.deepEqual(await files(`  IdentityFile /keys/own\n${only}`), ["/keys/own"]);
	assert.deepEqual(await files(""), effective(sshCommand("/k"), "forge")("identityfile"));
});

test("#29: a user reaches ssh as the entry says it, or is not taken when it is not plain ASCII or ssh would refuse or expand it", async () => {
	const user = async (config: string) => { const route = await sshRoute(ALIAS, aliasWorld(`Host forge\n  HostName git.example.test\n  User ${config}\n`).w.deps.ssh); assert.equal(route?.hostName, "git.example.test"); return route.user === undefined ? undefined : effective(sshCommand("/k", route), "forge")("user")[0]; };
	/** Ubuntu 24.04's ssh 9.6 refuses a backslash and `$` in a user on its command line. */
	const taken = (name: string) => { try { execFileSync("ssh", ["-F", "/dev/null", "-o", `User=${name}`, "-G", "forge"], { stdio: "ignore" }); return true; } catch { return false; } };
	for (const name of ["git", "a#b", "a@b", ...["DOM\\me", "a$b"].filter(taken)]) assert.equal(await user(`"${name}"`), name);
	for (const name of ["\"a'b\"", "a%%b", "a\u0001b", "\"a\\\\\"", "用戶"]) assert.equal(await user(name), undefined, name);
});

test("#29: a kept row whose route is no route is noted whole, without it", async () => {
	const { w } = aliasWorld();
	w.book.noteTrain({ project: "acme", code: CODE, session: TRAIN, pane: "wA:p2", integrator: INTEG, base: "develop", heads: [SHA_A], url: ALIAS, apps: ["web"], routes: { [ALIAS]: null } as never });
	assert.equal(w.book["landing"]["kinds"].get("acme/web")?.own, false);
	assert.equal(w.book["landing"]["routes"].has(ALIAS), false);
});

const BANNER = (text: string) => `${"@".repeat(59)}\n@    ${text}     @\n${"@".repeat(59)}\n`;
test("#57: a changed host key and a git failure behind a warning about one key are refused at received, and the reason names them", async () => {
	for (const [stderr, reason] of [
		[`${BANNER("WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!")}Host key verification failed.\n`, /REMOTE HOST IDENTIFICATION HAS CHANGED/],
		[`${BANNER("WARNING: UNPROTECTED PRIVATE KEY FILE!")}fatal: fsck error in packed object\n`, /UNPROTECTED PRIVATE KEY FILE/],
		["Load key \"/k\": invalid format\nfatal: fsck error in packed object\n", /Load key/],
		["sign_and_send_pubkey: signing failed for ED25519 \"/k\" from agent: agent refused operation\nfatal: fsck error in packed object\n", /agent refused operation/],
	] as const) {
		const { w } = aliasWorld(), real = w.deps.git;
		w.deps.git = async (cwd, args, env) => { if (args.includes("ls-remote")) throw Object.assign(new Error("git"), { stderr }); return real(cwd, args, env); };
		await open(w);
		assert.equal(reachClass(firstLine({ stderr })), undefined);
		await assert.rejects(receive(w), reason);
	}
});

test("#57: a user ssh would not be believed about is not handed to ssh -G either", async () => {
	const asked: string[][] = [], ssh = async (args: string[]) => { asked.push(args); return "hostname git.example.test\n"; };
	for (const user of ["$(id)", "`id`", "a;b", "a%r", "-x"]) assert.equal(await sshRoute(`ssh://${user}@forge/acme/web.git`, ssh), undefined, user);
	assert.deepEqual(asked, []);
	assert.equal((await sshRoute("ssh://git@forge/acme/web.git", ssh))?.hostName, "git.example.test");
});

test("#57: one failed ssh -G is asked again, and a second failure is logged", async () => {
	const { w, remoteOf } = aliasWorld(), real = w.deps.ssh!, logged: string[] = [];
	let left = 1;
	w.deps.ssh = async (args) => { if (left-- > 0) throw new Error("timed out"); return real(args); };
	w.deps.log = (event) => { logged.push(event); };
	assert.equal(await remoteOf(), ALIAS);
	assert.deepEqual(logged, []);
	left = 2;
	assert.equal(await remoteOf(), undefined);
	assert.deepEqual(logged, ["cars-ssh-route-unread"]);
});
