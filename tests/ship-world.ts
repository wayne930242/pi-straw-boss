import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { projectOf } from "../src/lead.ts";
import { HERE, type ShipEvent, type TabKind } from "../src/ship/events.ts";
import { EMPTY, foldAll, isTab, openTabs, type Run, type State, trim } from "../src/ship/fold.ts";
import { createShip, type Ship, type ShipDeps, type ShipReply, type TodoFacts } from "../src/ship/ops.ts";
import { createRunner, type Runner } from "../src/ship/run.ts";
import { runDir } from "../src/ship/store.ts";
import { SEAT } from "../src/ship/tabs.ts";
import { beganOf } from "../src/startof.ts";
import { FakeHerdr } from "./fakes.ts";

// A small repository "web" with a bare remote, and the ship registry over it: real git, a clock of its own, and a runner that runs each command at once, holds it, or says how it ended.

export const CLI = fileURLToPath(new URL("../src/server/cli.ts", import.meta.url));
export const HOUR = 3600_000, MIN = 60_000;
const GIT = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Ann", GIT_AUTHOR_EMAIL: "ann@acme.example", GIT_COMMITTER_NAME: "Ann", GIT_COMMITTER_EMAIL: "ann@acme.example" };
export const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, env: GIT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
export function write(dir: string, files: Record<string, string | undefined>): void {
	for (const [name, text] of Object.entries(files)) if (text === undefined) rmSync(join(dir, name)); else { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), text); }
}
export function commit(dir: string, files: Record<string, string | undefined>, message = "change"): string {
	write(dir, files);
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "--allow-empty", "-m", message);
	return git(dir, "rev-parse", "HEAD");
}
/** How a command of the fake runner ends: run for real, not at all yet, or as told. */
export type Play = "real" | "held" | "lost" | { /** `null`: the wrapper cannot say. */ code: number | null; out?: string; late?: true };
/** What an agent in a tab of sb's does: one call of ship, nothing yet, or it is gone. It may work in its folder first. */
export type Act = Record<string, unknown> | "held" | "gone";
export interface Tab { kind: TabKind; run: string; session: string; cwd: string; brief: string; step: string; head: string }
export interface WorldOptions { /** The agents; without it every reader finds nothing, and a joiner is not expected. */ agent?(tab: Tab): Act; /** The real runner: each command under `cli.mjs ship exec` and `heavy run`. */ real?: boolean; remote?: boolean; ship?: object | string; files?: Record<string, string>; play?(command: string, cwd: string): Play; /** Where tabs open; without it there is no Herdr. */ tabs?: ShipDeps["tabs"] }

export class ShipWorld {
	readonly dir = realpathSync(mkdtempSync(join(tmpdir(), "ship-")));
	readonly root = join(this.dir, "web");
	readonly origin = join(this.dir, "origin.git");
	readonly stateDir = join(this.dir, "agent", "straw-boss");
	readonly sessions = join(this.dir, "sessions");
	readonly worktrees = join(this.dir, "worktrees");
	readonly remote: boolean;
	readonly real: boolean;
	readonly tabs: ShipDeps["tabs"];
	agent: ((tab: Tab) => Act) | undefined;
	/** The tabs sb opened, in their order. */
	readonly tabbed: Tab[] = [];
	readonly #herdr = new FakeHerdr();
	now = Date.UTC(2027, 0, 4, 9);
	/** Every message sent, by who took it. */
	readonly told: { to: string; text: string }[] = [];
	/** The ids the broker has: a message it took before is answered as then, and not sent again. */
	readonly #taken = new Set<string>();
	/** So many messages arrive while the server dies before it hears of it. */
	lose = 0;
	/** The live sessions, and who leads. */
	live = ["main-1", "main-2", "lead-1"];
	lead: string | undefined = "lead-1";
	play: (command: string, cwd: string) => Play;
	/** The commands that ran, in their order, with what they were given. */
	readonly ran: { command: string; cwd: string; head: string; env: NodeJS.ProcessEnv; run: string }[] = [];
	/** Dies after this event of a kind (or the n-th event), as a killed server does: it is on the disk, and nothing after it happens. */
	killAt: ((e: ShipEvent) => boolean) | undefined;
	readonly log: string[] = [];
	ship: Ship;
	/** What the record held before it was rotated: the state, and the lines. */
	#base = EMPTY;
	#old: ShipEvent[] = [];
	#held = new Map<string, { command: string; cwd: string; env: NodeJS.ProcessEnv; dir: string }>();

	constructor(o: WorldOptions = {}) {
		this.remote = o.remote ?? true;
		this.real = o.real ?? false;
		this.agent = o.tabs ? undefined : o.agent ?? (({ kind, brief }) => { if (kind !== "read") throw new Error(`no ${kind} was expected: ${brief}`); return { do: "verdict", ok: true }; });
		this.tabs = o.tabs ?? this.#played();
		this.play = o.play ?? (() => "real");
		mkdirSync(this.root);
		git(this.root, "init", "-q", "-b", "main");
		for (const [k, v] of [["user.name", "Ann"], ["user.email", "ann@acme.example"], ["commit.gpgsign", "false"]]) git(this.root, "config", k!, v!);
		commit(this.root, { "a.txt": "one\n", "b.txt": "one\n", "package.json": '{ "name": "web", "version": "1.0.0" }\n', "CHANGELOG.md": "# Changes\n", ...(o.ship === undefined ? {} : { ".straw-boss/ship.json": typeof o.ship === "string" ? o.ship : JSON.stringify(o.ship) }), ...o.files }, "first");
		if (this.remote) {
			git(this.dir, "clone", "-q", "--bare", this.root, this.origin);
			git(this.root, "remote", "add", "origin", this.origin);
			git(this.root, "fetch", "-q");
			git(this.root, "remote", "set-head", "origin", "main");
		}
		this.ship = this.#open();
	}
	/** Herdr, and in each tab a pi that is there at once. */
	#played(): ShipDeps["tabs"] {
		const run = this.#herdr.runFor(""), made = new Map<string, string[]>();
		return { mono: () => this.now, sleep: async () => pause(0), run: async (args) => {
			const reply = await run(args), after = (of: string[], name: string) => of[of.indexOf(name) + 1]!;
			if (args[0] === "tab" && args[1] === "create") made.set(JSON.parse(reply).result.root_pane.pane_id, args);
			if (args[0] !== "agent" || args[1] !== "start") return reply;
			const pane = after(args, "--pane"), tab = made.get(pane)!, session = after(args, "--session-id"), [, kind, id] = /^ship-(\w+)-(\w+)$/.exec(session)!, dir = runDir(this.home, id!), { step, head } = this.state.runs[id!]!, at = this.#herdr.panes.find((p) => p.pane_id === pane);
			if (at) at.agent_session = { value: `/s/2027-01-04_${session}.jsonl` };
			writeFileSync(join(dir, HERE), JSON.stringify({ pid: process.pid, ...beganOf(process.pid) }));
			this.tabbed.push({ kind: kind as TabKind, run: id!, session, cwd: after(tab, "--cwd"), brief: readFileSync(join(dir, "brief.md"), "utf8"), step, head });
			return reply;
		} };
	}
	/** Waits for the tabs that open and close beside the lane, and lets each agent act once more. True when something came of it. */
	async #act(): Promise<boolean> {
		if (!this.agent || !this.tabbed.length && !this.kinds().includes("run:read") && !this.kinds().includes("run:joiner") && !this.kinds().includes("run:deployer")) return false;
		const moving = () => Object.values(this.state.runs).filter(isTab).some((r: Run) => existsSync(join(runDir(this.home, r.run), SEAT)) && (r.end !== undefined || !existsSync(join(runDir(this.home, r.run), HERE))));
		for (let i = 0; i < 1500 && moving() && !this.dead; i++) { if (i % 50 === 49) await this.ship.look(); await pause(2); }
		const before = this.events.length;
		for (const r of openTabs(this.state)) {
			const tab = this.tabbed.find((t) => t.run === r.run);
			if (!tab || this.dead) continue;
			const act = this.agent(tab);
			if (act === "gone") { writeFileSync(join(runDir(this.home, r.run), HERE), JSON.stringify({ pid: 2 ** 22 + 1 })); await this.ship.look(); }
			else if (act !== "held") { const r = await this.call({ role: "tab", session: tab.session, cwd: tab.cwd, ...act }); if (!r.ok && !this.dead) this.refused.push(r.error); }
		}
		return this.events.length !== before;
	}
	/** What sb answered a tab it did not take the word of. */
	readonly refused: string[] = [];
	/** The server was killed and no new one is there yet. */
	dead = false;
	#open(): Ship {
		const world = this;
		return createShip({
			stateDir: this.stateDir, sessionsDir: this.sessions, worktrees: this.worktrees, cli: this.real ? CLI : "/sb/cli.mjs", env: { PATH: process.env.PATH, HOME: this.dir, PI_CODING_AGENT_DIR: join(this.dir, "agent") }, now: () => (this.real ? Date.now() : this.now), log: (event, facts) => void this.log.push(`${event} ${JSON.stringify(facts)}`),
			project: projectOf,
			nameOf: (session) => (this.live.includes(session) ? { name: session, live: true } : undefined),
			tell: {
				lang: () => "en", absent: async () => undefined, heir: async (session) => (this.live.includes(session) ? { session, name: session } : undefined), lead: async () => (this.lead && this.live.includes(this.lead) ? { session: this.lead, name: this.lead } : undefined),
				send: async (to, text, id) => { if (!this.#taken.has(id)) (this.#taken.add(id), this.told.push({ to, text })); if (this.lose-- > 0) world.ship.close(); return "delivered"; }, tower: () => undefined,
			},
			tabs: this.tabs,
			wrote: (e) => { if (!world.killAt?.(e)) return; world.killAt = undefined; world.dead = true; world.ship?.close(); throw new Error("killed"); },
			...(this.real ? {} : { runner: (at) => this.#runner(at) }),
		});
	}
	/** The commands' files are the real runner's; only the processes are played. */
	#runner(at: { dir: string; id: string; ended(): void }): Runner {
		const real = createRunner({ ...at, cli: "/sb/cli.mjs" }), end = (run: string, { code, out = "", late }: Exclude<Play, string>) => { appendFileSync(join(runDir(at.dir, run), "out.log"), out); writeFileSync(join(runDir(at.dir, run), "exit.json"), JSON.stringify({ code, ...(late ? { late } : {}), at: this.now })); };
		return {
			exit: real.exit,
			start: (run, c, env) => {
				mkdirSync(runDir(at.dir, run), { recursive: true });
				writeFileSync(join(runDir(at.dir, run), "command.json"), JSON.stringify(c));
				this.ran.push({ command: c.command, cwd: c.cwd, head: git(c.cwd, "rev-parse", "HEAD"), env, run });
				const play = this.play(c.command, c.cwd);
				if (play === "held") this.#held.set(run, { command: c.command, cwd: c.cwd, env, dir: at.dir });
				else if (play === "real") this.#real(run, at.dir, { command: c.command, cwd: c.cwd, env });
				else if (play !== "lost") end(run, play);
			},
			look: async (run) => (this.#held.has(run) ? "live" : "gone"),
			stop: async (run) => { if (this.#held.delete(run)) writeFileSync(join(runDir(at.dir, run), "exit.json"), JSON.stringify({ code: 143, stopped: true, at: this.now })); },
		};
	}
	#real(run: string, dir: string, c: { command: string; cwd: string; env: NodeJS.ProcessEnv }): void {
		const done = spawnSync("sh", ["-c", c.command], { cwd: c.cwd, env: { ...GIT, GIT_COMMITTER_DATE: new Date(this.now).toISOString(), ...c.env }, encoding: "utf8" });
		appendFileSync(join(runDir(dir, run), "out.log"), `${done.stdout}${done.stderr}`);
		writeFileSync(join(runDir(dir, run), "exit.json"), JSON.stringify({ code: done.status, at: this.now }));
	}
	/** Lets the held command of this name, or this run, go on, for real or as told. */
	release(command: string, play: Exclude<Play, "held"> = "real"): void {
		const [run, c] = [...this.#held].find(([run, x]) => x.command === command || run === command) ?? [];
		if (!run || !c) throw new Error(`nothing held runs ${command}`);
		this.#held.delete(run);
		if (play === "real") this.#real(run, c.dir, c);
		else if (play !== "lost") { appendFileSync(join(runDir(c.dir, run), "out.log"), play.out ?? ""); writeFileSync(join(runDir(c.dir, run), "exit.json"), JSON.stringify({ code: play.code, at: this.now })); }
	}
	/** The held runs, oldest first: two may have the same command. */
	get held(): string[] { return [...this.#held.keys()]; }
	get running(): string[] { return [...this.#held.values()].map((x) => x.command); }

	/** The registry's folder, once there is one. */
	get home(): string { const at = join(this.stateDir, "ship"), names = execFileSync("ls", [at], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n").filter((n) => /-[0-9a-f]{8}$/.test(n)); return join(at, names.find((n) => n.startsWith("web-")) ?? names[0]!); }
	get events(): ShipEvent[] { try { return [...this.#old, ...readFileSync(join(this.home, "events.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as ShipEvent)]; } catch { return []; } }
	get state(): State { return foldAll(this.events, this.#base); }
	kinds(): string { return this.events.map((e) => (e.ev === "end" ? `end:${e.result}` : e.ev === "run" ? `run:${e.kind}${e.on ? `@${e.on}` : ""}` : e.ev === "left" ? `left:${e.why}` : e.ev === "back" || e.ev === "hold" ? `${e.ev}:${e.why.is}` : e.ev)).join(" "); }
	tip(): string { return this.remote ? git(this.origin, "rev-parse", "main") : git(this.root, "rev-parse", "main"); }

	/** A finished branch in a worktree of its own, from `from` (the base as it is). */
	branch(name: string, files: Record<string, string | undefined>, o: { from?: string; message?: string } = {}): { dir: string; head: string } {
		const dir = join(this.dir, "work", name.replace(/\W/g, "-"));
		if (this.remote) git(this.root, "fetch", "-q");
		if (!existsSync(dir)) git(this.root, "worktree", "add", "-q", "-b", name, dir, o.from ?? (this.remote ? "origin/main" : "main"));
		return { dir, head: commit(dir, files, o.message ?? `change ${name}`) };
	}
	/** Somebody else pushes to the base. */
	push(files: Record<string, string | undefined>, message = "direct"): string {
		if (!this.remote) return commit(this.root, files, message);
		const dir = join(this.dir, "other");
		if (existsSync(dir)) (git(dir, "fetch", "-q"), git(dir, "reset", "-q", "--hard", "origin/main"));
		else git(this.dir, "clone", "-q", this.origin, dir);
		commit(dir, files, message);
		git(dir, "push", "-q", "origin", "HEAD:main");
		return git(dir, "rev-parse", "HEAD");
	}
	/** Somebody merges these heads into the base by hand, past sb; or moves the base to a head that holds it, such as sb's own copy. False where that does not go. */
	hand(...heads: string[]): boolean {
		const dir = this.remote ? join(this.dir, "byhand") : this.root;
		if (this.remote) { git(this.root, "fetch", "-q"); if (existsSync(dir)) git(dir, "checkout", "-q", "--detach", "origin/main"); else git(this.root, "worktree", "add", "-q", "--detach", dir, "origin/main"); }
		const from = git(dir, "rev-parse", "HEAD");
		try { for (const head of heads) git(dir, "merge", "-q", "--no-edit", head); } catch { git(dir, "merge", "--abort"); git(dir, "reset", "-q", "--hard", from); return false; }
		if (this.remote) git(dir, "push", "-q", "origin", "HEAD:refs/heads/main");
		return true;
	}
	call(request: Record<string, unknown>): Promise<ShipReply> { return this.ship.request({ lang: "en", role: "main", session: "main-1", cwd: this.root, ...request }); }
	/** The review of a commit, as a reviewer child of a main reports it. */
	review(cwd: string, o: { head?: string; ok?: boolean; findings?: { level: string; text: string }[]; agent?: string; child?: string } = {}): Promise<ShipReply> {
		const child = o.child ?? "rev1", art = join(this.sessions, "p", "artifacts", "main-1"), session = join(this.sessions, "p", `${child}.jsonl`), activityFile = join(art, "subagent-activity", `${child}.json`);
		write(this.sessions, { [`p/${child}.jsonl`]: "", [`p/artifacts/main-1/subagent-activity/${child}.json`]: '{"phase":"active"}', [`p/artifacts/main-1/subagent-scripts/review-${child}.sh`]: `PI_SUBAGENT_ID='${child}' PI_SUBAGENT_SESSION='${session}' PI_SUBAGENT_AGENT='${o.agent ?? "reviewer"}' pi\n` });
		return this.ship.request({ do: "verdict", lang: "en", role: "child", session, child, activityFile, cwd, head: o.head ?? git(cwd, "rev-parse", "HEAD"), ok: o.ok ?? true, ...(o.findings ? { findings: o.findings } : {}) });
	}
	todo(over: Partial<TodoFacts> & { id: number }): TodoFacts { return { subject: `todo ${over.id}`, ...over }; }
	/** Turns ship on, as the boss does. */
	async on(): Promise<void> { const r = await this.call({ do: "on", role: "boss" }); if (!r.ok) throw new Error(r.error); await this.settle(); }
	/** A branch, reviewed and shipped. */
	async entry(name: string, files: Record<string, string | undefined>, over: Record<string, unknown> = {}): Promise<{ dir: string; head: string; reply: ShipReply }> {
		const at = this.branch(name, files);
		await this.review(at.dir);
		return { ...at, reply: await this.call({ cwd: at.dir, ...over }) };
	}
	/** Looks until nothing more is written and no command is started: the real runner looks again as one ends. */
	async settle(): Promise<void> { for (let n = -1, at = () => this.events.length + this.ran.length + this.tabbed.length, acted = false; acted || n !== at();) { n = at(); await this.ship.look(); acted = await this.#act(); } }
	async later(ms: number): Promise<void> { this.now += ms; await this.settle(); }
	/** A new server in the place of the one that is gone. */
	restart(): void { this.ship.close(); this.dead = false; this.ship = this.#open(); }
	/** The record grew past its size (store.ts): the lines go, and the state stays as `trim` leaves it. */
	rotate(): void {
		this.ship.close(); this.#base = trim(this.state, this.now); this.#old = this.events;
		writeFileSync(join(this.home, "base.json"), JSON.stringify(this.#base)); writeFileSync(join(this.home, "events.jsonl"), "");
		this.ship = this.#open();
	}
	close(): void { this.ship.close(); rmSync(this.dir, { recursive: true, force: true, maxRetries: 5 }); }
}
