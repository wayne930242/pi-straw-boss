import { readLines } from "../lineboard.ts";
import type { Live, Ensured, TowersOptions } from "./towertypes.ts";
import { phrase } from "./phrase.ts";
import { join } from "node:path";
import { createDigest } from "../digest.ts";
import type { ServiceKind } from "../coordination/roles.ts";
import { isHead, isSub, type Pane, type Place, workspaces } from "../herdr.ts";
import { stateWord } from "./headside.ts";
import { briefLine } from "./autotower.ts";
import type { createStanding } from "./standing.ts";
import type { createStow } from "./towerstow.ts";
import type { SeatVerdict } from "./typegate.ts";
import type { workerEndsOf } from "./workerwire.ts";
import type { createRevoker } from "./revoke.ts";
import { claimsReply } from "./claimops.ts";
import { createDeadWatch } from "./deadwatch.ts";
import { monitorResults } from "./monitorwake.ts";
import type { Revived, ReviveRequest } from "../opener.ts";
import { sendWake } from './parkwatch.ts';
import { redNow } from './loadstate.ts';
import { memoryCritical } from './loadsampler.ts';
import { sessionsDir } from "../revive.ts";
import { isOpen, readWaits } from "./linkwaits.ts";
import type { Runs } from "./runs.ts";
import type { ServiceRef } from "./runtypes.ts";
import { type Entry, readMemory } from "./towermemory.ts";
import { readTowerRuns } from "./towerruns.ts";
import type { createGate } from "./towergate.ts";
import { rotatedFrom } from '../rotationmarks.ts';
import { HEAD_KEY, type ServiceRecord, towerDir, towerKeys } from "./towerstore.ts";

/** The resident tower that may hold a service's workspace (`residentOf`). `sure`: a session list named it; a read that failed leaves only a holder that cannot be ruled out, and `id` is then the token's, or "(unknown)". */
export interface Resident { id: string; sure: boolean }
/** A run's request is held 30 s (server-look.ts): the server's resends for a tool stop at about 20 s, so a tool never fails while a copy is still going out. */
export const RUN_SEND_CAP_MS = 20_000;
export const RETRY_MS = [1000, 2000, 5000, 10_000, 30_000];
export const DEAD_MS = 60_000, REPUBLISH_MS = 300, REVOKE_MS = 15_000, REFRESH_MS = 4 * 60_000, RECOVER_MS = 60_000, RECOVER_POLL_MS = 2000, RESIDENT_MS = 2000, REGISTER_WAIT_MS = 3000, LEAVE_MS = 2000;
/** How old a caller's "I just made this pane" may be and still be believed (the desk step asks within a second or two of making the base). */
export const MADE_WITHIN_MS = 30_000;
/** What a tab is called once its standing pane was replaced and it kept other panes. */
export const FORMER_LABEL = "former tower";
/** What Herdr reports that ends a tower's tab, or moves the head: any of them makes the service look again. */
export const WATCHED = ["workspace.created", "workspace.closed", "workspace.moved", "workspace.reordered", "pane.closed", "tab.closed"];
export const ORDER_EVENTS = new Set(["workspace_created", "workspace_closed", "workspace_moved", "workspace_reordered"]);

export interface TowersHub {
	runs: Runs;
	proven: (l: Live) => Promise<boolean>;
	standing: ReturnType<typeof createStanding>;
	renew: (l: Live, runId: string) => Promise<string | undefined>;
	stow: ReturnType<typeof createStow<Live>>;
	unstow: (l: Live) => void;
	untab: (l: Live, record: ServiceRecord) => Promise<void>;
	follow: (l: Live, found: Pane) => Promise<void>;
	readopt: (l: Live, how?: { fresh?: boolean; seated?: boolean; terminal?: string; anew?: boolean }) => Promise<Live | undefined>;
	settled: (workspace: string) => Promise<Live | undefined>;
	workerEnds: ReturnType<typeof workerEndsOf>;
	gate: ReturnType<typeof createGate>;
	residentOf: (l: Live) => Promise<Resident | undefined>;
	adopt: (record: ServiceRecord, fresh?: boolean, seated?: boolean, terminal?: string) => Live;
	release: (l: Live) => Promise<void>;
	publish: (l: Live, ifChanged?: boolean) => Promise<undefined>;
	cardsFor: (l: Live) => number;
	refOf: (l: Live) => ServiceRef;
	holds: (l: Live, pane: Pane | undefined) => boolean;
	cardsElsewhere: () => number;
	locate: (l: Live, fallback: boolean, notId?: string) => Promise<Pane | undefined>;
	lose: (l: Live, why: string, stranger?: boolean) => Promise<void>;
	register: (l: Live) => Promise<boolean>;
	prove: (l: Live, pane?: Pane) => Promise<SeatVerdict | "unknown">;
	herdrChanged: () => void;
	look: () => Promise<void>;
	revoker: ReturnType<typeof createRevoker>;
	reseat: (l: Live, record: ServiceRecord, fresh: boolean, terminal?: string) => Promise<Live | undefined>;
	need: (workspace: string, forHead?: boolean) => Live;
	forgetClosed: <T extends { main?: string; }>(ws: string, closed: T) => T;
	tellParked: (workspace: string, entry: Entry) => Promise<void>;
	ensure: (request: { workspace: string; pane?: string; cwd?: string; pid?: number; made?: { pane: string; at: number; }; view?: boolean | "attended"; }) => Promise<Ensured>;
}

export function wakeCarrier<T extends { client?: unknown; stopped: boolean }>(choices: (T | undefined)[]) {
	return choices.find(l => l?.client && !l.stopped);
}

export function parkAnswer(slot: TowersOptions['slot'], workspaces: Iterable<string>, now: number, session: string, since: number, card?: string) {
	const owners = card ? [session, ...rotatedFrom(slot.stateDir, session)] : [session];
	let closed: string | undefined;
	for (const ws of card ? new Set([...workspaces, ...towerKeys(slot), HEAD_KEY]) : workspaces) {
		const { memory, problem } = readMemory(slot, ws, now);
		if (problem) continue;
		for (const e of memory.entries) {
			if (e.kind !== 'wait' || !owners.includes(e.card?.from?.id ?? '')) continue;
			if (card && e.id === card) {
				if (e.state === 'open') return false;
				closed = `${card} ${e.state}: ${e.outcome ?? e.response?.text ?? e.press?.act ?? ''}`;
			} else if (!card && Date.parse(e.response?.at ?? e.press?.at ?? '') >= since) return true;
		}
	}
	return closed ?? false;
}

export function createTowersCore(o: TowersOptions, hub: TowersHub) {
	const { slot, cfg, log } = o, { run, sleep, now } = cfg;
	const retry = o.retryMs ?? RETRY_MS;
	const services = new Map<string, Live>();
	const opening = new Map<string, Promise<Ensured>>();
	/** The last Quit tower of each workspace, numbered in the order they came (`n.quits`): an ask that began before it makes no tower after it, and one that comes after it waits until it is `over`. */
	const quits = new Map<string, { n: number; over: Promise<unknown> }>();
	const n = { activation: undefined as Promise<void> | undefined, loadedAll: false, stopped: false, quits: 0, recoverUntil: 0, events: undefined as (() => void) | undefined, republishTimer: undefined as ReturnType<typeof setTimeout> | undefined, republishSoon: () => {}, looking: Promise.resolve() };
	const timers: (ReturnType<typeof setInterval> | ReturnType<typeof setTimeout>)[] = [];
	const digest = createDigest(run, now);
	/** The revive of the workspace's own opener, for what the sweep reopens by itself. */
	const revive = async (ws: string, request: ReviveRequest): Promise<Revived> => {
		const live = services.get(ws);
		if (!live?.revive || live.stopped || n.stopped) throw new Error('The workspace opener is not running');
		return live.revive(request);
	};
	/** The dead mains of the workspaces served (docs/specs/2026-11-23-tower-revive.md §3): swept once a minute, each death raised once as a `main_died` notice. */
	const deadWatch = createDeadWatch({
		stateDir: slot.stateDir, run, now, root: sessionsDir(o.env), recovering: () => now() < n.recoverUntil,
		sessions: () => o.sessions(), results: monitorResults(o.env), reopen: revive,
		parking: {
			present: () => !o.unattended?.() && !o.auto?.view().on,
			red: () => redNow(slot.stateDir, now()),
			critical: () => memoryCritical(),
			cars: () => o.cars?.waitCars?.() ?? [],
			todoFate: ref => o.cars?.todoFate?.(ref),
			refuses: async (session, links, since) => {
				const facts = await claimsReply({ slot, cars: () => o.cars?.waitCars?.(), slips: () => o.cars?.slips?.() }, { cmd: 'park-links', sessions: [session], links: [...links], ...(since !== undefined && { since }) });
				return facts?.ok ? facts.refusal as string | undefined : String(facts?.error ?? 'the links could not be read');
			},
			answered: (workspace, session, since, card) => parkAnswer(slot, new Set([workspace, ...services.keys()]), now(), session, since, card),
			deliver: async (ws, to, text, id) => {
				const live = wakeCarrier([services.get(ws), headLive(), ...services.values()]);
				if (!live?.client || live.stopped || n.stopped) throw new Error('The delivery tower is not running');
				return sendWake(live.client, to, text, id);
			},
			revive,
		},
		workspaces: async () => {
			const all = await workspaces(run);
			return [...services.values()].filter((l) => !isHeadL(l) && l.state === "live" && !l.stopped && all.some(w => w.workspace_id === l.record.workspace)).map((l) => ({ workspace: l.record.workspace, ...((w) => ({ ...(w?.worktree?.checkout_path ? { checkout: w.worktree.checkout_path } : {}), ...(w?.label !== undefined ? { label: w.label } : {}) }))(all.find((w) => w.workspace_id === l.record.workspace)) }));
		},
		existing: async () => new Set((await workspaces(run)).map((w) => w.workspace_id)),
		head: () => [...services.values()].find((l) => isHeadL(l) && l.state === "live" && !l.stopped)?.record.workspace,
		notice: (workspace, text, key) => hub.runs.notice(workspace, text, key),
		log: (event, facts) => log.line(event, facts),
	});
	/** What a session holds in a workspace, for its revive handoff: the link waits told to it or claimed by it, and the wait cards it raised that are not resolved (an answer it missed is named). */
	const waitsHeld = (workspace: string, session: string): string[] => {
		const lines: string[] = [];
		try {
			for (const w of readWaits(slot, workspace).entries) if (isOpen(w) && (w.claimedBy?.id === session || w.toldTo?.some((m) => m.id === session) || w.raiser?.id === session)) lines.push(`link wait L${w.n} (${w.dir === "in" ? "a teammate's device waits on you" : "you wait on a teammate's device"}): ${phrase(w.what, 160)}; state ${w.state}`);
		} catch { /* a ledger that cannot be read lists nothing */ }
		try {
			for (const e of readMemory(slot, workspace, now()).memory.entries) {
				if (e.kind !== "wait" || e.state === "resolved" || e.state === "expired" || e.card?.from?.id !== session) continue;
				const press = e.press, missed = press && press.main && !["delivered", "queued", "asked"].includes(press.main.status);
				lines.push(`wait card ${e.id}: ${phrase(e.card?.do ?? e.text, 160)}; ${press ? `the boss pressed ${press.act}${press.option !== undefined ? ` (option ${press.option})` : ""}${press.reason ? `: ${phrase(press.reason, 200)}` : ""} at ${press.at}${missed ? "; that notice did not reach you" : ""}` : "still open"}`);
			}
		} catch { /* the same */ }
		return lines;
	};
	/** The head tower is a service like a workspace tower's, of its own kind: its seat glyph, tokens, and folder differ (head.ts). */
	const isHeadL = (l: Live) => l.record.kind === "head";
	const kindOf = (l: Live): ServiceKind => (isHeadL(l) ? "head" : "tower");
	const headLive = () => [...services.values()].find((l) => isHeadL(l) && !l.stopped);
	/** One line in the digest of every tower workspace when the head tower opens or closes: each tower reads it at its next run (digest.ts). A workspace counts when its tower token is set (a service of this server or a resident). */
	const noteHead = (text: string) => void workspaces(run).then((all) => Promise.all(all.filter((w) => !isSub(w) && !isHead(w) && w.tokens?.tower).map((w) => digest.note(w.workspace_id, text).catch(() => {})))).catch(() => {});
	/** What the tower brief says of the head tower, and what the head's brief says of a workspace's tower. */
	/** The auto mode line of a brief: present only while it is on (autotower.ts). */
	const autoLine = (): string | undefined => ((v) => (v?.on ? briefLine(v.since) : undefined))(o.auto?.view());
	const headState = (): string => ((h) => (h ? stateWord(hub.runs.status(h.record.workspace)?.state, "open") : "not opened"))(headLive());
	const towerState = (workspace: string, tokens: Record<string, string> | undefined): string => ((l) => stateWord(l && !l.stopped && !isHeadL(l) ? hub.runs.status(workspace)?.state : undefined, tokens?.tower ? "an older tower" : "none"))(services.get(workspace));
	/** `towerRuns.headless`: runs are the server's children, a service may have no tab, and a viewer pane is typed into once (docs/specs/2026-11-23-lite-b2-d-e-f.md §4). */
	const headless = () => readTowerRuns(slot.stateDir).headless;
	/** A service with no tab (headless runs): its record names no pane. */
	const tabless = (l: Live) => l.record.pane === "";
	const place = (l: Live): Place => ({ paneId: l.record.pane, tabId: l.record.tab, workspaceId: l.record.workspace });
	const dirOf = (workspace: string) => join(towerDir(slot, workspace));
	/** The resource lines, as the server's last look found them. */
	const lines = () => o.lines?.() ?? readLines(slot.stateDir, o.env, now);
	const error = (code: string, text: string) => log.line("error", { code, text: phrase(text, 300) });
	return { o, n, hub, run, slot, lines, isHeadL, place, now, cfg, digest, error, headless, tabless, autoLine, towerState, headState, deadWatch, services, sleep, log, headLive, dirOf, waitsHeld, retry, kindOf, noteHead, timers, opening, quits };
}
export type TowersCore = ReturnType<typeof createTowersCore>;
