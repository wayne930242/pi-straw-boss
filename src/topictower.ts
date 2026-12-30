import type { Pane, Session } from "./herdr.ts";
import { nameOf, netMembers } from "./reach.ts";
import { checkEntry, checkTopic, deriveTopic, holdsTopic, named, readTopic, revOf, type Topic, topicLine, type TopicInput, writeTopic } from "./topic.ts";
import { checkText } from "./board.ts";
import { replacement } from "./topicreplacement.ts";
// The tower's records of topics (docs/specs/2026-11-30-topic-mains.md; the boss, relayed 2026-11-29: "the tower decides topics … only the tower may widen one"): `tower_topic` sets, confirms or widens the topic of a main
// of its workspace, and `boss_open_main` records the topic of the main it opens. A pi tower and a tower run of the sb server share this body. No pi imports.

export const TOWER_TOPIC_DESCRIPTION =
	"Record a main's topic (its name, one-line scope, and the repos or app folders it owns), which sb holds it to: confirm a provisional one, reword it, or widen it when you route it new work or it asks. " +
	"repos replaces the full list; name omitted entries in removeRepos. Give old entries verbatim or by their unique displayed name. Put annotations in scope. Tell the main with your reply.";

export interface TowerTopicArgs { main: string; name?: string; scope?: string; repos?: string[]; removeRepos?: string[]; why: string }
export interface TowerTopicEnv { dir: string; net: { sessions: Session[]; ps: Pane[] }; workspace: string; tower: string; now: number; event?: { id: string; from?: string }; cwdOf?(session: Session): string | undefined }

/** One live main of the tower's workspace by session id, an id prefix of 8 or more, or its name (any case); anything else is refused with the mains it could be. */
export function mainOf(env: Pick<TowerTopicEnv, "net" | "workspace">, query: string): Session {
	const here = netMembers(env.net.sessions, env.net.ps).filter((m) => m.role === "main" && m.workspace.id === env.workspace), mains = here.filter(holdsTopic).map((m) => m.s);
	const q = query.trim(), low = q.toLowerCase();
	const integ = here.find((m) => !holdsTopic(m) && (m.s.id === q || (q.length >= 8 && m.s.id.startsWith(q)) || nameOf(m.s).toLowerCase() === low));
	if (integ) throw new Error(`${nameOf(integ.s)} (${integ.s.id.slice(0, 8)}) is an integrator: its remit is its project's merge train, and it has no topic`);
	const found = mains.filter((s) => s.id === q).length ? mains.filter((s) => s.id === q) : q.length >= 8 && mains.some((s) => s.id.startsWith(q)) ? mains.filter((s) => s.id.startsWith(q)) : mains.filter((s) => nameOf(s).toLowerCase() === low);
	if (found.length === 1) return found[0]!;
	const list = mains.map((s) => `${nameOf(s)} (${s.id.slice(0, 8)})`).join(", ") || "none";
	throw new Error(`${found.length ? "Several mains of this workspace match" : "No main of this workspace matches"} ${JSON.stringify(q)}; its mains: ${list}`);
}

/** `tower_topic`: what is given replaces the part it names, the rest stays (a main with no topic yet is derived from its folder first); the record is the tower's. */
export function towerTopic(env: TowerTopicEnv, args: TowerTopicArgs): { text: string; details: Topic & { widened: string[] } } {
	const why = checkText("why", args.why, 200), main = mainOf(env, String(args.main ?? ""));
	const cwd = env.cwdOf?.(main) ?? env.net.ps.find((p) => p.pane_id === main.herdrLocation?.paneId)?.cwd;
	const read = readTopic(env.dir, main.id), before = read ? named(read, nameOf(main)) : (cwd ? deriveTopic({ session: main.id, name: nameOf(main), cwd, now: env.now }) : undefined);
	const input: TopicInput = { name: args.name ?? before?.name ?? nameOf(main), scope: args.scope ?? before?.scope, repos: args.repos === undefined && args.removeRepos === undefined ? before?.repos : replacement(read?.repos ?? [], args.repos, args.removeRepos) };
	if (input.scope === undefined || input.repos === undefined) throw new Error(`${nameOf(main)} has no topic yet and sb cannot see its folder: give scope and repos`);
	const parts = checkTopic(input), widened = before ? parts.repos.filter((r) => !before.repos.includes(r)) : parts.repos;
	// The version it read (F009): a main's narrowing or another tower call meanwhile refuses this one, which the tower makes again on what is there now.
	const topic = writeTopic(env.dir, { v: 1, session: main.id, ...parts, by: "tower", at: env.now, tower: env.tower, why }, { expect: revOf(read), source: { workspace: env.workspace, ...(env.event ? { event: env.event } : {}) } });
	const verb = !before || before.by !== "tower" ? "Recorded" : widened.length ? "Widened" : "Changed";
	return { text: `${verb} the topic of ${nameOf(main)} (${main.id.slice(0, 8)}): ${topicLine(topic)}. sb holds it to this topic from its next tool call; tell it with your reply.`, details: { ...topic, widened } };
}

/**
 * The topic `boss_open_main` records for the main it opened: the one the call gives, else the tab label (or the workspace's) as the name and the folder the main opens in as its one repo. The handoff names it.
 * Never for a train, an integrator, or a worker of a teammate's device: those keep their own rules.
 */
export function openTopicParts({ given = {}, label, cwd }: { given?: TopicInput; label: string; cwd: string }) {
	const derived = deriveTopic({ session: "", name: label, cwd, now: 0 });
	return checkTopic({ name: given.name ?? derived.name, scope: given.scope ?? `the request ${label} was opened for`, repos: given.repos ?? derived.repos });
}
export function openedTopic(o: { dir: string; session: string; given?: TopicInput; label: string; cwd: string; tower: string; now: number; pick: NonNullable<Topic["pick"]> }): Topic {
	return writeTopic(o.dir, { v: 1, session: o.session, ...openTopicParts(o), by: "tower", at: o.now, tower: o.tower, why: "opened by the tower", pick: o.pick });
}
/** The handoff's topic line. */
export const topicHandoff = (t: Topic) => `Topic (recorded by the tower; sb flags work outside it without blocking it, and boss_topic narrows it): ${topicLine(t)}: ${t.scope}`;
/** A handoff with its topic line before the verbatim request, so the request stays last. */
export const withTopic = (text: string, topic: Topic | undefined, model?: string) => text.replace("\nRequest, verbatim:\n", marker => [topic && topicHandoff(topic), model].filter(Boolean).map(line => `\n${line}`).join("") + marker);
/** What is wrong with the topic a caller gives the opener (opener.ts), checked before anything opens: a main's only, each part it names within its limits. */
export function topicProblem(topic: TopicInput, role: string | undefined): string | undefined {
	try {
		if (role !== undefined) throw new Error(`topic is a main's: a ${role} keeps its own remit`);
		if (topic.name !== undefined) checkText("topic name", topic.name, 40);
		if (topic.scope !== undefined) checkText("topic scope", topic.scope, 160);
		if (topic.repos !== undefined && (!Array.isArray(topic.repos) || !topic.repos.length || topic.repos.length > 8)) throw new Error("topic repos has to be a list of 1 to 8 entries");
		if (Array.isArray(topic.repos)) topic.repos.forEach((r, i) => checkEntry(r, i + 1));
	} catch (error) {
		return (error as Error).message;
	}
}
