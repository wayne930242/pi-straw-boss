import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { launchQueueClear, queueDir } from "./capqueue.ts";
import { engaged } from "./engaged.ts";
import { pendingDecisions } from "./factorywork.ts";
import type { FactoryChannel } from "./factorychannel.ts";
import { coordinator, currentLead, holdWrap, projectMains, projectOf, wrapHeld } from "./factory.ts";
import { leadSessions } from "./lead.ts";
import { checkObligations } from "./pool/wrapobligations.ts";
import type { Reach } from "./reach.ts";
import type { Kit } from "./state.ts";
import type { Probe } from "./stillruns.ts";
import { snapshotOfBranch } from "./todo.ts";
import { isDeepStrictEqual } from "node:util";
import { isSnapshotV1 } from "./todo/replay.ts";
import { ridingLinks } from "./todo/handed.ts";
import { askBranches, type BranchEntry } from "./todocontract.ts";
import { carRepos } from './train/appsconfig.ts';
import { repoAt, repoOf } from './gitdir.ts';
import { CHANGED_EVENT } from "./todoledger.ts";

const GRANT_MS = 30 * 60_000, HOLD_MS = 2 * 3600_000;
const REQUEST = "straw-boss-wrap-request";
interface Grant { from: string; session: string; expires: number; pending: boolean; todos: unknown }
interface Deps { duty(): string; remote(): boolean; reach: Pick<Reach, "read">; factory?: FactoryChannel }

function wrote(entries: readonly unknown[], id: string, since: number) {
	return entries.some(entry => {
		const e = entry as { customType?: string; details?: { from?: { id?: string }; message?: { receiverReceivedAt?: number; injectedAt?: number; timestamp?: number } } };
		const m = e?.details?.message;
		return e?.customType === "intercom_message" && e.details?.from?.id === id && (m?.receiverReceivedAt ?? m?.injectedAt ?? m?.timestamp ?? 0) >= since;
	});
}

/** A request wakes the main. Neither a notice nor the lead's own view of any todo can approve a wrap. */
export function leadWrap(kit: Kit, d: Deps, probe: Probe) {
	const { pi, cfg, guiDir, s, me, role } = kit;
	let grant: Grant | undefined, refused = false, holding: { from: string; since: number } | undefined;
	let ctx: ExtensionContext | undefined;
	const veto = () => refused || wrapHeld(guiDir, me());
	const local = () => role() === "main" && !s.remoteOrigin && !d.remote() && !s.closing && !s.stopped && !s.saved.successor && !s.openedBy?.startsWith("link:");
	const readLead = async () => {
		if (!leadSessions(guiDir).size) return;
		const project = projectOf(cfg.cwd());
		if (project) return currentLead(guiDir, project, await d.reach.read());
	};
	let epoch = 0;
	const invalidate = () => { epoch++; grant = undefined; };
	pi.on("session_start", (_e, c) => { ctx = c; holding = grant = undefined; refused = false; });
	pi.on("session_shutdown", invalidate);
	pi.on("session_tree", invalidate);
	// A look can end the previous refusal without cancelling the current request.
	const worked = () => {
		holding = undefined;
		refused = false;
		try { holdWrap(guiDir, me(), false); } catch { /* a refusal that cannot be cleared still stands */ }
	};
	pi.on("input", e => {
		invalidate();
		if (e.source === "interactive" || e.source === "rpc") worked();
	});
	// A ledger restore or a compaction also announces the list. Neither is the main working again.
	pi.events?.on(CHANGED_EVENT, invalidate);
	pi.on("tool_execution_start", e => {
		if (!["call_peer", "call_tower", "intercom", "boss_wrap", "tower_send", "tower_reply", "boss_close_wrapped"].includes(e.toolName)) worked();
	});
	pi.on("message_start", ({ message: m }) => {
		if (m.role === "user" || (m.role === "custom" && m.customType !== REQUEST)) invalidate();
	});
	pi.on("agent_start", (_e, c) => {
		ctx = c;
		if (grant?.pending) { grant.pending = false; return; }
		invalidate(); holding = undefined;
	});
	d.factory?.on("wrap-request", async from => {
		if (await readLead() !== from || !local() || d.duty() !== "coordinator" || s.saved.wrapped) throw new Error("Only the current project lead may ask this local coordinator to wrap");
		if (!engaged(kit)) throw new Error("This main has not entered sb's workflow");
		if (veto()) throw new Error("The boss said not now");
		if (!ctx?.isIdle() || ctx.hasPendingMessages()) throw new Error("This main has work in progress or queued");
		grant = { from, session: me(), expires: cfg.now() + GRANT_MS, pending: true, todos: structuredClone(snapshotOfBranch(s.branch())) };
		try {
			pi.sendMessage({ customType: REQUEST, content: `sb: the project lead (${from}) asks you to wrap. If finished, call boss_wrap with your summary. Only a clean wrap in the next 30 minutes skips confirmation. If work remains, keep it and tell the lead what remains for one list to the boss.`, display: true }, { triggerTurn: true, deliverAs: "followUp" });
		} catch (error) { invalidate(); throw error; }
	});
	return {
		async request(query: string) {
			if (!s.lead || !local() || !d.factory) throw new Error("Only the local project lead may request a wrap");
			const net = await d.reach.read();
			if (!s.lead || currentLead(guiDir, s.lead, net) !== me() || !local()) throw new Error("The project lead changed");
			const found = projectMains(guiDir, net).filter(m => m.project === s.lead && coordinator(m) && (m.id === query || m.name === query));
			if (found.length !== 1) throw new Error("Name one live coordinator of your project by session ID");
			await d.factory.ask(found[0]!.id, "wrap-request");
			return found[0]!.id;
		},
		hold() {
			refused = true;
			invalidate();
			try { holdWrap(guiDir, me(), true); } catch { /* the local veto still stands */ }
		},
		/** Called only once the ordinary nudge is due and there is no ready work. */
		async nudge(waiting: boolean, due: number) {
			if (d.duty() !== "coordinator") return !waiting;
			const lead = await readLead().catch(() => undefined) ?? (holding && leadSessions(guiDir).has(holding.from) ? holding.from : undefined);
			if (!lead) return !!holding || !waiting;
			if (veto()) return false;
			if (holding?.from !== lead) holding = { from: lead, since: due };
			return cfg.now() - holding.since >= HOLD_MS && !wrote(s.branch(), lead, holding.since);
		},
		/** Capture one grant. A later request cannot renew an approval already in flight. */
		approval(c: ExtensionContext, session: string, received?: readonly { app: string; head: string }[]) {
			const receipt = !!received;
			if (receipt && (veto() || !local() || s.lead || s.command?.held())) return;
			const start = epoch, g = receipt ? { session, from: '', expires: cfg.now() + GRANT_MS, todos: structuredClone(snapshotOfBranch(s.branch())) } : grant;
			if (!g) return;
			return async () => {
				const branches = await askBranches(pi.events, session, true, undefined, true);
				if (!branches) throw new Error("no reliable branch answer from the ledger");
				// A branch that rides in a train is the train's to merge (docs/specs/2026-12-23-car-settle.md).
				const now = snapshotOfBranch(s.branch()), rides = new Set(isSnapshotV1(now) ? now.tasks.filter(t => ridingLinks(t).length).map(t => t.id) : []);
				const onTrain = (b: BranchEntry) => {
					if (!received) return rides.has(b.id);
					const repo = b.repo && repoAt(b.repo);
					return repo && received.some(r => r.app && r.head === b.head && carRepos(cfg.cwd(), r.app).some(dir => repoOf(dir) === repo));
				};
				const bad = branches.find(b => b.error !== undefined || (b.state !== "merged" && b.state !== "deleted" && !onTrain(b)));
				if (bad) throw new Error(`branch ${bad.ref} is ${bad.state ?? "unread"}`);
				const [lead, facts] = await Promise.all([readLead(), probe.gather()]);
				const blockers = probe.verdict(facts);
				if (blockers.length) throw new Error(blockers.join("; "));
				if (c.hasPendingMessages()) throw new Error("messages wait in your queue");
				const stale = receipt ? start !== epoch || !c.isIdle() || s.lead || s.command?.held() : g !== grant || lead !== g.from;
				if (!local() || d.duty() !== "coordinator" || veto() || stale || g.session !== me() || session !== c.sessionManager.getSessionId() || cfg.now() >= g.expires) throw new Error("wrap approval expired or work changed");
				const snapshot = snapshotOfBranch(s.branch());
				if (!isDeepStrictEqual(snapshot, g.todos)) throw new Error("todo list changed after the lead's request");
				if (snapshot !== undefined && !isSnapshotV1(snapshot)) throw new Error("unreadable todo list");
				for (const task of snapshot?.tasks ?? []) {
					if (task.status === "deleted") continue;
					if (task.status !== "completed") throw new Error("open todos");
					const bound = (task.metadata as { boundBranch?: { repo?: string; ref?: string } } | undefined)?.boundBranch;
					if (bound && !branches.some(b => b.id === task.id && b.repo === bound.repo && b.ref === bound.ref)) throw new Error(`unread branch for #${task.id}`);
				}
				if (!launchQueueClear(queueDir(join(guiDir, "capacity")), me())) throw new Error("launch queue has work or could not be read");
				const pending = pendingDecisions(pi, me());
				if (pending.length) throw new Error(`boss decision pending: ${pending.join("; ")}`);
				checkObligations(kit, session);
			};
		},
	};
}
