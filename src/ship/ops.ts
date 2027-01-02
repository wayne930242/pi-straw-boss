import { existsSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { launchScripts } from "../netdata.ts";
import { checkoutOf } from "../procs/worktree.ts";
import { parseAt, parseSpan } from "../linetext.ts";
import { lineageHead } from "../pool/lineage.ts";
import { tieChild, tieQuery } from "../server/childtie.ts";
import { printShip } from "../shipprint.ts";
import { orderWords, type ShipLog, type ShipNet, type ShipView, STEP_WORDS } from "../contracts/ship.ts";
import { type Question, questions, yesTo } from "./allow.ts";
import { entriesOf } from "./brief.ts";
import { derive, REPAIR_LINES, sinceReview, subjects, ticketsIn } from "./derive.ts";
import { type Body, type Finding, type Pressed, type Said, type Settings, type ShipEvent, shipTab, type Word } from "./events.ts";
import { broken, type Entry, gateGreen, goodVerdict, joining, landing, lastOf, mayTry, mergeRuns, neverTested, openTabs, pressedOn, serious, type State, unread, waiting } from "./fold.ts";
import { baseRef, checkoutOfBranch, contains, defaultBase, git, mergeTrees, pin, readBase, remoteOf, shaOf, statusOf } from "./git.ts";
import { createLane, type Lane } from "./lane.ts";
import { circle, inBase, isCommit, lacking, needName, needOn, type StateOf, unmet } from "./needs.ts";
import { createParts } from "./parts.ts";
import { refusedHead } from "./red.ts";
import { type Act, createPresses, endReads, NO_END, type Outcome, type Press, TAKEN } from "./press.ts";
import { createRunner, logTail, type Runner } from "./run.ts";
import { settingsAt, SHIP_JSON } from "./settings.ts";
import { type Apps, appsOf, openStore, registries, repoOf, type Repo, shipDir, type Store } from "./store.ts";
import { seated, type TabHost } from "./tabs.ts";
import { choose, failedOn, place, targetsOf, undoFrom, yesFor } from "./targets.ts";
import type { TellDeps } from "./tell.ts";
import { current, off } from "./fate.ts";
import { type Held, todoMoves } from "./todos.ts";
import { type NameOf, viewOf } from "./view.ts";
import { langOf, line, plain, type Say, sayIn, short, since, whyLine, word } from "./words.ts";

// The registries of this home (docs/specs/2027-01-01-ship-registry.md, "The tool", "Switching a project"): what a session, the CLI or the boss asks, checked against git and the events, answered once it is on the disk. The primary
// sb server alone holds them. A refusal names one thing to do.

const DAY = 24 * 3600_000, FIELD = 200, FINDINGS = 40;
/** A todo in progress of the caller, as its ledger tells it (src/shiptool.ts). `check`: what `todo:phase` says of it, missing where it has none. */
export interface TodoFacts { id: number; uid?: string; subject: string; branch?: string; /** Its base holds the branch: nothing of it is to be handed over. */ merged?: true; repo?: string; worktree?: string; check?: { shown: boolean; bound: boolean; head?: string; command?: string; red?: string; verdict?: string } }
export interface ShipRequest extends Record<string, unknown> { do?: unknown }
export type ShipReply = { ok: true; text: string; [key: string]: unknown } | { ok: false; error: string };
/** The apps of one repository in the list, and the project they are in. */
export type ListedApps = Apps & { project: string };
export interface ShipDeps {
	stateDir: string; sessionsDir: string; worktrees: string; cli: string; env: NodeJS.ProcessEnv;
	now(): number; log(event: string, facts: Record<string, string | number | boolean>): void;
	tell: TellDeps; tabs: Pick<TabHost, "run" | "sleep" | "mono" | "roles">; nameOf: NameOf; project?(root: string): string | undefined;
	/** For tests: the processes, and a word after each event. */ runner?(o: { dir: string; id: string; ended(): void }): Runner; wrote?(e: ShipEvent): void;
}
class Refused extends Error {}
const no = (why: string): never => { throw new Refused(why); };
/** What he named in a press is no longer so. */
class Changed extends Error {}
/** `project` and `apps`: what the project's files say of it, read once a minute and after each request, never as the page is drawn; `apps` is missing until its apps.json reads. `shown`: the view the page has. */
interface Home { id: string; store: Store; lane: Lane; project?: string; apps?: Apps; shown?: ShipView }
const untilOf = (words: string, now: number): number | undefined => { const at = parseAt(words, now), ms = parseSpan(words); return typeof at === "object" ? at.at : ms === undefined ? undefined : now + ms; };
const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? line(v, FIELD) : undefined);

export function createShip(d: ShipDeps) {
	const homes = new Map<string, Home>(), queue = new Map<string, Promise<unknown>>(), seen = new Set<string>(), stateOf: StateOf = (repo) => homes.get(repo)?.store.state;
	const tabs: TabHost = { ...d.tabs, stateDir: d.stateDir, worktrees: d.worktrees, log: d.log, seated: () => [...homes.values()].reduce((n, h) => n + seated(h.store, d.now()), 0) };
	function home(id: string): Home {
		const known = homes.get(id);
		if (known) return known;
		const dir = join(shipDir(d.stateDir), id), store = openStore(dir, { now: d.now, wrote: (e) => { d.wrote?.(e); for (const p of parts) void (async () => p.event?.(e, store.state))().catch((error: Error) => d.log("ship-part-failed", { repo: id, error: error.message.slice(0, 300) })); } });
		const look = () => void made.lane.look(), name = () => store.state.name ?? id.slice(0, -9);
		const runner = d.runner?.({ dir, id, ended: look }) ?? createRunner({ dir, id, cli: d.cli, ended: look });
		const parts = createParts({ ...d.tell, tabs, id, get name() { return name(); }, store, runner, cli: d.cli, env: d.env, log: d.log, now: d.now, look, other: stateOf, found: seen });
		const made: Home = { id, store, lane: createLane({ id, name: id.slice(0, -9), store, runner, parts, worktrees: d.worktrees, cli: d.cli, env: d.env, lang: d.tell.lang, now: d.now, log: d.log }) };
		homes.set(id, made);
		learn(made);
		return made;
	}
	function learn(h: Home): void {
		const root = h.store.state.root;
		if (root) try { const apps = appsOf(root); if (apps) Object.assign(h, { project: d.project?.(root), apps }); } catch (error) { d.log("ship-project-unread", { repo: h.id, error: (error as Error).message.slice(0, 300) }); } // what was known stays
	}
	for (const id of registries(d.stateDir)) try { home(id); } catch (error) { d.log("ship-unread", { repo: id, error: (error as Error).message.slice(0, 300) }); }
	/** One change of a registry at a time, so the same call twice finds what the first one wrote. */
	const turn = <T>(id: string, job: () => Promise<T>): Promise<T> => { const run = (queue.get(id) ?? Promise.resolve()).then(job, job); queue.set(id, run.catch(() => undefined)); return run; };
	const view = (h: Home): ShipView => viewOf(h.store.state, { id: h.id, name: h.store.state.name ?? h.id.slice(0, -9), project: h.project, now: d.now(), nameOf: d.nameOf, waits: (e) => unmet(e.needs, h.id, stateOf, seen).map((n) => `${needName(n, h.id, stateOf)}${lacking([n], stateOf).some((x) => x.off) ? sayIn(d.tell.lang())("（合併了但還沒上線，sb 也不再替它上線）", " (merged but not live, and sb no longer ships it)") : ""}`) });
	const mine = (session: string, e: Entry) => session !== "" && lineageHead(d.stateDir, e.owner.session) === lineageHead(d.stateDir, session);

	// ---- who asks, and for what
	interface Asked { say: Say; lang: "zh" | "en"; session: string; by: string; boss: boolean; lead: boolean; cwd: string; r: ShipRequest; /** A press names its repository, and is written down with what it did. */ home?: Home; mark?: Pressed }
	const asked = (r: ShipRequest): Asked => {
		const lang = langOf(r.lang), session = text(r.session) ?? "", boss = r.role === "boss";
		return { say: sayIn(lang), lang, session, by: boss ? "boss" : `session:${session}`, boss, lead: r.role === "lead" || r.role === "tower" || boss, cwd: typeof r.cwd === "string" && r.cwd ? r.cwd : no("ship: no folder was given"), r };
	};
	const here = async (a: Asked, folder = a.cwd): Promise<Repo> => (await repoOf(d.stateDir, folder)) ?? no(a.say("這裡不是 git 專案，沒有東西可以交。", "This folder is in no git repository: nothing to ship."));

	/** The folder a call is for: that of the list or path in `repo`, else the caller's. */
	function folderOf(a: Asked): string {
		const want = text(a.r.repo);
		if (!want) return a.cwd;
		const known = [...homes.values()].filter((h) => h.id === want || h.store.state.name === want);
		if (known.length > 1) no(a.say(`有 ${known.length} 個專案叫 ${want}。repo 要給完整路徑。`, `${known.length} repositories are named ${want}. Give repo as the full path of its folder.`));
		return known[0]?.store.state.root ?? (isAbsolute(want) && existsSync(want) ? want : no(a.say(`找不到 ${want}。repo 要給那個專案的完整路徑。`, `${want} was not found. Give repo as the full path of its folder.`)));
	}
	/** Which branch, in which checkout, with which todo. */
	async function pick(a: Asked): Promise<{ dir: string; branch: string; todo?: TodoFacts }> {
		const todos = (Array.isArray(a.r.todos) ? a.r.todos : []) as TodoFacts[], bound = todos.filter((t) => t.branch), named = text(a.r.branch), want = text(a.r.repo);
		const dirOf = (t: TodoFacts) => [t.worktree, t.repo?.replace(/\/\.git\/?$/, "")].find((x) => x && existsSync(x)) ?? a.cwd;
		if (want) { // a main may hand over the branch of another repository than its folder's
			const dir = folderOf(a), id = (await here(a, dir)).id, there: TodoFacts[] = [];
			for (const t of bound) if ((await repoOf(d.stateDir, dirOf(t)).catch(() => undefined))?.id === id) there.push(t);
			const own = await git(dir, ["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => undefined), fit = there.filter((t) => !t.merged), todo = there.find((t) => t.branch === (named ?? (fit.length === 1 ? fit[0]!.branch : there.length === 1 ? there[0]!.branch : own)));
			if (!named && !todo && fit.length) no(a.say(`有 ${fit.length} 個分支都符合：${fit.map((t) => t.branch).join("、")}。用 branch 指名一個。`, `${fit.length} branches fit: ${fit.map((t) => t.branch).join(", ")}. Call ship with branch.`));
			return { dir: todo ? dirOf(todo) : dir, branch: named ?? todo?.branch ?? own ?? no(a.say("那裡沒有停在分支上。用 branch 指名。", "No branch is checked out there. Call ship with branch.")), ...(todo ? { todo } : {}) };
		}
		const own = checkoutOf(a.cwd).kind === "none" ? undefined : await git(a.cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => undefined);
		if (named) { const todo = bound.find((t) => t.branch === named) ?? free(todos); return { dir: todo?.branch ? dirOf(todo) : a.cwd, branch: named, ...(todo ? { todo } : {}) }; }
		const fit = bound.filter((t) => !t.merged || t.branch === own), todo = fit.length > 1 ? fit.find((t) => t.branch === own) : fit[0] ?? (bound.length === 1 ? bound[0] : undefined);
		if (todo) return { dir: dirOf(todo), branch: todo.branch!, todo };
		if (fit.length) no(a.say(`有 ${fit.length} 個分支都符合：${fit.map((t) => t.branch).join("、")}。用 branch 指名一個。`, `${fit.length} branches fit: ${fit.map((t) => t.branch).join(", ")}. Call ship with branch.`));
		const loose = free(todos);
		return { dir: a.cwd, branch: own ?? (await here(a), no(a.say("這裡沒有停在分支上。切到分支，或用 branch 指名。", "No branch is checked out here. Check one out, or call ship with branch."))), ...(loose ? { todo: loose } : {}) };
	}
	/** The one todo in progress that names no branch. */
	const free = (todos: readonly TodoFacts[]) => (todos.length === 1 && !todos[0]!.branch ? todos[0] : undefined);

	// ---- the switch
	/** What sb would work with in a repository: its base, gate and targets. */
	async function found(a: Asked, repo: Repo): Promise<Extract<Body, { ev: "on" }> & { named: boolean; settings?: Settings }> {
		const usual = await defaultBase(repo.root, repo.remote);
		const look = async (fresh: boolean) => {
			const tipOf = async (b: string) => (fresh ? undefined : await shaOf(repo.root, baseRef(b, repo.remote))) ?? readBase(repo.root, b, repo.remote), first = usual ? await settingsAt(repo.root, await tipOf(usual)) : undefined;
			return first?.base && first.base !== usual ? { ...await settingsAt(repo.root, await tipOf(first.base)), base: first.base } : first;
		};
		let read = await look(false);
		if (read && !read.ok && repo.remote) read = await look(true).catch(() => read); // repaired on the remote since the last fetch; what reads well needs no network
		if (read && !read.ok) return no(!read.asks ? read.why : a.say(`sb 不猜測試指令（${read.why}）。把 "gate" 寫進主線上的這個檔，或主要資料夾裡還沒提交的同一個檔。指令在一個空的工作資料夾裡跑，要用的東西由它自己安裝；沒有測試就寫 []。然後再呼叫 ship。`,
			`sb does not guess the test command: ${read.why}. Write it there, on the base or untracked in the main checkout. It runs in a worktree that starts empty, so it installs what it needs itself; [] means no tests. Then call ship again.`));
		const base = (read?.ok && read.base) || usual || no(a.say(`找不到主線。在 ${SHIP_JSON} 寫 "base"。`, `No base was found. Put "base" in ${SHIP_JSON}.`));
		return { ev: "on", why: "second call", root: repo.root, name: repo.name, base, gate: read?.ok ? read.settings.gate : [], targets: read?.ok ? Object.keys(read.settings.targets) : [], named: Boolean(read?.ok && read.base), ...(read?.ok ? { settings: read.settings } : {}) };
	}
	/** The registry is on, or this call turns it on, or it only tells what will happen. */
	async function switched(a: Asked, h: Home, repo: Repo, head: string, branch: string): Promise<void> {
		const s = h.store.state;
		if (s.on === "on") return;
		if (s.on === "off") no(a.say(`${repo.name} 關掉了 ship。照專案原本的方式交件；老闆用 /boss ship on 打開。`, `ship is off in ${repo.name}. Hand it over the project's own way; the boss turns it on with /boss ship on.`));
		const { named, settings: _settings, ...on } = await found(a, repo);
		if (s.on === "asked" && d.now() - s.onAt! < DAY) return void h.store.append(a.by, on);
		if (!named && repo.remote) {
			const tip = baseRef(on.base, true), refs = (await git(repo.root, ["for-each-ref", `--merged=${head}`, `--no-merged=${tip}`, "--format=%(refname:lstrip=3)", "refs/remotes/origin"])).split("\n").filter((x) => x && x !== branch && x !== "HEAD");
			if (refs.length) no(a.say(`${branch} 是從 ${refs[0]} 長出來的，${on.base} 沒有它。在 ${SHIP_JSON} 寫 "base": "${refs[0]}"，再呼叫 ship。`, `${branch} is built on ${refs[0]}, which ${on.base} lacks. Put "base": "${refs[0]}" in ${SHIP_JSON}, then call ship again.`));
		}
		const { ev: _ev, why: _why, ...first } = on;
		h.store.append(a.by, { ev: "asked", ...first });
		no(a.say(`${repo.name} 第一次用 ship。之後 sb 會合併進 ${repo.address} 的 ${on.base}，測試：${on.gate.join("、") || "沒有"}，目標：${on.targets.join("、") || "沒有"}。測試在一個空的工作資料夾裡跑，要用的東西由它自己安裝。這次沒有登記。確定的話再呼叫一次 ship。`,
			`First ship in ${repo.name}. From now on sb joins into ${on.base} of ${repo.address}, gate: ${on.gate.join(", ") || "none"}, ${on.targets.length ? `targets: ${on.targets.join(", ")}` : "no target"}. The gate runs in a worktree that starts empty, so it installs what it needs itself. Nothing was registered. Call ship again if that is meant.`));
	}

	// ---- ready
	async function ready(a: Asked): Promise<ShipReply> {
		const { say } = a, at = await pick(a), repo = await here(a, at.dir);
		if (repo.trains && homes.get(repo.id)?.store.state.on !== "on") no(say("這個專案走合併列車，照原本的方式交件。", "This project is on merge trains. Send the slip as before."));
		const h = home(repo.id), { store } = h, root = store.state.root ?? repo.root;
		const names = [`refs/heads/${at.branch}`, `refs/remotes/origin/${at.branch}`], there = (await git(at.dir, ["for-each-ref", "--format=%(refname)", ...names])).split("\n"); // by its whole name: `a~1` is none
		const ref = names.find((x) => there.includes(x)) ?? no(say(`${repo.name} 沒有 ${at.branch} 這個分支。`, `${repo.name} has no branch ${at.branch}.`)), head = (await shaOf(at.dir, ref))!;
		const open = await checkoutOfBranch(at.dir, at.branch), { changed, loose } = open ? await statusOf(open) : { changed: [], loose: [] };
		const some = (xs: string[]) => `${xs.slice(0, 2).join(", ")}${xs.length > 2 ? ` (+${xs.length - 2})` : ""}`;
		if (changed.length) no(say(`還沒提交：${some(changed)}。提交或收起來，再呼叫 ship。`, `Not committed: ${some(changed)}. Commit or stash them, then call ship again.`));
		if (!(await shaOf(root, head))) await git(root, ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", at.dir, ref]); // another clone of it
		await switched(a, h, repo, head, at.branch);
		const s = store.state, base = s.base!, far = (await remoteOf(root)) !== undefined, tip = (await shaOf(root, baseRef(base, far))) ?? await readBase(root, base, far);
		if (await contains(root, tip, head)) {
			let by = Object.values(s.entries).find((e) => e.head === head && e.version)?.version;
			for (const v of s.versions) if (!by && await contains(root, v.commit, head)) by = v.version;
			no(say(`${at.branch} 沒有 ${base} 還沒有的東西${by ? `（${by} 帶著它）` : ""}。`, `${at.branch} holds nothing that ${base} does not have${by ? ` (${by} carries it)` : ""}.`));
		}
		const todo = at.todo, check = todo?.check, notes: string[] = [];
		/** A todo bound to no branch can show no check (its ledger looks for runs on the bound head), so it does not follow the entry. */
		const follows = todo && (!check || check.shown || check.bound) ? todo : undefined;
		const own = await subjects(root, tip, head), title = line(follows?.subject ?? own[0] ?? at.branch, FIELD), tickets = ticketsIn(title, at.branch, ...own), after = await workBefore(a, root, s, { branch: at.branch, head, todo: follows?.uid, tickets });
		const said = await saidIn(a, h, { head, after }), same = Object.values(s.entries).find((e) => e.branch === at.branch && e.head === head && e.state === "ready");
		if (same) return again(a, h, same, said);

		const diff = await derive(root, tip, head);
		if (follows && check && !(check.shown && check.head === head)) {
			const what = check.command ? say(`${check.command} 沒有在它上面跑過。跑完再呼叫 ship。`, `${check.command} has not run there. Run it, then call ship again.`) : check.red ? say(`沒看過 ${check.red} 先失敗。照 todo 的說明補上，再呼叫 ship。`, `${check.red} was not seen failing first. Do as the todo says, then call ship again.`)
				: check.verdict ? say(`「${check.verdict}」還沒記錄。記下來；只有上線後才看得到的，移到等 #${follows.id} 的另一個 todo。`, `"${check.verdict}" is not recorded. Record it. If only the live version can show it, move it to a todo that waits for #${follows.id}.`) : say("跑完再呼叫 ship。", "Run it, then call ship again.");
			no(say(`Todo #${follows.id} 的檢查在 ${short(head)} 上還沒有證明：${what}`, `Todo #${follows.id}'s check is not shown on ${short(head)}: ${what}`));
		}
		if (todo && !follows) notes.push(say(`Todo #${todo.id} 沒有綁到 ${at.branch}，所以不跟著這一件。`, `Todo #${todo.id} is not bound to ${at.branch}, so it does not follow this one.`));
		if (said.alone === false && diff.drops && !said.undo) no(say(`這個改動會執行「${diff.drops}」。用 undo 說明怎麼還原，或不要給 alone。`, `The diff holds "${diff.drops}". Say in undo how that comes back, or leave alone as it is.`));
		const review = await reviewOf(root, s, tip, head);
		if (review === "bad") no(say(`${short(head)} 的審查找到要先修的問題。修好、提交，再呼叫 ship。`, `The review of ${short(head)} found something to repair first. Repair it, commit, then call ship again.`));
		if (diff.tier === "strict" && !review) no(say(`這個改動要先審查（${diff.tierWhy}）。${short(head)} 需要另一個 session 的審查：請一個 reviewer 看過並用 ship verdict 回報，再呼叫 ship。`, `Strict: ${diff.tierWhy}. It needs a review of ${short(head)} by another session. Start a reviewer on it, have it report with ship verdict, then call ship again.`));

		const old = waiting(s).find((e) => after.includes(e.id)), carried = follows ? { id: follows.id, ...(follows.uid ? { uid: follows.uid } : {}) } : old?.owner.todo, needs = said.needs ?? s.entries[after[0] ?? ""]?.needs;
		noCircle(a, h, after, needs);
		// What may fail comes before the entry is written: an error says that nothing was registered.
		if (loose.length) notes.push(say(`沒有提交，所以不在裡面：${some(loose)}`, `Not committed, so not in it: ${some(loose)}`));
		const { conflicts } = await mergeTrees(root, tip, head);
		if (conflicts) notes.push(say(`跟 ${base} 衝突：${some(conflicts)}。會請 agent 試著解；自己把 ${base} 合進來比較快。`, `It conflicts with ${base} in ${some(conflicts)}: an agent will try to resolve it, and merging ${base} into it yourself is quicker.`));
		for (const e of waiting(s)) if (!after.includes(e.id)) {
			if (e.branch === at.branch) notes.push(say(`#${e.place} 也在 ${e.branch} 上，會留著而且先合併。如果這一件是要取代它，請它的主人或負責人撤回。`, `#${e.place} is on ${e.branch} too and stays: it is merged first. If yours takes its place, its owner or the lead withdraws it.`));
			const both = (await derive(root, tip, e.head)).paths.filter((p) => diff.paths.includes(p)); if (both.length) notes.push(say(`#${e.place} 也改了 ${some(both)}`, `#${e.place} changes ${some(both)} too`));
		}
		let id = `e${head.slice(0, 12)}`;
		for (let n = 2; s.entries[id]; n++) id = `e${head.slice(0, 12)}-${n}`;
		await pin(root, id, head);
		const entry: Body = {
			ev: "ready", entry: id, ...(after.length ? { after } : {}), branch: at.branch, head, base: tip, title, tickets, owner: { session: a.session, ...(text(a.r.workspace) ? { workspace: text(a.r.workspace)! } : {}), ...(carried ? { todo: carried } : {}) },
			files: diff.files, lines: diff.lines, tier: diff.tier, tierWhy: diff.tierWhy, seen: { ...(follows && check ? { todo: "check" } : {}), ...(typeof review === "object" ? review : {}) }, ...(diff.drops && said.alone === undefined ? { alone: true } : {}), ...said, ...(needs?.length ? { needs } : {}),
		};
		store.append(a.by, entry);
		return answer(a, h, id, notes);
	}
	/** The fields only the agent knows; what it left out stays as it was. */
	async function saidIn(a: Asked, h: Home, now: { head: string; after: readonly string[] }): Promise<Said> {
		const { r } = a, all: string[] = [], needs = r.needs === undefined ? undefined : all;
		for (const n of needs ? [r.needs].flat() : []) { const need = await needIn(a, h, now, text(n) ?? no("ship: a need is #12, web or web@1.4.0")); if (need && !all.includes(need)) all.push(need); }
		if (r.alone !== undefined && typeof r.alone !== "boolean") no("ship: alone is true or false");
		return { ...(text(r.undo) ? { undo: text(r.undo)! } : {}), ...(r.alone === undefined ? {} : { alone: r.alone as boolean }), ...(needs ? { needs } : {}), ...(text(r.note) ? { note: text(r.note)! } : {}), ...(text(r.urgent) ? { urgent: text(r.urgent)! } : {}) };
	}
	/** One need as it is kept: an entry (`#12` here, `web #4` or `web`, the owner's newest, in another repository, or the one that brings a commit), a version, or a commit that the base holds now. Nothing for a commit that the head shipped `now` brings itself. */
	async function needIn(a: Asked, own: Home, now: { head: string; after: readonly string[] }, word: string): Promise<string | undefined> {
		const { say } = a, [, name, place, rev] = /^([\w.-]*?) ?(?:#(\d+)|@([\w.+/-]{1,100}))?$/.exec(word) ?? no(say(`看不懂 needs 裡的「${word}」。寫 #12、web 或 web@1.4.0。`, `needs: "${word}" is not read. Write #12, web or web@1.4.0.`));
		const on = [...homes.values()].filter((x) => x.store.state.on === "on"), exact = on.filter((x) => x.id === name), fit = exact.length ? exact : on.filter((x) => x.store.state.name === name);
		if (name && fit.length > 1) no(say(`有 ${fit.length} 份上線清單叫 ${name}。needs 用其中一個：${fit.map((x) => x.id).join("、")}。`, `${fit.length} ship lists are named ${name}. In needs write one of ${fit.map((x) => x.id).join(", ")}.`));
		const h = name ? fit[0] ?? no(say(`這台電腦上沒有 ${name} 的上線清單。`, `There is no ship list of ${name} on this computer.`)) : own, s = h.store.state;
		const all = Object.values(s.entries), kept = `${h.id}@${rev}`, after = h === own ? now.after : [];
		const merged = rev !== undefined && isCommit(rev) ? all.findLast((e) => e.state === "merged" && e.head.startsWith(rev) && !after.includes(e.id)) : undefined; // asked before the base, which may hold it untested, or squashed
		if (rev !== undefined && !merged && (!isCommit(rev) || await inBase(kept, stateOf))) return kept;
		const by = merged ?? (rev === undefined ? undefined : await bringer(h, rev, after));
		if (rev !== undefined && !by) {
			const sha = h === own ? await shaOf(s.root!, rev) : undefined, app = s.name ?? h.id.slice(0, -9);
			return sha && await contains(s.root!, now.head, sha) ? undefined : no(say(`${app} 的清單上沒有帶著 ${short(rev)} 的，它的主線也還沒有。先把它交出去，再寫進 needs。如果是 tag，等它出現再寫。`, `No entry of ${app} brings ${short(rev)}, and its base does not hold it. Ship that first, then name it. If it is a tag, name it once it is there.`));
		}
		const known = by ?? (place ? all.find((e) => String(e.place) === place && e.state === "ready") ?? all.findLast((e) => String(e.place) === place && !e.replaced) : all.findLast((e) => !e.replaced && mine(a.session, e))), e = known && current(s, known);
		if (!e) return no(place ? say(`${name ? `${name} ` : ""}沒有 #${place}。`, `There is no ${name ? `${name} ` : ""}#${place}.`) : say(`你在 ${name} 沒有交過東西。先在那裡交，或寫 ${name}@<commit>。`, `You shipped nothing in ${name}. Ship there first, or write ${name}@<commit>.`));
		if (e.state !== "merged" && off(e)) no(say(`${needName(needOn(h.id, e.id), own.id, stateOf)} 已經不在清單上。先把它修好交出去，或不要寫進 needs。`, `${needName(needOn(h.id, e.id), own.id, stateOf)} is off the list. Ship its repair first, or leave it out of needs.`));
		return needOn(h.id, e.id, h !== own && e === merged); // what a base holds is asked of the base: the same commit without an entry of its own is met by it too
	}
	/** The entry that brings a commit: on the list the one whose head it is, else the first that has it in its history; else the one that was it. Those of `after` are left aside, as the head that is shipped now takes their place. */
	async function bringer(h: Home, rev: string, after: readonly string[]): Promise<Entry | undefined> {
		const { root, entries } = h.store.state, all = Object.values(entries).filter((e) => !after.includes(e.id)), on = all.filter((e) => e.state === "ready").sort((x, y) => x.place - y.place), is = (e: Entry) => e.head.startsWith(rev), sha = await shaOf(root!, rev);
		if (sha && !on.some(is)) for (const e of on) if (await contains(root!, e.head, sha)) return e;
		return on.find(is) ?? all.findLast(is);
	}
	/** Two that need each other would both wait for ever. */
	function noCircle({ say }: Asked, h: Home, ids: readonly string[], needs: readonly string[] | undefined): void {
		const back = circle(ids.map((id) => needOn(h.id, id)), needs ?? [], stateOf), name = back && needName(back, h.id, stateOf);
		if (name) no(say(`這一件需要 ${name}，而 ${name} 也在等這一件。讓其中一邊兩種都接受，先交那一邊，並拿掉它的 needs。`, `This needs ${name}, and ${name} needs this. Let one side accept both forms, ship it first, and drop its needs.`));
	}
	/** The review that counts for a head: its own, else the newest of a head it goes on from, when what it changed since is small and not strict by itself. `bad`: its own says no. */
	async function reviewOf(root: string, s: State, tip: string, head: string): Promise<{ review: string; of?: string; lines?: number } | "bad" | undefined> {
		if (s.verdicts.some((v) => v.head === head)) return ((v) => (v ? { review: v.by } : "bad" as const))(goodVerdict(s, head));
		const own = new Set((await git(root, ["rev-list", `${tip}..${head}`])).split("\n")), v = s.verdicts.findLast((x) => !x.run && own.has(x.head));
		const fix = v && goodVerdict(s, v.head) ? await sinceReview(root, tip, v.head, head) : undefined;
		return fix && fix.tier !== "strict" && fix.lines <= REPAIR_LINES ? { review: v!.by, of: v!.head, lines: fix.lines } : undefined;
	}
	/** The entries of this branch whose work the new one goes on with: held in its commits, or for the same todo or ticket; or, unless both have a todo and not the same one, shipped by the same owner or its predecessor, or gone on with by such an entry. The name alone can be somebody else's later work. */
	async function workBefore(a: Asked, root: string, s: State, now: { branch: string; head: string; todo?: string; tickets: string[] }): Promise<string[]> {
		const after: string[] = [], todoOf = (e: Entry) => [e, ...(e.after ?? []).map((id) => s.entries[id])].find((x) => x?.owner.todo?.uid)?.owner.todo?.uid; // one shipped without a todo has that of the work it goes on with
		const other = (e: Entry) => ((uid) => uid !== undefined && now.todo !== undefined && uid !== now.todo)(todoOf(e));
		for (const e of Object.values(s.entries).reverse()) if (e.branch === now.branch && (e.state !== "merged" || e.blamed !== undefined)
			&& ((!other(e) && (after.some((id) => s.entries[id]!.after?.includes(e.id)) || mine(a.session, e))) || (now.todo !== undefined && e.owner.todo?.uid === now.todo) || e.tickets.some((t) => now.tickets.includes(t)) || await contains(root, now.head, e.head).catch(() => false))) after.push(e.id);
		return after;
	}
	/** The same head again: a field alone corrects that field. */
	async function again(a: Asked, h: Home, e: Entry, said: Said): Promise<ShipReply> {
		const fresh = Object.fromEntries(Object.entries(said).filter(([k, v]) => JSON.stringify(e[k as keyof Said] ?? (k === "needs" ? [] : undefined)) !== JSON.stringify(v))) as Said;
		if (joining(h.store.state, e.id) && (fresh.alone !== undefined || fresh.urgent || fresh.needs)) no(a.say(`#${e.place} 正在合併，alone、needs 和 urgent 改不了了。`, `#${e.place} is being joined: alone, needs and urgent can no longer change.`));
		noCircle(a, h, [e.id], fresh.needs);
		if (fresh.alone === false && !(fresh.undo ?? e.undo)) no(a.say("用 undo 說明怎麼還原，才能拿掉 alone。", "Say in undo how it comes back before alone goes."));
		if (Object.keys(fresh).length) h.store.append(a.by, { ev: "set", entry: e.id, ...fresh });
		return answer(a, h, e.id, []);
	}
	function answer({ say, lang }: Asked, h: Home, id: string, notes: string[]): ShipReply {
		const s = h.store.state, e = s.entries[id]!, v = view(h), { join: j, stop } = v.lane, doing = j?.steps.find((x) => x.state === "doing"), goes = v.targets.filter((t) => t.kind === "first").map((t) => `${line(t.name, 80)}${t.yes ? say("（等老闆同意）", " (waits for the boss's yes)") : ""}`), first = joining(s, id) ? say("正在合併", "is being joined") : say("等合併", "waits to be joined");
		const needs = v.entries.find((x) => x.id === id)?.waits ?? [], others = waiting(s).filter((x) => x.id !== id && (e.alone ? x.place < e.place : !x.alone && Boolean(x.urgent) === Boolean(e.urgent) && !v.entries.find((y) => y.id === x.id)?.waits)).map((x) => `#${x.place}`).join(say("、", ", "));
		const barred = [s.holds.lane, s.holds.lane?.under].some(broken) && !mayTry(s, e);
		const then = barred ? say(`；${s.base} 修好之前它不會上車。如果它就是修正，再呼叫一次 ship，用 urgent 寫明`, `; it gets on once ${s.base} is repaired. If it is that repair, call ship again with urgent`) : needs.length ? say(`；它等 ${needs.join("、")}`, `; it waits for ${needs.join(", ")}`) : !others || joining(s, id) ? "" : e.alone ? say(`；前面還有 ${others}`, `; before it ${others}`) : say(`；會跟 ${others} 一起合併`, `; it goes with ${others}`), { of, lines: repaired } = e.seen;
		const lane = stop ? say(`清單停住了：${whyLine(lang, stop.why)}`, `The lane is stopped: ${whyLine(lang, stop.why)}`) : j ? `${j.version} ${say("正在合併", "is being joined")}${doing ? ` (${word(lang, STEP_WORDS[doing.is as keyof typeof STEP_WORDS])}${doing.at === undefined ? "" : `, ${since(lang, d.now() - doing.at)}`})` : ""}` : say("現在沒有別的在合併", "nothing is being joined");
		const lines = [
			say(`#${e.place} ${first}：${e.branch} ${short(e.head)} → ${s.base}，${e.files} 個檔案、${e.lines} 行，${e.tier}（${e.tierWhy}）。`, `#${e.place} ${first}: ${e.branch} ${short(e.head)} → ${s.base}, ${e.files} files, ${e.lines} lines, ${e.tier} (${e.tierWhy}).`),
			`${e.owner.todo ? say(`跟著 Todo #${e.owner.todo.id}。`, `Todo #${e.owner.todo.id} follows it. `) : ""}${say("看到的證明：", "Seen: ")}${[e.seen.todo && say("它的檢查", "its check"), of ? say(`${short(of)} 的審查，之後又改了 ${repaired} 行`, `a review of ${short(of)}, and ${repaired} lines changed since`) : e.seen.review ? say("這個版本的審查", "a review of this head") : say("沒有審查，這一件不需要", "no review, none needed")].filter(Boolean).join(say("、", ", "))}${say("。", ".")}`,
			`${say("清單：", "Lane: ")}${lane}${then}${say("。", ".")}${goes.length ? say(` 接著上：${goes.join("、")}。`, ` Then: ${goes.join(", ")}.`) : ""}`,
			...(notes.length ? [notes.join(say("；", " ")).slice(0, 600)] : []),
		];
		return { ok: true, text: lines.join("\n"), entry: id, place: e.place, head: e.head };
	}

	// ---- the other verbs
	async function withdraw(a: Asked): Promise<ShipReply> {
		const h = homes.get((await here(a, folderOf(a))).id) ?? no(a.say("這裡沒有上線清單。", "No ship list here.")), s = h.store.state, want = text(a.r.entry)?.replace(/^#/, "");
		const all = Object.values(s.entries), e = (want ? all.find((x) => x.id === want || String(x.place) === want && x.state === "ready") ?? all.findLast((x) => String(x.place) === want && !x.replaced) : all.findLast((x) => x.state === "ready" && mine(a.session, x))) ?? no(want ? a.say(`沒有 #${want}。`, `There is no #${want}.`) : a.say("你沒有等著合併的。", "Nothing of yours waits."));
		if (!mine(a.session, e) && !a.lead) no(a.say(`#${e.place} 是別的 session 的。`, `#${e.place} is another session's.`));
		if (e.state === "merged") no(a.say(`#${e.place} 已經合併成 ${e.version}。在分支上還原它，再用 ship 交。`, `#${e.place} is merged as ${e.version}. Revert it on a branch and call ship there.`));
		if (e.state !== "ready") return { ok: true, text: a.say(`#${e.place} 已經不在清單上。`, `#${e.place} is no longer on the list.`), entry: e.id };
		if (joining(s, e.id) && landing(s) && !openTabs(s).some((t) => t.kind === "read")) no(a.say(`#${e.place} 測試通過了，正在合併進 ${s.base}。`, `#${e.place} has passed and is being merged into ${s.base}.`));
		h.store.append(a.by, { ev: "gone", entry: e.id, ...(mine(a.session, e) ? {} : { other: true as const }) });
		return { ok: true, text: a.say(`#${e.place} 撤回了。`, `#${e.place} is withdrawn.`), entry: e.id };
	}
	async function go(a: Asked): Promise<ShipReply> {
		const h = a.home ?? homes.get((await here(a, folderOf(a))).id) ?? no(a.say("這裡沒有上線清單。", "No ship list here.")), s = h.store.state, hold = s.holds.lane, on = onOf(a);
		if (on !== "lane") return goTarget(a, h, on);
		if (!a.lead) no(a.say("只有負責人或塔台能讓停住的清單繼續。", "Only the lead or the tower starts a stopped lane again."));
		if (s.unknown) no(a.say("紀錄裡有這版 sb 看不懂的內容。更新 sb 才能繼續。", "The record holds something this sb does not know. Update sb to go on."));
		if (!hold) return { ok: true, text: s.holds.settings ? a.say(`修好 ${s.base} 上的 ${SHIP_JSON}，清單就會自己繼續。`, `Repair ${SHIP_JSON} on ${s.base}: the lane goes on by itself.`) : a.say("清單沒有停住。", "The lane is not stopped.") };
		if (hold.by === "boss" && !a.boss) no(his(a));
		const tipNow = async () => readBase(s.root!, s.base!, (await remoteOf(s.root!)) !== undefined), round = s.join?.rounds.at(-1);
		// What sb stopped goes on as a new join. His own pause stopped none; a join whose commit is on the base, or whose `merge` runs, is ended by the lane alone.
		const landed = hold.by !== "boss" && round && s.join!.entries.length && gateGreen(s, s.join!, round) && await contains(s.root!, await tipNow(), round.head), { join: j, holds } = h.store.state;
		const ends = j && hold.by !== "boss" && !landed && lastOf(mergeRuns(h.store.state, j.id, j.rounds.at(-1)?.head ?? "")) !== "open", under = holds.lane?.under;
		if (holds.lane?.n !== hold.n) { // somebody or something else came while git was asked
			if (a.mark) throw new Changed();
			if (!holds.lane) return { ok: true, text: a.say("清單沒有停住。", "The lane is not stopped.") };
			if (holds.lane.by === "boss" && !a.boss) no(his(a));
			no(a.say(`清單剛剛因為別的原因停住了：${whyLine(a.lang, holds.lane.why)}。再用一次 go 讓它繼續。`, `The lane has stopped for another reason since: ${whyLine(a.lang, holds.lane.why)}. Another go starts it again.`));
		}
		h.store.append(a.by, { ev: "go", on: "lane", ...a.mark }, ...(ends ? [{ ev: "left" as const, join: j.id, why: "go" }] : []));
		if (under) return { ok: true, text: a.say(`你的暫停結束了，但清單停著：${whyLine(a.lang, under.why)}。再用一次 go ${h.store.state.on === "off" ? "結束它" : "讓它繼續"}。`, `Your pause is over, but the lane is stopped: ${whyLine(a.lang, under.why)}. Another go ${h.store.state.on === "off" ? "ends that stop too" : "starts it again"}.`) };
		if (h.store.state.on === "off") return { ok: true, text: a.say("停住結束了。這裡的 ship 已經關掉，不會再合併新的。", "The stop is over. ship is off here, so nothing new is joined.") };
		return { ok: true, text: j && !ends ? a.say("清單繼續了。", "The lane goes on.") : a.say("清單繼續了，會重新開始合併。", "The lane goes on, with a new join.") };
	}
	const his = (a: Asked): string => a.say("這是老闆按的暫停，只有他能繼續。", "The boss paused it himself: only he lets it go on.");
	const later = (a: Asked): never => no(a.say("這一版的 sb 還不會問客戶的上線計畫。", "This version of sb makes no customer plans yet."));
	const onOf = (a: Asked): string => text(a.r.on) ?? "lane";
	const targetIn = (a: Asked, s: State, on: string) => (Object.hasOwn(targetsOf(s), on) ? targetsOf(s)[on] : undefined) ?? no(a.say(`沒有 ${on} 這個目標。${Object.keys(targetsOf(s)).length ? `有的是：${Object.keys(targetsOf(s)).join("、")}。` : ""}`, `There is no target ${on}.${Object.keys(targetsOf(s)).length ? ` There are: ${Object.keys(targetsOf(s)).join(", ")}.` : ""}`));
	/** A target goes on: the newest version is tried again, also one that failed there. */
	async function goTarget(a: Asked, h: Home, on: string): Promise<ShipReply> {
		const s = h.store.state, t = targetIn(a, s, on), hold = s.holds[on];
		if (!a.lead) no(a.say("只有負責人或塔台能讓暫停的目標繼續。", "Only the lead or the tower lets a held target go on."));
		if (s.unknown) no(a.say("紀錄裡有這版 sb 看不懂的內容。更新 sb 才能繼續。", "The record holds something this sb does not know. Update sb to go on."));
		if (hold?.by === "boss" && !a.boss) no(his(a));
		if (hold?.by !== "boss") {
			if (yesFor(s, on, t)) no(a.say(`${on} 在等老闆同意它的部署指令，go 代替不了。`, `${on} waits for the boss's yes to its deploy command: go does not stand for it.`));
			if (!hold && place(s, on).bar === undefined) return { ok: true, text: a.say(`${on} 沒有暫停。`, `${on} is not held.`) };
		}
		h.store.append(a.by, { ev: "go", on, ...a.mark });
		const under = h.store.state.holds[on], back = undoFrom(s, place(s, on).tries);
		if (!under && back) return { ok: true, text: a.say(`${on} 繼續了。sb 會先讀回，再決定能不能從 ${back} 換回去。`, `${on} goes on. sb reads it again before deciding whether to go back from ${back}.`) };
		return { ok: true, text: under ? a.say(`你的暫停結束了，但 ${on} 還停著：${whyLine(a.lang, under.why)}。再用一次 go 讓它繼續。`, `Your pause is over, but ${on} is still held: ${whyLine(a.lang, under.why)}. Another go lets it go on.`) : t.ask ? a.say(`${on} 繼續了；新的版本等下一次計畫。`, `${on} goes on; a new version waits for the next plan.`) : a.say(`${on} 繼續了，會再試最新的版本。`, `${on} goes on: the newest version is tried again.`) };
	}
	const findingsIn = (a: Asked): Finding[] => (Array.isArray(a.r.findings) ? a.r.findings : []).slice(0, FINDINGS).map((f: Partial<Finding>): Finding => ({ level: /^P[0-3]$/.test(String(f?.level)) ? f.level! : no("ship verdict: a finding has a level P0 to P3"), text: text(f?.text) ?? no("ship verdict: a finding has a text"), ...(text(f?.entry) ? { entry: text(f?.entry)! } : {}) }));
	/** The one call of a tab that sb opened (tabs.ts). Its session is named by its run, so no other session's call counts for it. */
	async function answered(a: Asked, verb: string): Promise<ShipReply> {
		const tab = shipTab(a.session), gate = verb === "gate" && tab?.kind === "joiner"; // git is asked before the record: nothing may end the run between that look and the answer
		const head = gate ? await shaOf(a.cwd, "HEAD") : undefined, loose = gate ? (await statusOf(a.cwd)).changed : [];
		const h = [...homes.values()].find((x) => tab && x.store.state.runs[tab.run]?.kind === tab.kind) ?? no("Only the tab that sb opened for this answers it"), wrong = head && !loose.length ? await refusedHead(h.store.state, h.store.state.runs[tab!.run]!, head) : undefined, s = h.store.state, r = s.runs[tab!.run]!, done = { ok: true as const, text: "It is recorded. Your work here is done." };
		if (r.end) return r.end.result === "ok" ? done : no("This is over: sb asked for it again, or no longer needs it. Nothing was recorded.");
		if (!{ read: ["verdict"], joiner: ["gate", "back", "stop"], deployer: ["again", "blame", "hold"] }[tab!.kind].includes(verb)) no(`ship: no verb ${line(verb, 40)} here`);
		if (loose.length) no(`Not committed: ${loose.slice(0, 5).map((f) => line(f)).join(", ")}. Commit it, then call ship again.`);
		if (wrong) no(wrong);
		const on = entriesOf(s, r).filter((e) => tab!.kind !== "joiner" || e.state === "ready"), among = on.length ? on : Object.values(s.entries).filter((e) => e.version);
		const entry = (said: unknown): string => { const want = text(said)?.replace(/^#/, ""); return (among.find((e) => e.id === want || String(e.place) === want) ?? no(`${want ? `#${want} is not in this` : "This names no entry"}: say which one in entry${on.length ? `, one of ${on.map((e) => `#${e.place}`).join(", ")}` : ""}`)).id; };
		const why = () => text(a.r.why) ?? no(`ship ${verb}: say why, in one line`), end = (word?: Word): Body => ({ ev: "end", run: r.run, result: "ok", ...(word ? { word } : {}) });
		if (verb === "verdict") {
			const findings = findingsIn(a).map((f): Finding => (f.entry || (serious(f) && !unread(s)) ? { ...f, entry: entry(f.entry) } : f)); // what lies on the base unread may have come past the list
			if (a.r.ok !== !findings.some(serious)) no("ship verdict: ok is true without a P0 or P1, and false with one");
			h.store.append(a.by, { ev: "verdict", run: r.run, head: r.head, ok: a.r.ok as boolean, findings }, end());
		} else h.store.append(a.by, end({ do: verb, ...(verb === "back" || verb === "blame" ? { entry: entry(a.r.entry) } : {}), ...(verb === "gate" || verb === "again" ? {} : { why: why() }), ...(head ? { head } : {}) }));
		return done;
	}
	/** A reviewer child's word on one commit. Its launch proves whose child it is and what it was started as. */
	async function verdict(a: Asked): Promise<ShipReply> {
		const q = tieQuery(a.r) ?? no("ship verdict is for a reviewer that a main started"), tied = tieChild(d.sessionsDir, q);
		if ("error" in tied) return no(`ship verdict: ${tied.error}`);
		const role = launchScripts(dirname(dirname(tied.tie.activityFile))).find((x) => x.id === q.child)?.agent;
		if (!role || !/^(adversarial-)?reviewer$/.test(role)) no(a.say("只有 reviewer 能用 ship 回報審查。", "Only a reviewer reports a review with ship."));
		const repo = await here(a), at = homes.get(repo.id)?.store.state.on, said = text(a.r.head) ?? no(a.say("用 head 寫你看的是哪個版本。", "Name the commit you read in head."));
		if (at === "off" || (repo.trains && at !== "on")) no(a.say(`${repo.name} 沒有用 ship，這裡不用回報。`, `${repo.name} does not use ship: there is nothing to report here.`));
		const head = /^[0-9a-f]{7,40}$/.test(said) ? await shaOf(a.cwd, said) : undefined;
		if (!head) return no(a.say(`${said} 不是這個專案的版本。`, `${said} is no commit of this repository.`));
		if (typeof a.r.ok !== "boolean") no("ship verdict: ok is true or false");
		const findings = findingsIn(a), h = home(repo.id), last = h.store.state.verdicts.findLast((v) => v.head === head), by = `session:${q.child}`;
		if (!last || last.by !== by || last.ok !== a.r.ok || JSON.stringify(last.findings) !== JSON.stringify(findings)) h.store.append(by, { ev: "verdict", head, ok: a.r.ok as boolean, findings });
		const good = goodVerdict(h.store.state, head);
		return { ok: true, text: good ? a.say(`${short(head)} 記為審過。`, `${short(head)} is recorded as reviewed.`) : a.say(`${short(head)} 記為還不能合併。`, `${short(head)} is recorded as not ready to merge.`), head };
	}
	async function list(a: Asked): Promise<ShipReply> {
		const want = text(a.r.repo), at = want && !isAbsolute(want) ? undefined : await repoOf(d.stateDir, want ?? a.cwd), all = [...homes.values()].filter((h) => h.store.state.on), some = want && !at ? all.filter((h) => h.id === want || h.store.state.name === want) : at && homes.get(at.id)?.store.state.on ? [homes.get(at.id)!] : at ? [] : all;
		return { ok: true, text: some.map((h) => printShip(view(h), a.lang)).join("\n\n") || a.say(`${want ?? at?.name ?? "這裡"}沒有上線清單。`, `${want ?? at?.name ?? "This folder"} has no ship list.`), repos: some.map(view) };
	}
	/** His own pause of the lane, which neither `on` nor `off` ends. */
	const pause = (a: Asked, s: State, off = false): string[] => (s.holds.lane?.why.is !== "hold" ? [] : [off ? a.say("你的暫停還在，重新打開後也一樣。要結束它，用 /boss ship go lane。", "Your pause still stands, also once ship is on again: /boss ship go lane ends it.") : a.say("你的暫停還在：要繼續合併，用 /boss ship go lane。", "Your pause still stands: /boss ship go lane lets it join again.")]);
	/** `/boss ship on` and `off`: his own words. */
	async function boss(a: Asked, verb: "on" | "off"): Promise<ShipReply> {
		if (!a.boss) no("Only the boss switches ship: /boss ship on");
		const repo = await here(a), h = homes.get(repo.id), s = h?.store.state;
		if (verb === "on") {
			if (repo.trains) no(a.say(`${repo.name} 走合併列車；這一版的 sb 還不能換過來。`, `${repo.name} is on merge trains, and this version of sb cannot change that yet.`));
			if (s?.join) no(a.say(`${s.join.version} 正在合併，等它結束再改。`, `${s.join.version} is being joined: try again when it has ended.`));
			const { named: _named, settings, ...on } = await found(a, repo), { store } = home(repo.id);
			if (s?.on !== "on" || s.base !== on.base) store.append("boss", { ...on, why: "/boss ship on" });
			if (settings && JSON.stringify(settings.targets) !== JSON.stringify(targetsOf(store.state))) store.append("boss", { ev: "settings", settings });
			// His own line is his yes to what deploys there, which he is shown; a target that asked him each time until now keeps a question of its own.
			for (const q of questions(store.state)) if (q.asks.every((x) => x.why !== "asked-before")) store.append("boss", yesTo(q));
			const rows = Object.entries(targetsOf(store.state)).map(([k, t]) => {
				const note = yesFor(store.state, k, t) ? a.say("（以前每次都問你：在上線清單上按同意才會開始）", " (it asked you each time until now: it starts once you press yes on the ship list)") : t.ask ? a.say("（每次都會問你）", " (asks you each time)") : "";
				return `  ${line(t.name, 80)}${a.say("：", ": ")}${t.deploy ? plain(t.deploy) : a.say("別的東西部署，sb 只讀回", "something else deploys it, sb only reads")}${t.deploy && t.after ? `${a.say("；", "; ")}${word(a.lang, orderWords(line(t.after, 80)))}` : ""}${note}`;
			});
			return { ok: true, text: [a.say(`${repo.name} 打開了：sb 會合併進 ${on.base}，測試：${on.gate.join("、") || "沒有"}。`, `${repo.name} is on: sb joins into ${on.base}, gate: ${on.gate.join(", ") || "none"}.`), ...(rows.length ? [a.say("合併後會用這些指令部署：", "What is merged is deployed by these commands:"), ...rows] : []), ...pause(a, store.state)].join("\n") };
		}
		if (!h || !s?.on || s.on === "off") return { ok: true, text: a.say(`${repo.name} 沒有打開 ship。`, `ship is not on in ${repo.name}.`) };
		const there = await h.lane.there().catch((): string[] => []), onBase = waiting(h.store.state).filter((e) => there.includes(e.id)); // git that does not answer keeps nothing on
		h.store.append("boss", { ev: "off", why: "/boss ship off", ...(onBase.length ? { there: onBase.map((e) => e.id) } : {}) });
		const untested = h.store.state.join ? [] : [...neverTested(h.store.state).map((v) => v.version), ...onBase.map((e) => `#${e.place}`)];
		const on = Object.entries(targetsOf(h.store.state)).filter(([k, t]) => t.deploy && !t.ask && !yesFor(h.store.state, k, t)).map(([k]) => k); // what is merged still goes there
		const now = h.store.state, asks = Object.entries(targetsOf(now)).flatMap(([k, t]) => { const c = now.holds[k] === undefined && place(now, k).wants !== undefined && yesFor(now, k, t) ? choose(now, k, t) : {}; return c.next && !c.waits ? [`${c.next.version} → ${k}`] : []; }); // his yes still starts these
		return { ok: true, text: [a.say(`${repo.name} 關掉了。等合併的會通知它們的負責人；正在合併的會做完。`, `${repo.name} is off. The owners of what waits are told; a running join ends.`), ...(untested.length ? [a.say(`${untested.join("、")} 已經在 ${s.base} 上，但還沒測過。ship 關著就不會測，也不會部署；重新打開後會測。`, `On ${s.base} and not tested: ${untested.join(", ")}. With ship off sb neither tests nor deploys that; switched on again, it does.`)] : []), ...(on.length ? [a.say(`已經合併的還是會部署到 ${on.join("、")}。要停下來，用 /boss ship hold ${on[0]}${on.length > 1 ? "，每個目標一次" : ""}。`, `What is merged still goes to ${on.join(", ")}. To stop that: /boss ship hold ${on[0]}${on.length > 1 ? ", once for each target" : ""}.`)] : []), ...(asks.length ? [a.say(`還在等你同意才會部署：${asks.join("、")}。ship 關著，你在上線清單上按同意一樣會開始。`, `Still waits for your yes: ${asks.join(", ")}. Your yes on the ship list starts it, also with ship off.`)] : []), ...pause(a, h.store.state, true)].join("\n") };
	}
	/** `/boss ship hold`, and 暫停 on the page. */
	async function hold(a: Asked): Promise<ShipReply> {
		if (!a.boss) no("Only the boss pauses ship: /boss ship hold lane");
		const repo = a.home ? undefined : await here(a), h = a.home ?? homes.get(repo!.id), s = h?.store.state;
		const on = onOf(a); // versions still go to their targets after `off`, so those can be paused then too
		if (!h || !s?.on || (s.on === "off" && on === "lane")) return { ok: true, text: a.say(`${repo?.name ?? s?.name} 沒有打開 ship。`, `ship is not on in ${repo?.name ?? s?.name}.`) };
		const words = text(a.r.until), until = typeof a.r.until === "number" ? a.r.until : words === undefined ? undefined : untilOf(words, d.now()) ?? no(a.say(`看不懂「${words}」。寫 14:00 或 2h。`, `"${words}" is no time: write 14:00 or 2h.`));
		if (on !== "lane") targetIn(a, s, on);
		if (s.holds[on]?.by !== "boss" || s.holds[on].until !== until) h.store.append("boss", { ev: "hold", on, why: { is: "hold" }, ...(until === undefined ? {} : { until }), ...a.mark });
		if (on !== "lane") {
			const x = place(s, on).tries, failed = failedOn(s, on);
			const what = (failed ? a.say(`${failed} 部署失敗，還沒換回去。`, ` ${failed} failed and is not yet rolled back.`) : "") + (x && !undoFrom(s, x) ? a.say(`如果 ${x.version} 失敗，暫停期間不會換回去。`, ` If ${x.version} fails, no undo starts during the pause.`) : "");
			return { ok: true, text: a.say(`${on} 暫停了：正在跑的部署會做完，還在排隊的會退出，不再開始新的。`, `${on} is paused: a running deploy ends, one that waits in a line leaves it, and no new one starts.`) + what };
		}
		return { ok: true, text: a.say("暫停了：正在合併的會做完，不再開始新的。", "Paused: a running join ends, and no new one starts.") };
	}

	// ---- the page
	/** What each press does, by the operations of `/boss ship`. `plan` and `answer` come with the customer plans. */
	const acts: { [K in Act]: (p: Press<K>, a: Asked) => Promise<ShipReply> } = {
		async hold(p, a) {
			const { on, name } = a.home!.store.state;
			if (on === "off" && p.on === "lane") no(a.say(`${name} 沒有打開 ship。`, `ship is not on in ${name}.`));
			return hold({ ...a, r: { on: p.on, until: p.until } });
		},
		async go(p, a) {
			const asked = { ...a, r: { on: p.on } }, h = a.home!;
			const seen = view(h), stop = p.on === "lane" ? seen.lane.stop : seen.targets.find((t) => t.target === p.on)?.hold;
			if (stop?.since !== p.since) throw new Changed();
			const done = await go(asked);
			return wrote(h, p.press) ? done : no(textOf(done)); // the settings on the base are wrong: only their repair lets it go on
		},
		async allow(p, a) {
			const { store } = a.home!, q = questions(store.state).find((x) => x.id === p.id);
			if (!q) throw new Changed();
			store.append("boss", yesTo(q, a.mark));
			return { ok: true, text: allowed(a, q) };
		},
		plan: async (_p, a) => later(a), answer: async (_p, a) => later(a),
	};
	const allowed = (a: Pick<Asked, "say">, q: Question): string => ((names) => a.say(`好，${names} 從現在起會自動上新的版本。`, `Yes: new versions go to ${names} by themselves from now on.`))(q.asks.map((x) => line(x.name, 80)).join(a.say("、", ", ")));
	const textOf = (r: ShipReply): string => (r.ok ? r.text : no(r.error));
	const presses = createPresses({ file: join(shipDir(d.stateDir), "presses.json"), now: d.now, log: d.log });
	const wrote = (h: Home, press: string) => Object.hasOwn(h.store.state.pressed ?? {}, press);
	async function pressed(p: Press, door: "gui" | "phone"): Promise<Outcome> {
		const lang = d.tell.lang(), say = sayIn(lang), h = homes.get(p.repo), was = [...homes.values()].find((x) => wrote(x, p.press)), on = p.act === "hold" ? pressedOn("hold", p.on, p.until) : p.act === "go" ? pressedOn("go", p.on, p.since) : p.act === "allow" ? pressedOn("allow", p.id) : undefined;
		if (p.repo && !h?.store.state.on) return { error: "not_found", reason: say("沒有這份上線清單。", "There is no such ship list.") };
		const a: Asked = { say, lang, session: "", by: "boss", boss: true, lead: true, cwd: h?.store.state.root ?? "", r: {}, mark: { press: p.press, door }, ...(h ? { home: h } : {}) };
		if (was) return was === h && was.store.state.pressed![p.press]!.on === on ? { text: say("已經照做了。", "It was done already.") } : TAKEN; // its answer is no longer kept, or the server went before it could answer
		if (p.act === "hold" && !endReads(p.until, d.now())) return NO_END;
		try {
			return { text: textOf(await (acts[p.act] as (p: Press, a: Asked) => Promise<ShipReply>)(p, a)) };
		} catch (error) {
			if (error instanceof Changed) return { error: "changed", reason: say("這裡剛剛變了，所以什麼都沒有做。", "It changed meanwhile, so nothing was done.") };
			if (error instanceof Refused) return { error: "refused", reason: error.message };
			d.log("ship-press-failed", { act: p.act, error: (error as Error).message.slice(0, 300) });
			return { error: "unavailable", reason: say("現在做不到，請再試一次。", "It did not work just now. Try again.") };
		}
	}
	/** Where the page shows a repository that ever used ship, the one rule for it: in the list while it is on, and while a join or a stop of it is still open; else among the yards if an app of its own goes by the merge train; else in the list. What is in
	 * the list leaves the yards (`apps`, shippage.ts), so it is in one of them always and never in both. */
	const listed = ({ store: { state: s }, apps }: Home) => s.on === "on" || (s.on !== undefined && (!apps?.trains || Boolean(s.join ?? s.unknown) || Object.keys(s.holds).some((on) => on === "lane" || Object.hasOwn(targetsOf(s), on)) || Object.values(s.targets ?? {}).some((p) => p.tries)));
	/** A view that says what the page has already stays the one the page has: time alone makes no new snapshot. */
	const drawn = (h: Home): ShipView => { const now = view(h), was = h.shown; return (h.shown = was && JSON.stringify({ ...now, readAt: was.readAt }) === JSON.stringify(was) ? was : now); };
	/** A run that the events name: also one whose own record is gone, and its log with it. */
	const named = (s: State, run: string) => Object.values(s.entries).some((e) => e.run === run) || Object.values(s.holds).some((x) => x.run === run || x.under?.run === run) || Object.values(s.targets ?? {}).some((p) => p.failed.some((f) => f.run === run || f.read === run));

	return {
		/** One press of his, once (press.ts). */
		press: async (p: Press, door: "gui" | "phone"): Promise<Outcome> => {
			const out = await presses.once(p, () => turn("all", () => pressed(p, door)));
			d.log("ship-press", { repo: p.repo, act: p.act, door, done: "error" in out ? out.error : "ok" });
			for (const h of homes.values()) void h.lane.look();
			return out;
		},
		/** What he is asked before anything is deployed, of every repository that is on (server/shipcard.ts); undefined where no repository ever used ship. */
		asks: (): (Question & { repo: string; name: string })[] | undefined => (!homes.size ? undefined : [...homes.values()].filter((h) => h.store.state.on === "on").flatMap((h) => questions(h.store.state).map((q) => ({ ...q, repo: h.id, name: h.store.state.name! })))),
		/** His press on a card: a yes to that very question, or a throw where it is no longer asked. */
		allow(repo: string, id: string): void {
			const h = homes.get(repo), q = h && questions(h.store.state).find((x) => x.id === id);
			if (!q) throw new Error(sayIn(d.tell.lang())("這裡剛剛變了，所以什麼都沒有做。", "It changed meanwhile, so nothing was done."));
			h.store.append("boss", yesTo(q));
			void h.lane.look();
		},
		/** What the page shows, from memory. */
		net(): ShipNet | undefined { const repos = [...homes.values()].filter(listed).map(drawn); return repos.length ? { repos } : undefined; },
		/** The apps of the repositories in the list, as the trainboard names them: their trains are in no yard. */
		apps: (): ListedApps[] => [...homes.values()].flatMap((h) => (listed(h) && h.project && h.apps ? [{ project: h.project, ...h.apps }] : [])),
		/** The end of a run's log. `repo` and `run` are looked up among the ids sb gave; a path is made of those alone. */
		log(repo: string, run: string): ShipLog | undefined {
			const h = homes.get(repo), s = h?.store.state, r = s && Object.hasOwn(s.runs, run) ? s.runs[run] : undefined;
			if (!h || !s?.on || !(r ?? named(s, run))) return undefined;
			const lines = logTail(h.store.dir, run);
			return { run, ...(r ? { command: line(r.step, 1000) } : {}), lines: lines ?? [], ...(lines || (r && !r.end) ? {} : { gone: true as const }) };
		},
		async request(r: ShipRequest): Promise<ShipReply> {
			try {
				const a = asked(r), verb = text(r.do) ?? "ready", job = { ready, withdraw, go, verdict, list, on: (x: Asked) => boss(x, "on"), off: (x: Asked) => boss(x, "off"), hold }[verb], own = r.role === "tab" ? (x: Asked) => answered(x, verb) : undefined;
				// What a session's own look asks every 15 seconds (src/shiprows.ts): only the one that has the work now moves a todo.
				if (!own && verb === "todos") return { ok: true, text: "", ...([...homes.values()].some((h) => h.store.state.places > 0) && lineageHead(d.stateDir, a.session) === a.session && Array.isArray(r.held) ? todoMoves([...homes.values()].map((h) => ({ id: h.id, s: h.store.state })), r.held as Held[], a.lang) : { moves: [], rows: [] }) };
				if (!own && !job) return { ok: false, error: `ship: no verb ${line(verb, 40)}` };
				if (!own && verb === "list") return await list(a);
				const done = await turn("all", () => (own ?? job!)(a));
				for (const h of homes.values()) (learn(h), void h.lane.look());
				return done;
			} catch (error) {
				if (error instanceof Refused) return { ok: false, error: error.message };
				d.log("ship-request-failed", { error: (error as Error).message.slice(0, 300) });
				return { ok: false, error: `ship: ${line((error as Error).message, 300)}` };
			}
		},
		/** Every registry's lane looks once; resolves when all have. */
		look: async (): Promise<void> => void (await Promise.all([...homes.values()].map((h) => (learn(h), h.lane.look())))),
		close: (): void => homes.forEach((h) => h.store.close()),
		views: (): ShipView[] => [...homes.values()].filter((h) => h.store.state.on).map(view),
	};
}
export type Ship = ReturnType<typeof createShip>;
