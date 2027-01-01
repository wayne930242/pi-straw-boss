import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { derive, ticketsIn } from "../src/ship/derive.ts";
import type { Body } from "../src/ship/events.ts";
import { checkoutAt, mergeTrees, onlyRelease, pushCopy } from "../src/ship/git.ts";
import { parseSettings } from "../src/ship/settings.ts";
import { addressOf, openStore } from "../src/ship/store.ts";
import { git, ShipWorld, write } from "./ship-world.ts";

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
