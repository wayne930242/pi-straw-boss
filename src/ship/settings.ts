import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Settings, Target } from "./events.ts";
import { asks, fileAt, git } from "./git.ts";

// `.straw-boss/ship.json` (docs/specs/2027-01-01-ship-registry.md, "Settings"), read at the base's tip and never from an entry, so no entry changes the gate it is judged by. All of it is optional.

export const SHIP_JSON = ".straw-boss/ship.json";
/** A branch git takes, and a word that needs no quoting in a command. */
const BRANCH = /^(?!-)(?!.*\.\.)[\w./+@-]{1,200}$/, NAME = /^[\w.@-]{1,80}$/, COMMAND_MAX = 4000;
export type Read = { ok: true; settings: Settings; base?: string; /** The file is there. */ file: boolean } | { ok: false; why: string; base?: string; /** Nothing is wrong: sb knows no test command that works here, and asks for `gate`. */ asks?: true };

const text = (v: unknown): v is string => typeof v === "string" && v.trim() !== "" && v.length <= COMMAND_MAX;
const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** What the file says, or what is wrong with it. `gate` is missing where it names none: sb then looks for one (`gateAt`). */
export function parseSettings(raw: string): { base?: string; gate?: string[]; merge?: string; targets: Record<string, Target> } | { wrong: string } {
	let v: unknown;
	try { v = JSON.parse(raw.replace(/^\ufeff/, "")); } catch (error) { return { wrong: `it does not read (${(error as Error).message.slice(0, 120)})` }; }
	if (!object(v)) return { wrong: "it has to be an object" };
	if (v.base !== undefined && !(typeof v.base === "string" && BRANCH.test(v.base))) return { wrong: "base has to be a branch's name" };
	const gate = v.gate === undefined ? undefined : Array.isArray(v.gate) ? v.gate : [v.gate];
	if (gate && !gate.every(text)) return { wrong: "gate has to be a command, or a list of commands" };
	if (v.merge !== undefined && !text(v.merge)) return { wrong: "merge has to be a command" };
	const targets = targetsOf(v.targets ?? {});
	if ("wrong" in targets) return targets as { wrong: string };
	return { ...(v.base ? { base: v.base as string } : {}), ...(gate ? { gate: gate as string[] } : {}), ...(v.merge ? { merge: v.merge as string } : {}), targets: targets as Record<string, Target> };
}
/** The targets, each name of a key by itself with `$SHIP_TARGET` replaced. */
function targetsOf(raw: unknown): Record<string, Target> | { wrong: string } {
	if (!object(raw)) return { wrong: "targets has to be an object" };
	const out: Record<string, Target> = {};
	for (const [key, t] of Object.entries(raw)) for (const name of key.split(/\s+/).filter(Boolean)) {
		if (!object(t) || !NAME.test(name) || ["lane", "settings", "wrong"].includes(name)) return { wrong: `targets: ${JSON.stringify(key).slice(0, 80)} is no target` };
		const said = (k: string) => { const v = t[k]; return v === undefined || text(v) ? (v as string | undefined)?.replaceAll("$SHIP_TARGET", name) : null; };
		const [label, deploy, read, after] = [said("name"), said("deploy"), said("read"), said("after")], ask = t.ask === true ? "mon wed fri 17:00" : t.ask;
		if (label === null || deploy === null || read === null || after === null || !(ask === undefined || text(ask))) return { wrong: `targets.${name}: deploy, read, after, ask and name are texts` };
		out[name] = { name: label ?? name, ...(deploy ? { deploy } : {}), ...(read ? { read } : {}), ...(after ? { after } : {}), ...(ask ? { ask } : {}) };
	}
	for (const [name, t] of Object.entries(out)) {
		const seen = new Set([name]);
		for (let at = t.after; at !== undefined; at = out[at]!.after) {
			if (!out[at]) return { wrong: `targets.${name}: after names ${at}, which is no target` };
			if (seen.has(at)) return { wrong: `targets.${name}: after goes in a circle` };
			seen.add(at);
		}
	}
	return out;
}

/** The test command where the settings name none: one that works in a worktree that starts empty. Else why sb asks for it, as a guess would be red everywhere, or test nothing. */
async function gateAt(root: string, tip: string): Promise<string[] | string> {
	const names = new Set((await git(root, ["ls-tree", "--name-only", "-z", tip])).split("\0")), has = (re: RegExp) => [...names].find((n) => re.test(n));
	if (names.has("package.json")) {
		let p: Record<string, unknown>;
		try { p = JSON.parse((await fileAt(root, tip, "package.json"))!) as typeof p; } catch { return "package.json does not read"; }
		const script = object(p.scripts) ? p.scripts.test : undefined, other = has(/^(pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/) ?? (typeof p.packageManager === "string" && !/^npm@/.test(p.packageManager) ? `packageManager ${p.packageManager.slice(0, 40)}` : undefined);
		if (!text(script) || /no test specified/.test(script)) return "package.json has no test script";
		if (other) return `${other} is not npm's`;
		if (has(/^(package-lock|npm-shrinkwrap)\.json$/)) return ["npm ci && npm test"];
		return ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "workspaces"].some((k) => Object.keys((p[k] ?? {}) as object).length) ? "package.json has dependencies and no package-lock.json" : ["npm test"];
	}
	if (names.has("Cargo.toml")) return ["cargo test"];
	if (names.has("go.mod")) return ["go test ./..."];
	if (has(/\.(sln|slnx|csproj|fsproj)$/)) return ["dotnet test"];
	return names.has("Makefile") && /^test\s*:/m.test((await fileAt(root, tip, "Makefile")) ?? "") ? ["make test"] : "there is no test command sb knows";
}
/** The settings a commit gives: its own file, else the untracked one in the main checkout. */
export async function settingsAt(root: string, tip: string): Promise<Read> {
	const own = await fileAt(root, tip, SHIP_JSON), raw = own ?? await untracked(root), said = raw === undefined ? { targets: {} } : parseSettings(raw);
	if ("wrong" in said) return { ok: false, why: `${SHIP_JSON} ${own === undefined ? "in the main checkout" : "on the base"}: ${said.wrong}` };
	const { base, gate, ...rest } = said as Exclude<ReturnType<typeof parseSettings>, { wrong: string }>, steps = gate ?? await gateAt(root, tip);
	if (typeof steps === "string") return { ok: false, why: `${SHIP_JSON} needs "gate": ${steps}`, asks: true, ...(base ? { base } : {}) };
	return { ok: true, settings: { ...rest, gate: steps }, ...(base ? { base } : {}), file: raw !== undefined };
}
async function untracked(root: string): Promise<string | undefined> {
	const file = join(root, SHIP_JSON);
	if (!existsSync(file) || await asks(root, ["ls-files", "--error-unmatch", "--", SHIP_JSON])) return undefined;
	return readFileSync(file, "utf8");
}
/** What an entry did to the file, from the tree before it to the one with it: the reason it cannot ride, or nothing. A file that was wrong before it is not its fault. */
export async function brokeSettings(root: string, base: string, head: string): Promise<string | undefined> {
	const [was, is] = await Promise.all([fileAt(root, base, SHIP_JSON), fileAt(root, head, SHIP_JSON)]), said = is === undefined || is === was ? undefined : parseSettings(is);
	return said && "wrong" in said ? said.wrong : undefined;
}
