import { randomUUID } from "node:crypto";
import { allyLabel } from "./boardauto.ts";
import { isMainKind } from "./duty.ts";
import { autoSummary } from "./autostate.ts";
import { sessionMark } from "./netdata.ts";
import { createHeadReach, headIdOf, headInfo } from "./reachhead.ts";
import { type Kind, type Party, ROLE_WORDS, stamp, type Stamp, type Why, WHYS } from "./header.ts";
import { isHead, isSub, type Pane, panes, parentOf, type Session, towerModel, workspaces, type Workspace } from "./herdr.ts";
import type { Kit, Scope, SendResult } from "./state.ts";
import { inside } from "./link/routing.ts";
import { type Ctx, makeCtx } from "./server/client.ts";
import { slotOf, towerId } from "./server/record.ts";
import { noteLedger } from "./server/ledger.ts";
import { ensureTowerVia, STOPPED, type TowerAnswer } from "./server/towerclient.ts";
import { DELIVERY_UNKNOWN } from "./server/confirmsend.ts";

export { STOPPED };
import { towerRunsEnabled } from "./server/towerruns.ts";
import { serverCli, VERSION } from "./server/version.ts";
import { ensureTower } from "./towertab.ts";
import { listRetrying } from "./pane-warnings.ts";
import { trustDir } from "./trust/files.ts";
import { holdsTopic, readTopic, topicLine, topicsDir } from "./topic.ts";

const OUTBOX = "intercom:outbox-request", OUTBOX_RESULT = "intercom:outbox-result", SEND_MS = 30_000;
/** pi-intercom gives a send 10 s for the receiver's receipt, and calls the lack of one `session_unavailable`: the message went out all the same. */
const late = (r: SendResult): SendResult => (r.status === "failed" && r.detail === "Send timeout" ? { ...r, code: DELIVERY_UNKNOWN } : r);
/** Each send reads the broker's whole session list first, so a broadcast to all at once made the broker too slow for its own receipts (47 recipients, 12/26). */
const AT_ONCE = 6;
/** When a failed send to a tower identity is tried again, counted from the first failure, and how often the identity is looked for meanwhile. */
const TOWER_RETRY_AT = [2000, 5000, 10_000, 20_000], TOWER_POLL_MS = 500;

/** Live sessions whose pane carries an `sb_role` token: the sessions that joined the net, and towers. */
export function netMembers(sessions: Session[], ps: Pane[]) {
	return sessions.flatMap((s) => {
		const { workspace, tab, paneId } = s.herdrLocation ?? {};
		const tokens = ps.find((p) => p.pane_id === paneId)?.tokens, role = tokens?.sb_role;
		// A main's kind is its pane's `sb_duty` (presence.ts); an unknown value, or a main of an older sb that publishes none, has none.
		const duty = role === "main" && isMainKind(tokens?.sb_duty) ? tokens.sb_duty : undefined;
		return workspace && tab && role ? [{ s, role, tab, workspace, ...(duty ? { duty } : {}) }] : [];
	});
}
type Member = ReturnType<typeof netMembers>[number];
export const nameOf = (s?: Session) => (s ? (s.name ?? s.id) : "");

/** How a session reaches the rest of the net: one message, a broadcast, the coordinators' status, and the tower of a workspace. `server`: the way to the sb server (a pi session's look supplies its own). */
export function createReach({ pi, cfg, s, guiDir, me, role, tell }: Kit, server: { ctx(): Ctx } = {
	ctx: () => makeCtx({ slot: slotOf(cfg.stateDir ?? guiDir, cfg.env), version: VERSION, cli: serverCli(), by: `session "${(s.ownName || me() || "unnamed").replace(/["\n]/g, " ")}" (${me().slice(0, 8) || "no id"})`, env: cfg.env, now: cfg.now }),
}, limits: { retryCapMs?: number } = {}) {
	const { run, api, sleep } = cfg;
	const nonce = randomUUID().slice(0, 8);
	let requests = 0, toldStopped = false;
	const sendOnce = (to: string, message: string, requestId: string, exact: boolean, confirm: boolean, quiet = false) =>
		new Promise<SendResult>((resolve) => {
			const done = (result: SendResult) => {
				off();
				clearTimeout(timeout);
				resolve(result);
			};
			const off = pi.events.on(OUTBOX_RESULT, (data) => (data as SendResult).requestId === requestId && done(late(data as SendResult)));
			const timeout = setTimeout(() => done({ status: "failed", code: DELIVERY_UNKNOWN, detail: `no result within ${SEND_MS / 1000} s` }), SEND_MS);
			pi.events.emit(OUTBOX, { version: 1, requestId, extensionId: "pi-straw-boss", extensionName: "Pi Straw Boss", to, message, ...(exact ? { exact: true } : {}), ...(confirm ? { confirm: true } : {}), ...(quiet ? { noWake: true } : {}) });
		});
	const live = async (id: string) => {
		try {
			return (await s.c.listSessions()).some((x) => x.id === id);
		} catch {
			return false;
		}
	};
	/**
	 * One message. The broker never sends a message again by itself and pi-intercom's outbox cannot tell an unknown outcome from a refusal (docs/specs/2026-10-26-sb-backend.md, Queueing and
	 * concurrency), so a failed send to a tower identity of the sb server (`sb-tower-*`) is tried again, whatever the reason: at 2, 5, 10, and 20 s after the first failure (the restart budget is 30 s), or at
	 * once when the identity is live again. pi-intercom's outbox refuses a request id it already used, so a retry goes under `<request id>~r<n>`; the tower service's dedupe makes a retry safe. `exact`: `to` is a session id read from the net, and the sb server's outbox (server/kit.ts) sends to that session alone, never to a name or prefix in its place (FWD-F003); `confirm`: and counts it only when that session took it (server/confirmsend.ts), for a car slip's forward and a reply that settles one (FWD-F005); pi-intercom's outbox ignores both.
	 */
	/** `quiet`: the receiver reads it on its next turn instead of starting one (pi-intercom's `noWake`; only the sb server's outbox, server/kit.ts, passes it on). */
	const send = async (to: string, message: string, exact = false, confirm = false, quiet = false) => {
		// pi-intercom keeps a message id per sender session and refuses it again with other content, and a restarted pi keeps its session id: the id carries this process's own nonce.
		const requestId = `straw-boss-${me()}-${nonce}-${++requests}`;
		const began = limits.retryCapMs === undefined ? 0 : cfg.now(), capped = () => limits.retryCapMs !== undefined && cfg.now() - began >= limits.retryCapMs;
		let result = await sendOnce(to, message, requestId, exact, confirm, quiet), unknown = result.code === DELIVERY_UNKNOWN;
		if (!to.startsWith("sb-tower-") && !to.startsWith("sb-head")) return result;
		// `retryCapMs` (the server's reach, for a run's tool, whose request is held 30 s) stops the retries once that much time has gone, so the tool never fails while a resend is still under way (B5R-F008).
		for (let n = 1, waited = 0; n <= TOWER_RETRY_AT.length && (result.status === "failed" || result.status === "blocked") && !capped(); n++) {
			const at = TOWER_RETRY_AT[n - 1]!;
			while (waited < at && !capped()) {
				const step = Math.min(TOWER_POLL_MS, at - waited);
				await sleep(step);
				waited += step;
				if (await live(to)) break;
			}
			if (capped()) break;
			result = await sendOnce(to, message, `${requestId}~r${n}`, exact, confirm, quiet);
			unknown ||= result.code === DELIVERY_UNKNOWN;
		}
		// A try whose outcome is unknown may have reached the tower, so the send's is unknown too, whatever a later try said (a tower gone meanwhile): its sender keeps what it holds for it (MIDRUN5-F002).
		return unknown && result.status !== "sent" ? { ...result, status: "failed", code: DELIVERY_UNKNOWN } : result;
	};
	/**
	 * The tower of this workspace, or of another by id or label. A missing tower is opened only in this workspace: by /boss tower, by a main, or by the guard's rule. With
	 * `towerRuns.enabled` the sb server makes it (it starts no pi); `boss` is the boss's own command, which may start a server that was stopped on purpose.
	 */
	/** `retry` (B7, RV-F002): call_tower's own lookup reads the session list again on a timeout or a reconnect; every other caller (the server's gate and runs) reads it once. */
	const openTower = async (query?: string, create = s.isMain, boss = false, view = false, retry = false) => {
		const all = await workspaces(run);
		const found = all.filter((w) => (query ? w.workspace_id === query || w.label === query : w.workspace_id === s.at.workspaceId));
		if (found.length !== 1) {
			throw new Error(`${found.length ? "Several workspaces match" : "No workspace matches"} "${query}". Workspaces: ${all.map((w) => `${w.workspace_id} (${w.label})`).join(", ")}`);
		}
		// A sub workspace never has a tower: its parent workspace's tower serves it.
		const asked = found[0]!;
		const target = isSub(asked) ? parentOf(all, asked) : asked;
		if (!target) throw new Error(`${asked.label} is a sub workspace with no open parent workspace, so it has no tower; open the parent workspace first`);
		if (s.isTower && target.workspace_id === s.at.workspaceId) throw new Error("This session is the tower of that workspace");
		const live = async (id: string) => (await (retry ? listRetrying(s.c, sleep) : s.c.listSessions())).some((x) => x.id === id);
		const held = target.tokens?.tower;
		if (!create || target.workspace_id !== s.at.workspaceId) {
			if (held && (await live(held))) return { target, routed: target !== asked ? asked : undefined, id: held, opened: false };
			throw new Error(`${target.label} has no tower yet: it opens when a chatter there promotes itself to main`);
		}
		if (towerRunsEnabled(cfg.stateDir ?? guiDir)) {
			// A legacy resident already has a tab. A managed identity may be live without a viewer.
			if (held && (!view || held !== towerId(server.ctx().slot, target.workspace_id)) && (await live(held))) return { target, routed: target !== asked ? asked : undefined, id: held, opened: false };
			const got = await ensureTowerVia(server.ctx(), { workspace: target.workspace_id, cwd: process.cwd(), boss, view }).catch((error: Error) => {
				// A server stopped on purpose is told once per session, whichever automatic path (a promotion, the guard) hit it first; the error still goes to the caller.
				if (error.message === STOPPED && !toldStopped) tell(`Straw Boss: ${STOPPED}`, "warning"), toldStopped = true;
				throw error;
			});
			return { target, routed: target !== asked ? asked : undefined, id: got.id, opened: got.opened, tab: got.tab };
		}
		const moveFirst = (tabId: string) => api("tab.move", { tab_id: tabId, insert_index: 0 }).catch((error: Error) => tell(`Straw Boss: could not move the tower tab first: ${error.message}`, "warning"));
		return { target, routed: target !== asked ? asked : undefined, ...(await ensureTower({ run, sleep, live, moveFirst, model: towerModel(guiDir), trustDir: trustDir(guiDir) }, target, process.cwd())) };
	};
	/** What an ally may see of the net: in a remote turn or an ally run only the workspaces with a pane inside the project the senders' teams bind (none when they bind several), and in them only the sessions whose pane is inside it. */
	const scopeOf = (within: { project: string | undefined } | undefined, ps: Pane[]) => ({
		bound: (workspaceId: string) => !within || (within.project !== undefined && ps.some((p) => p.workspace_id === workspaceId && p.cwd && inside(p.cwd, within.project!))),
		here: (x: Session | undefined) => !within || (within.project !== undefined && ps.some((p) => p.pane_id === x?.herdrLocation?.paneId && p.cwd && inside(p.cwd, within.project!))),
	});
	/** `within`: a remote turn or an ally run asks, so the answer is scoped like `tower_list`, and every label and name in it goes through the one gate for text that leaves for an ally. */
	const status = async (within?: { project: string | undefined }) => {
		const L = <T extends string | undefined>(t: T): T | string => (within ? allyLabel(t) : t);
		const sessions = await s.c.listSessions();
		const [ps, all] = [await panes(run), await workspaces(run)];
		const { bound, here } = scopeOf(within, ps);
		const mine = all.find((w) => w.workspace_id === s.at.workspaceId);
		const towerOf = (w?: Workspace) => {
			const x = sessions.find((y) => y.id === w?.tokens?.tower);
			return x && w && { workspace: L(w.label), id: x.id, name: L(nameOf(x)) };
		};
		const own = netMembers(sessions, ps).filter((m) => m.workspace.id === s.at.workspaceId && m.role !== "tower" && here(m.s));
		const tabs = Object.values(Object.groupBy(own, (m) => m.tab.id)).map((group = []) => ({
			id: group[0]?.tab.id,
			label: L(group[0]?.tab.label),
			main: group.find((m) => m.role === "main")?.s.id ?? null,
			kind: group.find((m) => m.role === "main")?.duty ?? null,
			...(group.find((m) => m.role === "train") ? { train: group.find((m) => m.role === "train")!.s.id } : {}),
			sessions: group.length,
		}));
		return {
			me: { id: me(), role: role() },
			workspace: { id: s.at.workspaceId, label: L(mine?.label) },
			head: within ? null : headInfo(sessions, ps, all),
			...(within ? {} : { auto: autoSummary(guiDir) }),
			tower: towerOf(mine) ?? null,
			tabs,
			towers: all.filter((w) => w !== mine && !isHead(w) && bound(w.workspace_id)).flatMap((w) => towerOf(w) ?? []),
		};
	};
	/** One reading of the net: the live sessions, every pane, every workspace. */
	const read = async (retry = false) => {
		const [sessions, ps, all] = await Promise.all([retry ? listRetrying(s.c, sleep) : s.c.listSessions(), panes(run), workspaces(run)]);
		return { sessions, ps, all };
	};
	type Net = Awaited<ReturnType<typeof read>>;
	const ROLES = new Set<string>(ROLE_WORDS);
	/** A session as a header names it: its role is the one its pane's token publishes, `session` for a pi that did not join. The head tower is a tower, and the one `head=yes` is for. */
	const partyOf = (x: Session, net: Net): Party => {
		const token = net.ps.find((p) => p.pane_id === x.herdrLocation?.paneId)?.tokens?.sb_role ?? "", head = x.id === headIdOf(net.all);
		const role = head ? "tower" : ROLES.has(token) ? (token as Party["role"]) : "session";
		const workspace = x.herdrLocation?.workspace;
		return { name: nameOf(x) || x.id, id: x.id, role, ...(head ? { head: true } : {}), ...(workspace?.label ? { workspace: workspace.label } : {}) };
	};
	const selfParty = (net: Net): Party => {
		const mine = net.sessions.find((x) => x.id === me()), workspace = net.all.find((w) => w.workspace_id === s.at.workspaceId), head = me() === headIdOf(net.all);
		return { name: nameOf(mine) || s.ownName || me(), id: me(), role: role() ?? "session", ...(head ? { head: true } : {}), ...(head ? { workspace: "head" } : workspace ? { workspace: workspace.label } : {}) };
	};
	/** The message under its header, once for the whole audience: every recipient reads the same line, with the others named in it. */
	const deliver = async (targets: Session[], message: string, kind: Kind, scope: string, reply: boolean, net: Net, origin?: string, why?: Why, extra: Pick<Stamp, "ask" | "relay" | "inReplyTo" | "wait" | "fwd" | "fwdFrom" | "peer" | "waitsOn" | "handedTo" | "dlv" | "route" | "fork" | "item"> = {}, confirm = false, quiet = false) => {
		const line = stamp({ from: selfParty(net), kind, scope, to: targets.map((x) => partyOf(x, net)), reply, ...(origin ?? s.remoteOrigin ? { origin: (origin ?? s.remoteOrigin)! } : {}), ...(why ? { why } : {}), ...extra }, message);
		const results: (SendResult & { id: string; name: string })[] = [], queue = [...targets.entries()];
		await Promise.all(Array.from({ length: AT_ONCE }, async () => {
			for (let next = queue.shift(); next; next = queue.shift()) results[next[0]] = { id: next[1].id, name: nameOf(next[1]), ...(await send(next[1].id, line, true, confirm, quiet)) };
		}));
		return results;
	};
	/** One session by id, with a header. The result is intercom's. `quiet`: a note the receiver reads on its next turn, which starts none (the sb server's sends only). */
	const post = async (to: string, message: string, kind: Kind, scope: string, reply: boolean, origin?: string, why?: Why, extra: Pick<Stamp, "wait" | "fwd" | "fwdFrom" | "peer" | "waitsOn" | "handedTo" | "dlv" | "route" | "fork" | "item"> = {}, confirm = false, retry = false, quiet = false): Promise<SendResult> => {
		const net = await read(retry);
		const [result] = await deliver([net.sessions.find((x) => x.id === to) ?? { id: to }], message, kind, scope, reply, net, origin, why, extra, confirm, quiet);
		return result!;
	};
	/**
	 * `why` (D19) is milestone, shared, or blocked; a caller that gives none is sent as `unspecified`, which the tower wakes for as it does for `blocked`. A word outside the set is refused before anything is sent. A call the tower took is a `call_tower` event of the ledger (server/ledger.ts), its id intercom's request id without a retry's `~r<n>`.
	 */
	const callTower = async (message: string, workspace: string | undefined, reply = true, why?: string, extra: Pick<Stamp, "waitsOn" | "wait" | "dlv" | "route" | "fork" | "wrapped"> = {}) => {
		if (why !== undefined && !(WHYS as readonly string[]).includes(why)) throw new Error(`why is ${WHYS.join(", ")}, not ${JSON.stringify(why)}`);
		const reason: Why = (why as Why | undefined) ?? "unspecified";
		const tower = await openTower(workspace, undefined, undefined, undefined, true);
		const result = await post(tower.id, message, "call_tower", "tower", reply, undefined, reason, extra, false, true);
		if (result.status !== "sent") throw new Error(`The tower of ${tower.target.label} did not take the message: ${result.status} ${result.code ?? ""} ${result.detail ?? ""}`.trim());
		noteLedger(guiDir, { kind: "call_tower", id: result.requestId?.replace(/~r\d+$/, "") ?? tower.id, session: me(), workspace: s.at?.workspaceId, why: reason }, cfg.now(), (text) => tell(text, "warning"));
		const via = tower.routed ? ` (${tower.routed.label} is a sub workspace)` : "";
		const text = `Sent to the tower of ${tower.target.label}${via}${tower.opened ? " (opened it)" : ""}. ${reply ? "It replies through intercom." : "It is told no reply is expected."}`;
		return { text, details: { workspace: tower.target.workspace_id, towerId: tower.id, opened: tower.opened, status: result.status } };
	};

	/** Who a message for a workspace's tower reaches: its live tower; in a workspace without one, its mains, else its members (a tower only coordinates, so a workspace without one still has someone to hear). */
	const stationsOf = (net: Net) => {
		const members = netMembers(net.sessions, net.ps);
		return net.all.filter((w) => !isSub(w) && !isHead(w)).map((workspace) => {
			const tower = net.sessions.find((x) => x.id === workspace.tokens?.tower);
			const here = members.filter((m) => m.workspace.id === workspace.workspace_id && m.role !== "tower");
			const [mains, plain] = [here.filter((m) => m.role === "main").map((m) => m.s), here.filter((m) => m.role === "member").map((m) => m.s)];
			const [via, sessions]: ["tower" | "main" | "member" | "none", Session[]] = tower ? ["tower", [tower]] : mains.length ? ["main", mains] : plain.length ? ["member", plain] : ["none", []];
			return { workspace, self: workspace.workspace_id === s.at.workspaceId, via, sessions, members: here };
		});
	};
	type Station = ReturnType<typeof stationsOf>[number];
	/** The stations a message from this session can reach: not itself, and not the fallback sessions of its own workspace (its siblings), which are no tower. */
	const reachable = (net: Net) => stationsOf(net).map((st): Station => ({ ...st, sessions: st.sessions.filter((x) => x.id !== me()) })).filter((st) => st.sessions.length && !(st.self && st.via !== "tower"));
	const noTower = (st: Station) => (st.via === "tower" ? undefined : `no tower in ${st.workspace.label}: ${st.via}`);
	const report = (results: Awaited<ReturnType<typeof deliver>>, notes: Map<string, string>, scope: string) => {
		const lost = results.some((r) => r.code === DELIVERY_UNKNOWN);
		const summary = results.map((r) => `${r.name}: ${r.code === DELIVERY_UNKNOWN ? "unconfirmed" : `${r.status}${r.code ? ` (${r.code})` : ""}`}${notes.has(r.id) ? ` [${notes.get(r.id)}]` : ""}`).join("\n") || "no recipients";
		if (results.some((r) => r.status !== "sent")) throw new Error(`Not every recipient received it:\n${summary}${lost ? "\nUnconfirmed: sent, with no receipt in time. It has most likely arrived: do not send it again." : ""}`);
		return { text: `Broadcast to ${results.length} session(s):\n${summary}`, details: { scope, results } };
	};
	const broadcast = async (message: string, scope: Scope, reply = false) => {
		// The head tower takes only the boss's words and answers to its asks (headgate.ts): a broadcast does not go to it.
		const net = await read(), headId = headIdOf(net.all), others = net.sessions.filter((x) => x.id !== me() && x.id !== headId);
		const notes = new Map<string, string>();
		let targets: Session[];
		if (scope === "towers") {
			targets = reachable(net).flatMap((st) => st.sessions.map((x) => (noTower(st) && notes.set(x.id, noTower(st)!), x)));
		} else {
			const inScope = (m: Member) => ({ tab: m.tab.id === s.at.tabId, workspace: m.workspace.id === s.at.workspaceId })[scope as "tab" | "workspace"];
			// tab and workspace reach the net only; all reaches every other pi session on the machine.
			// With the tower runs on, the pi in a standing pane is a run's: it hears the tower's messages as events from the queue, so the identity is the recipient and the pi is not (it would hear twice).
			const runsOn = towerRunsEnabled(guiDir), members = netMembers(others, net.ps), runPis = new Set(runsOn ? members.filter((m) => m.role === "tower").map((m) => m.s.id) : []);
			const identity = (m: Member) => net.sessions.find((x) => x.id === net.all.find((w) => w.workspace_id === m.workspace.id)?.tokens?.tower);
			targets = scope === "all" ? others.filter((x) => !runPis.has(x.id)) : [...new Set(members.filter(inScope).flatMap((m) => (runPis.has(m.s.id) ? [identity(m)] : [m.s])).filter((x): x is Session => x !== undefined))];
		}
		return report(await deliver(targets, message, "broadcast", scope, reply, net), notes, scope);
	};

	/** Every workspace's tower for a tower to choose from: who hears a message for it, what that session is doing, and what each tab is working on. */
	const towerList = async (within?: { project: string | undefined }) => {
		// In a remote turn or an ally run every label and name goes through the one gate for text that leaves for an ally.
		const L = <T extends string | undefined>(t: T): T | string => (within ? allyLabel(t) : t);
		const net = await read(), mark = (x: Session) => ({ id: x.id, name: L(nameOf(x)), state: sessionMark(x, net.ps.find((p) => p.pane_id === x.herdrLocation?.paneId)) });
		const mine = net.all.find((w) => w.workspace_id === s.at.workspaceId);
		const { bound, here } = scopeOf(within, net.ps);
		const towers = stationsOf(net).filter((st) => bound(st.workspace.workspace_id)).map((st) => {
			const tabs = Object.values(Object.groupBy(st.members.filter((m) => here(m.s)), (m) => m.tab.id)).map((group = []) => ({ label: L(group[0]!.tab.label), main: L(nameOf(group.find((m) => m.role === "main")?.s)) || null, kind: group.find((m) => m.role === "main")?.duty ?? null, ...((t) => (t && !within ? { topic: topicLine(t) } : {}))(((m) => (m && holdsTopic(m) ? readTopic(topicsDir(guiDir), m.s.id) : undefined))(group.find((m) => m.role === "main"))), ...(group.some((m) => m.role === "train") ? { train: L(nameOf(group.find((m) => m.role === "train")!.s)) } : {}), members: group.filter((m) => m.role === "member").map((m) => L(nameOf(m.s))) }));
			return { workspace: { id: st.workspace.workspace_id, label: L(st.workspace.label) }, self: st.self, reach: st.via, sessions: st.sessions.filter(here).map(mark), tabs };
		});
		const result = { me: { id: me(), role: role(), workspace: { id: s.at.workspaceId, label: L(mine?.label) } }, head: within ? null : headInfo(net.sessions, net.ps, net.all), towers };
		return { text: JSON.stringify(result, null, 2), details: result };
	};
	/** One tower by workspace id or label (a sub workspace goes to its parent), or every other tower; a workspace without a tower is reached through its mains, else its members. */
	const towerSend = async (message: string, workspace: string | undefined, reply = false, stamped: Pick<Stamp, "fwd" | "fwdFrom" | "dlv"> = {}) => {
		const net = await read(), stations = reachable(net), notes = new Map<string, string>();
		let chosen = stations;
		if (workspace !== undefined) {
			// The head tower is in no workspace a tower answers for: its workspace, its label, and its session id (`sb-head`, `sb-head-<slot8>`) all name the head, which takes only `head: true` with the ask id (0.77.3).
			const headWs = net.all.find(isHead), headId = headIdOf(net.all), headName = net.sessions.find((x) => x.id === headId)?.name;
			if ((headWs && (workspace === headWs.workspace_id || workspace === headWs.label)) || workspace === headId || (headName !== undefined && workspace === headName) || /^sb-head(-[0-9a-f]{8})?$/.test(workspace)) throw new Error(`"${workspace}" is the head tower: use head: true with inReplyTo (the ask id, H<n>, of its message to you), not workspace`);
			const found = net.all.filter((w) => w.workspace_id === workspace || w.label === workspace);
			if (found.length !== 1) throw new Error(`${found.length ? "Several workspaces match" : "No workspace matches"} "${workspace}". Workspaces: ${net.all.map((w) => `${w.workspace_id} (${w.label})`).join(", ")}`);
			const asked = found[0]!, target = isSub(asked) ? parentOf(net.all, asked) : asked;
			if (!target) throw new Error(`${asked.label} is a sub workspace with no open parent workspace, so it has no tower`);
			chosen = stations.filter((st) => st.workspace === target);
			if (!chosen.length) {
				const st = stationsOf(net).find((x) => x.workspace === target);
				throw new Error(st?.self && st.via === "tower" ? "This session is the tower of that workspace" : `${target.label} has no tower and no joined session to hear a message`);
			}
		}
		const targets = chosen.flatMap((st) => st.sessions.map((x) => (noTower(st) && notes.set(x.id, noTower(st)!), x)));
		return report(await deliver(targets, message, "tower_send", workspace === undefined ? "towers" : "tower", reply, net, undefined, undefined, stamped, stamped.fwd !== undefined), notes, workspace === undefined ? "towers" : "tower");
	};
	const { forward, answerHead } = createHeadReach({ read, deliver });
	/** A resident tower of this build hands its workspace to the sb server (docs/specs/2026-10-26-sb-backend.md, Migration from resident towers): the server takes this pane as the standing pane. */
	const handOver = (workspace: string, pane: string): Promise<TowerAnswer> => ensureTowerVia(server.ctx(), { workspace, pane, cwd: process.cwd(), pid: process.pid });
	return { send, post, callTower, openTower, handOver, status, broadcast, towerList, towerSend, forward, answerHead, read };
}
export type Reach = ReturnType<typeof createReach>;
