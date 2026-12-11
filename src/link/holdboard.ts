import type { HolderCore } from "./holdertypes.ts";
import { Buffer } from "node:buffer";
import { allyLabel } from "../boardauto.ts";
import { activityAge } from "./activity.ts";
import { cleanText, clean, BOARD, forAllies, wireId, type Entry } from "../board.ts";
import { lineEntries } from "../boardline.ts";
import { capDir, readDevice } from "../capacity.ts";
import { readHold } from "../hold.ts";
import { endHolds, readHolds } from "./holds.ts";
import { MAX_BODY_BYTES } from "./wire.ts";
import { restrictLabel } from "./text.ts";
import { createHash } from "node:crypto";
import { shortId } from "./device.ts";
import { buildEnvelope } from "./envelope.ts";
import { RelayError } from "./errors.ts";
import { type BoardWireEntry, type WireCap, encodePlaintext, LIMITS, type Presence, type WireHold, type WorkspaceState } from "./kinds.ts";
import type { RosterState } from "./roster.ts";
import {poolHeadlines,POOL_LIST} from './poolheadlines.ts';
import { POOL_CAP, type PoolTarget } from "./pool.ts";
import { inside, oneTeamEach, resolveDevice, type MemberRef, type NetView } from "./routing.ts";

import { type AllyDevice, type AllyTeam, type AllyBoardEntry, type AllyBoard, listedStatus, BOARD_OFFLINE_MS, BOARD_MAX_AGE_MS, BOARD_MIN_MS, BOARD_REFRESH_MS, BOARD_OFF_MS, CAP_REFRESH_MS, HOLD_GONE_MS, HOLD_CAPS_WAIT_MS, PRESENCE_ONLINE_MS, MAX_LISTED_DEVICES, type TeamRun } from "./holdertypes.ts";
import type { HolderSend } from "./holdsend.ts";

/** An outage of the relay stream shorter than this keeps the time it has been up (B3 review): a relay that drops streams often must not keep a teammate's old board from ever being judged silent. */
export const RECONNECT_MS = 3 * 60_000;
/** The stream's state for the capacity watch, run at each change (holder.ts `onState`): `upSince` stays through a reconnect within `RECONNECT_MS`; `downSince` is the holder's own outage mark, set here as there. */
export function streamState(run: { upSince?: number; downSince?: number }, state: string, now: number): void {
	if (state === "open") run.upSince = run.upSince !== undefined && run.downSince !== undefined && now - run.downSince < RECONNECT_MS ? run.upSince : now;
	run.downSince = state === "open" ? undefined : state === "retrying" ? (run.downSince ?? now) : run.downSince;
}
/** Since when the stream has been up, or null while it is down or has never opened. */
export const linkUpOf = (run: { upSince?: number; downSince?: number }): number | null => (run.upSince !== undefined && run.downSince === undefined ? run.upSince : null);

export class HolderBoard {
	private readonly c: HolderCore;
	private readonly sender: HolderSend;
	constructor(c: HolderCore, sender: HolderSend) { this.c = c; this.sender = sender; }

	private get device() { return this.c.device(); }

	/** A held main's session that pi-intercom's list lacks, since when (`HOLD_GONE_MS`); and when this holder was made (`HOLD_CAPS_WAIT_MS`). */
	private holdMissing = new Map<string, number>();

	// ---- Presence ----------------------------------------------------------------------------------------------------------------------

	async sendPresence(run: TeamRun): Promise<void> {
		const policy = this.c.o.config().teams.get(run.team);
		if (!policy || run.dead || !this.c.running()) return;
		const { state } = this.c.loadTeam(run.team), key = state.keys.get(state.epoch), me = state.members.get(this.device!.keys.id);
		if (!key) return;
		const workspaces = policy.share === "status" ? this.statusOf(await this.c.o.net(true), policy.project) : [];
		const presence: Presence = { label: me?.label ?? this.device!.label, headSeq: state.head.seq, headHash: state.head.hash, workspaces };
		const envelope = buildEnvelope({ team: run.teamId, epoch: state.epoch, teamKey: key, head: state.head, from: this.device!.keys, seq: 0, ts: this.c.now(), kind: "presence", to: [], plaintext: encodePlaintext("presence", presence) });
		await run.client.postEnvelope(run.teamId, envelope);
	}
	/** The bound workspaces (those with a tower inside the project): the tower's state and each tab's. */
	private statusOf(net: NetView, project: string): WorkspaceState[] {
		const towers = net.panes.filter((p) => p.tokens?.sb_role === "tower" && p.cwd && inside(p.cwd, project));
		return towers.flatMap((tower) => {
			const workspace = net.workspaces.find((w) => w.workspace_id === tower.workspace_id);
			if (!workspace) return [];
			const tabs = net.tabs.filter((t) => t.workspace_id === workspace.workspace_id && t.tab_id !== tower.tab_id && net.panes.some((p) => p.tab_id === t.tab_id && p.cwd && inside(p.cwd, project))).map((t) => {
				const states = net.panes.filter((p) => p.tab_id === t.tab_id).map((p) => p.agent_status ?? "unknown");
				return { label: allyLabel(t.label ?? t.tab_id), state: states.includes("blocked") ? "blocked" : states.includes("working") ? "working" : (states[0] ?? "unknown") };
			});
			return [{ label: allyLabel(workspace.label), tower: tower.agent_status ?? "unknown", tabs }];
		});
	}

	/** The devices of every team this holder runs, with what their last presence said. */
	list(only?: readonly string[]): AllyTeam[] {
		const policies = this.c.o.config().teams;
		return [...this.c.runs().values()].flatMap((run): AllyTeam[] => {
			if (run.dead || (only && !only.includes(run.team))) return [];
			let roster: RosterState;
			try {
				roster = this.c.loadTeam(run.team).state;
			} catch {
				return [];
			}
			const devices = [...roster.members].filter(([id]) => id !== this.device!.keys.id).slice(0, MAX_LISTED_DEVICES).map(([id, m]): AllyDevice => {
				const seen = run.presences.get(id), age = seen ? this.c.now() - seen.at : null;
				return { id, short: shortId(id), label: m.label ?? shortId(id), online: age !== null && age <= PRESENCE_ONLINE_MS, ...(m.attended ? {} : { unattended: true as const }), ageMs: age, roster: seen?.presence.headSeq ?? null, workspaces: seen?.presence.workspaces ?? [] };
			});
			return [{ team: run.team, name: policies.get(run.team)?.name ?? run.team.slice(0, 6), devices }];
		});
	}

	// ---- The work board -----------------------------------------------------------------------------------------------------------------

	/** The entries this team gets: live mains whose pane's directory is inside the team's project, joined with the entries they wrote (newest first, at most 24). */
	private boardFor(project: string, device: string, net: NetView, entries: Entry[], shareTickets: boolean): BoardWireEntry[] {
		const panes = new Map(net.panes.map((p) => [p.pane_id, p]));
		const byId = new Map(entries.map((e) => [e.session, e]));
		return net.sessions.flatMap((x): BoardWireEntry[] => {
			const pane = panes.get(x.herdrLocation?.paneId ?? "");
			if (pane?.tokens?.sb_role !== "main" || !pane.cwd || !inside(pane.cwd, project)) return [];
			const e = byId.get(x.id), shown = e && forAllies(e, shareTickets); // an auto-filled entry leaves as the main's name and done count only (spec, Work board, Sharing)
			return [{ id: wireId(device, x.id), workspace: allyLabel(x.herdrLocation?.workspace?.label), tab: allyLabel(x.herdrLocation?.tab?.label), name: allyLabel(x.name), now: shown?.now ?? "", updated: e?.updated ?? 0, items: shown?.items ?? [] }];
		}).sort((a, b) => b.updated - a.updated).slice(0, LIMITS.boardEntries);
	}

	/** One look at the mains' lines (their capacity files, boardline.ts) per tick: each team gets its own board when it changed (at most once per 15 s), once at a stream start, and once an hour unchanged. */
	async sendBoards(): Promise<void> {
		const dir = this.c.o.boardDir;
		if (!dir || !this.c.running() || !this.device) return;
		const now = this.c.now();
		// A team is looked at once per 15 s: a change inside the window goes out at its end, and a quiet computer does not read Herdr on every tick.
		const due = [...this.c.runs().values()].filter((run) => !run.dead && now >= run.boardSent.offUntil && now - run.boardSent.looked >= (this.c.o.boardMinMs ?? BOARD_MIN_MS));
		if (due.length === 0) return;
		// Marked before the awaits, so a tick that starts while this one waits does not look again.
		for (const run of due) run.boardSent.looked = now;
		const config = this.c.o.config(), entries = lineEntries(dir, now), net = await this.c.o.net();
		for (const run of due) {
			try {
				await this.sendBoard(run, config.teams.get(run.team), net, entries);
			} catch (error) {
				this.c.o.store.log({ event: "board-failed", team: run.team, error: String(error) });
			}
		}
	}
	private async sendBoard(run: TeamRun, policy: { project: string; share: string } | undefined, net: NetView, entries: Entry[]): Promise<void> {
		if (!policy) return;
		const sent = run.boardSent, now = this.c.now(), device = this.device!.keys.id;
		// With `presence` a team gets no board; one that had a board and was then set to `presence` gets one empty board, so its allies' copy clears.
		if (policy.share !== 'status' && sent.wasEmpty) return;
		const { state } = this.c.loadTeam(run.team), key = state.keys.get(state.epoch);
		if (!key) return;
		// Older decoders require exactly two fields per item. Keep the whole checklist readable for a mixed team.
		const tickets = [...state.members.keys()].every((id) => id === device || this.sender.capsOf(run, id).includes("board.ticket"));
		const wanted = policy.share === "status" ? this.boardFor(policy.project, device, net, entries, tickets) : [];
		const capacity = policy.share === "status" ? this.capacityFor(run, state, new Set(wanted.map((e) => e.id)), net, device) : undefined;
		const held = policy.share === "status" ? this.holdsFor(run, state, net, device, now) : undefined;
		if (held === null) return; // the caps of a teammate are not back yet (holdsFor)
		const holds = held;
		// The items this device received from the team's devices (the work pool, Phase C): only while every member lists pool.v1, as an older build refuses a board of four fields.
		const takes = policy.share === "status" && [...state.members.keys()].every((id) => id === device || this.sender.capsOf(run, id).includes(POOL_CAP));
		const pool = ((rows) => (rows?.length ? rows : undefined))(takes ? this.c.o.pool?.board?.(run.team, (session) => ((x) => (x ? allyLabel(x.name) : undefined))(net.sessions.find((x) => x.id === session))) : undefined);
		// The hash leaves out the reading's time and the load, which move at every reading: a board goes when its entries, its counts, its holds or its pool items change, and every 10 minutes while it carries capacity or a hold.
		const recipients=[...state.members.keys()].filter(id=>id!==device); const enabled=(id:string)=>this.sender.capsOf(run,id).includes(POOL_LIST);
		const listed=policy.share==='status' && recipients.some(enabled) ? await this.c.o.pool?.listing?.(run.team) : undefined;
		const reports=recipients.map(id=>listed && enabled(id) ? poolHeadlines(listed,this.c.o.config().trust.get(id)??'none',now) : undefined);
		const hash = createHash("sha256").update(JSON.stringify([recipients,reports,wanted, capacity && { ...capacity, at: 0, load1: 0 }, holds ?? null, pool ?? null])).digest("hex");
		const changed = hash !== sent.hash || state.epoch !== sent.epoch;
		if (!(changed ? now - sent.at >= (this.c.o.boardMinMs ?? BOARD_MIN_MS) : now - sent.at >= (capacity || holds ? CAP_REFRESH_MS : BOARD_REFRESH_MS))) return;
		// `ts` rises by at least 1 per board, so a receiver's per-sender guard never drops a board for an equal clock reading.
		const ts = Math.max(now, sent.ts + 1);
		sent.at = now; // a failed post is tried again after the spacing, not on every tick
		const base={ entries:wanted,...(capacity && {capacity}),...(holds && {holds}),...(pool && {pool}) };
		try {
			const targets=reports.some(Boolean)?recipients.map(id=>[id]):[[]];
			for(const to of targets){ const id=to[0], report=id && listed && enabled(id) && this.c.o.config().teams.get(run.team)?.share==='status' && this.c.o.config().teams.get(run.team)?.project===policy.project ? poolHeadlines(listed,this.c.o.config().trust.get(id)??'none',now) : undefined;
				await run.client.postEnvelope(run.teamId,buildEnvelope({team:run.teamId,epoch:state.epoch,teamKey:key,head:state.head,from:this.device!.keys,seq:0,ts,kind:'board',to,plaintext:encodePlaintext('board',{...base,...(report && {poolList:report})})})); }
		} catch (error) {
			if (error instanceof RelayError && error.code === "unknown-kind") {
				// A relay older than the board kind: told once in the log, no board to this team for an hour, nobody else told.
				sent.offUntil = now + BOARD_OFF_MS;
				this.c.o.store.log({ event: "board-unsupported", team: run.team });
				return;
			}
			throw error;
		}
		Object.assign(sent, { hash, ts, epoch: state.epoch, wasEmpty: wanted.length === 0 && !reports.some(Boolean) });
	}

	/**
	 * This device's capacity row for a team (the sb server's `_device.json`, under 5 minutes old): numbers in hundredths, the paused mains named only by the ids of entries the team gets. None while a teammate on the roster has
	 * no fresh `caps` listing `board.capacity` (an older build refuses a board of two fields), or with no reading.
	 */
	private capacityFor(run: TeamRun, state: RosterState, ids: ReadonlySet<string>, net: NetView, device: string): WireCap | undefined {
		if (!this.c.o.boardDir || ![...state.members.keys()].every((id) => id === device || this.sender.capsOf(run, id).includes("board.capacity"))) return undefined;
		const d = readDevice(capDir(this.c.o.boardDir), this.c.now());
		if (!d) return undefined;
		const live = new Set(net.sessions.map((x) => x.id)), h = (n: number) => Math.max(0, Math.round(n * 100));
		const paused = d.mains.filter((r) => r.paused && live.has(r.session) && ids.has(wireId(device, r.session))).map((r) => ({ id: wireId(device, r.session), ...(r.paused!.until !== undefined ? { until: Math.max(0, Math.round(r.paused!.until)) } : {}) }));
		return { at: Math.round(d.at), points: h(d.points), ...(d.budget !== undefined ? { budget: h(d.budget) } : {}), load1: h(d.load1), cores: Math.max(0, Math.round(d.cores)), ready: Math.max(0, Math.round(d.ready)), ...(d.minReady !== undefined ? { minReady: h(d.minReady) } : {}), open: Math.max(0, Math.round(d.open)), paused };
	}

	/**
	 * This device's holds for a team's board (docs/specs/2026-11-26-device-hold.md): an attended device's `holds` of the boxes its live mains hold (link/holds.json; a hold whose main is gone for 2 minutes or whose hours ran out
	 * ends here), an unattended box's `held` echo of the hold it honours (the capacity watch's `_hold.json`). None while a teammate on the roster has sent no `caps` listing `board.holds` (an older build refuses a board of three fields).
	 */
	private holdsFor(run: TeamRun, state: RosterState, net: NetView, device: string, now: number): WireHold[] | undefined | null {
		// The last caps each member sent, however old: a teammate offline for 2 hours whose build took holds still takes them, so its silence drops no hold (R-F002). A hold is set only against fresh caps (holdops.ts).
		const takes = (id: string) => id === device || (run.caps.get(id)?.features ?? []).includes("board.holds");
		if (![...state.members.keys()].every(takes)) {
			// Just after a start the members' caps are not back yet: a controller that holds a box of this team sends no board for 90 seconds rather than one without its hold, which the box would take as a release.
			const unheard = [...state.members.keys()].some((id) => id !== device && !run.caps.has(id));
			return unheard && this.c.now() - this.c.bornAt < HOLD_CAPS_WAIT_MS && (this.c.o.attended?.() ?? true) && readHolds(this.c.o.store.dir, now).holds.some((h) => h.team === run.team) ? null : undefined;
		}
		const out: WireHold[] = [];
		if (this.c.o.attended?.() ?? true) {
			const live = new Set(net.sessions.map((x) => x.id)), dir = this.c.o.store.dir;
			for (const h of readHolds(dir, now).holds) if (live.has(h.session)) this.holdMissing.delete(h.session); else this.holdMissing.set(h.session, this.holdMissing.get(h.session) ?? now);
			endHolds(dir, now, (h) => h.until !== undefined && h.until <= now, "lapsed");
			endHolds(dir, now, (h) => now - (this.holdMissing.get(h.session) ?? now) >= HOLD_GONE_MS, "gone");
			for (const h of readHolds(dir, now).holds) if (h.team === run.team && state.members.has(h.device)) out.push({ device: h.device, by: wireId(device, h.session), since: h.since, ...(h.until !== undefined ? { until: h.until } : {}), role: "holds" });
		} else if (this.c.o.boardDir) {
			const h = readHold(capDir(this.c.o.boardDir), now);
			if (h && h.team === run.team) out.push({ device: h.device, by: h.by, since: h.since, role: "held" });
		}
		return out.length ? out.slice(0, LIMITS.boardHolds) : undefined;
	}

	/**
	 * Every ally device whose board this holder holds, however old (up to 7 days), for the capacity watch's device-silent flag: its board's age, whether it is online, and whether that board had open work (its capacity
	 * row's points, ready or open todos, or a paused main; without one, an item not done or an auto line's count short of its total). Kept on the receiving side: the sender may be the one that went silent.
	 */
	allySeen() {
		const now = this.c.now(), self = this.device?.keys.id;
		const out = [];
		for (const run of this.c.runs().values()) {
			if (run.dead) continue;
			let roster: RosterState;
			try { roster = this.c.loadTeam(run.team).state; } catch { continue; }
			for (const [id, seen] of run.boards) {
				if (id === self || !roster.members.has(id) || now - seen.ts > BOARD_MAX_AGE_MS) continue;
				const c = seen.board.capacity, presence = run.presences.get(id);
				const open = c ? c.points > 0 || c.ready > 0 || c.open > 0 || c.paused.length > 0 : seen.board.entries.some((e) => e.items.some((i) => !i.done) || ((m) => Boolean(m && Number(m[1]) < Number(m[2])))(/\((\d+)\/(\d+)\)$/.exec(e.now)));
				// A board without capacity comes once an hour unchanged, so its age says nothing under an hour: only going offline counts for it.
				const age = now - seen.at, online = presence !== undefined && now - presence.at <= PRESENCE_ONLINE_MS;
				const mains = seen.board.entries.map((e) => ({ id: clean(e.id, 16), name: restrictLabel(clean(e.name, BOARD.label)) })), paused = (c?.paused ?? []).map((p) => ({ id: clean(p.id, 16), ...(p.until !== undefined ? { until: Math.min(p.until, 8.64e15) } : {}) }));
				// Its holds (docs/specs/2026-11-26-device-hold.md): its claim on this device with what the box judges it by (the sender's roster flag and this device's trust of it, the board's own `ts`), its echo of a hold this device has, and its row's numbers.
				const mine = seen.board.holds?.find((h) => h.role === "holds" && h.device === self), echo = seen.board.holds?.find((h) => h.role === "held" && h.device === self), member = roster.members.get(id);
				const holds = { ...(mine ? { claim: { by: mine.by, since: mine.since, ...(mine.until !== undefined ? { until: mine.until } : {}), ts: seen.ts, attended: Boolean(member?.attended), level: this.c.o.config().trust.get(id) ?? "none" } } : {}), ...(echo ? { echo: { by: echo.by, since: echo.since } } : {}), ...(c ? { cap: { points: c.points / 100, ...(c.budget !== undefined ? { budget: c.budget / 100 } : {}), load1: c.load1 / 100, cores: c.cores } } : {}) };
				out.push({ key: `${run.team}:${id}`, label: restrictLabel(member?.label ?? shortId(id)), short: shortId(id), online, boardAgeMs: age, timed: c !== undefined, open, mains, ...(paused.length ? { paused } : {}), team: run.team, device: id, linkUp: linkUpOf(run), ...holds });
			}
		}
		return out;
	}

	/** Every teammate as the work pool's placement reads it (docs/specs/2026-12-02-todo-pool.md §3, §7, Phase C): attended or not, whether all its team lists `pool.v1`, the hold its board echoes, its capacity row. */
	poolTargets(): PoolTarget[] {
		const self = this.device?.keys.id, out: PoolTarget[] = [];
		for (const run of this.c.runs().values()) {
			let roster: RosterState;
			try { roster = this.c.loadTeam(run.team).state; } catch { continue; }
			if (run.dead) continue;
			const poolOk = [...roster.members.keys()].every((id) => id === self || this.sender.capsOf(run, id).includes(POOL_CAP));
			for (const [id, m] of roster.members) {
				if (id === self) continue;
				const seen = run.boards.get(id), echo = seen?.board.holds?.find((h) => h.role === "held"), c = seen?.board.capacity;
				out.push({ team: run.team, device: id, label: restrictLabel(m.label ?? shortId(id)), short: shortId(id), attended: m.attended === true, poolOk, ...(echo ? { heldBy: echo.device } : {}), ...(c ? { cap: { points: c.points / 100, ...(c.budget !== undefined ? { budget: c.budget / 100 } : {}), load1: c.load1 / 100, cores: c.cores, at: c.at } } : {}) });
			}
		}
		return out;
	}

	/** The boards of the allies of `only` teams (all when omitted), or of one device (an id, short id, or label as `tower_send` takes it). Text is cut and cleaned again; labels are the roster's. */
	boards(o: { only?: readonly string[]; device?: string } = {}): { ok: true; boards: AllyBoard[] } | { ok: false; error: string } {
		const policies = this.c.o.config().teams, now = this.c.now();
		const rows: AllyBoard[] = [], members: MemberRef[] = [];
		const eligible = [...this.c.runs().values()].filter((run) => !run.dead && (!o.only || o.only.includes(run.team)));
		const rosters = new Map<string, RosterState>();
		for (const run of eligible) {
			try {
				const { state } = this.c.loadTeam(run.team);
				rosters.set(run.team, state);
				for (const [id, m] of state.members) members.push({ team: run.team, id, label: m.label ?? shortId(id) });
			} catch { /* a team file that cannot be read has no board to show */ }
		}
		let only: { team: string; id: string } | undefined;
		if (o.device !== undefined) {
			const picked = resolveDevice(o.device, oneTeamEach(members), this.device?.keys.id ?? "");
			if (!picked.ok) return { ok: false, error: picked.error };
			only = picked;
		}
		for (const run of eligible) {
			const roster = rosters.get(run.team);
			if (!roster) continue;
			// A device that left the roster loses its board at once.
			for (const id of [...run.boards.keys()]) if (!roster.members.has(id)) run.boards.delete(id);
			for (const [id, seen] of run.boards) {
				if (only && (only.team !== run.team || only.id !== id)) continue;
				const presence = run.presences.get(id), lastSeen = presence?.at ?? seen.at;
				if (now - lastSeen > BOARD_OFFLINE_MS || now - seen.ts > BOARD_MAX_AGE_MS) continue;
				const label = roster.members.get(id)?.label ?? shortId(id);
				// A remote turn (only its senders' teams) must not relay private controller status to another peer.
				const status = o.only === undefined ? run.units.get(id) : undefined;
				const mains = status && listedStatus(status, now) ? status.mains : undefined;
				rows.push({
					origin: "remote", team: policies.get(run.team)?.name ?? run.team.slice(0, 6), teamId: run.team, device: { id, short: shortId(id), label },
					...(o.only===undefined && {poolList:this.sender.capsOf(run,id).includes(POOL_LIST)?seen.board.poolList??'unknown':'unknown'}),
					online: presence !== undefined && now - presence.at <= PRESENCE_ONLINE_MS, boardSecondsAgo: Math.max(0, Math.round((now - seen.at) / 1000)),
					entries: seen.board.entries.slice(0, LIMITS.boardEntries).map((e): AllyBoardEntry => ({
						id: clean(e.id, 16), workspace: clean(e.workspace, BOARD.label), tab: clean(e.tab, BOARD.label), main: clean(e.name, BOARD.label), ...cleanText(e),
						...activityAge(mains?.find((m) => m.handle === e.id)?.active, now),
						...(e.updated > 0 ? { lineChangedSecondsAgo: Math.max(0, Math.round((now - e.updated) / 1000)) } : {}),
					})),
					...((hs) => {
						const who = (d: string, since: number) => ({ device: d, short: shortId(d), label: restrictLabel(roster.members.get(d)?.label ?? shortId(d)), sinceSecondsAgo: Math.max(0, Math.round((now - since) / 1000)) }), echo = hs.find((x) => x.role === "held");
						return { ...(hs.some((x) => x.role === "holds") ? { holds: hs.filter((x) => x.role === "holds").map((x) => who(x.device, x.since)) } : {}), ...(echo ? { heldBy: who(echo.device, echo.since) } : {}) };
					})(seen.board.holds ?? []),
					...((c) => (c ? { capacity: { points: c.points / 100, ...(c.budget !== undefined ? { budget: c.budget / 100 } : {}), load1: c.load1 / 100, cores: c.cores, ready: c.ready, ...(c.minReady !== undefined ? { minReady: c.minReady / 100 } : {}), open: c.open, paused: c.paused.map((p) => ({ id: clean(p.id, 16), ...(p.until !== undefined ? { until: new Date(Math.min(p.until, 8.64e15)).toISOString() } : {}) })) } } : {}))(seen.board.capacity),
				});
			}
		}
		// The answer has to fit the channel: devices are kept while their JSON fits.
		const out: AllyBoard[] = [];
		let size = 0;
		for (const row of rows) {
			size += Buffer.byteLength(JSON.stringify(row), "utf8") + 1;
			if (size > MAX_BODY_BYTES) break;
			out.push(row);
		}
		return { ok: true, boards: out };
	}

	/** A teammate on another roster head than ours is noted; the notice comes only if it stays so for 2 minutes (Presence). */
	compareHead(run: TeamRun, from: string, presence: Presence, roster: RosterState): void {
		const same = presence.headSeq === roster.head.seq && Buffer.from(presence.headHash).equals(roster.head.hash);
		if (same) run.headDiff.delete(from);
		else if (!run.headDiff.has(from)) run.headDiff.set(from, this.c.now());
	}
}
