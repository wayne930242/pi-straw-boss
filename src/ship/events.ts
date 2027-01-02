import type { Why } from "../contracts/ship.ts";

// The events of a ship registry (docs/specs/2027-01-01-ship-registry.md, "Events"): what is written, one line each. The state is folded from them (fold.ts) and nothing else is kept. A line this version cannot read stops
// the lane, so a later slice adds its events here and an older sb that meets one stands still instead of guessing.

/** A target of ship.json, its key's names split and `$SHIP_TARGET` replaced (settings.ts). */
export interface Target { name: string; deploy?: string; read?: string; after?: string; ask?: string }
/** What ship.json at the base's tip says, with what sb found where it says nothing. A join keeps the ones it began with. */
export interface Settings { gate: string[]; merge?: string; targets: Record<string, Target> }

export type Tier = "strict" | "normal" | "light";
export interface Owner { session: string; workspace?: string; todo?: { id: number; uid?: string }; device?: string }
/** What only the agent can say of its entry. `needs`: kept as sb found them, see needs.ts. */
export interface Said { undo?: string; alone?: boolean; needs?: string[]; note?: string; urgent?: string }
export type RunKind = "guard" | "gate" | "merge" | "read" | "joiner" | "deploy" | "readback" | "undo" | "deployer";
/** What an agent in a tab of its own works on (tabs.ts); every other kind is a command. */
export type TabKind = Extract<RunKind, "read" | "joiner" | "deployer">;
export type Result = "ok" | "red" | "notnow" | "stopped" | "lost";
export type Level = "P0" | "P1" | "P2" | "P3";
export interface Finding { entry?: string; level: Level; text: string }

/** The one word a joiner or a deployer ends its work with. `head`: on `gate`, where the joiner left the worktree. */
export interface Word { do: string; entry?: string; why?: string; head?: string }
/** The pi session of a tab is named by its run, so no other session passes for it, and a new server finds it again. */
export const tabSession = (r: { kind: RunKind; run: string }): string => `ship-${r.kind}-${r.run}`;
export const shipTab = (session: string | undefined): { kind: TabKind; run: string } | undefined => { const m = /^ship-(read|joiner|deployer)-(r[0-9a-f]{12})$/.exec(session ?? ""); return m ? { kind: m[1] as TabKind, run: m[2]! } : undefined; };
/** The file of its run folder by which the pi in a tab says that it is there; each tool call touches it. */
export const HERE = "here.json";
/** What this pi was started as, where that is a tab of the ship list. */
export const startedAs = (argv: readonly string[] = process.argv): ReturnType<typeof shipTab> => (argv.includes("--session-id") ? shipTab(argv[argv.indexOf("--session-id") + 1]) : undefined);
/** His press on the page that wrote the event (press.ts): its id, and the door he came by, this computer's page or a paired device. Missing for what he typed and for sb's own. */
export interface Pressed { press?: string; door?: "gui" | "phone" }

export interface Bodies {
	/** The first call: it told what will happen, and registered nothing. `root`: the main checkout sb works from. */
	asked: { root: string; name: string; base: string; gate: string[]; targets: string[] };
	on: { why: string; root: string; name: string; base: string; gate: string[]; targets: string[] };
	/** `there`: what waits and lies on the base already, put there by hand. It is no work to send home: the lane takes it for merged. */
	off: { why: string; there?: string[] };
	/** `after`: the entries of its branch whose work this one goes on with (ops.ts). One of them that waits gives it its place: the fold does that, so no crash leaves two. */
	ready: { entry: string; after?: string[]; branch: string; head: string; base: string; title: string; tickets: string[]; owner: Owner; files: number; lines: number; tier: Tier; tierWhy: string; seen: { todo?: string; review?: string; /** The review was of this head; it was repaired since, by so many lines. */ of?: string; lines?: number } } & Said;
	set: { entry: string } & Said;
	/** `other`: not its owner took it off, so he has to hear. */
	gone: { entry: string; other?: true };
	/** What this entry needs came back or was withdrawn: its owner has to hear, once for each. `need`: the one that got off, `name` as it is shown. `off`: that one is merged and stays as it is, as ship is off in this repository. */
	lacks: { entry: string; need: string; name: string; why?: Why; off?: string };
	join: { join: string; version: string; base: string; entries: string[]; settings: Settings };
	/** `base`: the tip it is joined on. `moved`: the base had moved under the round before. */
	round: { join: string; round: number; base: string; head: string; tree: string; entries: string[]; resolved: string[]; moved?: true };
	/** `line`: what it met, where it left with a base that has to be repaired. */
	left: { join: string; why: string; line?: string };
	/** `of`: the entry of a guard step, else the join, or `base` where the base is looked at between two joins. `step`: the command. `on`: the step runs on the base, before anybody is blamed. For a tab `of` is the join, or the run a deployer looks into, and `step` one line on what it is for. For a target's command `of` is the target and `head` the commit it is about. */
	run: { run: string; kind: RunKind; of: string; head: string; step: string; on?: "base" };
	/** `word`: a tab's, but a reader's, which is a `verdict`. `commit`: what a read named, also when it cannot count as live; `said`: its words, where they name none git knows. Both also of a deploy or an undo that did not begin after the read in its turn. `cuts`: the commits on top of its version that the output of a deploy or an undo named, however it ended. */
	end: { run: string; result: Result; exit?: number; line?: string; word?: Word; commit?: string; said?: string; cuts?: string[] };
	verdict: { head: string; ok: boolean; findings: Finding[]; run?: string };
	back: { entry: string; why: Why; run?: string };
	/** The targets on the base are others than those in force: from now on these are. */
	settings: { settings: Settings };
	/** A read-back that differs from the last one. `version`: what the commit stands for. `foreign`: it stands for none. `upto`: the newest live version. `missing`: versions below it that this commit does not contain. `label`: the first tag with that version that is in it. `failed`: it is this version, whose deploy failed there: `upto` stays as it was, and nothing of it is live. */
	running: { target: string; commit: string; version?: string; foreign?: true; failed?: string; upto?: string; missing?: string[]; label?: string };
	/** A deploy or its read-back failed, and what sb did about it is over. `undone`: what runs there again. `run`: the deploy. `read`: its last read-back. */
	failed: { target: string; version: string; why: Why; run: string; read?: string; undone?: string };
	/** It is on the base already and has to be repaired: a reader found it after another tree, or the deployer named it, then with the `target`. `run`: that reader, or the deploy that failed. */
	blame: { entry: string; target?: string; why: Why; run?: string };
	/** His yes to targets, each to this very command and to what it waits for (`after`). `id`: the question he answered on the page. */
	allow: { targets: { target: string; deploy: string; after?: string }[]; id?: string } & Pressed;
	/** `unchecked`: the base's tree is not the one that passed. */
	merged: { version: string; join: string; commit: string; tree: string; entries: string[]; unchecked?: true; noTests?: true; greenAfterRerun?: true };
	hold: { on: string; why: Why; until?: number; run?: string } & Pressed;
	go: { on: string } & Pressed;
	/** Somebody was told of the event `of`, for the entry named where the event has several: until then sb sends it again. */
	told: { of: number; entry?: string; session: string; name: string; as: "owner" | "lead" | "tower" };
}
export type Kind = keyof Bodies;
export type Body = { [K in Kind]: { ev: K } & Bodies[K] }[Kind];
/** `by`: `session:<id>`, `boss` or `sb`. */
export type ShipEvent = { v: 1; n: number; at: number; by: string } & Body;

const KINDS = new Set<string>(["asked", "on", "off", "ready", "set", "gone", "join", "round", "left", "run", "end", "verdict", "back", "lacks", "merged", "settings", "running", "failed", "blame", "allow", "hold", "go", "told"] satisfies Kind[]);
/** What stands in a line this version does not know: it stops the lane and the targets. */
export interface Unknown { unknown: string; n?: number; at?: number }
/** One line of `events.jsonl`. */
export function parse(line: string): ShipEvent | Unknown {
	let e: Partial<ShipEvent> & Record<string, unknown>;
	try { e = JSON.parse(line) as typeof e; } catch { return { unknown: "a line that does not read" }; }
	if (typeof e !== "object" || e === null || !Number.isSafeInteger(e.n) || typeof e.at !== "number") return { unknown: "a line that is no event" };
	const { n, at } = e as { n: number; at: number };
	if (e.v !== 1) return { unknown: `an event of version ${String(e.v).slice(0, 20)}`, n, at };
	return KINDS.has(String(e.ev)) ? (e as unknown as ShipEvent) : { unknown: `an event ${String(e.ev).slice(0, 40)}`, n, at };
}
