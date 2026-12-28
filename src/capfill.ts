import { type Background, BACKGROUND_EVENT, backgroundOf } from "./background.ts";
import { join } from "node:path";
import { deriveBoard, moreOf } from "./boardauto.ts";
import { readWaitIndex, waitIndexer } from './pool/waitindex.ts';
import { parkedRoles } from './roles.ts';
import { countNamed, nameWorld } from './pool/waitnames.ts';
import { todosOf } from "./items.ts";
import { capDir, capOfTodos, capTasksOf, type Line, type MainCap, type ModelMiss, openOf, PAUSE_EVENT, type Pause, pauseOf, readCaps, readSent, removeCap, snoozeSaid, writeCap } from "./capacity.ts";
import type { Ask } from "./host.ts";
import { hostRows } from "./host/launch-proof.ts";
import { HELD_EVENT, SNOOZE_END, type Snooze, snoozeId, snoozeOf, withSnooze } from "./snooze.ts";
import { engaged } from "./engaged.ts";
import { type ClaimRow, ticketsOf } from "./claims.ts";
import { readCarry } from "./carry.ts";
import { ridingLinks } from "./todo/handed.ts";
import type { Kit } from "./state.ts";
import { snapshotScan } from "./todo.ts";
import { ledgerScan } from "./todo/replay.ts";
import { launchFacts } from "./queue/launch.ts";
import { ownsBoard } from "./trainrole.ts";
import { boundRows, ownTickets, ticketIndex, type TicketRow, workedRows } from "./ticketindex.ts";

/** The tickets that open work here names, whole list or none: a list that does not read says nothing, never "no ticket". */
const worksOf = (snapshot: unknown): string[] | undefined => ((tasks) => (Array.isArray(tasks) ? [...new Set(tasks.flatMap((t) => (t?.status === "pending" || t?.status === "in_progress" || ridingLinks(t).length ? ticketsOf({ subject: String(t.subject ?? ""), metadata: t.metadata }) : [])))].sort() : undefined))((snapshot as { tasks?: unknown } | null | undefined)?.tasks);

// A main writes its own capacity file on change. The server joins these files with what runs (server/capwatch.ts).
/** Refused writes of a session that is not its tab's main. */
export const NOT_MAIN = "Only the main agent of a tab has a line on the work board; a chatter, a demoted main, a tower, or a subagent does not";

export interface CapFill {
	onMain(): void;
	refresh(): void;
	/** What stands behind its claimed todos, as the session's own look judged it (claimlook.ts). */
	claims(rows: ClaimRow[] | undefined): void;
	/** The model this session wanted and did not get (modelcheck.ts), for the sb server to tell; none once it runs on it. */
	model(miss: ModelMiss | undefined): void;
	/** When the session's file was last written before this start. */
	before(): number | undefined;
	/** Since when a quota pause holds the session. */
	paused(): number | undefined;
	/** The whole main's snooze, including the watch end the capacity watch recorded. */
	snoozed(): boolean;
	/** `boss_snooze`, checked against the open todos and, for a watch, this session's own watches (the sb server's `watch-list`), kept, and written; throws with what to fix. */
	snooze(input: { watch?: string }, ask: Ask | undefined): Promise<{ text: string; details: { snooze: Snooze } }>;
}

export function createCapFill({ pi, cfg, s: state, guiDir, me, role }: Kit): CapFill {
	const dir = capDir(join(guiDir, "board")), snapshotOf = snapshotScan(), ledger = ledgerScan();
	let model: ModelMiss | null | undefined, background: Background | undefined, indexWaits = waitIndexer(), hadTurn = false, inWords = 0, counted: unknown;
	let ctx: { cwd?: string; sessionManager?: { getBranch(): readonly unknown[] } } | undefined, line: Line | undefined, pause: Pause | undefined, snoozes: Snooze[] = [], tickets: TicketRow[] = [], claims: ClaimRow[] | undefined, last: string | undefined, told: string | undefined, wrote: string | undefined, restored = false, before: number | undefined;
	const branch = (): readonly unknown[] => { try { return ctx?.sessionManager?.getBranch() ?? []; } catch { return []; } }; // a replaced session's context throws
	// The whole ledger is projected again only when its snapshot changed (snapshotScan hands back the same one until a todo write): a refresh runs at every tool call (Performance in the stale-snooze spec).
	let seen: { snapshot: unknown; committed?: unknown; view: ReturnType<typeof todosOf>; list: ReturnType<typeof capTasksOf>; keep?: string; key?: string; works?: string[]; facts?: Omit<MainCap, "v" | "session" | "updated" | "pause" | "snoozes"> } | undefined, handed: typeof seen;
	const listed = (): NonNullable<typeof seen> => {
		const entries = branch(), committed = ledger(entries), snapshot = committed ?? snapshotOf(entries);
		return seen && seen.snapshot === snapshot ? seen : (seen = { snapshot, committed, view: todosOf(snapshot, "board"), list: capTasksOf(snapshot) });
	};
	const named = (id: string) => ((name) => (name === id || name === id.slice(0, 8) ? "" : name))(pi.getSessionName()?.trim() ?? "");
	const lineFor = (id: string, { snapshot, view }: NonNullable<typeof seen>): Line | undefined => {
		const d = state.saved.successor ? undefined : deriveBoard({ name: named(id), todos: view, more: view?.[0]?.orderedPage ? undefined : moreOf(snapshot), root: ctx?.cwd ?? process.cwd(), at: cfg.now() });
		if (!d) return undefined;
		const next = { now: d.text.now, items: d.text.items, ...(d.count ? { count: d.count } : {}), ...(d.who ? { who: d.who } : {}), ...(d.plan ? { plan: d.plan } : {}) };
		return line && JSON.stringify((({ at: _a, ...l }) => l)(line)) === JSON.stringify(next) ? line : { at: cfg.now(), ...next };
	};
	const restore = (id: string) => {
		// A /reload keeps the pause and the snoozes its file holds (the model is still stopped); read once, when the session's id is known (pi-intercom may set it after the start).
		if (restored) return;
		restored = true;
		const mine = readCaps(dir, cfg.now(), true).find((x) => x.session === id);
		// Closed while it was parked, its file went; the park record kept when each wait was set.
		const waits = mine?.waits ?? readWaitIndex({ waits: mine ? undefined : parkedRoles(guiDir).find((r) => r.park.session === id)?.park.waits }).waits;
		indexWaits = waitIndexer(mine?.closed, waits);
		[pause, before] = [pause ?? mine?.pause, mine?.updated];
		if (!snoozes.length) snoozes = mine?.snoozes ?? [];
		line ??= mine?.line; // a /reload keeps the line's own age
		claims ??= mine?.claims;
		if (model === undefined) model = mine?.model; // null: it runs on what was wanted
		if (!tickets.length) tickets = ownTickets(dir, id); // and each ticket's first sight (docs/specs/2026-12-09-owner-lookup.md, S2)
	};
	/** The count of waits in words that name work, once for each change of the list: it reads other mains' files, so it follows the write. */
	const count = (id: string, snapshot: unknown) => {
		if (counted === snapshot) return;
		counted = snapshot;
		void countNamed(snapshot, nameWorld(guiDir, id, cfg.now())).then((n) => { if (counted === snapshot && n !== inWords) { inWords = n; if (hadTurn && me() === id) refresh(); } }, () => {});
	};
	/** Writes the file when its facts changed; a failed write is tried again at the next change, unless `strict` (boss_snooze, review F004), which throws it. */
	const refresh = (strict = false) => {
		const id = me();
		if (!id || !ownsBoard(role())) return;
		try {
			restore(id);
			if (state.saved.successor) snoozes = []; // G4 (docs/specs/2026-12-02-todo-pool.md §5): a main that handed over counts no work; its successor's file carries the list
			const at = state.saved.successor ? (handed ??= { snapshot: undefined, view: undefined, list: [] }) : listed(), { snapshot, list } = at, held = snoozes.flatMap((s) => (s.todo !== undefined ? [s.todo] : [])), keep = JSON.stringify(held);
			if (at.facts === undefined || at.keep !== keep) {
				const open = new Set(list.filter((t) => t.status !== "completed").map((t) => t.id));
				if (held.some((id) => !open.has(id))) snoozes = snoozes.filter((s) => s.todo === undefined || open.has(s.todo));
				tickets = ticketIndex.build(todosOf(snapshot) ?? [], tickets, cfg.now()); // the owner lookup's index, built with the rest only when the list changed
				[at.keep, at.facts] = [JSON.stringify(snoozes.flatMap((s) => (s.todo !== undefined ? [s.todo] : []))), { ...indexWaits(snapshot, cfg.now(), state.saved.manualThrough), ...launchFacts(at.committed, list, id), ...capOfTodos(list, snapshot), ...openOf(list, snapshot, new Set(snoozes.flatMap((s) => (s.todo !== undefined ? [s.todo] : [])))), ...(tickets.length ? { tickets } : {}), ...((bound) => bound.length && { bound })(boundRows(snapshot)) }];
				[at.key, at.works] = [JSON.stringify(at.facts), worksOf(snapshot)];
			}
			const said = JSON.stringify([snoozes, pause?.until]);
			if (said !== told) (told = said, pi.events?.emit(HELD_EVENT, { snoozes, ...(pause?.until !== undefined ? { paused: pause.until } : {}) }));
			line = lineFor(id, at);
			const chat = !engaged({ s: state }, list.length > 0);
			const works = at.works && !readCarry(guiDir, id) ? at.works : undefined; // a predecessor's list that is still to come may name more
			const worked = workedRows(snapshot, hostRows()); // a worker starts and ends without a change of the list
			const runs = [...(hostRows()?.keys() ?? [])].slice(0, 64); // always written: a file without it is an older session's, and says nothing of its runs
			const facts = at.facts, key = `${at.key}${JSON.stringify([worked, runs, model ?? null, works ?? null, chat, hadTurn, background, pause ?? null, snoozes, line ?? null, claims ?? null, inWords])}`;
			count(id, snapshot);
			if (key === last && wrote === id) return;
			const cap: MainCap = { v: 1, session: id, updated: cfg.now(), ...facts, runs, ...(inWords && { named: inWords }), ...(model && { model }), ...(worked.length && { worked }), ...(works && { works }), ...(chat && { chat: true }), ...(hadTurn && { turnPid: process.pid }), ...(background && { background }), ...(pause ? { pause } : {}), ...(claims && !state.saved.successor && { claims }), ...(snoozes.length ? { snoozes } : {}), ...(line ? { line } : {}) };
			writeCap(dir, cap);
			[last, wrote] = [key, id];
		} catch (error) {
			if (strict) throw new Error(`Nothing was snoozed: the capacity file could not be written (${(error as Error).message.slice(0, 200)})`, { cause: error });
			/* the board folder cannot be written: the next change tries again */
		}
	};
	const again = (c: unknown) => ((ctx = (c as typeof ctx) ?? ctx), refresh());
	pi.events?.on(BACKGROUND_EVENT, data => { background = backgroundOf(data); refresh(); });
	pi.events?.on(PAUSE_EVENT, (data) => {
		const said = pauseOf(data, cfg.now());
		if (!said) return;
		pause = said.state === "paused" ? said.pause : undefined;
		refresh();
	});
	pi.on("session_start", (e, c) => ((hadTurn = (e.reason === "reload" || e.reason === "resume") && c.sessionManager.getBranch().some(x => x.type === "message" && x.message.role === "assistant")), (background = undefined), (model = undefined), (last = told = undefined), (restored = false), (line = undefined), (pause = undefined), (snoozes = []), (tickets = []), (claims = undefined), again(c)));
	pi.on("turn_start", (_e, c) => ((hadTurn = true), (pause = undefined), (snoozes = snoozes.filter((s) => s.until > cfg.now())), again(c)));
	pi.on("turn_end", (_e, c) => again(c));
	pi.on("tool_execution_end", (_e, c) => again(c)); // the todo tool ends here
	pi.on("session_tree", (_e, c) => again(c));
	pi.on("session_compact", (_e, c) => again(c));
	pi.on("session_shutdown", (event) => {
		if ((event as { reason?: string }).reason !== "reload" && wrote) removeCap(dir, wrote);
	});
	return {
		claims: (rows) => { [claims, last] = [rows, undefined]; refresh(); } /* its hourly judging writes the file though nothing changed: a sign of life */, before: () => before, paused: () => pause?.at,
		model: (miss) => { model = miss ?? null; if (hadTurn) refresh(); },
		onMain: () => { if (hadTurn) refresh(); }, refresh, // a resumed session can rejoin after session_start and then sit idle
		snoozed() {
			const id = me();
			if (!id) return true;
			restore(id);
			const hold = snoozes.find(s => s.todo === undefined && s.until > cfg.now());
			return !!hold && (!hold.watch || readSent(dir)[SNOOZE_END + snoozeId(id, hold)] === undefined);
		},
		async snooze(input, ask) {
			const id = me();
			if (!id || !ownsBoard(role())) throw new Error(NOT_MAIN);
			// The server reads the snoozes, so it is asked first: one of an older build drops them and would remind on regardless (review F003).
			const watched = await ask?.({ cmd: "watch-list", session: id }, { start: "never" }).catch(() => undefined);
			// The ask waited on the server: a session replaced or a main demoted meanwhile writes nothing (r2-F005).
			if (me() !== id || !ownsBoard(role())) throw new Error(`Nothing was snoozed: ${NOT_MAIN}`);
			if (!watched?.ok) throw new Error("Nothing was snoozed: no sb server answers this session, and the server is what reminds and reads the snooze (/boss server shows it)");
			if (watched.snoozes === false) throw new Error("Nothing was snoozed: the sb server of this Herdr slot does not run the stale reminder (the primary server does, for the mains of its own Herdr), so this main gets none to snooze");
			if (watched.snoozes !== true) throw new Error("Nothing was snoozed: the sb server runs an older pi-straw-boss, which ignores snoozes. Restart it on this version (/boss server restart), then snooze again");
			restore(id);
			const { list } = listed(), s = snoozeOf(input, { now: cfg.now(), watches: ((watched?.watches ?? []) as { key: string }[]).map((w) => w.key), open: list.filter((t) => t.status !== "completed").map((t) => t.id) });
			const before = snoozes;
			snoozes = withSnooze(snoozes, s);
			last = undefined;
			try { refresh(true); } catch (error) { snoozes = before; throw error; }
			return { text: snoozeSaid(s, cfg.now()), details: { snooze: s } };
		},
	};
}
