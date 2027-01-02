import { join } from "node:path";
import { Type } from "typebox";
import { joinLocal } from "./board.ts";
import { lineEntries } from "./boardline.ts";
import { integratorOf, keptIntegrators, liveIntegrator } from "./integrator.ts";
import { leadOf, leadProject } from "./lead.ts";
import { factoryReceiver } from "./factory.ts";
import { inside } from "./link/routing.ts";
import { candidates, handovers, lastWriters, mainsOf, selectMains, successorOf } from "./peertargets.ts";
import { wakeAway } from './away.ts';
import { hisWords, noteAsked, pausedPeer } from './peerwake.ts';
import { ReviveRefused } from './revive.ts';
import type { Sleeping } from './roles.ts';
import { line } from './safetext.ts';
import { memoryCritical } from './server/loadsampler.ts';
import { sending } from "./commandmail.ts";
import { commandOwner } from "./seat.ts";
import { checkReleasePair, liveReleaser } from "./release.ts";
import type { Reach } from "./reach.ts";
import type { Kit, Role } from "./state.ts";
import { checkoutProject, repoRoot } from "./train/appsconfig.ts";

// `call_peer`: a session's way to a peer of the sb net, found by sb when it is called (the boss, 2026-11-26: 「sb 包一個工具，當下找 main」, then 「agent 在同一個 sb net 找彼此，應該都可以有語法糖包好吧？intercom 直接呼叫通常是備用的」).

export const PEER_TOOL = "call_peer";
const TARGETS = ["sender", "caller", "main", "integrator", "releaser", "lead", "command"] as const;
type To = (typeof TARGETS)[number];
export const PEER_DESCRIPTION = "Message a peer; reopens a paused main. main of: name/item/tab/session. command: boss questions only. ask for reply.";
export const peerParameters = () => Type.Object({
	// An enum, not a union of literals: 89 bytes fewer on every turn (pi-ai's validator checks `enum`).
	to: Type.Unsafe<To>(Type.String({ enum: TARGETS })),
	of: Type.Optional(Type.String()),
	message: Type.String(),
	quote: Type.Optional(Type.String({ description: "His words this turn: wakes it now." })),
	ask: Type.Optional(Type.Boolean()),
});
/** The roles that send to peers: not a tower (tower_send, tower_reply), and a subagent never registers it. */
const HAS: ReadonlySet<Role | undefined> = new Set<Role | undefined>(["member", "main", "train"]);

export interface PeerDeps extends Pick<Reach, "post" | "read" | "openTower"> {
	/** The membership's refresh: reads the broker's record of the tab's main and the live sessions again. */
	sync: () => Promise<void>;
	/** A teammate's turn, which wakes nobody here. */
	remote: () => boolean;
	/** Has the server look at the paused mains now. */
	sweep: () => void;
	critical?: () => Promise<boolean>;
}

/** Returns the registration, made once at the join (a joined session's tools come then); the active set follows the role at every run's start. */
export function createPeerTool({ pi, cfg, s, guiDir, me, role }: Kit, { post, read, openTower, sync, remote, sweep, critical = cfg.memoryCritical ?? (() => memoryCritical()) }: PeerDeps): () => void {
	let registered = false;
	pi.on("before_agent_start", () => {
		if (!registered) return;
		const active = pi.getActiveTools(), want = HAS.has(role()) ? [...new Set([...active, PEER_TOOL])] : active.filter((name) => name !== PEER_TOOL);
		if (want.length !== active.length) pi.setActiveTools(want);
	});
	const resolve = async (to: To, of: string | undefined): Promise<{ id: string; what: string }> => {
		const handed = handovers(guiDir), next = (id: string) => successorOf(id, handed, me());
		const after = (id: string, what: string) => ((now) => ({ id: now, what: now === id ? what : `${what} (the successor of ${id.slice(0, 8)})` }))(next(id));
		if (to === "command") {
			if (s.remoteOrigin) throw new Error("A teammate's turn cannot reach the command center");
			const id = commandOwner(guiDir, cfg.now());
			if (!id) throw new Error("No command center on this computer. No message sent.");
			return { id, what: "the command center" };
		}
		if (to === "sender") {
			const [w, ...more] = lastWriters(s.branch(), me());
			if (more.length) throw new Error(`${more.length + 1} sessions wrote to you in this turn: ${[w!, ...more].map((x) => `${x.name ?? x.id} (${x.id.slice(0, 8)})`).join("; ")}. Name the one you answer with to: main and of.`);
			if (!w) throw new Error("No session has written to you in this session yet, so there is no sender. Name the main with to: main and of, or use call_tower.");
			return after(w.id, "who last wrote to you");
		}
		if (to === "caller") {
			const from = s.saved.handoverFrom;
			if (typeof from === "string" && from) return { id: from, what: "the main that handed its work to you" };
			const by = s.openedBy;
			if (!by) throw new Error(`No session opened you: you have no caller${role() === "member" ? " (a chatter was started by the boss)" : " (the boss opened you)"}. Use to: main with of, or call_tower.`);
			if (by.startsWith("link:")) throw new Error("You were opened for a teammate's device, which is no session here: report with call_tower; the tower relays it.");
			if (integratorOf(by)) return { id: (await openTower(undefined, false)).id, what: "the tower that opened you" };
			return after(by, "who opened you");
		}
		if (to === "integrator" || to === "releaser" || to === "lead") {
			const project = to === "lead" ? leadProject(cfg.cwd()) : checkoutProject(cfg.cwd());
			if (!project.ok) throw new Error(project.refusal);
			const { sessions, ps } = await read();
			if (to === "lead") {
				const lead = leadOf(guiDir, project.project, sessions, ps);
				if (!lead) {
					const receiver = factoryReceiver(guiDir, project.project);
					throw new Error(`Project ${project.project} (${project.from}) has no lead.${receiver ? ` ${receiver} took the remaining work.` : ""} Use call_tower, or to: main with of.`);
				}
				return after(lead.session.id, `the lead of project ${project.project}`);
			}
			if (to === "releaser") {
				const opened = integratorOf(s.openedBy);
				if (opened && opened !== project.project) throw new Error(`Integrator project ${opened} differs from checkout ${project.project}`);
				const found = liveReleaser(guiDir, project.project, sessions, ps);
				return after(found.id, found.what);
			}
			// One that handed over to a live integrator still answers as one until it steps down: only its successor counts then, and one whose successor is no integrator is reached there too.
			const over = sessions.filter((x) => next(x.id) !== x.id && sessions.some((y) => y.id === next(x.id))), closing = new Set(over.map((x) => x.herdrLocation?.paneId)), root = repoRoot(cfg.cwd());
			const look = (ss: typeof sessions, panes: typeof ps) => {
				const found = liveIntegrator(panes, ss, project.project);
				if (found && "refusal" in found) throw new Error(found.refusal);
				return found ? [found] : keptIntegrators(panes, ss, (p) => Boolean(p.cwd && (repoRoot(p.cwd) === root || inside(p.cwd, root))));
			};
			const current = over.length ? look(sessions.filter((x) => !over.includes(x)), ps.filter((p) => !closing.has(p.pane_id))) : [], kept = current.length ? current : look(sessions, ps);
			if (kept.length !== 1) throw new Error(`Project ${project.project} (${project.from}) has ${kept.length ? `${kept.length} integrators: ${kept.map((k) => `${k.session.name ?? k.session.id} (${k.session.id.slice(0, 8)})`).join("; ")}` : "no live integrator"}. Name one with to: main and of, or use call_tower.`);
			if (role() === "main" && s.duty === "releaser") checkReleasePair(guiDir, project.project, me(), kept[0]!.pane);
			return after(kept[0]!.session.id, `the integrator of project ${project.project}`);
		}
		if (of === undefined) {
			if (role() === "main") throw new Error("You are your tab's main: name another main with of (its session ID from board_read, name, todo item key, or tab).");
			await sync();
			if (s.mainId) return { id: s.mainId, what: `the main of tab ${s.info.tab}` };
			if (role() === "train") throw new Error("A train's tab has no main: name one with of, or use call_tower.");
			throw new Error(`Your tab ${s.info.tab ?? ""} has no main agent. When your work grows, call boss_promote to become it (dispatching a subagent promotes you); report coordination friction with call_tower.`);
		}
		const { sessions, ps } = await read(), mains = mainsOf(sessions, ps), at = cfg.now();
		const knownIds = () => [...sessions.map(s => s.id), ...joinLocal(lineEntries(join(guiDir, "board"), at), [], at).map(r => r.session)];
		const hit = selectMains(of, mains, handed, me(), knownIds);
		if (hit === "ambiguous") throw new Error(`Ambiguous session selector "${of}". Use the full session ID from board_read or a unique tab ID.`);
		if (!hit.length) throw new Error(`No live main matches "${of}" (session ID or unique prefix of 8+ characters, exact name, todo item key t_… or <session8>#<id>, tab ID or label). Mains: ${candidates(mains)}.`);
		if (hit.length > 1) throw new Error(`${hit.length} mains match "${of}". Use the full session ID from board_read or a unique tab ID. Matches: ${candidates(hit)}.`);
		return { id: hit[0]!.id, what: `the main of tab ${hit[0]!.tab.label}` };
	};
	/** A paused main reopens with the message. The boss's words of this turn make it his press (away.ts `wakeAway`). */
	const wake = async (asleep: Sleeping, message: string, quote: string | undefined) => {
		const { session, boss, name: called } = asleep.park, held = s.command?.held(), name = line(pi.getSessionName() || s.ownName || me().slice(0, 8)).slice(0, 26), at = cfg.now();
		const said = quote === undefined ? undefined : s.command!.quote(quote), words = said ? hisWords(held ? 'the command center' : name, said, quote!, held ? 'the main' : name, message) : message.trim();
		const sender = `main ${name} (session ${me()})`;
		let mark: ReturnType<typeof sending> | undefined;
		let done: ReturnType<typeof wakeAway>;
		try { const receipt = () => (mark = sending(guiDir, me(), { id: session, name: called }, words, at)).dlv;
			done = wakeAway(guiDir, session, { by: said && held ? me() : sender, words, press: !!said, said: said?.at, plain: { from: sender, text: message.trim() }, ...(said && held && { receipt }), critical: await critical() }, at);
		}
		catch (error) { throw error instanceof ReviveRefused ? new Error(`Not opened, nothing kept: ${error.message}`) : error; }
		if (!done) throw new Error('The pause ended meanwhile. Nothing sent: call again.');
		mark?.sent();
		noteAsked(guiDir, me(), asleep, at);
		if (said) sweep();
		return { content: [{ type: 'text' as const, text: `${done.text} It reads your message in its first turn, and sb tells you once when it is open or could not be opened.${said || !done.text.includes('device is red') ? '' : ' If the boss told you in this turn to wake it, his words as quote open it now.'}${boss?.card && said ? ` ${boss.card} stays open. If his words answer it, settle it with boss_wait_ask using quote and where.` : ''}` }], details: { to: 'main' as To, id: session, name: called, status: done.status as string, ask: false } };
	};
	return () => {
		if (registered) return;
		registered = true;
		pi.registerTool({
			name: PEER_TOOL, label: PEER_TOOL, description: PEER_DESCRIPTION, parameters: peerParameters(), defaultActive: false,
			execute: async (_id, { to, of, message, ask, quote }) => {
				if (!HAS.has(role())) throw new Error(`${PEER_TOOL} is for the sessions of a tab's net; this session is ${role() ?? "in no tab's net"}. ${role() === "tower" ? "Use tower_send or tower_reply." : "Use intercom."}`);
				if (!(TARGETS as readonly string[]).includes(to)) throw new Error(`to is ${TARGETS.join(", ")}, not ${JSON.stringify(to)}`);
				if (!message.trim()) throw new Error("The message is empty");
				if (of !== undefined && to !== "main") throw new Error("of names a main: use it with to: main");
				const who = to === "main" ? of?.trim() : undefined, main = role() === "main" && !s.remoteOrigin && !remote() && !s.openedBy?.startsWith("link:");
				if (quote !== undefined && (!who || ask || !main)) throw new Error("A quote goes from a main to one named main, without asking for a reply");
				const asleep = who && main ? await pausedPeer(guiDir, who, quote !== undefined, read) : undefined;
				if (asleep && ask) throw new Error(`${line(asleep.park.name)} is paused and answers no ask: leave ask out, and say in the message whom to answer. Nothing sent.`);
				if (asleep) return wake(asleep, message, quote);
				if (quote !== undefined && !s.command?.held()) throw new Error(`No paused main goes by ${JSON.stringify(who)}. Only the command center passes a quote to an open one: leave quote out.`);
				const target = await resolve(to, of?.trim());
				if (target.id === me()) throw new Error(`${target.what} is you: nothing to send`);
				const name = (await read()).sessions.find((x) => x.id === target.id)?.name ?? target.id;
				let receipt: ReturnType<typeof sending> | undefined;
				if (quote !== undefined) {
					message = hisWords("the command center", s.command!.quote(quote), quote, "the main", message);
					receipt = sending(guiDir, me(), { id: target.id, name }, message, cfg.now());
				}
				const result = await post(target.id, message, "call_peer", receipt ? "command-out" : to === "main" && of === undefined ? "tab" : to, ask === true, undefined, undefined, receipt ? { dlv: receipt.dlv } : {});
				if (result.status !== "sent") throw new Error(`${name} (${target.id.slice(0, 8)}), ${target.what}, did not take the message: ${[result.status, result.code, result.detail].filter(Boolean).join(" ")}`);
				receipt?.sent();
				return {
					content: [{ type: "text", text: `Sent to ${name}, ${target.what}. ${ask ? "Its reply comes by intercom." : "No reply is expected."}` }],
					details: { to, id: target.id, name, status: result.status, ask: ask === true },
				};
			},
		});
	};
}
