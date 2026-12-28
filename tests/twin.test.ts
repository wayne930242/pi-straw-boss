import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brokenBold, englishOf, sourceInHistory, sourceOf, twinDrift, twinProblems } from "../site/scripts/twin.mjs";

// The zh-TW twin of docs/how-it-works.md (AGENTS.md, Docs): the checks that fail `npm --prefix site run check`, and so block the Pages build, run
// here too, before a push. The twin is held to the English of the commit it names, so English may move ahead between releases; `npm run check:release`
// (SB_RELEASE=1) holds it to the English file as it is, since a release carries the whole translation (boss, 2026-12-23).

test('both manuals and references explain the risk contract',()=>{
 for (const file of ['docs/how-it-works.md','docs/how-it-works.zh-TW.md',...['','zh-tw/'].flatMap(lang=>['commands','configuration'].map(page=>`site/src/content/docs/${lang}reference/${page}.md`))]) assert.match(readFileSync(join(REPO,file),'utf8'),/`risk:`/,file);
});
const REPO = fileURLToPath(new URL("..", import.meta.url));

for (const file of ["how-it-works.md", "how-it-works.zh-TW.md"]) test(`${file} explains the narrow workspace event exception at each session boundary`, () => {
	const lines = readFileSync(join(REPO, "docs", file), "utf8").split("\n");
	const contracts = [
		["`link/operate-ledger.jsonl`", "`tower-sessions/`", "`t<id>`"],
		["`/new`", "`PI_CODING_AGENT_DIR`", "`tower-sessions/`", "`.jsonl`"],
		["`O_NOFOLLOW`", "`PI_CODING_AGENT_SESSION_DIR`", "`tower-sessions/`"],
		["`assertSettingsSafe`", "--session-dir", "--session-id", "tower-sessions/<workspace>/<run>", "--session <file>"],
	];
	for (const tokens of contracts) assert.ok(lines.some(line => tokens.every(token => line.includes(token))), `${file}: ${tokens.join(", ")}`);
});

test("both manuals describe reload selection and notes to the holder", () => {
	for (const file of ["how-it-works.md", "how-it-works.zh-TW.md"]) {
		const lines = readFileSync(join(REPO, "docs", file), "utf8").split("\n");
		for (const tokens of [["--except", "--session", "--stale"], ["tower.note-holder", "waitsOn"]]) {
			assert.ok(lines.some(line => tokens.every(token => line.includes(token))), `${file}: ${tokens.join(", ")}`);
		}
	}
});

test("both manuals, command references and CLI usage name the heavy queue match", () => {
	for (const lang of ["", "zh-tw/"]) {
		const manual = readFileSync(join(REPO, lang ? "docs/how-it-works.zh-TW.md" : "docs/how-it-works.md"), "utf8");
		for (const text of ["· matched: dotnet test", "queued for heavy slot 2 of 3 (matched: dotnet test)", "--matched <m>"]) assert.ok(manual.includes(text), text);
		assert.ok(readFileSync(join(REPO, `site/src/content/docs/${lang}reference/commands.md`), "utf8").includes("[--matched <m>]"));
	}
	assert.ok(readFileSync(join(REPO, "src/server/heavycli.ts"), "utf8").includes("[--matched <m>]"));
});

test("the integrator and both languages document the optional carrier of landed and dropped cars", () => {
	for (const file of ["prompts/integrator.md", "docs/how-it-works.md", "docs/how-it-works.zh-TW.md", ...["", "zh-tw/"].map((lang) => `site/src/content/docs/${lang}reference/commands.md`)]) {
		const lines = readFileSync(join(REPO, file), "utf8").split("\n");
		assert.ok(lines.some((line) => ["carrier", "dropped", "landed"].every((key) => line.includes(`\`${key}\``))), file);
	}
});

test("the topic guide and tower_topic reference explain origin aliases and absolute entries in both manuals", () => {
	for (const [file, absolute] of [["how-it-works.md", /absolute path/i], ["how-it-works.zh-TW.md", /絕對路徑/]] as const) {
		const lines = readFileSync(join(REPO, "docs", file), "utf8").split("\n");
		for (const marker of ["<state>/topics/<session id>.json", "| `tower_topic` |"]) {
			const row = lines.find(line => line.includes(marker))!;
			assert.ok(row.includes("`origin`") && row.includes("`.git`") && absolute.test(row), `${file}: ${marker}`);
		}
	}
});

test("the zh-TW twin matches the English of its source commit line for line, in its headings, and in bold the pages can show", () => {
	assert.deepEqual(twinProblems(REPO), []);
});

test("a release carries the whole translation: the twin matches docs/how-it-works.md as it is", { skip: process.env.SB_RELEASE !== "1" && "npm run check:release" }, () => {
	assert.deepEqual(twinProblems(REPO, { release: true }), []);
});

test("English may move ahead of the twin between releases, and a release refuses that", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "twin-")), docs = join(dir, "docs");
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" }).trim();
	mkdirSync(docs, { recursive: true });
	mkdirSync(join(dir, "site/src/content/docs/zh-tw"), { recursive: true });
	writeFileSync(join(docs, "how-it-works.md"), "# How\n\nText `a`\n");
	git("init", "-q"), git("add", "docs"), git("commit", "-qm", "one");
	const sha = git("rev-parse", "HEAD"), twin = (body: string) => `# 說明 <!-- source: docs/how-it-works.md @ ${sha} -->\n\n${body}\n`;
	writeFileSync(join(docs, "how-it-works.md"), "# How\n\nText `a`\n\n## New\n");
	writeFileSync(join(docs, "how-it-works.zh-TW.md"), twin("文字 `a`"));
	assert.equal(englishOf(dir, twin("")), "# How\n\nText `a`\n");
	assert.deepEqual(twinProblems(dir), [], "held to its own source commit");
	assert.ok(twinProblems(dir, { release: true }).some((line) => /headings: 2 in English, 1 in zh-TW/.test(line)), "a release needs the new section");
	writeFileSync(join(docs, "how-it-works.zh-TW.md"), twin("文字"));
	assert.match(twinProblems(dir).join("\n"), /^line for line: 1 lines .* first at 3$/, "a token lost against its own source still fails");
});

// The Pages build failed from 0.107.0 to 0.113.0 on `git log 238e2abf..HEAD`, then `b24a9ae5..HEAD`: each time the twin was marked on a branch that was then rebased, so it named a commit from before the rebase (b24a9ae5 is c2841f22 on main), which main never had.
test("the commit the twin names as its source is in this branch's history, not one a rebase rewrote", (t) => {
	const sha = sourceOf(readFileSync(join(REPO, "docs/how-it-works.zh-TW.md"), "utf8"))!;
	const where = sourceInHistory(REPO, sha);
	if (where === "shallow") return t.skip("a shallow clone (the Publish workflow's test job) has not the history to tell");
	assert.equal(where, "ours", `docs/how-it-works.zh-TW.md names ${sha}, which is not in this branch's history: name the commit of this branch whose docs/how-it-works.md it matches`);
});

test("the twin check catches what blocks Pages: a line count, a line's kind, a missing backticked token, and bold beside CJK punctuation", () => {
	assert.deepEqual(twinDrift(["a", "b"], ["a"]), { message: "2 lines in English, 1 in zh-TW" });
	assert.deepEqual(twinDrift(["# T", "- `x` y", "text `a`"], ["# 題", "`x` 乙", "文字 `a` `b`"]), { bad: [2] }, "a bullet turned text");
	assert.deepEqual(twinDrift(["uses `call_tower`"], ["用 call_tower"]), { bad: [1] }, "a token left out");
	assert.deepEqual(twinDrift(["```", "`a` code", "```"], ["```", "程式", "```"]), { bad: [] }, "code lines are not compared");
	assert.deepEqual(brokenBold("**粗體**。\n這是**「引號」**的字"), [2]);
});

test('budget opt-out and the copied train risk row are discoverable',()=>{
 for (const file of ['prompts/apps-config.md','docs/how-it-works.md','docs/how-it-works.zh-TW.md',...['','zh-tw/'].map(lang=>`site/src/content/docs/${lang}reference/configuration.md`)]) assert.ok(readFileSync(join(REPO,file),'utf8').includes('`budget: null`'),file);
 assert.match(readFileSync(join(REPO,'prompts/integrator.md'),'utf8'),/risk: \{tier, declared, signals, bumped\?\}/);
});
