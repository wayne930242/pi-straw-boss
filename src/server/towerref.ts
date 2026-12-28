import { briefLines } from "../lineboard.ts";
import type { Live } from "./towertypes.ts";
import { phrase } from "./phrase.ts";
import { join } from "node:path";
import { panes, workspaces, type Pane } from "../herdr.ts";
import { coreClaims } from "../sbcore/facts.ts";
import { netTokens } from "../order.ts";
import { allyLabel } from "../boardauto.ts";
import { stamp } from "../header.ts";
import { openAsks } from "./headasks.ts";
import { headBrief } from "./headside.ts";
import { ageOf, allyTools, briefOf, buildAllyBrief, gatherMains, heldFlag, localTools } from "./towerbrief.ts";
import { readAnswers, removeAnswer } from "./allyroute.ts";
import { rowLine } from "../revive.ts";
import { joinInbox } from "./allyledger.ts";
import type { AllyItem, AllyPort, ServiceRef } from "./runtypes.ts";
import type { ConversationInfo } from "./bossconv.ts";
import { lastNote, listRuns, readExpects, readNotes, readTimer } from "./towerrunstore.ts";
import { returnFlags } from "./runevents.ts";
import { localeOf } from "../locale.ts";
import { markShown, memorySection, memorySummary, readMemory } from "./towermemory.ts";
import { recentLines, type TopicWrite } from "../topichistory.ts";
import { BOOK_KEY, entryLine, markRead, readBook, unreadOf } from "./logbook.ts";
import { readLedger } from "./towerstore.ts";
import type { TowersCore } from "./towercore.ts";

function heldSessions(ps: Pane[]) {
	const live = ps.flatMap(p => p.agent_session?.value ? [p.agent_session.value] : []);
	for (const r of coreClaims(ps) ?? []) { if (r.file) live.push(r.file); if (r.session) live.push(r.session); }
	return live;
}

export function createTowerRef(core: TowersCore) {
	const { run, slot, isHeadL, place, now, cfg, digest, error, headless, tabless, autoLine, towerState, headState, deadWatch, services } = core;

	// --- runs ---------------------------------------------------------------------------------------------------------------------------------------------------------------

	/** What the run hub (runs.ts) needs of one service: its record, whether its identity is registered, the folder to check, and the brief (built here from the net, the ledger, the digest, and the last note). */
	const refOf = (l: Live): ServiceRef => ({
		workspace: l.record.workspace,
		record: () => l.record,
		quarantined: () => l.seen?.reloadHolds(),
		live: () => l.state === "live" && l.seated && Boolean(l.client?.isConnected()),
		proven: () => core.hub.proven(l),
		cwd: async () => (await panes(run, l.record.workspace).catch(() => [])).find((p) => p.pane_id === l.record.pane)?.cwd ?? l.record.cwd ?? slot.stateDir,
		towerKey: async () => (isHeadL(l) ? undefined : (await netTokens(run, place(l), "tower", l.record.name, now(), cfg.world)).own.sb_order ?? undefined),
		yieldPane: () => core.hub.standing.yieldPane(l.record.workspace),
		freed: (over) => core.hub.standing.freed(l.record.workspace, over?.fresh, over?.keepParked),
		// The logbook's read mark rides on the digest's keys (`book:<seq>`, this slot's book): a run that ended well read the rows its brief carried.
		clearDigest: async (keys) => { for (const k of keys) if (k.startsWith(BOOK_KEY)) markRead(slot.dir, l.record.workspace, Number(k.slice(BOOK_KEY.length)), now()); await digest.drop(l.record.workspace, keys.filter((k) => !k.startsWith(BOOK_KEY))); },
		renewPane: (runId) => core.hub.renew(l, runId),
		renewing: () => l.renewing === true, seat: (why) => void core.hub.stow.open(l.record.workspace, why).catch((cause: Error) => (error("tower-seat", cause.message), core.hub.unstow(l))),
		viewer: () => headless() && tabless(l) && core.hub.stow.wants(l),
		// The run that was shown an expired wait has polled: it will not be shown again (towermemory.ts).
		shown: (ids) => { try { markShown(slot, l.record.workspace, now(), ids); } catch (cause) { error("memory", (cause as Error).message); } },
		memory: () => {
			const { memory, problem } = readMemory(slot, l.record.workspace, now());
			return { ...memorySummary(memory, now()), ...(problem ? { problem } : {}) };
		},
		// A live run is given a new brief when the memory moved or a run left a note (runs.ts `refreshed`): what a conversation of an hour would otherwise not see. A head run that takes its brief as a message (`split`) is not given one for its asks: it opened them itself, and each answer reaches it as an event, so the brief would only say again what the run was just told.
		briefVersion: (split) => `${readMemory(slot, l.record.workspace, now()).memory.rev}:${core.o.auto?.view().on ? `auto${core.o.auto.view().since}:` : ""}${lastNote(slot, l.record.workspace, "local")?.at ?? ""}${isHeadL(l) && !split ? `:${openAsks(slot, now()).map((a) => `${a.id}.${a.answers.length}`).join(",")}` : ""}`,
		liveSessions: async () => heldSessions(await panes(run).catch(() => [])),
		sessionHolders: async () => {
			if (!l.client?.isConnected()) throw new Error("cannot check live pi sessions");
			const [ps, sessions] = await Promise.all([panes(run), l.client.listSessions()]);
			return [...heldSessions(ps), ...sessions.map(s => s.id)];
		},
		allyLine: (item) => {
			const mine = { name: allyLabel(l.record.name), id: l.record.id, role: "tower" as const, workspace: allyLabel(l.record.label) };
			// An answer a local session gave to what the run asked or opened: no verified peer header, the session is local; the device's next run reads it as data.
			if (item.local) return stamp({ from: { name: allyLabel(item.local.name), id: item.local.id, role: "session" }, kind: "tower_reply", scope: "session", to: [mine], reply: false, ...(item.awaitsReply ? { asks: item.awaitsReply } : {}) }, item.text);
			const from = { name: item.label, id: `link:${item.device}`, role: "tower" as const, ...(item.fromWorkspace ? { workspace: item.fromWorkspace } : {}) };
			return stamp({ from, kind: "tower_send", scope: "tower", to: [mine], reply: item.replyExpected, remote: { device: item.label, short: item.short, team: item.teamName }, ...(item.awaitsReply ? { asks: item.awaitsReply } : {}) }, item.text);
		},
		async allyBrief({ run: rec, items: gated, thread: gatedThread, woken }) {
			const ws = l.record.workspace, all = await workspaces(run), target = all.find((w) => w.workspace_id === ws);
			if (!target || !l.client) throw new Error("the tower's workspace or its intercom connection is gone");
			const device = rec.device ?? "", mains = await gatherMains({ run, now, sessions: () => l.client!.listSessions(), boardDir: join(slot.stateDir, "board"), workspace: target, ledger: [], within: { project: rec.team ? core.o.ally?.project(rec.team) : undefined } });
			// What the device wrote is read through the gate after the last wait, at the level its sender stands at as the answer goes (MIDRUN5-F001).
			const items = gated(), thread = gatedThread(), first = items[0], note = lastNote(slot, ws, "ally", device), at = new Date(woken);
			const line = (text: string) => text.split("\n").find((x) => x.trim()) ?? "";
			return {
				text: buildAllyBrief({
					device: { label: rec.deviceLabel ?? first?.label ?? device.slice(0, 6), short: first?.short ?? device.slice(0, 6), team: first?.teamName ?? rec.team?.slice(0, 6) ?? "", level: rec.level ?? "reply" },
					workspace: ws, label: l.record.label, woken: `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`, seen: mains.rows,
					...(note ? { note: { text: note.note, age: ageOf(now() - Date.parse(note.at)) } } : {}),
					asks: items.filter((i) => i.awaitsReply || i.askedBy).map((i) => ({ ...(i.awaitsReply ? { id: i.awaitsReply } : {}), first: line(i.text), ...(i.askedBy ? { askedBy: i.askedBy } : {}) })),
					thread: thread.map((m) => ({ dir: m.dir, kind: m.kind, text: m.text, age: ageOf(now() - m.at) })),
					tools: allyTools(rec.level ?? "reply"), ...((h) => (h ? { held: h } : {}))(heldFlag(slot.stateDir, now())[0]), ...(core.o.waits ? { board: (session: string) => ((h) => (h ? `b:${h}` : undefined))(core.o.waits!.handleOf(session)) } : {}),
				}),
			};
		},
		async brief({ events, woken, run: rec, refresh, split }) {
			const ws = l.record.workspace, all = await workspaces(run), target = all.find((w) => w.workspace_id === ws);
			if (!target || !l.client) throw new Error("the tower's workspace or its intercom connection is gone");
			if (isHeadL(l)) return headBrief({ slot, run, now, auto: autoLine, record: () => l.record, sessions: () => l.client!.listSessions(), towerState, locale: localeOf(core.o.env, slot.stateDir) }, { woken, run: rec, ...(split ? { split } : {}) });
			const writes: TopicWrite[] = [];
			const mains = await gatherMains({ run, now, history: (rows) => writes.push(...rows), sessions: () => l.client!.listSessions(), boardDir: join(slot.stateDir, "board"), workspace: target, ledger: readLedger(slot, ws, now()) });
			const lines = await digest.peek(ws).catch(() => []), note = lastNote(slot, ws, "local"), timer = readTimer(slot, ws), book = unreadOf(readBook(slot.dir, now()), ws);
			const counts: Record<string, number> = {};
			for (const e of events) counts[e.kind] = (counts[e.kind] ?? 0) + 1;
			const oldest = events.map((e) => now() - Date.parse(e.at)).filter(Number.isFinite).sort((a, b) => b - a)[0];
			const at = new Date(woken);
			// The boss's standing instructions and decisions and the open waits (towermemory.ts): a local brief only, never an ally's. An expired wait is shown once.
			const kept = readMemory(slot, ws, now()), section = memorySection(kept.memory, now(), kept.problem);
			const talk = rec.conversation && conversationLines(rec.conversation, ws);
			const built = briefOf({
				label: l.record.label, workspace: ws, head: headState(), woken: `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`, counts, identity: l.record.id,
				...(autoLine() ? { auto: autoLine()! } : {}), ...(refresh ? { refreshed: true as const } : {}), ...(talk ? { conversation: talk.line, since: talk.since } : {}),
				lines: briefLines(core.lines(), now()), topicWrites: recentLines(writes, ws, l.record.id, now()), memory: section.text, mains: mains.rows, dead: deadWatch.rows(ws).map((r) => rowLine(r, now())), obligations: [...mains.opened, ...(core.o.asks?.openOf(ws) ?? []).map((a) => `an ask for the main ${a.forName} is open (sent ${ageOf(now() - a.at)} ago): its answer goes to that main, not to you`), ...readExpects(slot, ws, now()).map((e) => `waiting for a reply from ${e.name} (asked ${ageOf(now() - e.at)} ago): ${e.first}`), ...(timer && timer.at <= now() ? ["your wakeAfter follow-up is due"] : [])], digest: lines.map((x) => x.line), book: book.map((e) => entryLine(e, now())),
				...(note ? { note: { text: note.note, age: ageOf(now() - Date.parse(note.at)) } } : {}),
				flags: [
					...returnFlags(events),
					...(oldest !== undefined && oldest > 10 * 60_000 ? [`The oldest event waiting is ${ageOf(oldest)} old.`] : []), ...heldFlag(slot.stateDir, now()), ...(core.o.cars?.restartHint?.() ?? []), // the count of the resend list a restart kept (todo #189), no car data
				],
				tools: localTools(localeOf(core.o.env, slot.stateDir)),
			});
			return { digestKeys: [...lines.map((x) => x.key), ...(built.bookShown ? [`${BOOK_KEY}${book[built.bookShown - 1]!.seq}`] : [])], expired: section.expired, text: built.text };
		},
	});
	// The link holder's messages for the identity, and beside them the answers local sessions gave to what ally runs asked or opened (allyroute.ts): both are for a device's next ally run, neither enters a local run.
	const workspaceOf = (identity: string) => [...services.values()].find((x) => x.record.id === identity)?.record.workspace;
	const LOCAL = "local-";
	const allyPort: AllyPort | undefined = core.o.ally && {
		standing: (device, team) => core.o.ally!.standing(device, team),
		project: (team) => core.o.ally!.project(team),
		known: (team) => core.o.ally!.known?.(team) ?? true,
		inbox: joinInbox(core.o.ally.inbox, (identity) => ((ws) => (ws ? readAnswers(slot, ws, now()).map((a): AllyItem => ({ id: `${LOCAL}${a.id}`, device: a.device, label: a.label, short: a.short, team: a.team, teamName: a.teamName, fromWorkspace: "", replyExpected: false, text: a.text, at: a.at, local: a.from, ...(a.ask ? { awaitsReply: a.ask } : {}) })) : []))(workspaceOf(identity))),
		delivered: (id, run) => { if (!id.startsWith(LOCAL)) core.o.ally!.delivered?.(id, run); },
		taken: async (id, identity) => {
			const ws = workspaceOf(identity);
			if (!id.startsWith(LOCAL)) return core.o.ally!.taken(id, identity);
			if (ws) removeAnswer(slot, ws, id.slice(LOCAL.length), now());
		},
	};
	/** The brief's section 1a: how the boss conversation began, and what the event runs left since the boss last talked with the tower (the first lines of up to 3 notes, 1,200 characters together). */
	const conversationLines = (c: ConversationInfo, ws: string): { line: string; since: string[] } => {
		const day = (at?: string) => (at && Number.isFinite(Date.parse(at)) ? new Date(at).toLocaleDateString("sv") : "an unknown day");
		const line = c.resumed ? `Boss conversation: the boss is at this pane. Resumed session from ${day(c.from)}, ${c.turns} boss turn${c.turns === 1 ? "" : "s"}.` : `Boss conversation: the boss is at this pane. New session: ${c.why ?? "no earlier boss session"}.`;
		const after = c.after ? Date.parse(c.after) : NaN, events = new Map(listRuns(slot, ws).filter((r) => r.kind === "local" && !r.conversation).map((r) => [r.id, r]));
		// An event run the boss spoke in after their last conversation turn is named with when, so the resumed session knows who said what to whom.
		const spoke = (id: string) => { const at = events.get(id)?.bossIn; return at !== undefined && (!Number.isFinite(after) || Date.parse(at) > after) ? at : undefined; };
		const notes = readNotes(slot, ws).filter((n) => n.kind === "local" && events.has(n.run) && (spoke(n.run) !== undefined || (Number.isFinite(after) && Date.parse(n.at) > after))).slice(-3);
		const rows = notes.map((n) => `- ${ageOf(now() - Date.parse(n.at))} ago${spoke(n.run) ? ` (the boss spoke in this run ${ageOf(now() - Date.parse(spoke(n.run)!))} ago, so what they said is in that run's session, not in yours)` : ""}: that run's own handoff note, not the boss's words: «${phrase(n.note.split("\n")[0], 340).replace(/[«»]/g, "")}»`);
		return { line, since: rows };
	};
	return { allyPort, refOf };
}
