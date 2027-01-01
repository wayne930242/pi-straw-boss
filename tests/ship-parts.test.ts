import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { derive, ticketsIn } from "../src/ship/derive.ts";
import type { Body } from "../src/ship/events.ts";
import { changedIn, checkoutAt, mergeTrees, onlyRelease, pushBase, pushCopy, shaOf } from "../src/ship/git.ts";
import { parseSettings, settingsAt } from "../src/ship/settings.ts";
import { addressOf, openStore } from "../src/ship/store.ts";
import { commit, git, ShipWorld, write } from "./ship-world.ts";

// What a ship lane stands on (docs/specs/2027-01-01-ship-registry.md): its record on the disk, its settings, what sb reads out of a diff, and the git it uses.

let w: ShipWorld | undefined;
afterEach(() => { w?.close(); w = undefined; });
const verdict = (head: string): Body => ({ ev: "verdict", head: head.repeat(40), ok: true, findings: [] });

test("a last line without its end is cut off, and the next event stands on a line of its own", () => {
	const dir = mkdtempSync(join(tmpdir(), "ship-store-")), at = { now: () => 1000 }, file = join(dir, "events.jsonl");
	openStore(dir, at).append("sb", verdict("a"), verdict("b"));
	appendFileSync(file, '{"v":1,"n":3,"at":10');
	const next = openStore(dir, at);
	assert.deepEqual([next.state.n, next.state.verdicts.length], [2, 2]);
	next.append("sb", verdict("c"));
	assert.equal(openStore(dir, at).state.n, 3);
	assert.deepEqual(readFileSync(file, "utf8").trimEnd().split("\n").map((l) => (JSON.parse(l) as { n: number }).n), [1, 2, 3]);
});

test("past its size the record goes to base.json and old/, also when the server dies between the two", () => {
	const dir = mkdtempSync(join(tmpdir(), "ship-store-")), at = { now: () => 1000, rotateBytes: 400 }, file = join(dir, "events.jsonl"), store = openStore(dir, at);
	let before = "";
	for (const c of "abcdef") { before = existsSync(file) ? readFileSync(file, "utf8") : ""; store.append("sb", verdict(c)); }
	assert.ok(existsSync(join(dir, "base.json")) && readdirSync(join(dir, "old")).length > 0);
	const state = store.state;
	assert.deepEqual(openStore(dir, at).state, state);
	writeFileSync(file, `${before}${readFileSync(file, "utf8")}`); // the lines base.json holds are still there
	assert.deepEqual(openStore(dir, at).state, state, "they are passed over");
});

test("a line of a newer sb is not folded away, so the sb that knows it reads it", () => {
	const dir = mkdtempSync(join(tmpdir(), "ship-store-")), at = { now: () => 1000, rotateBytes: 100 }, file = join(dir, "events.jsonl");
	writeFileSync(file, '{"v":1,"n":1,"at":1,"by":"sb","ev":"teleport"}\n');
	const store = openStore(dir, at);
	store.append("sb", verdict("a"));
	assert.ok(store.state.unknown && !existsSync(join(dir, "base.json")));
	assert.match(readFileSync(file, "utf8"), /teleport/);
});

test("a server that leaves writes nothing more", () => {
	const store = openStore(mkdtempSync(join(tmpdir(), "ship-store-")), { now: () => 1000 });
	store.close();
	assert.throws(() => store.append("sb", verdict("a")), /leaving/);
});

test("every way to write a remote's address is one repository", () => {
	for (const url of ["git@git.example:acme/web.git", "ssh://git@git.example:2222/acme/web.git", "https://ann:secret@Git.example/acme/web", "https://git.example/acme/web/"]) assert.equal(addressOf(url, "/x"), "git.example/acme/web", url);
	assert.notEqual(addressOf("git@git.example:acme/api.git", "/x"), "git.example/acme/web");
});

test("ship.json: a key with several names, and what is wrong is named", () => {
	const read = (v: unknown) => parseSettings(JSON.stringify(v));
	assert.deepEqual(read({ gate: "npm test", targets: { "eu us": { after: "test", deploy: "./d $SHIP_TARGET", ask: true }, test: {} } }), { gate: ["npm test"], targets: { eu: { name: "eu", deploy: "./d eu", after: "test", ask: "mon wed fri 17:00" }, us: { name: "us", deploy: "./d us", after: "test", ask: "mon wed fri 17:00" }, test: { name: "test" } } });
	assert.deepEqual(read({}), { targets: {} });
	for (const [v, why] of [[[], /an object/], [{ base: "-x" }, /base/], [{ base: "a..b" }, /base/], [{ gate: [""] }, /gate/], [{ gate: 3 }, /gate/], [{ merge: {} }, /merge/], [{ targets: { a: { after: "b" } } }, /after names b/], [{ targets: { a: { after: "b" }, b: { after: "a" } } }, /circle/], [{ targets: { a: { deploy: 1 } } }, /texts/], [{ targets: { lane: {} } }, /no target/]] as const) {
		const said = read(v);
		assert.match("wrong" in said ? said.wrong : "", why, JSON.stringify(v));
	}
	assert.match((parseSettings("{ gate: }") as { wrong: string }).wrong, /does not read/);
});

test("the tier and what nothing undoes come from the diff", async () => {
	w = new ShipWorld();
	const world = w, of = async (name: string, files: Record<string, string>) => { const { head } = world.branch(name, files); return derive(world.root, "origin/main", head); };
	const many = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`src/m${i}.ts`, "x\n"]));
	assert.deepEqual((await of("t/a", { "a.txt": "x\n", "tests/a.test.ts": "x\n".repeat(900) })).tier, "light");
	assert.equal((await of("t/b", many)).tier, "normal");
	assert.equal((await of("t/c", { "src/a.ts": "x\n".repeat(300) })).tier, "normal");
	assert.equal((await of("t/d", { "src/a.ts": "x\n".repeat(1001) })).tier, "strict");
	assert.equal((await of("t/e", { "package-lock.json": "x\n".repeat(5000) })).lines, 0, "generated files are not counted");
	for (const path of ["db/migrations/1.py", "package.json", ".github/workflows/x.yml", "Dockerfile", ".straw-boss/ship.json", "src/authorize.ts", "src/oauth.ts", "src/tenant/x.ts"]) assert.equal((await of(`t/${path.replace(/\W/g, "-")}`, { [path]: "x\n" })).tier, "strict", path);
	assert.equal((await of("t/author", { "src/authors.ts": "x\n" })).tier, "light", "an author is no auth");
	assert.match((await of("t/drop", { "migrations/2.py": "def upgrade():\n    op.drop_column('a', 'b')\n" })).drops ?? "", /drop_column/);
	assert.equal((await of("t/down", { "migrations/3.py": "def upgrade():\n    op.add_column('a', 'b')\ndef downgrade():\n    op.drop_column('a', 'b')\n" })).drops, undefined, "its way back drops, the change does not");
	assert.deepEqual(ticketsIn("APP-12 and UTF-8", "fix/APP-13-x", "APP-12"), ["APP-12", "APP-13"]);
});

test("release files are a changelog and a package's own version, and nothing beside them", async () => {
	w = new ShipWorld({ files: { "package-lock.json": '{"version":"1.0.0","packages":{"":{"version":"1.0.0"},"node_modules/x":{"version":"3.0.0"}}}', "Cargo.toml": '[package]\nname = "w"\nversion = "1.0.0"\n\n[dependencies]\ny = { version = "1" }\n' } });
	const world = w, tip = world.tip(), only = async (name: string, files: Record<string, string>) => onlyRelease(world.root, tip, world.branch(name, files).head);
	assert.equal(await only("r/a", { "package.json": '{ "name": "web", "version": "2.0.0" }\n', "CHANGELOG.md": "# 2\n", "packages/x/CHANGELOG.md": "new\n" }), true);
	assert.equal(await only("r/b", { "package-lock.json": '{"version":"2.0.0","packages":{"":{"version":"2.0.0"},"node_modules/x":{"version":"3.0.0"}}}' }), true);
	assert.equal(await only("r/c", { "package-lock.json": '{"version":"2.0.0","packages":{"":{"version":"2.0.0"},"node_modules/x":{"version":"3.0.1"}}}' }), false, "a dependency moved");
	assert.equal(await only("r/d", { "Cargo.toml": '[package]\nname = "w"\nversion = "2.0.0"\n\n[dependencies]\ny = { version = "1" }\n' }), true);
	assert.equal(await only("r/e", { "Cargo.toml": '[package]\nname = "w"\nversion = "2.0.0"\n\n[dependencies]\ny = { version = "2" }\n' }), false);
	assert.equal(await only("r/f", { "a.txt": "x\n" }), false);
	assert.equal(await only("r/g", { "VERSION": "2\n" }), false, "a file that is on no list");
});

test("a release file is known by its whole name and its place: what only looks like one is a change", async () => {
	const proj = (own: string, other = "12.0.1", more = "") => `<Project Sdk="a">\n  <!-- <ItemGroup> -->\n  <PropertyGroup Condition="'2' > '1'"><Version>${own}</Version></PropertyGroup>\n  <ItemGroup>\n    <None Include="x" />\n    <PackageReference Include="Acme.Json">\n      <Version>${other}</Version>\n    </PackageReference>\n  </ItemGroup>\n${more}</Project>\n`, made = (v: string) => `  <Target Name="x"><PropertyGroup><Version>${v}</Version></PropertyGroup></Target>\n`;
	w = new ShipWorld({ files: { "web.csproj": proj("1.0.0", "12.0.1", made("1")), "src/changelog.ts": "1\n", "src/ChangelogPage.tsx": "1\n", CHANGELOG: "1\n", "vendor/x/package.json": '{"version":"1.0.0"}', "Cargo.toml": '[package]\nname = "w"\nversion = "1.0.0"\n' } });
	const world = w, tip = world.tip(), only = async (name: string, files: Record<string, string>) => onlyRelease(world.root, tip, world.branch(name, files).head);
	assert.equal(await only("n/a", { "web.csproj": proj("1.0.1", "12.0.1", made("1")), CHANGELOG: "2\n", "packages/x/changelog.rst": "new\n" }), true);
	for (const [name, files] of Object.entries<Record<string, string>>({
		"a package it uses": { "web.csproj": proj("1.0.0", "13.0.3", made("1")) }, "a version a target makes": { "web.csproj": proj("1.0.0", "12.0.1", made("2")) }, "a version that is worked out": { "web.csproj": proj("$(Other)", "12.0.1", made("1")) },
		"code called changelog": { "src/changelog.ts": "2\n" }, "a page called changelog": { "src/ChangelogPage.tsx": "2\n" }, "somebody else's package": { "vendor/x/package.json": '{"version":"2.0.0"}' }, "a version from elsewhere": { "Cargo.toml": '[package]\nname = "w"\nversion = { workspace = true }\n' },
	})) assert.equal(await only(`n/${name.replace(/\W/g, "-")}`, files), false, name);
	const { dir } = world.branch("n/link", {}), blob = git(dir, "rev-parse", "HEAD:CHANGELOG");
	git(dir, "update-index", "--cacheinfo", `120000,${blob},CHANGELOG.md`);
	git(dir, "commit", "-q", "-m", "a link");
	assert.equal(await onlyRelease(world.root, tip, git(dir, "rev-parse", "HEAD")), false, "a changelog that became a link");
});

test("a submodule's pointer that moved is a change, also where .gitmodules hides it", async () => {
	w = new ShipWorld({ files: { ".gitmodules": '[submodule "api"]\n\tpath = api\n\turl = ../api\n\tignore = all\n' } });
	const { dir } = w.branch("s/a", {}), to = (c: string) => { git(dir, "update-index", "--add", "--cacheinfo", `160000,${c.repeat(40)},api`); git(dir, "commit", "-q", "-m", c); return git(dir, "rev-parse", "HEAD"); }, one = to("1"), two = to("2");
	assert.equal(await onlyRelease(w.root, one, two), false);
	assert.deepEqual((await derive(w.root, one, two)).paths, ["api"]);
});

test("with no gate in the settings sb takes a test command that works in an empty worktree, or asks", async () => {
	w = new ShipWorld();
	const world = w, tip = world.tip(), pkg = (over: object = {}) => JSON.stringify({ name: "web", scripts: { test: "node --test" }, ...over }), deps = { devDependencies: { runner: "1.0.0" } };
	let n = 0;
	const of = async (files: Record<string, string>) => { const r = await settingsAt(world.root, world.branch(`g/${n++}`, files, { from: tip }).head); return r.ok ? r.settings.gate : [r.asks, r.why]; };
	assert.deepEqual(await of({ "package.json": pkg() }), ["npm test"]);
	assert.deepEqual(await of({ "package.json": pkg(deps), "package-lock.json": "{}" }), ["npm ci && npm test"]);
	for (const [why, files] of [["package.json has no test script", { "package.json": '{"name":"web"}' }], ["package.json has dependencies and no package-lock.json", { "package.json": pkg(deps) }], ["pnpm-lock.yaml is not npm's", { "package.json": pkg(deps), "pnpm-lock.yaml": "x\n" }],
		["packageManager yarn@4.1.0 is not npm's", { "package.json": pkg({ packageManager: "yarn@4.1.0" }) }], ["package.json does not read", { "package.json": "{" }]] as const) assert.deepEqual(await of({ ...files }), [true, `.straw-boss/ship.json needs "gate": ${why}`]);
	assert.deepEqual(await of({ "package.json": pkg(deps), ".straw-boss/ship.json": '{ "gate": [] }' }), [], "no tests, in so many words");
	const bare = async (files: Record<string, string>) => of({ ...files, "package.json": undefined as never });
	assert.deepEqual([await bare({ "Cargo.toml": "x\n" }), await bare({ "go.mod": "x\n" }), await bare({ "a.slnx": "x\n" }), await bare({ Makefile: "test:\n\ttrue\n" })], [["cargo test"], ["go test ./..."], ["dotnet test"], ["make test"]]);
	assert.deepEqual(await bare({ "c.txt": "x\n" }), [true, '.straw-boss/ship.json needs "gate": there is no test command sb knows']);
});

test("a base that moved since sb read it refuses the push, with a remote and without", async () => {
	w = new ShipWorld();
	const old = w.tip(), { head } = w.branch("b/a", { "a.txt": "two\n" }), theirs = w.push({ "b.txt": "theirs\n" });
	await assert.rejects(pushBase(w.root, "main", true, head, old));
	assert.equal(w.tip(), theirs, "what the other one pushed is there");
	w.close();
	w = new ShipWorld({ remote: false });
	const before = w.tip(), mine = w.branch("b/a", { "a.txt": "two\n" }).head, moved = w.push({ "b.txt": "theirs\n" });
	await assert.rejects(pushBase(w.root, "main", false, mine, before), /fast-forward/i);
	git(w.root, "checkout", "-q", "--detach");
	await assert.rejects(pushBase(w.root, "main", false, mine, before));
	assert.equal(git(w.root, "rev-parse", "main"), moved);
});

test("a conflict names its files, also those in other letters", async () => {
	w = new ShipWorld({ files: { "文件.md": "one\n" } });
	const a = w.branch("c/a", { "文件.md": "two\n", "b.txt": "two\n" }), b = w.branch("c/b", { "文件.md": "three\n" });
	assert.deepEqual(await mergeTrees(w.root, a.head, b.head), { conflicts: ["文件.md"] });
});

test("sb's worktree is as the commit has it, ignored files stay, and a lock a crash left goes", async () => {
	w = new ShipWorld({ files: { ".gitignore": "built\n" } });
	const dir = join(w.dir, "lane"), tip = w.tip(), { head } = w.branch("fix/a", { "a.txt": "two\n" });
	await checkoutAt(w.root, dir, tip);
	write(dir, { "a.txt": "changed\n", "loose.txt": "x\n", built: "warm\n" });
	const lock = join(git(dir, "rev-parse", "--absolute-git-dir"), "index.lock");
	writeFileSync(lock, "");
	await assert.rejects(checkoutAt(w.root, dir, head), /index\.lock/, "one that is fresh is somebody's");
	utimesSync(lock, new Date(0), new Date(0));
	await checkoutAt(w.root, dir, head);
	assert.deepEqual([readFileSync(join(dir, "a.txt"), "utf8"), existsSync(join(dir, "loose.txt")), readFileSync(join(dir, "built"), "utf8"), git(dir, "rev-parse", "HEAD")], ["two\n", false, "warm\n", head]);
});

test("a worktree of another clone at the same place is made anew: that clone lacks the commits", async () => {
	w = new ShipWorld();
	const dir = join(w.dir, "lane"), clone = join(w.dir, "clone");
	await checkoutAt(w.root, dir, w.tip());
	git(w.dir, "clone", "-q", w.origin, clone);
	git(clone, "config", "user.name", "Ben");
	git(clone, "config", "user.email", "ben@acme.example");
	const head = commit(clone, { "a.txt": "far\n" });
	assert.equal(await shaOf(w.root, head), undefined);
	await checkoutAt(clone, dir, head);
	assert.deepEqual([git(dir, "rev-parse", "HEAD"), await changedIn(dir, head)], [head, []]);
});

test("sb's own copy is replaced and goes, and one that is not there is no fault", async () => {
	w = new ShipWorld();
	const a = w.branch("p/a", { "a.txt": "two\n" }), b = w.branch("p/b", { "a.txt": "three\n" }), at = () => git(w!.origin, "for-each-ref", "--format=%(objectname)", "refs/heads/ship");
	await pushCopy(w.root, "v1", a.head);
	await pushCopy(w.root, "v1", b.head);
	assert.equal(at(), b.head);
	await pushCopy(w.root, "v1", undefined);
	await pushCopy(w.root, "v1", undefined);
	assert.equal(at(), "");
});
