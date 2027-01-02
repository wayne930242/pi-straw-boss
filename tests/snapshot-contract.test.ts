import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { test } from "node:test";
import { parseSync, Visitor } from "vite";
import { buildNet, type Net, type Ref, type TowerService } from "../src/net.ts";
import type { HeadAskRow, HeadUnit } from "../src/nethead.ts";

test("the page gets the tower and head queues, not the registry's files, reader or chapters", () => {
	const refs = new Map<string, Ref>(), chapter = join(import.meta.dirname, "one.jsonl");
	const reader = Object.assign(() => "/events/tower.jsonl", { binding: { workspace: "w", run: "r", session: "s" }, check: () => undefined });
	const service: TowerService = { state: "standing", queued: 1, allyRuns: [], notices: [], parked: [] };
	const asks: HeadAskRow[] = [{ id: "H1", group: "H1", workspace: "w", label: "Work", since: 1, at: 2, first: "Ready?", state: "waiting", answers: 0 }];
	const net: Net = buildNet({
		workspaces: [{ workspace_id: "w", label: "Work", tokens: { tower: "t" } }, { workspace_id: "h", label: "Head", tokens: { sb_head: "sb-head" } }],
		sessions: [{ id: "t", name: "Tower", status: "idle" }], panes: [], children: () => [], sessionDir: import.meta.dirname,
		services: id => ({ ...service, queue: [{ text: id, as: "start" }], file: "/sessions/run.jsonl", allyFiles: {}, eventFiles: {}, eventReader: () => reader }),
		head: { key: "sb-head", asks: () => asks, chapters: () => [{ n: 1, file: chapter, from: "then", why: "first" }], said: () => 3, line: () => "Ready" },
	}, refs);
	const head: HeadUnit = { key: "sb-head", name: "head tower", mark: "idle", state: "standing", service, queued: [{ text: "h", as: "start" }], asks, said: 3, line: "Ready" };
	assert.deepEqual(net.head, head);
	assert.deepEqual(net.bases[0]?.tower, { name: "Tower", mark: "idle", key: "t", control: true, service, queued: [{ text: "w", as: "start" }], subs: [] });
	assert.equal(refs.get("t")?.guard, reader);
	assert.equal(refs.get("t")?.file, reader());
	assert.equal(refs.get("sb-head")?.chapters?.[0]?.file, chapter);
});

const paths = {
	"net.ts": ["Queued", "Unit", "Tab", "Outpost", "MemoryProposal", "BossWait", "Compact", "WaitCardView", "WaitPressView", "MemorySummary", "TowerService", "RunDialog", "RemoteBox", "Base", "AutoSnap", "Net"],
	"nethead.ts": ["HeadAskRow", "HeadUnit"],
};
function parse(file: string) {
	const parsed = parseSync(file, readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8"));
	assert.deepEqual(parsed.errors, [], file);
	return parsed.program;
}

test("the assemblers re-export the original names from one type-only browser contract", () => {
	for (const [file, names] of Object.entries(paths)) {
		const forwarded: string[] = [];
		for (const node of parse(file).body) {
			const decl = node.type === "ExportNamedDeclaration" ? node.declaration : node;
			if (decl?.type === "TSInterfaceDeclaration" || decl?.type === "TSTypeAliasDeclaration") {
				assert.ok(!names.includes(decl.id.name), `${file} still defines ${decl.id.name}`);
			}
			if (node.type !== "ExportNamedDeclaration" || node.source?.value !== "./contracts/snapshot.ts") continue;
			assert.equal(node.exportKind, "type");
			for (const { local, exported } of node.specifiers) {
				assert.ok(local.type === "Identifier" && exported.type === "Identifier");
				assert.equal(local.name, exported.name);
				forwarded.push(exported.name);
			}
		}
		assert.deepEqual(forwarded.sort(), names.toSorted(), file);
	}

	const contract = parse("contracts/snapshot.ts"), exposed: string[] = [];
	function dependency(path: string) {
		assert.doesNotMatch(posix.normalize(path), /(^|\/)(net|nethead|netdata|herdr|dashboard)\.ts$|(^|\/)(server|host|history)\/|^node:|pi-tui/);
	}
	for (const node of contract.body) {
		if (node.type === "ImportDeclaration") {
			assert.equal(node.importKind, "type");
			dependency(node.source.value);
		} else if (node.type !== "TSTypeAliasDeclaration" && node.type !== "TSInterfaceDeclaration") {
			assert.ok(node.type === "ExportNamedDeclaration" && node.declaration?.type === "TSInterfaceDeclaration", node.type);
			const { id, body } = node.declaration;
			exposed.push(id.name);
			if (id.name === "Net") assert.deepEqual(body.body.map(field => {
				assert.ok(field.type === "TSPropertySignature" && field.key.type === "Identifier");
				return field.key.name + (field.optional ? "?" : "");
			}), ["bases", "loan?", "plain?", "head?", "trust?", "events?", "link?", "linkStatus?", "yards?", "load?", "board?", "away?", "capacity?", "pool?", "auto?", "lines?", "autoable?", "asks?", "rules?", "need?", "ship?", "machines?"]);
		}
	}
	assert.deepEqual(exposed.sort(), [...Object.values(paths).flat(), "PlainPane", "CommandReceipt"].sort()); // a plain terminal and a receipt have no older name to re-export
	const privateFields = new Set(["queue", "file", "eventReader", "allyFiles", "eventFiles", "guard", "chapters", "sessionDir"]);
	new Visitor({
		TSImportType: node => dependency(node.source.value),
		TSPropertySignature({ key }) {
			if (key.type === "Identifier") assert.ok(!privateFields.has(key.name), key.name);
		},
		TSMethodSignature() { assert.fail("a browser snapshot cannot carry a method"); },
	}).visit(contract);
});
