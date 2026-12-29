import { inCore } from "./sbcore/ids.ts";
import { statSync } from "node:fs";
import { advanceFork, type Fork, forksDir, handoffPath, readFork, stepAt, uncovered } from "./fork.ts";
import { claimHeld, forkClaim, forkPresence, originalMove, sameClaim, sameFork } from "./forkproof.ts";
import { forkOpenHandoff } from "./forktext.ts";
import { panes, type Session } from "./herdr.ts";
import type { OpenerEnv } from "./opener.ts";
import { MAIN_WAIT_MS, OpenLimitError } from "./openlimits.ts";
import { checkTopic, type Topic, type TopicInput } from "./topic.ts";
import { topicHandoff } from "./topictower.ts";
import { waitPastTrust } from "./trust/wait.ts";

/** Before opening, match the sender and original move, then check coverage of the whole batch. */
export function forkPlan(stateDir: string | undefined, id: string, sender: string, given: TopicInput | undefined): { fork: Fork; topic: TopicInput } | { refusal: string } {
	const fork = stateDir ? readFork(forksDir(stateDir), id) : undefined;
	if (!fork) return { refusal: `No fork ${JSON.stringify(id).slice(0, 80)} is recorded on this computer: open it with the fork id its sb request names` };
	if (fork.source.id !== sender) return { refusal: `fork ${id.slice(0, 8)} belongs to main ${fork.source.name} (session ${fork.source.id}): give it as the sender` };
	if (fork.step === "imported") return { refusal: `fork ${id.slice(0, 8)} is done: main ${id} imported its todos` };
	if (stepAt(fork.step) < stepAt("moved") || !fork.movePath) return { refusal: `fork ${id.slice(0, 8)} has not moved its todos yet: its main calls boss_fork again` };
	let isDir = false;
	try { isDir = statSync(fork.source.cwd).isDirectory(); } catch { /* gone */ }
	if (!isDir) return { refusal: `the folder of fork ${id.slice(0, 8)} (${fork.source.cwd}) is gone, so its main has nowhere to open` };
	try {
		const tasks = originalMove(fork), topic = given ?? fork.topic;
		const parts = checkTopic({ name: topic.name ?? fork.topic.name, scope: topic.scope ?? fork.topic.scope, repos: topic.repos ?? fork.topic.repos }), miss = uncovered(parts, tasks, fork.source.cwd);
		if (miss) return { refusal: `The topic «${parts.name}» does not cover ${miss}, which fork ${id.slice(0, 8)} moves: a fork must cover its moved todos. Give a topic whose repos cover them` };
		return { fork, topic: parts };
	} catch (error) { return { refusal: (error as Error).message }; }
}

/** A tower queue serializes only its own calls. Claim the reserved id on disk before looking for a live main, across queues and processes. */
export async function claimOpen(env: OpenerEnv, f: Fork, turn: { end?: () => void }) {
	const dir = forksDir(env.stateDir!), opening = await forkClaim();
	if (env.recovering?.()) throw new OpenLimitError("Herdr may still be restoring this fork; check again after recovery");
	const claim = !claimHeld(f.opening) && advanceFork(dir, f.id, f.step, { opening }, now => sameClaim(f.opening, now.opening) && sameFork(f, now));
	if (!claim) throw new OpenLimitError("Fork open already in progress or its record changed. Check the original fork; do not start another tab");
	const ours = (now: Fork) => sameClaim(opening, now.opening);
	turn.end = () => { advanceFork(dir, f.id, f.step, { opening: undefined }, ours); };
	const verify = () => {
		const now = readFork(dir, f.id);
		if (!now || !ours(now) || !sameFork(f, now)) throw new OpenLimitError("The fork changed while opening; check its current owner and import before continuing");
		originalMove(now);
	};
	const look = async () => {
		const [sessions, ps] = await Promise.all([env.sessions(), panes(env.run)]);
		verify();
		const presence = forkPresence(env.stateDir!, f, sessions, ps);
		if (presence.conflict) throw new OpenLimitError(`Fork open ambiguous: ${presence.conflict}; check the original session first`);
		return presence;
	};
	return {
		async existing() {
			const { live } = await look();
			if (!live) return;
			const pane = live.herdrLocation!.paneId!, tab = live.herdrLocation?.tab?.id ?? f.opened?.tab ?? "";
			if (f.step !== "opened") {
				const joined = await waitPastTrust(env.sleep, async () => (await panes(env.run)).find(p => p.pane_id === pane)?.tokens?.sb_role === "main", MAIN_WAIT_MS, 500, env.trustDir ? { dir: env.trustDir, pane } : undefined);
				if (!joined) throw new Error(`The main of fork ${f.id.slice(0, 8)} runs in pane ${pane} and has not joined as a main within ${MAIN_WAIT_MS / 1000} s`);
			}
			return { live, tab, pane };
		},
		async beforeTab() {
			if ((await look()).live) throw new OpenLimitError("The fork's session joined meanwhile; finish in its pane");
		},
		async launched(pane: string) {
			// A core reservation has no terminal until open. Its id is already final.
			const target = inCore(pane) ? { terminal_id: undefined } : (await panes(env.run)).find(p => p.pane_id === pane);
			if (!target) throw new OpenLimitError("The fork's new pane is gone before launch");
			const launch = { launchPane: pane, launchTerminal: target.terminal_id };
			if (!advanceFork(dir, f.id, f.step, launch, now => ours(now) && sameFork(f, now))) throw new OpenLimitError("The fork changed before launch");
			Object.assign(f, launch);
		},
		async finish(main: Pick<Session, "id" | "name">, tab: string, pane: string, request: string, label: string, topic: Topic, line: string) {
			const { live, terminal } = await look();
			if (live?.herdrLocation?.paneId !== pane) throw new OpenLimitError("Fork open ambiguous: check the session in its original pane");
			const sent = await env.send(main.id, forkOpenHandoff(label, f, request, env.tower(), `${topicHandoff(topic)}\n${line}`, handoffPath(dir, f.id)));
			if (sent.status !== "sent") throw new Error(`The new main ${main.name ?? main.id} did not take the handoff of fork ${f.id.slice(0, 8)}: ${sent.status} ${sent.code ?? ""} ${sent.detail ?? ""}`.trim());
			advanceFork(dir, f.id, "opened", { opened: { tab, pane, terminal, at: Date.now(), tower: env.tower().id } });
			return { tab, pane, main: main.id, sender: f.source.id, modelLine: line };
		},
	};
}
