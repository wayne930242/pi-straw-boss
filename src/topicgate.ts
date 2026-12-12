import { appendFileSync, mkdirSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { homedir } from "node:os";
import { lex } from "./procs/guard.ts";
import { topicRequest, handOffWork } from "./topiccalls.ts";
import { type Topic, placeOf, repoAt, targetName, taskTargets, topicCovers, topicsDir, topicView } from "./topic.ts";
import { CHANGED_EVENT, GUARD_EVENT, type LedgerChange, READY_EVENT } from "./todoledger.ts";
import type { Kit } from "./state.ts";
import { snapshotOfBranch } from "./todo.ts";
import { panes, workspaces } from "./herdr.ts";
import { recordTopicInput } from "./topicinput.ts";

// The topic gate (docs/specs/2026-11-30-topic-mains.md, The gate): a main's writing subagent, a worktree or branch it creates, and a todo it creates whose anchor or cwd is in a repository outside its topic are
// refused, with the call_tower args that hand the work to the tower. Read-only work passes; so does a call that quotes the boss's own words in its override field, which sb logs. Towers, trains, integrators and
// members are never gated. The subagent's check comes from sb's host over the event bus (host/surface.ts), the worktree's at bash's tool_call, the todo's as pi-todo-ledger's change guard `sb-topic` (or at
// rpiv-todo's tool_call): sb has no worktree helper of its own, and the ledger package keeps no rule of sb's.

/** The host's question (v1): a launch's role, folder and override; the main's extension sets `refusal` synchronously when it refuses. */
export const TOPIC_GATE_EVENT = "straw-boss:topic-gate";
/** `cwd` is the child's folder, `home` the launching session's own (where a main with no topic yet has its topic derived from). */
export interface TopicGateQuery { v: 1; agent?: string; cwd: string; home?: string; override?: string; refusal?: string; /** A `subagent_resume`: the child of an ended run, judged again under the topic of now. */ resumed?: true; /** The tool call's id, which a notice of the pass is appended to the result of. */ callId?: string }
export const LEDGER_TOPIC_GUARD = "sb-topic";
export const BASH_OVERRIDE = /#\s*sb-topic-override:\s*(.+)$/m;
/** The roles that only read (and report): a launch of one passes wherever it reads. */
const READ_ONLY = new Set(["reader", "scout", "reviewer", "adversarial-reviewer", "media-tester", "visual-tester"]);
export const readOnlyRole = (agent: string | undefined) => agent !== undefined && (READ_ONLY.has(agent) || /scout|research|review/i.test(agent));

const expand = (p: string) => (p === "~" || p.startsWith("~/") ? homedir() + p.slice(1) : p);
const fold = (t: string) => t.replace(/\s+/gu, " ").trim();
type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** The words that run the next word as the command (`env A=b git …`, `sudo git …`, `command git …`): skipped, with their own options and assignments, to find the command a simple command runs. */
const WRAPPERS = new Set(["env", "sudo", "command", "exec", "time", "nohup", "nice", "builtin"]);
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const REDIRECT = /^\d*(?:>>?|<{1,3}|&>>?|>&)/;
/** The index of the word a simple command runs: past its assignments (`A=b`), redirections, and the wrappers above with their options. */
function commandAt(t: readonly string[]): number {
	let i = 0;
	for (;;) {
		while (i < t.length && (ASSIGN.test(t[i]!) || REDIRECT.test(t[i]!))) i += /^\d*(?:>>?|<{1,3}|&>>?|>&)$/.test(t[i]!) ? 2 : 1;
		if (i >= t.length || !WRAPPERS.has(basename(t[i]!))) return i;
		for (i++; i < t.length && t[i]!.startsWith("-"); i++) if (["-u", "-n", "-p", "-g"].includes(t[i]!)) i++;
	}
}
/** The folder git works in, given its options: `-C <dir>` (each one relative to the last), `--work-tree`, and `--git-dir` (a `.git` folder's checkout is its parent). */
function gitAt(t: readonly string[], from: number, here: string): { at: string; sub: number } {
	let at = here, j = from;
	for (; j < t.length; j++) {
		const w = t[j]!, eq = /^--(git-dir|work-tree)=(.+)$/.exec(w);
		const dir = (p: string, git: boolean) => ((d) => (git && basename(d) === ".git" ? dirname(d) : d))(resolve(at, expand(p)));
		if (w === "-C" && t[j + 1]) at = resolve(at, expand(t[++j]!));
		else if (eq) at = dir(eq[2]!, eq[1] === "git-dir");
		else if ((w === "--git-dir" || w === "--work-tree") && t[j + 1]) at = dir(t[++j]!, w === "--git-dir");
		else if (w === "-c" && t[j + 1]) j++;
		else if (!w.startsWith("-")) break;
	}
	return { at, sub: j };
}
const NOT_NEW = new Set(["-d", "-D", "--delete", "-m", "-M", "--move", "-l", "--list", "--show-current", "-a", "-r", "--all", "--remotes", "--contains", "--no-contains", "--merged", "--no-merged", "-u", "--set-upstream-to", "--unset-upstream", "--edit-description", "-v", "-vv", "--verbose", "--format", "--points-at", "--sort"]);

/**
 * What a bash command creates: each `git worktree add`, new branch (`git branch <name>` and `-c`/`-C` copies, `checkout -b`/`-B`/`--orphan`, `switch -c`/`-C`/`--orphan`), and `herdr worktree add`/`create`, with the
 * folder git runs in by then. Only the word a simple command runs counts (past `A=b`, `env`, `sudo`, `command`), so `echo git branch x` creates nothing; a `cd` in a subshell ends with it; the string of `bash -c`,
 * `sh -lc` or `eval` is read as commands of its own. A script the command runs (`./make-branch.sh`) is not read: the gate judges the command line, as the removal guard does.
 */
export interface Created { what: "worktree" | "branch"; repo: string; /** `herdr worktree create` with no `--cwd`: Herdr makes the worktree of the repository of the workspace `--workspace` names, else of the one it has selected (`""`), which the gate looks up; `repo` is the caller's folder until it does. */ workspace?: string }
export function createTargets(command: string, cwd: string, depth = 0): Created[] {
	const out: Created[] = [];
	const saved: string[] = [];
	let here = cwd, current: string[] = [], tick = false;
	const run = () => {
		const t = current;
		current = [];
		const c = commandAt(t), tool = t[c] === undefined ? "" : basename(t[c]!);
		if ((tool === "cd" || tool === "pushd") && t[c + 1] && t[c + 1] !== "-") here = resolve(here, expand(t[c + 1]!));
		if (depth < 3 && ["bash", "sh", "zsh", "dash"].includes(tool)) t.forEach((w, at) => at > c && /^-[A-Za-z]*c$/.test(t[at - 1] ?? "") && out.push(...createTargets(w, here, depth + 1)));
		if (depth < 3 && tool === "eval") out.push(...createTargets(t.slice(c + 1).join(" "), here, depth + 1));
		if (tool !== "git" && tool !== "herdr") return;
		const { at, sub: j } = gitAt(t, c + 1, here), sub = t[j], rest = t.slice(j + 1);
		// Herdr picks the repository by its own flags (F006): `--cwd <dir>`, else the workspace `--workspace` names, else the workspace it has selected (Herdr 0.9.5), never the caller's folder; git's options mean nothing to it.
		const flag = (name: string) => ((i) => (i >= 0 ? rest[i + 1] : rest.find((w) => w.startsWith(`${name}=`))?.slice(name.length + 1)))(rest.indexOf(name));
		if (tool === "herdr" && sub === "worktree" && rest[0] === "create") {
			const dir = flag("--cwd"), ws = flag("--workspace");
			out.push({ what: "worktree", repo: dir ? resolve(here, expand(dir)) : here, ...(!dir ? { workspace: ws ?? "" } : {}) });
		} else if (sub === "worktree" && rest[0] === "add") out.push({ what: "worktree", repo: tool === "herdr" ? here : at });
		else if (tool !== "git") return;
		else if (sub === "branch" && (rest.some((w) => w === "-c" || w === "-C" || w === "--copy") || (rest.some((w) => !w.startsWith("-")) && !rest.some((w) => NOT_NEW.has(w) || w.startsWith("--format=") || w.startsWith("--sort="))))) out.push({ what: "branch", repo: at });
		else if (sub === "checkout" && rest.some((w) => w === "-b" || w === "-B" || w === "--orphan")) out.push({ what: "branch", repo: at });
		else if (sub === "switch" && rest.some((w) => w === "-c" || w === "-C" || w === "--create" || w === "--force-create" || w === "--orphan" || /^--(?:create|force-create|orphan)=/.test(w))) out.push({ what: "branch", repo: at });
	};
	for (const token of lex(command)) {
		if ("word" in token) {
			current.push(token.word);
			continue;
		}
		run();
		if (token.op === "(" || token.op === "$(") saved.push(here);
		else if (token.op === ")") here = saved.pop() ?? here;
		else if (token.op === "`") (tick ? (here = saved.pop() ?? here) : saved.push(here), (tick = !tick));
	}
	run();
	return out;
}

const overrideOf = (t: Json) => (isObject(t.metadata) && typeof t.metadata.topicOverride === "string" ? t.metadata.topicOverride : undefined);
/** An update applied to the task it changes, as the todo tools apply it: a new anchor replaces the old, and `metadata` merges key by key, a null dropping its key. */
function updated(old: Json | undefined, params: Json): Json {
	const meta: Json = { ...(old && isObject(old.metadata) ? old.metadata : {}) };
	if (isObject(params.metadata)) for (const [k, v] of Object.entries(params.metadata)) v === null ? delete meta[k] : (meta[k] = v);
	return { ...(old ?? {}), ...(typeof params.anchor === "string" ? { anchor: params.anchor } : {}), metadata: meta };
}
/**
 * The todos a change points somewhere new, each on its own (F008): a task's targets that it did not have before, with its own override. With the ledger's change, every task of `after` against its `before` (a create,
 * a batch, an update, an import's or a flow's tasks); without it, the call's own tasks, an update against the task as the branch has it (`known`). A todo whose targets did not move is not judged again.
 */
export function todoTargets(params: Json, cwd: string, change?: Pick<LedgerChange, "before" | "after">, known: readonly unknown[] = []): { paths: string[]; override?: string }[] {
	const item = (now: Json, before: Json | undefined) => {
		const had = new Set(before ? taskTargets(before, cwd) : []), paths = taskTargets(now, cwd).filter((p) => !had.has(p)), override = overrideOf(now);
		return { paths, ...(override !== undefined ? { override } : {}) };
	};
	if (change && change.after.length) {
		const was = new Map(change.before.filter(isObject).map((t) => [t.id, t] as const));
		return change.after.filter(isObject).map((t) => item(t, was.get(t.id))).filter((i) => i.paths.length);
	}
	if (params.action === "create") return (Array.isArray(params.tasks) ? params.tasks.filter(isObject) : [params]).map((t) => item(t, undefined)).filter((i) => i.paths.length);
	if (params.action === "update" && (typeof params.anchor === "string" || isObject(params.metadata))) {
		const old = known.filter(isObject).find((t) => t.id === params.id);
		return [item(updated(old, params), old)].filter((i) => i.paths.length);
	}
	return [];
}

export interface Judged { refusal?: string; passed?: { repo: string; quote: string }; /** The targets outside a provisional topic, one per repository, which pass (F001). */ provisional?: string[] }
const FIELD = { subagent: "topicOverride", todo: "metadata.topicOverride", bash: "a comment `# sb-topic-override: <his words>` at the end of the command" } as const;
export type GateTool = keyof typeof FIELD;

/** The refusal of work in `target`, outside `topic`: the topic, the place, and the call_tower args that hand it on. */
export function refusalText(topic: Topic, what: string, target: string, tool: GateTool): string {
	// The place keeps its folder inside the repository (an app's), so the tower matches the main whose topic covers that folder, not the whole repository.
	const repo = targetName(target), view = topicView(topic);
	const relative = topic.repos.filter(e => !isAbsolute(e) && e.includes("/"));
	const checkout = relative.length ? repoAt(target)?.repo : undefined;
	const legacy = checkout ? relative.filter(e => basename(e).toLowerCase() === basename(checkout).toLowerCase()) : [];
	const request = legacy.length ? `If ${legacy.map(e => JSON.stringify(e)).join(" or ")} was meant to cover this whole repository, replace the intended legacy entry with the absolute checkout path ${JSON.stringify(checkout)}: <why>` : `widen my topic to take ${repo}: <why>`;
	return [
		`sb: outside this main's topic. Topic «${topic.name}» covers ${view.repos.join(", ")}; this ${what} works in ${repo} (${target}), so sb refused it.`,
		"Hand it to the tower, which routes it to the main of that topic or opens one:",
		handOffWork(placeOf(target)),
		`To take this work yourself instead, ask the tower to ${legacy.length ? "check the legacy entry (repo/folder means a folder inside that repo)" : "widen your topic"}:\n${topicRequest(request)}\nIf the boss said to do it here, repeat the call with ${tool === "bash" ? FIELD.bash : `${FIELD[tool]} holding his words verbatim`}.`,
	].join("\n");
}

/** Outside a provisional topic (F001), the call passes. Once per repository the main is told how to ask for confirmation or hand off the work. */
export function provisionalText(topic: Topic, what: string, target: string): string {
	const repo = targetName(target), view = topicView(topic);
	return [
		`sb: this ${what} works in ${repo} (${target}), outside this main's provisional topic «${topic.name}» (${view.repos.join(", ")}; ${view.provisional === "proposed" ? "proposed, not yet recorded by the tower" : "derived by sb"}). sb let it through: it refuses only against a topic the tower recorded.`,
		`To keep the work, ask the tower to confirm your topic:\n${topicRequest(`confirm my topic with ${repo}: <why>`)}`,
		`To hand off the work instead:\n${handOffWork(placeOf(target))}`,
		`sb tells you this once for ${repo}.`,
	].join("\n");
}

/**
 * The judgment: the first target outside the topic refuses when the tower recorded the topic (a successor's inherited record too), unless the override quotes the boss; outside a provisional topic it passes with
 * `provisional` (the place), since a derivation or a proposal is a guess. A path in no git checkout is not judged.
 */
export function judge(o: { topic: Topic | undefined; what: string; targets: readonly string[]; override?: string; tool: GateTool; boss: () => readonly string[] }): Judged {
	if (!o.topic) return {};
	const outside = o.targets.find((t) => repoAt(t) !== undefined && !topicCovers(o.topic!, t));
	if (outside === undefined) return {};
	if (o.topic.by !== "tower") {
		// Every repository outside it, not only the first (review F001): each is logged and told.
		const seen = new Set<string>(), all = o.targets.filter((t) => ((at) => at !== undefined && !topicCovers(o.topic!, t) && !seen.has(at.repo) && (seen.add(at.repo), true))(repoAt(t)));
		return { provisional: all };
	}
	if (o.override === undefined) return { refusal: refusalText(o.topic, o.what, outside, o.tool) };
	const quote = fold(o.override);
	if (quote.length < 4 || !o.boss().some((w) => fold(w).includes(quote))) return { refusal: `sb: the ${o.tool === "bash" ? "sb-topic-override" : FIELD[o.tool]} words are not in any of the boss's messages in this session; quote him verbatim, or route the work with call_tower (why route).\n\n${refusalText(o.topic, o.what, outside, o.tool)}` };
	return { passed: { repo: repoAt(outside)!.repo, quote } };
}

export interface GateDeps {
	/** The topic this session is held to, or none: only a tab's main that is no train, no integrator, and no tower run is. */
	topic(cwd?: string): Topic | undefined;
}

/** The gate's three hooks in a main's pi; the override log is `<state>/topics/overrides.jsonl`. */
export function registerTopicGate(kit: Kit, d: GateDeps): { judgeLaunch(q: TopicGateQuery): string | undefined } {
	const { pi, cfg, s, me, guiDir, tell } = kit;
	const boss = recordTopicInput(pi, guiDir, cfg.env?.HERDR_PANE_ID);
	const append = (row: Json) => {
		try {
			mkdirSync(topicsDir(guiDir), { recursive: true, mode: 0o700 });
			appendFileSync(join(topicsDir(guiDir), "overrides.jsonl"), `${JSON.stringify({ at: new Date(cfg.now()).toISOString(), session: me(), name: pi.getSessionName() || s.ownName, ...row })}\n`, { mode: 0o600 });
		} catch { /* the pass stands; the tell still says it */ }
	};
	const log = (tool: GateTool, topic: Topic, passed: NonNullable<Judged["passed"]>) => {
		append({ topic: topic.name, tool, repo: passed.repo, quote: passed.quote });
		tell(`Straw Boss: outside topic «${topic.name}», ${tool} in ${basename(passed.repo)} passed on the boss's words «${passed.quote.slice(0, 120)}» (logged).`, "warning");
	};
	// A pass outside a provisional topic: logged each time, and told to the model once per repository, appended to the result of the very call that passed (review F001: by its id). A call the gate cannot tie
	// to one id (a ledger change no running call matches) gets its notice as a message of its own instead, never on the result of a later call.
	const told = new Set<string>(), notices = new Map<string, string[]>(), running = new Map<string, { tool: string; input: string }>();
	const tell1 = (key: string | undefined, text: string) => {
		if (key !== undefined && running.has(key)) return void notices.set(key, [...(notices.get(key) ?? []), text]);
		pi.sendMessage({ customType: "straw-boss-topic", content: text, display: true }, { deliverAs: "steer" });
	};
	const provisional = (tool: GateTool, topic: Topic, what: string, targets: readonly string[], key: string | undefined) => {
		for (const target of targets) {
			const repo = repoAt(target)!.repo;
			append({ topic: topic.name, tool, repo, provisional: topic.by });
			if (told.has(repo)) continue;
			told.add(repo);
			tell1(key, provisionalText(topic, what, target));
		}
	};
	/** The running call a change or a launch came from: the one of these tools whose input is `input`, else the only one running; none when that cannot be told. */
	const callOf = (tools: readonly string[], input?: unknown): string | undefined => {
		const mine = [...running].filter(([, c]) => tools.includes(c.tool)), want = input === undefined ? undefined : JSON.stringify(input);
		const same = want === undefined ? [] : mine.filter(([, c]) => c.input === want);
		return same.length === 1 ? same[0]![0] : mine.length === 1 ? mine[0]![0] : undefined;
	};
	/** `home`: the session's own folder (never a call's target: a main with no topic yet derives it from where it works); `key`: the id of the call that is judged. */
	const decide = (tool: GateTool, what: string, targets: readonly string[], override: string | undefined, home: string | undefined, key: string | undefined): string | undefined => {
		const topic = d.topic(home), out = judge({ topic, what, targets, ...(override !== undefined ? { override } : {}), tool, boss });
		if (out.passed && topic) log(tool, topic, out.passed);
		if (out.provisional && topic) provisional(tool, topic, what, out.provisional, key);
		return out.refusal;
	};
	pi.on("tool_result", (event) => {
		running.delete(event.toolCallId);
		const texts = notices.get(event.toolCallId);
		if (!texts) return undefined;
		notices.delete(event.toolCallId);
		return { content: [...event.content, ...texts.map((text) => ({ type: "text" as const, text }))] };
	});
	const judgeLaunch = (q: TopicGateQuery) => (readOnlyRole(q.agent) ? undefined : decide("subagent", q.resumed ? "resumed subagent" : `${q.agent ?? "bare"} subagent`, [q.cwd], q.override, q.home, q.callId ?? callOf([q.resumed ? "subagent_resume" : "subagent"])));
	pi.events?.on(TOPIC_GATE_EVENT, (data) => {
		const q = data as TopicGateQuery;
		if (!isObject(q) || q.v !== 1 || typeof q.cwd !== "string" || (q.home !== undefined && typeof q.home !== "string") || (q.resumed !== undefined && q.resumed !== true) || (q.callId !== undefined && typeof q.callId !== "string")) return;
		const refusal = judgeLaunch(q);
		if (refusal) q.refusal = refusal;
	});
	// pi-todo-ledger's change guard, registered from sb's side on its own event (as the train guard is, trainguard.ts); beside rpiv-todo the tool_call below judges the call, until the ledger is known. A move passes: it gives no todo a new target (docs/specs/2026-11-30-boss-fork.md).
	let ledger = false;
	// Each todo on its own, with its own override: the first one refused is the answer (F008).
	const todoRefusal = (params: Json, cwd: string, change?: LedgerChange, id?: string) => {
		const snap = change ? undefined : snapshotOfBranch(s.branch()), known = isObject(snap) && Array.isArray(snap.tasks) ? snap.tasks : [];
		for (const t of todoTargets(params, cwd, change, known)) {
			const refusal = decide("todo", "todo", t.paths, t.override, cwd, id);
			if (refusal) return refusal;
		}
		return undefined;
	};
	const check = (change: LedgerChange) => {
		ledger = true;
		if (!isObject(change) || !isObject(change.params)) return "sb: the topic gate got a change it cannot read; try again";
		// The call that made the change: the running todo or flow call whose input is the change's params, else the only one running (review F001: a flow's notice never lands on a later todo's result).
		return todoRefusal(change.params, typeof change.cwd === "string" ? change.cwd : cfg.cwd(), change, callOf(["todo", "flow"], change.params));
	};
	const register = () => pi.events?.emit?.(GUARD_EVENT, { v: 1, id: LEDGER_TOPIC_GUARD, imports: true, moves: true, check });
	register();
	pi.events?.on(READY_EVENT, (data) => { if (isObject(data) && data.v === 1) (ledger = true, register()); });
	pi.events?.on(CHANGED_EVENT, (data) => { if (isObject(data) && data.v === 1) ledger = true; });
	/** The repository of a Herdr workspace (`""`: the one Herdr has selected, its one focused workspace): its worktree's checkout, else the folder of its first pane; none when Herdr cannot say. */
	const workspaceRepo = async (id: string): Promise<string | undefined> => {
		try {
			const all = await workspaces(cfg.run), focused = all.filter((w) => w.focused);
			const ws = id === "" ? (focused.length === 1 ? focused[0] : undefined) : all.find((w) => w.workspace_id === id || w.label === id);
			return ws?.worktree?.checkout_path ?? (ws ? (await panes(cfg.run, ws.workspace_id)).find((p) => p.cwd)?.cwd : undefined);
		} catch { return undefined; }
	};
	pi.on("tool_call", async (event, ctx) => {
		const input = event.input as Json, cwd = (ctx as { cwd?: string } | undefined)?.cwd ?? cfg.cwd();
		running.set(event.toolCallId, { tool: event.toolName, input: JSON.stringify(input) });
		if (!isObject(input)) return undefined;
		let reason: string | undefined;
		if (event.toolName === "bash" && typeof input.command === "string") {
			const found = await Promise.all(createTargets(input.command, cwd).map(async (m) => (m.workspace === undefined ? m : ((repo) => (repo ? { ...m, repo } : { ...m, unknown: true }))(await workspaceRepo(m.workspace)))));
			const made = found.filter((m) => !("unknown" in m)), unknown = found.find((m) => "unknown" in m);
			// A worktree whose repository sb cannot tell (Herdr names no one workspace) is refused under the tower's topic, asking for the folder; a provisional topic lets it through as it lets all through.
			if (unknown && d.topic(cwd)?.by === "tower") return { block: true, reason: `sb: cannot tell which repository this herdr worktree create makes its worktree in (${unknown.workspace ? `workspace ${unknown.workspace} has no checkout sb can see` : "Herdr has no one selected workspace"}). Repeat it with --cwd <the repository's folder>, so the topic gate can judge it.` };
			if (made.length) reason = decide("bash", made.some((m) => m.what === "worktree") ? "worktree" : "branch", made.map((m) => m.repo), BASH_OVERRIDE.exec(input.command)?.[1], cwd, event.toolCallId);
		} else if (event.toolName === "todo" && !ledger) reason = todoRefusal(input, cwd, undefined, event.toolCallId);
		return reason ? { block: true, reason } : undefined;
	});
	return { judgeLaunch };
}
