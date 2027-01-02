import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadModelConfig, resolveModelDefault } from "@weihung1017/maestro/core/config/model-config";
import { writeJson } from "../capacity.ts";
import { type HerdrRun, HerdrError, type Pane, panes, type Sleep, tabs } from "../herdr.ts";
import { MAIN_WAIT_MS } from "../openlimits.ts";
import { under } from "../procs/paths.ts";
import type { Began } from "../procs/proc.ts";
import { physical } from "../procs/worktree.ts";
import { alive } from "../remote.ts";
import { incomplete } from "../sbcore/facts.ts";
import { newMainTab } from "../sbcore/newmain.ts";
import { awakeStep, type Stamp } from "../server/awake.ts";
import { servingWorkspaces } from "../server/opentower.ts";
import { packageRoot } from "../server/version.ts";
import { sameNow } from "../startof.ts";
import { herdrOperations } from "../terminal/herdr.ts";
import { trustDir } from "../trust/files.ts";
import { assertSettingsSafe } from "../trust/settings.ts";
import { waitPastTrust } from "../trust/wait.ts";
import { briefOf } from "./brief.ts";
import { type Body, HERE, tabSession, type TabKind, type Word } from "./events.ts";
import { isTab, openTabs, type Run, type State, type Verdict } from "./fold.ts";
import { checkoutAt } from "./git.ts";
import type { Part, PartDeps } from "./parts.ts";
import { runDir, type Store } from "./store.ts";

// The reader, the joiner and the deployer (docs/specs/2027-01-01-ship-registry.md, "The three short tabs"): each an agent in a tab of its own, for one run. A `run` of these kinds is the wish for one; this part opens the tab, sees that it
// lives, starts a second one where the first broke off, and closes it once the run has ended, whoever ended it. So a slice asks with `askFor` and reads what came of it with `cameOf`, from the events alone.

type TabRun = Run & { kind: TabKind };
/** One thing asked of an agent: the same four again are the same question. */
export type Ask = Pick<Run, "of" | "head" | "step"> & { kind: TabKind };
export const askFor = ({ kind, of, head, step }: Ask): Body => ({ ev: "run", run: `r${randomBytes(6).toString("hex")}`, kind, of, head, step });
/** What an agent answered: a reader's verdict, or the word of the other two. */
export interface Answer { run: string; verdict?: Verdict; word?: Word }
const asked = (s: State, a: Ask): Run[] => Object.values(s.runs).filter((r) => r.kind === a.kind && r.of === a.of && r.head === a.head && r.step === a.step);
/** Nothing where nobody was asked yet, or the tab was ended for a reason that is over. `nobody`: two in a row broke off, so the way without a model. */
export function cameOf(s: State, a: Ask): Answer | "working" | "nobody" | undefined {
	const all = asked(s, a), r = all.at(-1), before = all.at(-2);
	if (!r || r.end?.result === "stopped") return undefined;
	if (!r.end || (r.end.result === "lost" && before?.end?.result !== "lost")) return "working"; // after the first that broke off comes one more
	const verdict = s.verdicts.findLast((v) => v.run === r.run);
	return r.end.result === "ok" ? { run: r.run, ...(verdict ? { verdict } : {}), ...(r.end.word ? { word: r.end.word } : {}) } : "nobody";
}

export interface TabHost {
	/** `straw-boss` in the agent folder, beside its settings. */ stateDir: string;
	/** `~/.herdr/worktrees`. */ worktrees: string;
	run: HerdrRun; sleep: Sleep; mono?(): number;
	/** Where the role files are, if not in this package: those only such a tab is started as in `tabs`, which the role pack (rolepack.ts) does not hand out. */ roles?: string;
	/** How many tabs there are now, of all registries. */ seated(): number;
	log(event: string, facts: Record<string, string | number | boolean>): void;
}
/** At most so many on a computer; the others wait for a place. */
export const TABS = 3, QUIET_MS = 30 * 60_000, /** A target waits for its deployer, so that one ends after this long in all, however busy it is. */ DEPLOYER_MS = 3600_000;
const LOOK_MS = 60_000, ROLE: Record<TabKind, string> = { read: "reviewer", joiner: "joiner", deployer: "deployer" }, NAME: Record<TabKind, string> = { read: "reader", joiner: "joiner", deployer: "deployer" };
/** `tab.json`: this server means to open a tab, or did, and has not closed it. `here.json`: the pi in it is there, touched at each tool call (src/shiptool.ts). */
interface Seat { pane?: string }
export const SEAT = "tab.json";
const json = <T>(file: string): T | undefined => { try { return JSON.parse(readFileSync(file, "utf8")) as T; } catch { return undefined; } };
/** The runs of a registry that have a tab. */
const seats = (store: Store): TabRun[] => Object.values(store.state.runs).filter(isTab).filter((r) => existsSync(join(runDir(store.dir, r.run), SEAT)));
/** One that cannot be closed holds its place for a while only: nothing waits for it for ever. */
const holds = (r: TabRun, now: number): boolean => !r.end || now - r.end.at < QUIET_MS;
export const seated = (store: Store, now: number): number => seats(store).filter((r) => holds(r, now)).length;

/** Whether a joiner may still write in the ship worktree: no command starts there meanwhile. */
export const joinerThere = (store: Store, now: number): boolean => seats(store).some((r) => r.kind === "joiner" && holds(r, now));

export function createTabs(d: PartDeps): Part {
	const { store, tabs: host } = d, terminal = herdrOperations(host.run), at = (r: Run, file: string) => join(runDir(store.dir, r.run), file);
	const seatOf = (r: Run) => json<Seat>(at(r, SEAT)), hereOf = (r: Run) => json<{ pid: number } & Began>(at(r, HERE)), keep = (r: Run, pane?: string) => { if (!store.closed) writeJson(runDir(store.dir, r.run), SEAT, (pane ? { pane } : {}) satisfies Seat); };
	/** A reader has a folder of its own: the lane puts the base into `ship` to see whether it is red too, while somebody reads. A deployer looks into a `deploy` run, whose `of` is the target. */
	const dirOf = (r: Run) => join(host.worktrees, d.id, r.kind === "read" ? "read" : r.kind === "joiner" ? "ship" : `deploy-${store.state.runs[r.of]?.of}`);
	const labelOf = (r: TabRun) => [NAME[r.kind], store.state.join?.id === r.of ? store.state.join.version : ""].filter(Boolean).join(" ");
	/** Those this server opens, waits for or closes now, and since when the others call no tool and are there at all. */
	const busy = new Set<string>(), quiet = new Map<string, { mark: number; ms: number; total: number; last: Stamp }>();

	// ---- opening
	function modelOf(r: TabRun): string | undefined {
		const config = loadModelConfig(join(dirname(host.stateDir), "herdr-agents")), first = resolveModelDefault(ROLE[r.kind], undefined, config), list = config.tasks?.review ?? [];
		return r.kind === "read" && asked(store.state, r).at(-2)?.end?.result === "lost" ? list[list.indexOf(first ?? "") + 1] ?? list.find((m) => m !== first) ?? first : first;
	}
	/** Pi asks about each folder by its path, so a worktree elsewhere is not covered by the yes its repository has: that yes is handed on. Without one pi asks, and the boss answers. */
	function trusted(root: string): boolean {
		const known = json<Record<string, unknown>>(join(dirname(host.stateDir), "trust.json")) ?? {};
		for (let dir = physical(root); ; dir = dirname(dir)) if (typeof known[dir] === "boolean" || dir === dirname(dir)) return known[dir] === true;
	}
	/** One after another, so two tabs never make a workspace each. */
	let place: Promise<string> = Promise.resolve("");
	const find = async () => (await servingWorkspaces(host.run, store.state.root!))[0] ?? (await terminal.createWorkspace(store.state.root!, d.name)).workspace;
	async function open(r: TabRun): Promise<void> {
		const root = store.state.root!, dir = dirOf(r), name = tabSession(r), role = ROLE[r.kind], file = readFileSync(join(host.roles ?? join(packageRoot(), "roles"), r.kind === "read" ? "" : "tabs", `${role}.md`), "utf8"), head = /^---\n([\s\S]*?)\n---\n/.exec(file), model = modelOf(r);
		if (r.kind !== "deployer") await checkoutAt(root, dir, r.head); // a second one finds nothing of what the first left half done
		await assertSettingsSafe([dir]);
		writeFileSync(at(r, "role.md"), file.slice(head?.[0].length ?? 0), { mode: 0o600 });
		writeFileSync(at(r, "brief.md"), await briefOf(store.state, r, { name: d.name, zh: d.lang() === "zh", log: (run) => join(runDir(store.dir, run), "out.log") }), { mode: 0o600 });
		const workspace = await (place = place.then(find, find)), tools = /^tools:\s*(.+)$/m.exec(head?.[1] ?? "")?.[1]!.replace(/\s/g, "");
		if (store.closed || store.state.runs[r.run]?.end) return;
		const tab = await newMainTab(host.run, workspace, dir, labelOf(r), host.stateDir, `ship-${role}`, [`SB_SHIP_TAB=${runDir(store.dir, r.run)}`]);
		if (store.closed) return void await terminal.closePane(tab.paneId); // the next server opens its own
		keep(r, tab.paneId);
		const args = ["--session-id", name, "--name", `ship · ${labelOf(r)}`, ...(tools ? ["--tools", tools] : []), "--append-system-prompt", at(r, "role.md"), ...(model ? ["--model", model] : []), ...(trusted(root) ? ["--approve"] : []), `@${at(r, "brief.md")}`, "This is your task."];
		await tab.start(host.sleep, name, args, {}, (pane) => keep(r, pane)).catch((error) => { if (!hereOf(r) && !(error instanceof HerdrError && error.code === "open_unknown")) throw error; }); // it may be there all the same: its pi says so
		await arrive(r);
	}
	/** Until its pi says it is there. The time pi's trust question is open does not count, as with a new main. */
	async function arrive(r: TabRun): Promise<void> {
		const there = await waitPastTrust(host.sleep, () => store.closed || store.state.runs[r.run]?.end !== undefined || hereOf(r) !== undefined, MAIN_WAIT_MS, 500, { dir: trustDir(host.stateDir), pane: seatOf(r)?.pane ?? "" });
		if (!there) throw new Error(`its pi did not start within ${MAIN_WAIT_MS / 1000} s`);
	}
	/** A server was killed between the tab and its note of it: that tab has no pi yet. It goes, and the run gets a new one. */
	async function again(r: TabRun): Promise<void> {
		const all = (await panes(host.run)).filter((p) => p.workspace_id && ours(p, r));
		for (const ws of new Set(all.map((p) => p.workspace_id!))) for (const t of await tabs(host.run, ws)) if (t.label === labelOf(r)) for (const p of all) if (p.tab_id === t.tab_id) await terminal.closePane(p.pane_id);
		await open(r);
	}

	// ---- living and ending
	const ours = (p: Pane, r: Run) => p.cwd === undefined || under(physical(p.cwd), physical(dirOf(r)));
	/** Its pane, by its session where that is known: a tab the boss moved has another id. An id alone may be somebody else's by now. */
	const paneOf = (all: readonly Pane[], r: Run, seat: Seat | undefined) => all.find((p) => p.agent_session?.value.includes(tabSession(r))) ?? all.find((p) => p.pane_id === seat?.pane && ours(p, r));
	/** Why a tab is over that said nothing. What cannot be known is no reason. */
	async function over(r: TabRun, seat: Seat): Promise<string | undefined> {
		const here = hereOf(r)!;
		if (!alive(here.pid) || sameNow(here) === false) return "its pi is gone";
		const all = await panes(host.run).catch(() => undefined);
		if (all && !incomplete(all) && !paneOf(all, r, seat)) return "its tab is gone";
		const mark = statSync(at(r, HERE)).mtimeMs, last = { wall: d.now(), mono: (host.mono ?? (() => performance.now()))() }, was = quiet.get(r.run), step = was ? awakeStep(was.last, last, LOOK_MS) : 0, ms = was?.mark === mark ? was.ms + step : 0, total = (was?.total ?? 0) + step;
		quiet.set(r.run, { mark, ms, total, last });
		if (r.kind === "deployer" && total >= DEPLOYER_MS) return `it gave no answer within ${DEPLOYER_MS / 60_000} minutes`;
		return ms >= QUIET_MS ? `no tool call for ${QUIET_MS / 60_000} minutes` : undefined;
	}
	const lost = (r: TabRun, why: string): void => { if (!store.closed && !store.state.runs[r.run]?.end) store.append("sb", { ev: "end", run: r.run, result: "lost", line: why.length > 300 ? `${why.slice(0, 120)} … ${why.slice(-177)}` : why }); }; // a command's error has its cause at the end
	async function close(r: TabRun): Promise<void> {
		const seat = seatOf(r), all = await panes(host.run), pane = paneOf(all, r, seat);
		if (pane) await terminal.closePane(pane.pane_id);
		else if (incomplete(all)) throw new Error("core does not say whether it is there");
		rmSync(at(r, SEAT), { force: true });
		quiet.delete(r.run);
	}
	/** A job takes its time, and the lane does not wait for it. What does not close, and what cannot be written down, is tried again at the next minute's look. */
	async function behind(r: TabRun, job: (r: TabRun) => Promise<void>, failed: (why: string) => void): Promise<void> {
		let soon = true;
		busy.add(r.run);
		try { await job(r).catch((error: Error) => { soon = false; failed(error.message); soon = job !== close; }); } catch (error) { host.log("ship-tab-failed", { repo: d.id, run: r.run, error: (error as Error).message.slice(0, 300) }); }
		busy.delete(r.run);
		if (soon && !store.closed) d.look();
	}
	/** A reader is for the newest round. A joiner is for what the newest round, or the one that is being made, needs: one that was asked before the last round, or before another joiner, works for nothing. */
	const wanted = (s: State, r: TabRun) => r.kind === "deployer" || (s.join?.id === r.of && (r.kind === "read" ? s.join.rounds.at(-1)?.head === r.head : r.n > (s.join.rounds.at(-1)?.n ?? 0) && Object.values(s.runs).findLast((x) => x.kind === "joiner") === r));
	return {
		async tick(state, now) {
			for (const r of seats(store)) if (r.end && !busy.has(r.run)) void behind(r, close, (why) => host.log("ship-tab-open", { repo: d.id, run: r.run, error: why.slice(0, 300) }));
			const broken = Object.values(state.runs).filter(isTab).filter((r) => r.end?.result === "lost" && asked(state, r).at(-1) === r && cameOf(state, r) === "working" && wanted(state, r));
			if (broken.length) { store.append("sb", ...broken.map(askFor)); d.look(); }
			for (const r of openTabs(state)) {
				if (busy.has(r.run)) continue;
				const seat = seatOf(r), end = state.verdicts.some((v) => v.run === r.run) ? "ok" : wanted(state, r) ? undefined : "stopped"; // `ok`: a crash cut off the second line of the two
				if (end) { store.append("sb", { ev: "end", run: r.run, result: end }); d.look(); continue; }
				const opening = (why: string) => lost(r, `it did not open: ${why}`);
				if (!seat) {
					if (host.seated() >= TABS || seats(store).some((x) => holds(x, now) && dirOf(x) === dirOf(r))) continue; // two never work in one folder
					keep(r);
					void behind(r, open, opening);
				} else if (!seat.pane) void behind(r, again, opening);
				else if (!hereOf(r)) void behind(r, arrive, opening);
				else { const why = await over(r, seat); if (why) (lost(r, why), d.look()); }
			}
		},
	};
}
