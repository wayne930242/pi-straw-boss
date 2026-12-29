import { sessionList } from "./pane-warnings.ts";
import type { Briefing } from "./briefing.ts";
import type { Election } from "./election.ts";
import type { Guard } from "./guard.ts";
import { place, waitFor, workspaces } from "./herdr.ts";
import type { Presence } from "./presence.ts";
import { nameOf, type Reach, STOPPED } from "./reach.ts";
import type { Roles } from "./roles.ts";
import { trainInTab, trainLabel } from "./trainrole.ts";
import { ENTRY, type Kit } from "./state.ts";
import { CLAIM_MS, fatal, tabChannels } from "./tabchannel.ts";
export { CONNECT_MS } from "./tabchannel.ts";
/** How long a rollback waits for the owner's ack of the step-down before it claims anyway (rotate review round 4, F008). */
export const RESIGN_ACK_MS = 3000;
interface Parts { presence: Presence; election: Election; guard: Guard; briefing: Briefing; roles: Roles; openTower: Reach["openTower"]; register(): void; mainChanged(): void; onMain?(): void; control(): { register(): void } }

/** Joining the tab's net: its intercom channel, the events that change the session's role, and becoming the tab's main. */
export function createMembership(kit: Kit, { presence, election, guard, briefing, roles, openTower, register, mainChanged, onMain, control }: Parts) {
	const { pi, cfg, s, me, tell } = kit, { run, sleep, autoTower } = cfg;
	let joining: Promise<void> | undefined;
	// The owner still decides claims on a tab it left, but events there no longer change this session's role.
	const { connect, connected, ready, follow } = tabChannels(kit, (channel, event) => {
		if (event.type === "message" && event.payload?.type === "claim" && event.fromSessionId) {
			const force = Boolean(event.payload.force), from = event.fromSessionId;
			s.queue = s.queue.then(() => election.claim(channel, from, force, "event"));
		}
		// A main that steps down (boss_rotate): the broker names the sender, so only the main itself clears its record; the owner acks once it is cleared.
		if (event.type === "message" && event.payload?.type === "resign" && event.fromSessionId && channel.snapshot().owner?.sessionId === me()) {
			election.resign(channel, event.fromSessionId);
			channel.publish({ type: "resigned", id: event.payload.id, for: event.fromSessionId }, { audience: "capable" });
		}
		if (event.type === "message" && event.payload?.type === "resigned" && event.payload.for === me() && event.fromSessionId === channel.snapshot().owner?.sessionId && ack && event.payload.id === ack.id) ack.done(true);
		if (channel !== s.c) return;
		if (event.type === "owner" && event.owner?.sessionId !== me()) s.pinned = undefined;
		// A join that failed at start (intercom not connected yet, no owner yet) is retried when the channel changes.
		if (!s.joined && !s.barred && !s.isTower && ["connection", "owner"].includes(event.type)) void joinNet(true).catch(() => {});
		if (["connection", "owner", "state", "session_left"].includes(event.type)) void sync(true);
		if (s.joined && ["owner", "session_left"].includes(event.type)) guard.check();
		if (["presence_update", "session_joined", "session_left"].includes(event.type)) s.dashboard?.poke();
	});
	// Adopt the opener only when the restored main wins, even if the owner confirms late.
	const adoptOpener = async () => {
		const opener = s.restoredOpener;
		s.restoredOpener = undefined;
		if (!opener || s.openedBy) return;
		s.openedBy = opener;
		pi.appendEntry(ENTRY, { openedBy: opener, openedPane: s.at.paneId }); // a later /reload in this pane restores it as it does for an opened main
		control().register();
		await presence.publish();
	};
	const refresh = async (automatic: boolean, current: boolean) => {
		if (!s.joined) return;
		const warnings = s.warnings;
		let looking = current;
		try {
			const sessions = await sessionList(s, s.c), location = sessions.find((x) => x.id === me())?.herdrLocation;
			const all = await workspaces(run);
			warnings?.recovered("herdr");
			if (current && !s.isMain && !s.isTrain) await follow(location, all);
			looking = false; // Only this read can be retried, not the role changes or the claim.
			const snap = s.c.snapshot();
			if (snap.owner?.sessionId !== me()) s.pinned = undefined;
			const recorded = (snap.state?.payload as { main?: string } | undefined)?.main;
			if (s.pinned === recorded) s.pinned = undefined; // the broker has echoed it
			const hadMain = Boolean(s.mainId), wasMain = s.isMain;
			s.mainId = sessions.find((x) => x.id === (s.pinned ?? recorded))?.id;
			const ws = all.find((w) => w.workspace_id === s.at.workspaceId);
			const tab = location?.tab?.id === s.at.tabId ? location.tab.label : s.at.tabId;
			s.info = { tab, workspace: ws?.label ?? s.at.workspaceId, main: nameOf(sessions.find((x) => x.id === s.mainId)) }; // `main` is for boss_promote's answer only: the role prompt names no other session (briefing.ts)
			s.isMain = s.mainId === me();
			if (s.isMain !== wasMain) (mainChanged(), tell(`This session is ${s.isMain ? "now" : "no longer"} the main agent of ${s.info.tab}`), briefing.rebrief());
			else if (Boolean(s.mainId) !== hadMain) briefing.rebrief();
			await presence.publish(sessions);
			if (s.isMain && !wasMain) {
				(roles.remember("main"), onMain?.()); // a main joins the link channel for the reply to its ask now, not at the next tick
				if (s.restored) await adoptOpener(); // the late confirmation of a claim that timed out
				// The workspace's first main opens the tower at once; later mains find it open. A main a Herdr restore gave back finds its tower coming back too.
				if (s.restored) s.restored = false;
				else if (autoTower) void openTower(undefined, true).catch((error: Error) => error.message !== STOPPED && !warnings?.background(error) && tell(`Straw Boss: could not open the tower: ${error.message}`, "warning"));
			}
		} catch (error) {
			if (current) throw looking ? Object.assign(error as Error, { lookup: true }) : error;
			if (!automatic || !warnings?.background(error)) tell(`Straw Boss: ${(error as Error).message}`, "warning");
		}
	};
	const sync = (automatic = false, current = false) => {
		const read = s.queue.then(() => refresh(automatic, current));
		s.queue = read.catch(() => {}); // the caller sees the error; a later attempt can still run
		return read;
	};
	// Every joinable session joins at start as a member (owner-eligible, so the tab channel always has an owner). One join at a time.
	const joinNet = (automatic = false) =>
		(joining ??= (async () => {
			if (s.joined) return;
			await s.recheck?.(); // a session whose sub workspace check failed (or is still running) asks Herdr again, or shares the ask in flight, before it is refused
			if (s.barred) throw new Error(s.barred);
			if (s.isTower) throw fatal("This session is the tower of its workspace, not a session of a tab's net"); // the check may have just proven a restored tower (session.ts `towerProof`), and a caller that waited for it joins nothing
			// Until startup settles a possible train's role, an early /boss or subagent call must not publish it as a chatter.
			if (s.trainSign && !s.trainSettled) throw new Error("This session's train role is not settled yet: Herdr has not answered for its pane and tab; it is asked again");
			s.at = await place(run);
			await ready(connect(true));
			s.joined = true;
			register();
			presence.keepFresh();
			guard.keep();
			await sync(automatic);
		})().catch((error) => {
			joining = undefined;
			throw error;
		}));
	// Becoming the tab's main agent. Without `force` a tab that already has a live main refuses; /boss forces.
	const promote = async (force: boolean, automatic = false): Promise<{ promoted: boolean; text: string }> => {
		const stays = force && (await s.worker?.release()); // the boss's own /boss: a reopened worker becomes a main (reopened.ts), unless none can be here
		if (stays) return { promoted: false, text: stays };
		await joinNet(automatic);
		await sync(automatic, true);
		// A train is never a tab's main, and no one is crowned beside it (docs/specs/2026-11-07-train-workers.md §3.3), the boss's /boss included.
		if (s.isTrain) return { promoted: false, text: `A train runs in this tab: ${trainLabel(s.train!.code)} is a worker of its own and is never the tab's main agent.` };
		const trained = await trainInTab(run, s.at.workspaceId, s.at.tabId).catch(() => undefined);
		if (trained) return { promoted: false, text: `A train (${trainLabel(trained.code)}) runs in this tab, so it has no main agent and you stay a chatter the train does not command: you may dispatch your own subagents, but tell the tower with call_tower what you will do and which resources you will use.` };
		if (s.isMain) return { promoted: true, text: `You are already the main agent of tab ${s.info.tab}.` };
		const refused = () => ({ promoted: false, text: `Tab ${s.info.tab} already has a main agent, ${s.info.main}. Stay a chatter: you may dispatch your own subagents, but tell ${s.info.main} first with call_peer (to: main) what you will do and which resources you will use.` });
		if (!force && s.mainId) return refused();
		if (s.c.snapshot().owner?.sessionId === me()) await (s.queue = s.queue.then(() => election.claim(s.c, me(), force, automatic ? "event" : undefined)));
		else s.c.publish({ type: "claim", force }, { audience: "owner" });
		if (!(await waitFor(sleep, () => s.isMain, CLAIM_MS))) {
			await sync(automatic);
			if (s.isMain) return { promoted: true, text: `You are now the main agent of tab ${s.info.tab}.` };
			if (!force && s.mainId && s.mainId !== me()) return refused();
			throw new Error("The owner did not confirm the promotion within 5 s");
		}
		return { promoted: true, text: `You are now the main agent of tab ${s.info.tab}.` };
	};
	/** Step down before pi replaces the session. The owner clears the record before it acks; `reclaim` also handles a failed send. */
	const resign = () => {
		s.rotating = true; // its own guard does not crown it again meanwhile (guard.ts, election.ts)
		let done: (acked: boolean) => void = () => {};
		const settled = new Promise<boolean>((r) => (done = r)), id = `${me()}:${cfg.now()}:${Math.random().toString(36).slice(2)}`;
		ack = { id, done, settled };
		if (s.c.snapshot().owner?.sessionId === me()) return void (election.resign(s.c, me()), done(true));
		s.c.publish({ type: "resign", id }, { audience: "owner" });
	};
	let ack: { id: string; done(acked: boolean): void; settled: Promise<boolean> } | undefined;
	const revision = () => s.c.snapshot().state?.revision;
	const recorded = () => (s.c.snapshot().state?.payload as { main?: string } | undefined)?.main;
	// A rotation that stopped before teardown cannot trust a snapshot from before `resign` (F008).
	// If the ack is missing or the record still names us, send the claim in order after the resign and wait for a new record.
	const reclaim = async (): Promise<{ promoted: boolean; text: string }> => {
		const acked = await Promise.race([ack?.settled ?? Promise.resolve(false), sleep(RESIGN_ACK_MS).then(() => false)]);
		[ack, s.rotating] = [undefined, false];
		await sync();
		if (acked && !s.isMain) return promote(false);
		const before = revision();
		if (s.c.snapshot().owner?.sessionId === me()) await (s.queue = s.queue.then(() => election.claim(s.c, me(), false)));
		else s.c.publish({ type: "claim", force: false }, { audience: "owner" });
		const moved = await waitFor(sleep, () => revision() !== before && recorded() !== undefined, CLAIM_MS);
		await sync();
		if (s.isMain && moved) return { promoted: true, text: `You are the main agent of tab ${s.info.tab} again.` };
		return { promoted: false, text: s.mainId && s.mainId !== me() ? `Tab ${s.info.tab} has another main agent, ${s.info.main}` : "The tab's owner did not confirm the claim within 5 s" };
	};
	return { connect, connected, joinNet, promote, resign, reclaim, adoptOpener, /** Reads the tab's net again (its main, the labels); call_peer looks before it sends (callpeer.ts). */ sync };
}
export type Membership = ReturnType<typeof createMembership>;
