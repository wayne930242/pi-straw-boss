import assert from "node:assert/strict";
import { test } from "node:test";
import { heavyOf } from "../src/heavy.ts";
import { worksOutside } from "../src/heavy/outside.ts";

// Every program of the heavy table (src/heavy.ts `match`) with the processes it leaves in its tree: does the work run in them, or in a process that is not below them?

const HERE: Record<string, readonly string[]> = {
	"vitest run": ["node"], "jest": ["node"], "mocha test/": ["node"], "node --test": ["node"], "pytest -q": ["python3.12", "Python"],
	"playwright test": ["node", "chrome-headless-shell", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"], "playwright screenshot a b": ["node"], "chromium --headless x": ["chromium"], "google-chrome --headless x": ["chrome"],
	"go test ./...": ["go", "compile", "web.test"], "go build": ["go", "link"], "cargo test": ["cargo", "rustc"], "cargo build": ["cargo", "cc", "ld"],
	"tsc -p web": ["node"], "vue-tsc": ["node"], "next build": ["node"], "vite build": ["node", "esbuild"], "make": ["make", "clang", "sh"],
	"npm test": ["npm", "node", "sh"], "pnpm build": ["pnpm", "node"], "yarn test": ["yarn", "node"], "bun run test": ["bun"],
};
const ELSEWHERE: Record<string, readonly string[]> = {
	"docker build .": ["docker", "docker-buildx", "com.docker.cli"], "docker compose build": ["docker", "docker-compose"], "docker-compose build": ["docker-compose"],
	"gradle test": ["java"], "./gradlew build": ["java"], "mvn verify": ["java", "mvnd"], "dotnet build": ["dotnet"], "dotnet test": ["dotnet"], "dotnet publish": ["dotnet"],
};
/** Not in the table: a package script, a `make` target or a rule of config.json starts them. */
const BELOW = ["podman", "podman-remote", "nerdctl", "buildctl", "limactl", "colima", "orb", "orbctl", "container", "xcodebuild", "simctl", "bazel", "bazelisk", "buck2", "sccache"];

test("each program of the heavy table: its work is in its own tree, or it is on the list", () => {
	for (const [table, want] of [[HERE, false], [ELSEWHERE, true]] as const)
		for (const [cmd, comms] of Object.entries(table)) {
			assert.ok(heavyOf(cmd), cmd);
			for (const comm of comms) assert.equal(worksOutside({ comm }), want, `${cmd}: ${comm}`);
		}
	for (const comm of BELOW) assert.equal(worksOutside({ comm: `/opt/bin/${comm}` }), true, comm);
});

test("the program is told by its file on Linux, where a thread names itself, and never by a part of its name", () => {
	assert.equal(worksOutside({ comm: "main", exe: "java" }), true);
	for (const comm of ["dockerfile-lint", "javac", "my-docker", "containerd-shim", "-zsh"]) assert.equal(worksOutside({ comm }), false, comm);
});
