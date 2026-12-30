import { Type } from "typebox";
import { safeSession } from "./board.ts";
import type { Kit } from "./state.ts";
import { snapshotOfBranch } from "./todo.ts";
import { deriveTopic, followName, narrowTopic, pathsIn, readTopic, revOf, type Topic, TopicConflict, topicLine, type TopicInput, topicsDir, writeTopic } from "./topic.ts";
import { topicRequest } from "./topiccalls.ts";
// A main's own side of its topic (docs/specs/2026-11-30-topic-mains.md): the topic sb holds it to (the tower's record, a proposal, or the one sb derives once for a main that has none), `boss_topic` to show, reword
// or narrow it, and a promotion's proposal. Only the tower widens one (topictower.ts).

export const BOSS_TOPIC_DESCRIPTION =
	"Your topic: the name, one-line scope, and repos or app folders this main covers. Workers, worktrees and todos outside it proceed with a notice. Ask the tower to confirm provisional topics. No arguments shows it. name or scope rewords it; repos narrows it to entries it already covers. " +
	"Only the tower widens a topic: ask it to confirm or widen yours with call_tower why blocked; use why route only to hand off work.";
/** The three parts of a topic; their limits (40, 160, 8 entries) are the code's to check and word (topic.ts). */
export const topicParameter = () => Type.Object({
	name: Type.Optional(Type.String()),
	scope: Type.Optional(Type.String()),
	repos: Type.Optional(Type.Array(Type.String(), { description: "Paths or repo names (name/app)." })),
});

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
/** The paths the open todos already target: each open task's anchor and `metadata.cwd` (the migration keeps them in a derived topic). */
export function todoPaths(entries: readonly unknown[], cwd: string): string[] {
	const snap = snapshotOfBranch(entries), tasks = isObject(snap) && Array.isArray(snap.tasks) ? snap.tasks : [];
	return tasks.filter((t): t is Json => isObject(t) && t.status !== "completed" && t.status !== "deleted").flatMap((t) => [
		...(typeof t.anchor === "string" ? pathsIn(t.anchor, cwd) : []),
		...(isObject(t.metadata) && typeof t.metadata.cwd === "string" ? pathsIn(`cd ${JSON.stringify(t.metadata.cwd)}`, cwd) : []),
	]);
}

export interface Topics {
	/** The topic of this main now, derived when it has none and under its name of now while it is a derived one; none for a session that is no main. */
	current(cwd?: string): Topic | undefined;
	/** Hands this main's topic to its successor (`boss_handover`): the same record, its scope, repos, `by` and tower kept, under the successor's session id. */
	inherit(to: string, switchModel?:string): Topic | undefined;
	/** A promotion's topic: a proposal, which never replaces the tower's record. */
	propose(input: TopicInput, cwd?: string): Topic | undefined;
	addTool(): void;
}

/**
 * `holds`: whether this session holds a topic now (panefull.ts, with topic.ts `holdsTopic`): a tab's main that is no integrator, no train, no tower, and not a tower run. `settle` runs first at a turn's start: the
 * kind's migration by name (mainduty.ts), so an `integ <project>` main is an integrator before anything is derived for it.
 */
export function createTopics(kit: Kit, holds: () => boolean, settle: () => void = () => {}): Topics {
	const { pi, cfg, s, me, guiDir } = kit, dir = topicsDir(guiDir);
	let cwdNow: string | undefined, registered = false;
	const cwdOf = (cwd?: string) => cwd ?? cwdNow ?? cfg.cwd();
	const isMain = holds;
	const current = (cwd?: string): Topic | undefined => {
		if (!isMain() || !me()) return undefined;
		const found = readTopic(dir, me());
		if (found) return followName(dir, found, pi.getSessionName() || s.ownName);
		const at = cwdOf(cwd);
		// The migration: a main of an older sb, or one promoted with no topic, gets one derived once, with the repositories it works in already; a tower's record that lands meanwhile stands (exclusive write).
		const derived = deriveTopic({ session: me(), name: pi.getSessionName() || s.ownName, tab: s.info.tab, cwd: at, paths: todoPaths(s.branch(), at), now: cfg.now() });
		try { return writeTopic(dir, derived, { exclusive: true }); } catch { return derived; }
	};
	// The derivation runs where the main works: at the start of each of its turns, so the board shows a provisional topic before any gate asks.
	// boss_topic is registered at the join with the other net tools and active only while the session is a main (as sb_ward, wardtool.ts).
	pi.on("before_agent_start", (_event, ctx) => {
		cwdNow = (ctx as { cwd?: string } | undefined)?.cwd ?? cwdNow;
		settle();
		if (isMain()) current();
		if (!registered) return;
		const active = pi.getActiveTools(), want = isMain() ? [...new Set([...active, "boss_topic"])] : active.filter((name) => name !== "boss_topic");
		if (want.length !== active.length) pi.setActiveTools(want);
	});
	// A session gets its first name a second or two into its first turn, after the topic was derived.
	pi.on("session_info_changed", () => { if (isMain() && readTopic(dir, me())) current(); });
	return {
		current,
		inherit(to, switchModel) {
			const now = current();
			// A session id no file can be named for holds no topic file at all (its own derivation stays in memory): nothing to hand over. Any other failure throws, which stops the handover.
			return now && to !== me() && safeSession(to) ? writeTopic(dir, { ...now, session: to, ...(switchModel && {pick:{by:'given',model:switchModel}}) }) : undefined;
		},
		propose(input, cwd) {
			if (!isMain() || !me()) return undefined;
			const now = readTopic(dir, me());
			if (now?.by === "tower") return now;
			const base = deriveTopic({ session: me(), name: pi.getSessionName() || s.ownName, tab: s.info.tab, cwd: cwdOf(cwd), now: cfg.now() });
			// The version it read: a tower's record that lands meanwhile stands, and the proposal gives way to it.
			try { return writeTopic(dir, { ...base, name: (input.name as string | undefined) ?? base.name, scope: (input.scope as string | undefined) ?? "proposed at the promotion", repos: (input.repos as string[] | undefined) ?? base.repos, by: "proposed" }, { expect: revOf(now) }); }
			catch (error) { if (error instanceof TopicConflict) return readTopic(dir, me()); throw error; }
		},
		addTool() {
			if (registered) return;
			registered = true;
			pi.registerTool({
				name: "boss_topic", label: "boss_topic", description: BOSS_TOPIC_DESCRIPTION, parameters: topicParameter(), defaultActive: false,
				execute: async (_id, params, _signal, _update, ctx) => {
					if (!isMain()) throw new Error("Only a tab's main has a topic; an integrator (its remit is its project's merge train), a chatter, a train, or a tower does not");
					const now = current(ctx?.cwd)!;
					const text = (t: Topic) => `${topicLine(t)}: ${t.scope}`;
					if (params.name === undefined && params.scope === undefined && params.repos === undefined) return { content: [{ type: "text", text: `Your topic: ${text(now)}${now.by === "tower" ? "" : ". The tower records a provisional topic when it routes you work; ask it with call_tower why blocked to confirm or widen it."}` }], details: now };
					const out = narrowTopic(now, params, cfg.now());
					if ("widens" in out) throw new Error(`Only the tower widens a topic, and ${out.widens.join(", ")} is outside yours. Ask it: ${topicRequest(`widen my topic to take ${out.widens.join(", ")}: <why>`)}`);
					const written = writeTopic(dir, out.topic, { expect: revOf(now) }); // refused when the tower wrote meanwhile: read it again
					return { content: [{ type: "text", text: `Your topic is now ${text(written)}.` }], details: written };
				},
			});
		},
	};
}
