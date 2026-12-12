import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { clean } from "./board.ts";
import { checkoutOf, physical } from "./procs/worktree.ts";
import { advanceFork, type Fork, forksDir, forkTargets, readFork } from "./fork.ts";
import { sessionTasks } from "./todoledger.ts";
import { ledgerOfBranch } from "./todo/replay.ts";
import { readRecords } from "./roles.ts";
import { idOfFile } from "./stragglerscan.ts";
import { entryName, topicLine, type Topic } from "./topic.ts";

// The words of a fork (docs/specs/2026-11-30-boss-fork.md): the handoff file sb writes from the moved todos, the request to the tower, the new main's first message, its reminder to import, and the milestone of
// the import. No pi imports: the opener of the sb server words the new main's message too.

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const short = (id: string) => id.slice(0, 8);
const who = (f: Fork) => `main «${clean(f.source.name, 40)}» (session ${f.source.id})`;
/** The ledger's import of the fork's move file, as the new main calls it. */
export const importCall = (f: Pick<Fork, "movePath">) => `todo {"action":"import","path":${JSON.stringify(f.movePath ?? "")},"append":true}`;

/** Remember the source ledger's grant in the fork record. The recipient imports a move file, but a later edit of that file is not a grant. */
export function rememberForkPriority(state: string, session: { getSessionId(): string; getBranch(): readonly unknown[] }, to: string): void {
	const dir = forksDir(state), f = readFork(dir, to), from = session.getSessionId();
	if (!f || (f.origin ?? f.source.id) !== from || f.step === "imported") return;
	const snap = ledgerOfBranch(session.getBranch());
	if (!snap) return;
	const moved = snap.tasks.filter(t => t.status === "deleted" && isObject(t.moved) && t.moved.from === from && t.moved.to === to && isObject(t.metadata) && t.metadata.priority === "urgent");
	if (moved.length) advanceFork(dir, to, f.step, { tasks: f.tasks.map(s => {
		const t = moved.find(t => t.id === s.id && s.uid && t.uid === s.uid);
		return t ? { ...s, metadata: { priority: "urgent", ticket: (t.metadata as Json).ticket } } : s;
	}) });
}
/** The original uid and priority of this session's fork, only for its issued move file. A pool claim is checked separately. */
export function forkPrioritySource(state: string, file: string, to: string): unknown[] | undefined {
	const f = readFork(forksDir(state), to);
	if (!f || f.movePath !== file) return;
	if (!f.moveId || f.step === "imported") return [];
	try {
		const m = JSON.parse(readFileSync(file, "utf8"));
		const from = f.origin ?? f.source.id;
		if (m?.kind !== "todo/move-v1" || m.moveId !== f.moveId || m.from !== from || m.to !== to) return [];
		if (f.tasks.some(t => "metadata" in t)) return f.tasks;
		// A fork already in flight at upgrade has no recorded tiers: only the original move's ledger tombstones can vouch for it.
		const source = readRecords(state).find(r => idOfFile(r.record.file) === from);
		return source ? sessionTasks(source.record.file, from).filter(t => t.status === "deleted" && isObject(t.moved) && t.moved.to === to && t.moved.from === from && t.moved.moveId === f.moveId) : [];
	} catch { return []; }
}

/** A folder as the handoff names it: its checkout, whether that is a linked worktree, and the branch its HEAD names (read from the files git keeps, never by running git); none outside every checkout. */
export function folderFacts(path: string): { root: string; linked: boolean; branch?: string } | undefined {
	const c = checkoutOf(physical(path));
	if (c.kind === "none") return undefined;
	let head = "";
	try { head = readFileSync(join(c.kind === "linked" ? resolve(c.root, c.gitdir) : join(c.root, ".git"), "HEAD"), "utf8").trim(); } catch { /* no HEAD to read */ }
	const branch = head.startsWith("ref: refs/heads/") ? head.slice(16) : /^[0-9a-f]{40}$/.test(head) ? `detached at ${head.slice(0, 12)}` : undefined;
	return { root: c.root, linked: c.kind === "linked", ...(branch ? { branch } : {}) };
}

/** The handoff file: each moved todo with what the new main needs to go on, the folders they name, the replies that moved, and what stayed behind. */
export function forkHandoff(f: Fork, tasks: readonly Json[], topic: Pick<Topic, "name" | "scope" | "repos">): string {
	const line = (label: string, v: unknown) => (typeof v === "string" && v.trim() ? [`- ${label}: ${clean(v, 400)}`] : []);
	const todo = (t: Json) => {
		const meta = isObject(t.metadata) ? t.metadata : {}, ev = Array.isArray(t.evidence) ? (t.evidence as Json[]).at(-1) : undefined, deps = Array.isArray(t.blockedBy) ? (t.blockedBy as number[]) : [];
		return [
			`## #${String(t.id)} «${clean(t.subject, 120)}» (${String(t.status)}${typeof t.uid === "string" ? `, uid ${t.uid}` : ""})`,
			...line("description", t.description), ...line("anchor", t.anchor), ...line("cwd", meta.cwd), ...line("owner", t.owner),
			...(deps.length ? [`- waits on ${deps.map((d) => `#${d}`).join(", ")} of this fork`] : []),
			...(isObject(ev) ? [`- last evidence: ${clean(ev.command, 200)} → ${String(ev.result)}${typeof ev.sha === "string" ? ` at ${ev.sha.slice(0, 12)}` : ""}`] : []),
		].join("\n");
	};
	const folders = [...new Set(forkTargets(tasks, f.source.cwd).map((x) => x.path).concat(f.source.cwd))].flatMap((p) => ((facts) => (facts ? [`- ${p}: ${facts.linked ? "a linked worktree of" : "checkout"} ${entryName(facts.root)}${facts.branch ? `, branch ${facts.branch}` : ""}`] : [`- ${p}: in no git checkout`]))(folderFacts(p)));
	const replies = f.replies.map((r) => `- ${clean(r.from.name ?? r.from.id, 40)} (${r.from.id}), ${new Date(r.at).toISOString()}: «${clean(r.text, 120)}» (message ${r.id}). Answer with ${r.tower ? "call_tower" : `intercom send (to: "${r.from.id}")`} once the work it asks about is done or blocked.`);
	return [
		`# Fork ${f.id}`,
		"",
		`${who(f)} forked these todos to you on ${new Date(f.at).toISOString()}. Why: ${clean(f.why, 200)}`,
		`Topic: ${topicLine({ ...topic, by: "tower" } as Topic)}: ${clean(topic.scope, 160)}`,
		`Import them first: ${importCall(f)}. Their ids change in your list (they append from your next id); each keeps its uid, and the ledger records where it came from.`,
		"",
		...tasks.map(todo).flatMap((t) => [t, ""]),
		"## Folders",
		...folders,
		"",
		"## Replies that moved with the work",
		...(replies.length ? replies : ["- none"]),
		"",
		"## What stayed with the source",
		`Monitors, loops, boss_watch watches and running children stay with ${who(f)}. Work in the folders above as it did; ask it with call_peer when something here is unclear.`,
		"",
	].join("\n");
}

/** The request to the tower (`why=fork fork=<id>` in its header): what moved, the proposal, and the call that opens the main. */
export function forkRequest(f: Fork, own?: Topic): string {
	const moved = f.tasks.map((t) => `#${t.id} «${clean(t.subject, 60)}»`).join(", "), repos = f.topic.repos.map((r) => entryName(r)).join(", ");
	const args = JSON.stringify({ fork: f.id, sender: f.source.id, request: "<this message, verbatim>", topic: f.topic });
	return [
		`sb fork: ${who(f)} splits work off ${own ? `its topic ${topicLine(own)}` : "its work"} into a new main, and moved todos ${moved} into fork ${f.id} for it. Why: ${clean(f.why, 200)}.`,
		`Proposed topic: «${f.topic.name}»: ${f.topic.scope} (repos ${repos}). You decide the topic; it must cover the repos the moved todos work in.`,
		`Open its main: boss_open_main ${args}. Then tell «${clean(f.source.name, 40)}» with tower_reply which main took the work.`,
		`Until its main opens, the todos stay held in its move file ${f.movePath ?? ""}, off «${clean(f.source.name, 40)}»'s list: never tell «${clean(f.source.name, 40)}» to keep or work them. A refused open is opened again once its cause is fixed.`,
	].join("\n");
}
/** What a refused or failed open of fork `f` adds to its error (2026-12-04, the owner gap): the todos are its record's, held in its move file, and the open is the tower's to try again. */
export const forkHeld = (f: Pick<Fork, "id" | "movePath">) =>
	`Meanwhile fork ${short(f.id)}'s todos stay held in its move file ${f.movePath ?? ""}, off its source's list: the source must not work them. Open it again (the same boss_open_main call) once the cause is fixed; tell the source with tower_reply that the fork waits to open, and never tell it to keep or work them.`;

/** The new main's first message, in place of the opener's handoff: the import first, then the handoff file, the replies, and the report. */
export function forkOpenHandoff(workspace: string, f: Fork, request: string, tower: { id: string; name: string }, topicText: string | undefined, handoff: string): string {
	return [
		`Straw Boss: the tower of workspace ${workspace} opened this tab for you: ${who(f)} forked part of its work to a new main, and you are that main.`,
		`First, before anything else: ${importCall(f)}. It brings the ${f.tasks.length} todo${f.tasks.length === 1 ? "" : "s"} it moved to you. If it fails, call_tower (why: blocked) with its error and stop.`,
		`Then read the fork's handoff, which sb wrote from those todos: ${handoff}.${f.replies.length ? ` You owe the ${f.replies.length === 1 ? "reply" : `${f.replies.length} replies`} it lists, which moved with the work.` : ""}`,
		"Do the work, dispatching workers as your main agent prompt describes. When it is done, report the outcome to the sender with call_peer (to: caller) and to the tower with call_tower (why: milestone, reply: false). Then wait; the tower closes this tab after your done report.",
		`Sender: ${clean(f.source.name, 40)} (session id ${f.source.id})`,
		`Tower: ${tower.name} (session id ${tower.id})`,
		...(topicText ? [topicText] : []),
		"Request, verbatim:",
		request,
	].join("\n");
}

/** The reminder at a turn's start of a main that has not imported its fork yet. */
export const forkReminder = (f: Fork, handoff: string) => `sb: you are the main of fork ${f.id} from ${who(f)}, and its ${f.tasks.length} todo${f.tasks.length === 1 ? "" : "s"} are not in your list yet. Import them now: ${importCall(f)}. Then read ${handoff}.`;

/** The milestone of the import: each old id and its new one. No done report: the main works on them now. */
export const forkMilestone = (f: Fork, ids: readonly { from: number; to: number }[]) =>
	`sb fork: imported ${ids.length} todo${ids.length === 1 ? "" : "s"} of fork ${short(f.id)} from ${who(f)}: ${ids.map((m) => `#${m.from}→#${m.to}`).join(", ")}; topic «${f.topic.name}». No done report: this main works on them now.`;

/** The call that picks up fork `f` (its record's own topic and why, which a pickup keeps). */
export const pickCall = (f: Fork) => `boss_fork ${JSON.stringify({ ids: f.ids, topic: f.topic, why: f.why })}`;
/** A fork a successor took over: its id, its todos with their ids in the list they moved from, and the call that picks it up. */
const taken = (f: Fork) => `fork ${f.id} (todos ${f.tasks.map((t) => `#${t.id} «${clean(t.subject, 60)}»`).join(", ")} of session ${f.origin ?? f.source.id})${f.step === "asked" ? ", which the tower was asked to open" : ""}: ${pickCall(f)}`;
/** The notice the old main sends its successor once it took the handoff: the forks that are its own now, and how to pick each up. */
export const forkTaken = (from: { name: string; id: string }, forks: readonly Fork[]) =>
	`sb fork: main «${clean(from.name, 40)}» (session ${from.id}) handed you ${forks.length === 1 ? "a fork" : `${forks.length} forks`} with its handover; each one's todos wait for a main the tower opens. ${forks.map(taken).join("; ")}. Call each boss_fork now: sb asks the tower and reminds you at each turn until the tower opened its main.`;
/** The reminder at a source's turn while a fork of its own waits for its main: the todos are held in the move file, not its to work. */
export const forkWaiting = (forks: readonly Fork[]) =>
	`sb: ${forks.map((f) => `fork ${f.id} (todos ${f.tasks.map((t) => `#${t.id} «${clean(t.subject, 60)}»`).join(", ")}) waits for the tower to open its main; its todos are held in its move file ${f.movePath ?? ""}`).join("; ")}. They are off your list: do not work them or take them back. The tower opens ${forks.length === 1 ? "it" : "each"}; if it told you it could not, call boss_fork with the same ids to ask again. This reminder ends once ${forks.length === 1 ? "its main is" : "each one's main is"} opened.`;
/** The reminder at a successor's turn while a fork it took over has no main yet. */
export const forkTakenReminder = (forks: readonly Fork[]) =>
	`sb: ${forks.length === 1 ? "a fork" : `${forks.length} forks`} you took over at your handover ${forks.length === 1 ? "has" : "have"} no main yet: ${forks.map(taken).join("; ")}. Call boss_fork with those ids to ask the tower (again); this reminder ends once the tower opened its main.`;
