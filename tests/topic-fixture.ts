import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The repositories of the topic tests (docs/specs/2026-11-30-topic-mains.md): two main checkouts (pi-straw-boss and ttt, each with an app folder), a linked worktree of the first laid out as git lays one out, and a
// folder in no checkout, under a fresh temporary folder.
export function repos() {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "sb-topic-")));
	const mk = (name: string) => (mkdirSync(join(root, name, ".git", "worktrees"), { recursive: true }), mkdirSync(join(root, name, "apps", "fe2"), { recursive: true }), join(root, name));
	const sb = mk("pi-straw-boss"), ttt = mk("ttt");
	const wt = join(root, "worktrees", "pi-straw-boss", "feat-x"), admin = join(sb, ".git", "worktrees", "feat-x");
	mkdirSync(join(wt, "src"), { recursive: true });
	mkdirSync(admin, { recursive: true });
	writeFileSync(join(wt, ".git"), `gitdir: ${admin}\n`);
	writeFileSync(join(admin, "gitdir"), `${join(wt, ".git")}\n`);
	writeFileSync(join(admin, "commondir"), "../..\n");
	const plain = join(root, "notes");
	mkdirSync(plain);
	return { root, sb, ttt, wt, plain };
}
