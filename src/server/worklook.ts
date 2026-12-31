import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { capDir, inDialog, readCaps } from "../capacity.ts";
import type { HerdrRun, Pane, Session } from "../herdr.ts";
import { readRuns } from "../jobs/ledger.ts";
import type { QueuePlace } from "../activity/place.ts";
import type { Ref } from "../net.ts";
import { ownFile, type Row, sessionMark, subagentsOfAll } from "../netdata.ts";
import { lineageHead, lineageOf } from "../pool/lineage.ts";
import { findItem } from "../pool/store.ts";
import { ticketClaimed } from "../pool/tickets.ts";
import { queuedIn, readQueues } from "../queued.ts";
import { type DeadRow, gatherDead, roleRefusal } from "../revive.ts";
import { readRecords } from "../roles.ts";
import { idOfFile } from "../stragglerscan.ts";
import { type EndFacts, type GoneFacts, held, type Helper, holder, type Part, type Piece, type PieceTeam, teamsOf, verdictOf } from "../work/piece.ts";
import { changePiece, endPiece, handOnWork, hasGate, openPieces, pruneWork, readPiece, recording, setRecording, takeWork } from "../work/store.ts";
import { linkDevice, waitsHere } from "../work/ways.ts";
import { jobOwner } from "./jobrun.ts";
import { living } from "./living.ts";
import { ownerOf } from "./operatescope.ts";
import { storeOwnerWorld } from "./operatewire.ts";
import type { Slot } from "./record.ts";
import { readRoutes } from "./allyroute.ts";
import { readRun, runFate } from "./towerrunstore.ts";
import { waitFate } from "./waitingwork.ts";
import { type Git, runGit } from "./workeropen.ts";

// The server's look at the pieces of work of an unattended machine, on the capacity watch's minute (docs/specs/2026-12-31-remote-machines.md, section 1): it records the sessions an older sb runs, follows a hand-over, settles what is
// finished, and ends a piece by the table of work/piece.ts `verdictOf`. What it saw of each open one (its state, helpers, commands, and what stays in its folder) is kept in memory for the list (worklist.ts).

export interface Stays { folder?: string; branch?: string; head?: string; unpushed?: number; dirty?: number }
export interface Seen { state: "working" | "monitoring" | "asking" | "idle" | "parked" | "away" | "queued"; place?: number; helpers: { name: string; state: "working" | "idle" }[]; commands: { name: string; since: number }[]; stays?: Stays }
export interface MonitorSeen { pane?: string | undefined; what: string; at?: number }
export interface Reading { sessions: Session[]; panes: Pane[] }
export interface WorkLookDeps {
	slot: Slot; now(): number; run: HerdrRun; /** pi's sessions folder. */ root: string;
	/** Undefined while the policy cannot be read: the switch then stays as it is. */ unattended(): boolean | undefined; /** Herdr may still bring sessions back. */ recovering(): boolean;
	monitors(): MonitorSeen[];
	allyPanes(): { pane: string; device: string; team?: string }[];
	reportDelegate?(): string | undefined; integrationOff?(): boolean;
	log(event: string, facts: Record<string, string | number | boolean>): void;
	git?: Git; home?: string;
	/** Seams for tests. */ dead?: typeof gatherDead;
}
const STAYS_MS = 60_000, STAYS_IDLE_MS = 5 * 60_000;

export function createWorkLook(d: WorkLookDeps) {
	const dir = d.slot.stateDir, git = d.git ?? runGit, home = d.home ?? homedir();
	/** The sessions the last look found at work without a piece, though their sb opens its own. */
	let without = new Set<string>();
	/** The looks that saw a loss, the last time a piece was seen busy, and what the last look saw. */
	const lost = new Map<string, { first: number; looks: number }>(), busy = new Map<string, number>(), seen = new Map<string, Seen>(), stays = new Map<string, { at: number; cwd: string; value: Stays | undefined }>();

	/** The switch of the recording: with the policy, and before anything is claimed at a start. */
	function record(): boolean {
		const on = d.unattended() ?? recording(dir);
		try { setRecording(dir, on, d.now()); } catch (error) { d.log("work-recording-failed", { why: (error as Error).message.slice(0, 160) }); }
		return on;
	}
	/** Whether what the part names is still its piece's: an item claimed by one of its owners or their successors, a ticket that is still held here. */
	function open(p: Piece, part: Part): boolean {
		try {
			if (part.item === undefined) return ticketClaimed(dir, part.ticket!);
			const it = findItem(dir, part.item)?.item, by = it?.claim?.by;
			if (!it || it.state !== "claimed" || by === undefined || it.from?.finished) return false;
			return p.owners.some((o) => o.id === by) || p.owners.some((o) => o.kind === "session" && lineageOf(dir, o.id).includes(by));
		} catch { return true; } // a busy pool settles nothing
	}
	/**
	 * When a part that its piece still holds was settled, and whether without having been done; undefined while it is not. The part of a wait ends with the wait, though its main goes on: also one that a turn took up from the wait's own words, which has the
	 * wait's id. A wait that is gone without a word of its end was not done, as far as anybody can tell.
	 */
	function settledAt(p: Piece, x: Part, now: number, { waits, unread }: ReturnType<typeof waitsHere>): { done: number; lost?: true } | undefined {
		if (x.item !== undefined || x.ticket !== undefined) {
			if (open(p, x)) return undefined;
			let it: ReturnType<typeof findItem>;
			try { it = x.item === undefined ? undefined : findItem(dir, x.item); } catch { return undefined; }
			return { done: now, ...(it && !it.item.from && it.item.state !== "done" ? { lost: true as const } : {}) };
		}
		const w = x.wait !== undefined ? waits.find((y) => y.key === x.wait) : x.origin.ref === undefined ? undefined : waits.find((y) => y.dir === "in" && y.wait === x.origin.ref);
		if (!w) return x.wait === undefined || unread.has(x.wait.replace(/#\d+$/, "")) ? undefined : { done: now, lost: true };
		const fate = waitFate(w, now);
		return !fate || fate.is === "open" ? undefined : { done: fate.at, ...(fate.is === "lost" ? { lost: true as const } : {}) };
	}
	const worldOf = (r: Reading, now: number) => {
		const refs = r.panes.flatMap((p): Ref[] => { const s = r.sessions.find((x) => x.herdrLocation?.paneId === p.pane_id), role = p.tokens?.sb_role; return s && p.workspace_id ? [{ key: s.id, base: p.workspace_id, name: "", role: role === "main" || role === "train" ? "main" : "member", pane: p.pane_id }] : []; });
		return storeOwnerWorld({ slot: d.slot, now: () => now, refs: () => refs, panes: () => r.panes, allyPanes: d.allyPanes });
	};
	function helpersOf(rows: Row[], names: Seen["helpers"] = []): Seen["helpers"] {
		return [...names, ...rows.map((x) => ({ name: x.alias ?? x.text, state: x.mark === "working" || x.mark === "commanding" ? ("working" as const) : ("idle" as const) }))];
	}
	async function staysOf(p: Piece, moving: boolean, now: number): Promise<Stays | undefined> {
		const cwd = p.cwd, was = stays.get(p.id);
		if (!cwd) return undefined;
		if (was?.cwd === cwd && now - was.at < (moving ? STAYS_MS : STAYS_IDLE_MS)) return was.value;
		const value: Stays = { folder: cwd === home || cwd.startsWith(`${home}/`) ? `~${cwd.slice(home.length)}` : cwd };
		const ask = (args: string[]) => git(["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], cwd, 10_000);
		try {
			const lines = (await ask(["status", "--porcelain=v2", "--branch"])).split("\n"), field = (name: string) => lines.find((l) => l.startsWith(`# branch.${name} `))?.slice(`# branch.${name} `.length);
			const oid = field("oid"), head = field("head");
			value.dirty = lines.filter((l) => l && !l.startsWith("#")).length;
			if (head && head !== "(detached)") value.branch = head;
			if (oid && /^[0-9a-f]{40,64}$/.test(oid)) {
				value.head = oid.slice(0, 7);
				const n = Number(await ask(["rev-list", "--count", "HEAD", "--not", "--remotes=origin"]));
				if (Number.isSafeInteger(n) && n >= 0) value.unpushed = n;
			}
		} catch { /* no repository, or git did not answer: only the folder is known */ }
		stays.set(p.id, { at: now, cwd, value });
		return value;
	}

	async function pass(r: Reading): Promise<void> {
		const now = d.now(), recovering = d.recovering(), kids = subagentsOfAll(r.panes, now, Infinity), caps = new Map(readCaps(capDir(join(dir, "board")), now, true).map((c) => [c.session, c]));
		const paneOf = (s: Session) => r.panes.find((p) => p.pane_id === s.herdrLocation?.paneId), mtime = (file: string) => { try { return statSync(file).mtimeMs; } catch { return undefined; } };
		const monitors = d.monitors(), queues = readQueues(dir, now), world = worldOf(r, now), records = readRecords(dir);
		const liveOf = (s: Session) => {
			const pane = paneOf(s), all = pane ? kids(pane).filter((x) => !x.ended) : [], rows = living(all, r.panes, caps.get(s.id)?.runs, now, mtime).live, mark = sessionMark(s, pane), file = pane?.agent_session?.value;
			const mons = pane ? monitors.filter((m) => m.pane === pane.pane_id) : [], places: QueuePlace[] = (queuedIn(queues, [s.id, ...rows.flatMap((x) => (x.id ? [x.id] : []))]) ?? []).filter((x) => x.at !== "running");
			return { pane, rows, mons, place: places[0], asking: inDialog({ state: mark, ...(pane?.agent_status ? { paneStatus: pane.agent_status } : {}) }), working: mark === "working" || pane?.agent_status === "working", moved: file ? mtime(file) : undefined, open: caps.get(s.id)?.open ?? 0, main: pane?.tokens?.sb_role === "main" || pane?.tokens?.sb_role === "train" };
		};

		// A session that runs an older sb opens no piece itself. One whose own could not be written shows by its helpers, or at a second look that finds it at work without one: at the first it may be about to open it.
		const already = without;
		without = new Set();
		let pieces = openPieces(dir);
		for (const s of r.sessions) {
			const role = paneOf(s)?.tokens?.sb_role, gate = hasGate(dir, s.id);
			if ((role === undefined ? !gate : role !== "main" && role !== "train" && role !== "member") || pieces.some((p) => p.owners.some((o) => o.id === s.id))) continue;
			const l = liveOf(s);
			if (gate && !l.rows.length && (l.working || l.open)) { without.add(s.id); if (!already.has(s.id)) continue; }
			else if (!(l.rows.length || (!gate && (l.working || l.asking || l.mons.length || l.open)))) continue;
			const device = linkDevice(l.pane?.tokens?.sb_opened_by), route = device && world.opened(l.pane!.workspace_id ?? "").find((x) => x.to === s.id && x.device === device);
			takeWork(dir, { owner: { kind: "session", id: s.id }, part: { origin: route ? { kind: "message", device: route.device, team: route.team } : { kind: "unknown" } }, now, fresh: true, main: l.main, ...(s.name ? { name: s.name } : {}), ...(l.pane?.cwd ? { cwd: l.pane.cwd } : {}) });
		}
		const deaths = new Map<string, Promise<DeadRow[]>>(), jobs = readRuns(dir), waits = waitsHere(dir);
		pieces = openPieces(dir);
		for (const first of pieces) {
			let p = first;
			const at = holder(p);
			if (at.kind === "session" && !r.sessions.some((s) => s.id === at.id)) {
				const head = lineageHead(dir, at.id);
				if (head !== at.id) { handOnWork(dir, at.id, head, now); p = readPiece(dir, p.id) ?? p; }
			}
			const owner = holder(p), session = owner.kind === "session" ? r.sessions.find((s) => s.id === owner.id) : undefined;
			const settled = p.parts.flatMap((x) => { const how = x.done === undefined ? settledAt(p, x, now, waits) : undefined; return how ? [{ x, how }] : []; });
			if (settled.length) p = changePiece(dir, p.id, (now_) => ({ ...now_, parts: now_.parts.map((y) => { const it = y.done === undefined ? settled.find(({ x }) => x.at === y.at && x.item === y.item && x.ticket === y.ticket && x.wait === y.wait && x.origin.ref === y.origin.ref) : undefined; return it ? { ...y, ...it.how } : y; }) })) ?? p;
			if (!p.team) { const team = teamOf(p, world); if (team) p = changePiece(dir, p.id, (x) => ({ ...x, team })) ?? p; }

			if (owner.kind === "job") {
				const rec = jobs.find((j) => `script:${jobOwner(j)}` === owner.id);
				if (!rec || rec.state === "done" || rec.state === "refused") end(p, rec ? "done" : "lost", now, rec ? "its job ended" : "its record is gone");
				else seen.set(p.id, { state: "working", helpers: [], commands: [{ name: `job ${rec.request.name}`, since: rec.startedAt ?? rec.at }] });
				continue;
			}
			if (owner.kind === "script") {
				if (held(p).every((x) => x.done !== undefined)) end(p, "done", now, "its item is finished");
				else seen.set(p.id, { state: "working", helpers: [], commands: [] });
				continue;
			}
			if (owner.kind === "run") {
				const [ws, id] = owner.id.slice(4).split("/") as [string, string], rec = readRun(d.slot, ws, id);
				if (rec?.endedAt) { const { how, settled } = runFate(rec); end(p, how, now, `its run ended: ${rec.outcome ?? "unknown"}`, settled); }
				else if (!rec && !d.allyPanes().length && now - p.touched > 120_000) end(p, "lost", now, "its run has no record");
				else seen.set(p.id, { state: "working", helpers: [], commands: [] });
				continue;
			}

			if (session && !p.left) {
				const l = liveOf(session), helpers: Helper[] = l.rows.flatMap((x) => (x.id ? [{ id: x.id, name: x.alias ?? x.text, ...(x.pane ? { pane: x.pane } : {}), ...(x.file ? { file: x.file } : {}) }] : []));
				lost.delete(p.id);
				p = changePiece(dir, p.id, ({ opening: _o, away: _a, helpers: _h, ...x }) => ({ ...x, ...(helpers.length ? { helpers } : {}), ...(l.main ? { main: true as const } : {}), ...(l.pane?.cwd ? { cwd: l.pane.cwd } : {}), ...(session.name ? { name: session.name } : {}) })) ?? p;
				const items = held(p), holds = l.open > 0 || items.some((x) => x.done === undefined);
				const active = l.working || l.asking || l.rows.length > 0 || l.mons.length > 0 || l.place !== undefined || holds;
				if (active || !busy.has(p.id)) busy.set(p.id, now); // the first look after a start of the server knows nothing of the time before it
				const facts: EndFacts = { now, recovering, kids: false, live: { working: l.working, asking: l.asking, helpers: l.rows.length > 0, monitoring: l.mons.length > 0, queued: l.place !== undefined, open: holds, itemsDone: items.length > 0 && !holds, movedAt: Math.max(l.moved ?? 0, busy.get(p.id)!) } };
				const verdict = verdictOf(p, facts);
				// A worker says itself when it has finished (workerrelay.ts): one that went quiet without that has not, unless an item of the pool says so for it.
				const unsaid = verdict.is === "end" && !items.length && readRoutes(d.slot, l.pane?.workspace_id ?? "", now).some((x) => x.to === session.id && x.worker && x.final === undefined);
				if (verdict.is === "end") { if (unsaid) end(p, "lost", now, "quiet for 10 minutes, without a final report"); else end(p, verdict.how, now, verdict.why); continue; }
				const working = l.working || l.rows.some((x) => x.mark === "working" || x.mark === "commanding");
				const state: Seen["state"] = l.asking ? "asking" : working ? "working" : l.place ? "queued" : l.mons.length ? "monitoring" : "idle", there = await staysOf(p, working, now);
				seen.set(p.id, { state, ...(state === "queued" ? { place: Math.max(1, l.place!.place ?? 1) } : {}), helpers: helpersOf(l.rows), commands: l.mons.map((m) => ({ name: m.what, since: m.at ?? now })), ...(there ? { stays: there } : {}) });
				continue;
			}

			// Its session is gone, or it left this work for another.
			const alive = (p.helpers ?? []).filter((h) => r.panes.some((x) => ownFile(x.agent_session?.value, h.id)));
			const rec = records.find((x) => idOfFile(x.record.file) === owner.id)?.record;
			const row = rec && (await (deaths.get(rec.workspace) ?? deaths.set(rec.workspace, (d.dead ?? gatherDead)({ stateDir: dir, run: d.run, now, sessions: async () => r.sessions, sessionList: r.sessions, panes: r.panes, root: d.root, workspace: rec.workspace, recovering }).catch(() => [])).get(rec.workspace)!)).find((x) => x.session === owner.id);
			// A record that could not be looked at says nothing yet.
			const state: GoneFacts["state"] = !rec ? (p.main ? "closed" : "none") : !row || row.verdict.state === "live" ? "restoring" : row.verdict.state;
			const before = lost.get(p.id);
			const verdict = verdictOf(p, { now, recovering: recovering && !p.left, kids: alive.length > 0, gone: { state, waits: rec?.ended?.waits === true, refused: Boolean(row && roleRefusal(row, { ...(d.reportDelegate?.() ? { reportDelegate: d.reportDelegate()! } : {}), integrationOff: d.integrationOff?.() ?? false, live: r.panes, sessions: r.sessions })), ...(before ? { same: before } : {}) } });
			if (verdict.is === "end") { end(p, verdict.how, now, verdict.why); continue; }
			const dying = !recovering && (state === "stale" || state === "invalid" || state === "none" || state === "dead");
			if (dying) lost.set(p.id, { first: before?.first ?? now, looks: (before?.looks ?? 0) + 1 }); else lost.delete(p.id);
			if (verdict.is === "left") changePiece(dir, p.id, (x) => ({ ...x, left: verdict.how }));
			else if (verdict.is === "away") changePiece(dir, p.id, (x) => ({ ...x, away: x.away ?? now }));
			const helpers = alive.map((h) => ({ name: h.name, state: "working" as const })), there = verdict.is === "open" ? undefined : await staysOf(p, false, now);
			seen.set(p.id, { state: verdict.is === "left" ? "working" : verdict.is === "parked" ? "parked" : verdict.is === "open" ? "idle" : "away", helpers, commands: [], ...(there ? { stays: there } : {}) });
		}
		const ids = new Set(openPieces(dir).map((p) => p.id));
		for (const m of [lost, busy, seen, stays]) for (const id of m.keys()) if (!ids.has(id)) m.delete(id);
		pruneWork(dir, now);
	}
	/** Ends the piece unless its session gave a sign since this look began. */
	function end(p: Piece, how: "done" | "lost", now: number, why: string, settled?: ReadonlySet<string>): void {
		if (endPiece(dir, p.id, how, now, why, now, settled)) d.log("work-ended", { piece: p.id, how, why });
	}
	/**
	 * Whose it is: the team it came by, else that of the piece that handed it on, else what the operate check says of its session, once both witnesses are there. Of the giver's piece only a team counts: that it was the box's says nothing of a session
	 * opened for a team.
	 */
	function teamOf(p: Piece, world: ReturnType<typeof worldOf>): PieceTeam | undefined {
		const [team] = teamsOf(p.parts[0]!.origin), at = holder(p), up = p.parts[0]!.origin.parent, giver = up === undefined ? undefined : readPiece(dir, up), theirs = giver && (giver.team ?? (holder(giver).kind === "session" ? ownerOf(world, holder(giver).id, true) : undefined));
		if (team) return { team };
		if (theirs && "team" in theirs) return theirs;
		return at.kind === "session" ? ownerOf(world, at.id, true) : { box: true };
	}
	let going: Promise<void> | undefined;
	return {
		record,
		/** One look; a second one asked for while it runs is that one. */
		look: (r: Reading): Promise<void> => (record() ? (going ??= pass(r).catch((error: Error) => d.log("work-look-failed", { why: error.message.slice(0, 200) })).finally(() => (going = undefined))) : (seen.clear(), Promise.resolve())),
		seen: (id: string): Seen | undefined => seen.get(id),
	};
}
export type WorkLook = ReturnType<typeof createWorkLook>;
