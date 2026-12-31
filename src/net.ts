import { homedir } from "node:os";
import { basename, join, sep } from "node:path";
import { commanding, type Mark, markOf, type Row, sessionMark, subagentsOfAll } from "./netdata.ts";
import { attention } from "./coordination/domain/projection.ts";
import { displayJson } from "./displayfiles.ts";
import { tabsOf } from "./coordination/domain/roster.ts";
import { sessionRoster } from "./coordination/session-roster.ts";
import { cutCards } from "./waitbudget.ts";
import { type HeadChapter, type HeadSeam, headUnit, serviceMark } from "./nethead.ts";
import { type HerdrRun, type HerdrWorld, isHead, isSub, type Pane, parentOf, type Session, type Workspace, worldOf } from "./herdr.ts";
import { type Relayed, withPending } from "./ask.ts";
import { canonical } from "./history.ts";
import type { EventReader } from "./history/file.ts";
import { trackActivity } from "./activity.ts";
import type { PlainPanes } from "./plainpanes.ts";
import { type CoordinatorDuty, isCoordinatorDuty } from "./duty.ts";
import { trainFromToken } from "./trainrole.ts";
import type { NetLoad, YardJoin, Yards } from "./train/yardview.ts";
import type { BoardSeam } from "./boardview.ts";
import type { LinesView } from "./lineview.ts";
import { settleRests, type WatchBook } from "./restnet.ts";
import type { TrustAsk } from "./trust/types.ts";
import type { AutoSnap, Base, BossWait, Net, Outpost, Queued, Tab, TowerService, Unit, WaitCardView } from "./contracts/snapshot.ts";
export type { AutoSnap, Base, BossWait, Compact, MemoryProposal, MemorySummary, Net, Outpost, Queued, RemoteBox, RunDialog, Tab, TowerService, Unit, WaitCardView, WaitPressView } from "./contracts/snapshot.ts";

export type TowerView = TowerService & { queue: Queued[]; file?: string; /** A server-issued event session only. No id selects the tower's comms. */ eventReader?(workspace: string, id?: string): EventReader | undefined; /** The session files of the live ally runs, by run id. */ allyFiles?: Record<string, string>; /** The session files of the recent event runs, by run id. */ eventFiles?: Record<string, string> };
/** What the server may read for a key: the registry entry is the allow list, and paths never come from the browser. */
export interface Ref { key: string; base: string; name: string; role: string; file?: string; guard?: EventReader; pane?: string; /** The head tower's chapters, oldest first (the last is `file`): the history chains through them (watch.ts). */ chapters?: HeadChapter[] }
export interface Found extends Ref { live: boolean; successor?: string }
/** Which sessions are one agent (server/agents.ts). `look` takes the sessions of a reading; `of` gives a session's agent, its step and the session before it, and nothing for one that is the first of its agent; `heir` is the live session that goes on for one that left. */
export interface Agents { look(live: ReadonlySet<string>): Promise<void>; of(id: string): Pick<Unit, "agent" | "step" | "from">; /** Just one link, without rebuilding the whole line at every step. */ before?(id: string): string | undefined; heir(id: string): string | undefined }
export interface NetInput { command?: string | null; /** The tower service of a workspace, when the sb server runs towers there. */ services?(workspace: string): TowerView | undefined; /** The head tower: its key, asks, and chapters. */ head?: HeadSeam; sessions: Session[]; panes: Pane[]; workspaces: Workspace[]; children(pane: Pane | undefined): Row[]; sessionDir?: string; /** The sessions that hold a project's lead seat (lead.ts). */ leads?: ReadonlySet<string> }

const RECENT_MS = 10 * 60_000;

type Raiser = NonNullable<WaitCardView["from"]>;
/** The session ids of the raisers that the net does not have, by what the page gets of them: the server's reading asks who goes on for them (`follow`), and the id itself never leaves. */
const left = new WeakMap<Raiser, string>();
/** A raiser as the page gets it: the unit key when the net has the session, not its id. */
function raiserView({ id, ...rest }: Raiser, keys: Map<string, string>): Raiser {
	const key = id && keys.get(id), view = { ...rest, ...(key ? { key } : {}) };
	if (id && !key) left.set(view, id);
	return view;
}
/** The cards whose raiser has left the net name the session its agent goes on in, if there is one. The cards stay on the tower that holds them, for the same pages. */
function follow(net: Net, agents: Agents | undefined) {
	for (const tower of [...net.bases.map((b) => b.tower), net.head]) for (const { card } of tower?.service?.memory?.bossWaits ?? []) {
		const id = card?.from && left.get(card.from), key = id && agents?.heir(id);
		if (key) Object.assign(card!.from!, { key, heir: true });
	}
}
// A base needs a tower or a joined session. Its other pi panes appear under `outside` unless they are closing (`sb_closing`).
// `refs` allows only files under pi's session directory or files verified by the tower's event reader.
export function buildNet({ sessions, panes: ps, workspaces: all, children, services, head, leads, command, sessionDir = join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"), "sessions") }: NetInput, refs = new Map<string, Ref>()): Net {
	// Readable: a .jsonl really under pi's sessions directory (symlinks resolved), named for its intercom session (during /new the pane names the
	// next file first). The registry keeps the resolved path, so the reader and the input check compare like with like.
	const root = canonical(sessionDir), readable = (file?: string, id?: string, real = file?.endsWith(".jsonl") ? canonical(file) : undefined) => (real && real.startsWith(root + sep) && (!id || basename(real).endsWith(`_${id}.jsonl`)) ? real : undefined);
	const piFile = (pane: Pane | undefined, id: string) => readable(pane?.agent === "pi" ? pane.agent_session?.value : undefined, id);
	const { joined, paneOf, sessionAt } = sessionRoster(sessions, ps);
	const note = (mark: Mark, status?: string) => ({ working: status, waiting: "waiting on a question" })[mark as "working"];
	const towerOf = (w: Workspace) => sessions.find((s) => s.id === w.tokens?.tower);
	// A tower launches subagents too: they hang under it, as a member's hang under the member.
	const towers = all.filter((w) => !isSub(w) && !isHead(w)).flatMap((w) => ((t) => (t ? [t] : []))(towerOf(w)));
	const rowsOf = new Map([...joined, ...towers.map((s) => ({ s, pane: paneOf(s) }))].map(({ s, pane }) => [s.id, children(pane)]));
	// A sub workspace that already shows as a launched subagent is not an outpost as well.
	const claimed = new Set([...rowsOf.values()].flat().map((r) => r.workspace));
	const held = new Set([...joined.map((j) => j.pane?.pane_id), ...[...rowsOf.values()].flat().map((r) => r.pane)]);
	const keep = (r: Ref) => (refs.set(r.key, r), r.key);
	// A session that did not join still dispatches the simple way (sb's host takes any session): its workers hang under it as a main's do, and their panes are no outside units of their own.
	const outsideKids = new Map(ps.filter((p) => p.agent === "pi" && !held.has(p.pane_id)).map((p) => [p.pane_id, children(p)] as const));
	for (const rows of outsideKids.values()) for (const r of rows) if (r.pane) held.add(r.pane);
	const unitsOf = (rows: Row[], launcher: string, base: string) => rows.map((r): Unit => {
		const key = keep({ key: r.id ?? `${launcher}/${r.text}`, base, name: r.text, role: "subagent", file: readable(r.file), pane: r.pane });
		return { id: key, key, control: Boolean(r.pane), name: r.text, ...(r.alias ? { alias: r.alias } : {}), role: "subagent", ...(r.steeredAt && { steeredAt: r.steeredAt }), ...(r.duty ? { duty: r.duty } : {}), mark: r.mark, note: r.note, subs: [], ...(r.ended && { ended: true, ...(r.endedAt !== undefined && { endedAt: r.endedAt }) }) };
	});
	const subsOf = (launcher: string, base: string) => unitsOf(rowsOf.get(launcher) ?? [], launcher, base);
	const towerKeys = new Map<string, string>();
	const bases = all.filter((w) => !isSub(w) && !isHead(w)).flatMap((w): Base[] => {
		const mine = joined.filter((j) => j.base === w.workspace_id && j.tab);
		const tabs = tabsOf(mine).map(({ tab, members }): Tab => ({
			id: tab.id,
			label: tab.label,
			units: members.map(({ s, pane, role }): Unit => {
				const subs = subsOf(s.id, w.workspace_id), mark = commanding(sessionMark(s, pane), subs.map((c) => c.mark));
				const key = keep({ key: s.id, base: w.workspace_id, name: s.name ?? s.id, role, file: piFile(pane, s.id), pane: pane?.pane_id }), train = role === "train" ? trainFromToken(pane?.tokens?.sb_train) : undefined, duty = role === "main" && isCoordinatorDuty(pane?.tokens?.sb_duty) ? pane!.tokens!.sb_duty as CoordinatorDuty : undefined;
				return { id: key, key, control: pane?.agent === "pi", name: s.name ?? s.id, role, ...(train ? { train } : {}), ...(duty ? { duty } : {}), ...(role === "main" && command === s.id && { command: true as const }), ...(duty === "standing" && leads?.has(s.id) ? { lead: true as const } : {}), mark, note: note(mark, s.status), subs };
			}),
		}));
		const outposts = all.filter((x) => isSub(x) && parentOf(all, x) === w && !claimed.has(x.workspace_id)).map((x): Outpost => ({ id: x.workspace_id, label: x.label, mark: markOf(x.agent_status) }));
		const tower = towerOf(w), towerPane = tower && paneOf(tower), towerSubs = tower ? subsOf(tower.id, w.workspace_id) : [];
		const outside = ps.filter((p) => p.workspace_id === w.workspace_id && p.agent === "pi" && p.pane_id !== towerPane?.pane_id && !held.has(p.pane_id) && !p.tokens?.sb_closing).flatMap((p): Unit[] => {
			const s = sessionAt(p), file = p.agent_session?.value;
			const key = s?.id ?? (file && basename(file, ".jsonl").split("_").pop());
			if (!key) return [];
			const subs = unitsOf(outsideKids.get(p.pane_id) ?? [], key, w.workspace_id), name = s?.name ?? p.label ?? key.slice(0, 8), mark = commanding(s ? sessionMark(s, p) : markOf(p.agent_status), subs.map((c) => c.mark));
			keep({ key, base: w.workspace_id, name, role: "outside", file: readable(file, s?.id), pane: p.pane_id });
			return [{ id: key, key, control: true, name, role: "outside", mark, note: note(mark, s?.status), subs }];
		});
		const marks = [...towerSubs.map((c) => c.mark), ...tabs.flatMap((t) => t.units.flatMap((u) => [u.mark, ...u.subs.map((c) => c.mark)])), ...outposts.map((o) => o.mark)];
		const mark = attention("base", marks) ?? markOf(w.agent_status);
		if (!tower && !tabs.length) return [];
		// An isolated event's reader rechecks the file even on a cached ref. A refusal never falls back to the ordinary sessions root.
		const view = tower ? services?.(w.workspace_id) : undefined, { queue, file: runFile, allyFiles, eventFiles, eventReader, ...service } = view ?? ({} as Partial<TowerView>);
		const comms = eventReader?.(w.workspace_id), regular = comms ? undefined : view ? readable(runFile) : tower && piFile(towerPane, tower.id);
		const named = tower && keep({ key: tower.id, base: w.workspace_id, name: tower.name ?? tower.id, role: "tower", ...(comms && { guard: comms }), get file() { return comms ? comms() : regular; }, pane: towerPane?.pane_id });
		if (tower && named) towerKeys.set(tower.id, named);
		// An ally run of the service whose session file is known is a unit of its own with no pane (a teammate's message drives it, so nothing is typed into it): the chip on the tower opens its comms read-only.
		const allyRuns = (service.allyRuns ?? []).map((a) => { const file = readable(allyFiles?.[a.id]); return file ? { ...a, key: keep({ key: `ally-${a.id}`, base: w.workspace_id, name: a.label, role: "ally", file }) } : a; });
		// An event run whose session file is known is a read-only unit as well (its handoff note stays on the chip): the tower's own comms are the boss conversation, which an event run does not interrupt.
		const localRuns = (service.localRuns ?? []).map((r) => {
			if (r.kind !== "event") return r;
			const guard = eventReader?.(w.workspace_id, r.id), file = guard ? guard() : readable(eventFiles?.[r.id]);
			return file ? { ...r, key: keep({ key: `run-${r.id}`, base: w.workspace_id, name: r.id.slice(0, 8), role: "run", ...(guard && { guard }), get file() { return guard ? guard() : file; } }) } : r;
		});
		const towerMark = tower ? commanding(sessionMark(tower, towerPane), towerSubs.map((c) => c.mark)) : "unknown";
		return [{ id: w.workspace_id, label: w.label, mark, tower: tower && named ? { name: tower.name ?? tower.id, mark: serviceMark(view ? (service as TowerService) : undefined, towerMark), key: named, control: view ? true : towerPane?.agent === "pi", ...(view ? { service: { ...service, allyRuns, ...(localRuns.length ? { localRuns } : {}) } as TowerService, ...(queue?.length ? { queued: queue } : {}) } : {}), subs: towerSubs } : null, tabs, outposts, outside }];
	});
	const headed = head ? headUnit({ all, sessions, ps, services, seam: head, readable: (file) => readable(file), keep }) : undefined;
	// The cards of the wait for the boss: the raiser's unit key (never its session id) and the budget across every tower, the head's included.
	const keys = new Map<string, string>(towerKeys);
	for (const b of bases) for (const u of [...b.tabs.flatMap((t) => t.units), ...b.outside]) keys.set(u.id, u.key);
	const holders = [...bases.flatMap((b) => (b.tower?.service?.memory ? [b.tower.service] : [])), ...(headed?.head.service?.memory ? [headed.head.service] : [])];
	const keyed = holders.map((h) => ({ ...h.memory!, bossWaits: h.memory!.bossWaits.map((w): BossWait => (w.card?.from ? { ...w, card: { ...w.card, from: raiserView(w.card.from, keys) } } : w)) }));
	cutCards(keyed).forEach((memory, i) => void (holders[i]!.memory = memory));
	if (headed && command !== undefined) headed.head.command = command && (sessions.find(x => x.id === command)?.name || command.slice(0, 8));
	return { bases, ...(headed ?? {}) };
}

/** One reading of Herdr and intercom as a net. */
export async function collectNet({ run, world = worldOf(run), sessions, now = Date.now(), refs, sessionDir, trust, services, head, leads, command, plain }: { command?: () => string | null | undefined; plain?: Pick<PlainPanes, "read">; leads?: () => ReadonlySet<string>; services?(workspace: string): TowerView | undefined; head?: HeadSeam; run: HerdrRun; world?: HerdrWorld; sessions(): Promise<Session[]>; now?: number; refs?: Map<string, Ref>; sessionDir?: string; trust?: { asks(panes: Pane[], workspaces: Workspace[]): TrustAsk[] } }, activity?: (file: string) => unknown): Promise<Net> {
	const [live, { panes: ps, workspaces: all }] = await Promise.all([sessions(), world()]);
	const net = buildNet({ sessions: live, panes: ps, workspaces: all, children: subagentsOfAll(ps, now, undefined, false, activity), sessionDir, ...(services ? { services } : {}), ...(head ? { head } : {}), ...(leads ? { leads: leads() } : {}), command: command?.() }, refs), asks = trust?.asks(ps, all) ?? [];
	const rows = plain?.read(ps, new Set(net.bases.map((b) => b.id)), new Set([...(refs?.values() ?? [])].flatMap((r) => r.pane ?? [])));
	return { ...net, ...(rows?.length ? { plain: rows } : {}), ...(asks.length ? { trust: asks } : {}) };
}

/**
 * The net as the server reads it: each read also refreshes the registry. A key that left the net (the pane closed, or moved to
 * another session) stays findable for ten minutes, the window finished subagents already use. Its successor is the live session its agent goes on in (a rotation, a handover), else the pane's new session (/new, /resume, /fork, /clone).
 */
/** The trains the page draws: the units of the net that are trains (by their panes' tokens) and the keys of the mains, which is all the reader needs of the net to name the unit that runs a train or wrote a yard. */
export function joinOf(net: Net): YardJoin {
	const units = net.bases.flatMap((b) => b.tabs.flatMap((t) => t.units));
	return { trains: units.flatMap((u) => (u.role === "train" && u.train ? [{ key: u.key, project: u.train.project, code: u.train.code }] : [])), mains: new Set(units.filter((u) => u.role === "main").map((u) => u.key)), integrators: new Set(units.filter((u) => u.role === "main" && (u.duty === "integrator" || u.duty === undefined)).map((u) => u.key)) };
}

/** How long each reading took: it shows the net as it was when it began, however late it came (569 s on 2026-12-31). */
const spans = new WeakMap<Net, number>();
export const tookMs = (net: Net): number => spans.get(net) ?? 0;

export function netSource(env: { commandReceipts?: () => import("./contracts/snapshot.ts").CommandReceipt[]; command?: () => string | null | undefined; agents?: Agents; /** The plain terminals, for a source that pages draw from. */ plain?: PlainPanes; leads?: () => ReadonlySet<string>; auto?: () => AutoSnap | undefined; autoable?: () => boolean; /** The resource lines (lineview.ts), from the server's one reading of them. */ lines?: () => LinesView | undefined; /** The server's watches, for why a unit rests (restnet.ts). */ watches?: () => WatchBook | undefined; waking?: () => ReadonlySet<string>; board?: BoardSeam; trainyard?: { yards(join: YardJoin): Yards | undefined; load(): NetLoad | undefined }; services?(workspace: string): TowerView | undefined; head?: HeadSeam; run: HerdrRun; world?: HerdrWorld; sessions(): Promise<Session[]>; sessionDir?: string; hub?: { relayed(sessions: Session[], refs: Map<string, Ref>): Relayed }; trust?: { asks(panes: Pane[], workspaces: Workspace[]): TrustAsk[] } }) {
	let refs = new Map<string, Ref>(), live: Session[] = [];
	const gone = new Map<string, { ref: Ref; at: number }>(), sessions = async () => (live = await env.sessions()), dismissed = new Set<string>(), ended = new Set<string>();
	const lately = trackActivity(), activity = displayJson();
	const drop = (u: { subs: Unit[] }) => (u.subs.forEach((c) => c.ended && ended.add(c.key)), (u.subs = u.subs.filter((c) => !(c.ended && dismissed.has(c.key))))); // finished subagents the page dismissed
	async function read(lite = false): Promise<Net> {
		const next = new Map<string, Ref>(), at = Date.now(), net = await collectNet({ ...env, sessions, refs: next }, activity());
		if (net.head?.command && env.commandReceipts) {
			const receipts = env.commandReceipts();
			if (receipts.length) net.head.commandReceipts = receipts;
		}
		const relayed = env.hub?.relayed(live, next);
		await withPending(net, (key) => next.get(key), relayed, env.board?.waits?.()); // what waiting units wait on, and the dialogs bridges relay; a subagent watching a monitor is not finished, so this comes before the finished are counted
		ended.clear();
		net.bases.forEach((b) => [...(b.tower ? [b.tower] : []), ...b.tabs.flatMap((t) => t.units), ...b.outside].forEach(drop));
		for (const key of dismissed) if (!next.has(key)) dismissed.delete(key); // gone from the net: nothing left to hide
		for (const [key, ref] of refs) if (!next.has(key)) gone.set(key, { ref, at });
		for (const [key, old] of gone) if (next.has(key) || at - old.at > RECENT_MS) gone.delete(key);
		refs = next;
		const seen = lately(net); // after the dialogs and the finished: the marks the page shows
		if (lite) return seen; // a timer's reading (the backstop, the dialog forwarder): the registry and the dialogs' binding, not what only the page draws
		await env.agents?.look(new Set(next.keys()));
		for (const u of seen.bases.flatMap((b) => [...b.tabs.flatMap((t) => t.units), ...b.outside])) Object.assign(u, env.agents?.of(u.key));
		follow(seen, env.agents);
		const files = env.board?.begin?.();
		const board = env.board?.rows(seen, live.map((x) => x.id), files), put = env.board?.away?.(), owned = <T extends { session: string }>(rows: T[]) => rows.map((r) => ({ ...r, agent: env.agents?.of(r.session).agent ?? r.session })), away = put && { ...put, rows: owned(put.rows), needs: owned(put.needs), closed: owned(put.closed) }, cap = board && env.board?.capacity?.(files), pool = board && env.board?.pool?.(), boarded = board || away ? { ...seen, ...(board && { board }), ...(away && { away }), ...(cap ? { capacity: cap } : {}), ...(pool ? { pool } : {}) } : seen, snap = env.auto?.(), lines = env.lines?.(), lined = lines ? { ...boarded, lines } : boarded, able = env.autoable?.() ? { ...lined, autoable: true as const } : lined, shown: Net = snap && (snap.on || snap.pending) ? { ...able, auto: snap } : able, yards = env.trainyard?.yards(joinOf(shown));
		settleRests(shown, { agentOf: (id) => env.agents?.of(id).agent ?? id, before: env.agents?.before ?? ((id) => env.agents?.of(id).from), replyOf: relayed?.replyOf, said: (key) => relayed?.restOf?.(key), watches: env.watches?.(), waking: env.waking?.(), launches: env.board?.launches?.(), now: at }); // after the marks, the lines and the pool
		if (!yards) return shown;
		const load = env.trainyard!.load();
		return { ...shown, yards, ...(load ? { load } : {}) };
	}
	// A reading also binds dialogs, updates activity and replaces the live registry. Run these steps in request order.
	let queue: Promise<void> = Promise.resolve(), latest: { done?: number; result: Promise<Net> } | undefined, next: Promise<Net> | undefined;
	const queued = (lite: boolean) => {
		const result = queue.then(async () => {
			if (next === result) next = undefined;
			const began = Date.now(), net = await read(lite);
			spans.set(net, Date.now() - began);
			return net;
		}), entry: { done?: number; result: Promise<Net> } = { result };
		latest = entry;
		queue = result.then(() => void (entry.done = Date.now()), () => void (latest === entry && (latest = undefined))); // the caller gets the error; later reads still run
		return result;
	};
	return {
		/** A reading that begins after it was asked for. Those asked for while another runs share the one that comes next: a reading each piled up faster than a busy Mac made them, and the page's own came last. */
		read: () => (next ??= queued(false)),
		/** A reading for a timer that only needs the registry and the dialogs bound: the one in flight, or one finished less than `maxAgeMs` ago, is shared (S3 of docs/specs/2026-12-03-priority-load.md). */
		recent: (maxAgeMs: number): Promise<Net> => (latest && (latest.done === undefined || Date.now() - latest.done < maxAgeMs) ? latest.result : queued(true)),
		lookup(key: string): Found | undefined {
			const live = refs.get(key), old = gone.get(key)?.ref;
			if (live) return { ...live, live: true, get file() { return live.file; } };
			if (!old) return ((asleep) => asleep && { ...asleep, live: false })(env.board?.asleep?.(key)); // put away: its history reads on while no pi runs
			const next = env.agents?.heir(key);
			return { ...old, live: false, get file() { return old.file; }, successor: next && refs.has(next) ? next : (old.pane ? [...refs.values()].find((r) => r.pane === old.pane)?.key : undefined) };
		},
		workspace: (id: string): Ref[] => [...refs.values()].filter((r) => r.base === id),
		/** The pane behind a plain terminal's id (plainpanes.ts). */
		plain: (id: string) => env.plain?.get(id),
		refs: (): Ref[] => [...refs.values()], // every unit of the last reading: the operate scope reads the owner of each (operatescope.ts)
		/** Hides a finished subagent from every page until it leaves the net; false for anything else. */
		dismiss: (key: string) => ended.has(key) && Boolean(dismissed.add(key)),
		/** Hides every finished subagent now on the net at once; how many were newly hidden. */
		dismissAll: () => [...ended].filter((key) => !dismissed.has(key) && dismissed.add(key)).length,
	};
}
