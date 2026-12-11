import { type Background, BACKGROUND_EVENT, backgroundOf } from "./background.ts";
import { join } from "node:path";
import { deriveBoard, moreOf } from "./boardauto.ts";
import { waitIndexer } from './pool/waitindex.ts';
import { todosOf } from "./items.ts";
import { capDir, capOfTodos, capTasksOf, type Line, type MainCap, openOf, PAUSE_EVENT, type Pause, pauseOf, readCaps, removeCap, snoozeSaid, writeCap } from "./capacity.ts";
import type { Ask } from "./host.ts";
import { type Snooze, snoozeOf, withSnooze } from "./snooze.ts";
import type { Kit } from "./state.ts";
import { snapshotScan } from "./todo.ts";
import { ownsBoard } from "./trainrole.ts";
import { ownTickets, ticketIndex, type TicketRow } from "./ticketindex.ts";

// A main's capacity facts (docs/specs/2026-11-24-capacity.md): its own session writes `<state dir>/capacity/<session>.json` from its todo list (read as the board's auto-fill reads it) and from the pause seam, whenever
// either changes. The seam is `straw-boss:pause` on pi's in-process event bus, which pi-agent-basic's quota resume emits in the session that stopped; nothing of basic is imported. A pause clears on `resumed` or when
// the session starts a new turn. The sb server joins the files with what runs (server/capwatch.ts).
// The stale reminder's snoozes (docs/specs/2026-11-28-stale-snooze.md) live here too, set by `boss_snooze`: kept across a /reload as the pause is, a todo's gone with the todo, a passed one at the next turn.

/** Refused writes of a session that is not its tab's main. */
export const NOT_MAIN = "Only the main agent of a tab has a line on the work board; a chatter, a demoted main, a tower, or a subagent does not";

export interface CapFill {
	refresh(): void;
	/** `boss_snooze`, checked against the open todos and, for a watch, this session's own watches (the sb server's `watch-list`), kept, and written; throws with what to fix. */
	snooze(input: { watch?: string }, ask: Ask | undefined): Promise<{ text: string; details: { snooze: Snooze } }>;
}

export function createCapFill({ pi, cfg, s: state, guiDir, me, role }: Kit): CapFill {
	const dir = capDir(join(guiDir, "board")), snapshotOf = snapshotScan();
	let background: Background | undefined, indexWaits = waitIndexer();
	let ctx: { cwd?: string; sessionManager?: { getBranch(): readonly unknown[] } } | undefined, line: Line | undefined, pause: Pause | undefined, snoozes: Snooze[] = [], tickets: TicketRow[] = [], last: string | undefined, wrote: string | undefined, restored = false;
	const branch = (): readonly unknown[] => { try { return ctx?.sessionManager?.getBranch() ?? []; } catch { return []; } }; // a replaced session's context throws
	// The whole ledger is projected again only when its snapshot changed (snapshotScan hands back the same one until a todo write): a refresh runs at every tool call (Performance in the stale-snooze spec).
	let seen: { snapshot: unknown; list: ReturnType<typeof capTasksOf>; keep?: string; key?: string; facts?: Omit<MainCap, "v" | "session" | "updated" | "pause" | "snoozes"> } | undefined, handed: typeof seen;
	const listed = () => ((snapshot) => (seen?.snapshot === snapshot && seen ? seen : (seen = { snapshot, list: capTasksOf(snapshot) })))(snapshotOf(branch()));
	/** The name the user or the agent gave the session; pi's default (none, or the session id) is no name. */
	const named = (id: string) => ((name) => (name === id || name === id.slice(0, 8) ? "" : name))(pi.getSessionName()?.trim() ?? "");
	/** The board line (B1): what the auto-fill wrote to the board folder before, from the same list and name; its `at` moves only when its text does. A main that handed over has none (G4). */
	const lineFor = (id: string, snapshot: unknown): Line | undefined => {
		const d = state.saved.successor ? undefined : deriveBoard({ name: named(id), todos: todosOf(snapshot), more: moreOf(snapshot), root: ctx?.cwd ?? process.cwd() });
		if (!d) return undefined;
		const next = { now: d.text.now, items: d.text.items, ...(d.count ? { count: d.count } : {}), ...(d.who ? { who: d.who } : {}), ...(d.plan ? { plan: d.plan } : {}) };
		return line && JSON.stringify((({ at: _a, ...l }) => l)(line)) === JSON.stringify(next) ? line : { at: cfg.now(), ...next };
	};
	const restore = (id: string) => {
		// A /reload keeps the pause and the snoozes its file holds (the model is still stopped); read once, when the session's id is known (pi-intercom may set it after the start).
		if (restored) return;
		restored = true;
		const mine = readCaps(dir, cfg.now(), true).find((x) => x.session === id);
		indexWaits = waitIndexer(mine?.closed,mine?.waits);
		pause ??= mine?.pause;
		if (!snoozes.length) snoozes = mine?.snoozes ?? [];
		line ??= mine?.line; // a /reload keeps the line's own age
		if (!tickets.length) tickets = ownTickets(dir, id); // and each ticket's first sight (docs/specs/2026-12-09-owner-lookup.md, S2)

	};
	/** Writes the file when its facts changed; a failed write is tried again at the next change, unless `strict` (boss_snooze, review F004), which throws it. */
	const refresh = (strict = false) => {
		const id = me();
		if (!id || !ownsBoard(role())) return;
		try {
			restore(id);
			if (state.saved.successor) snoozes = []; // G4 (docs/specs/2026-12-02-todo-pool.md §5): a main that handed over counts no work; its successor's file carries the list
			const at = state.saved.successor ? (handed ??= { snapshot: undefined, list: [] }) : listed(), { snapshot, list } = at, held = snoozes.flatMap((s) => (s.todo !== undefined ? [s.todo] : [])), keep = JSON.stringify(held);
			if (at.facts === undefined || at.keep !== keep) {
				const open = new Set(list.filter((t) => t.status !== "completed").map((t) => t.id));
				if (held.some((id) => !open.has(id))) snoozes = snoozes.filter((s) => s.todo === undefined || open.has(s.todo));
				tickets = ticketIndex.build(todosOf(snapshot) ?? [], tickets, cfg.now()); // the owner lookup's index, built with the rest only when the list changed
				[at.keep, at.facts] = [JSON.stringify(snoozes.flatMap((s) => (s.todo !== undefined ? [s.todo] : []))), { ...indexWaits(snapshot,cfg.now()), ...capOfTodos(list, snapshot), ...openOf(list, snapshot, new Set(snoozes.flatMap((s) => (s.todo !== undefined ? [s.todo] : [])))), ...(tickets.length ? { tickets } : {}) }];
				at.key = JSON.stringify(at.facts);
			}
			line = lineFor(id, snapshot);
			const facts = at.facts, key = `${at.key}${JSON.stringify([background, pause ?? null, snoozes, line ?? null])}`;
			if (key === last && wrote === id) return;
			const cap: MainCap = { v: 1, session: id, updated: cfg.now(), ...facts, ...(background && { background }), ...(pause ? { pause } : {}), ...(snoozes.length ? { snoozes } : {}), ...(line ? { line } : {}) };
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
	pi.on("session_start", (_e, c) => ((background = undefined), (last = undefined), (restored = false), (line = undefined), (pause = undefined), (snoozes = []), (tickets = []), again(c)));
	pi.on("turn_start", (_e, c) => ((pause = undefined), (snoozes = snoozes.filter((s) => s.until > cfg.now())), again(c)));
	pi.on("turn_end", (_e, c) => again(c));
	pi.on("tool_execution_end", (_e, c) => again(c)); // the todo tool ends here
	pi.on("session_tree", (_e, c) => again(c));
	pi.on("session_compact", (_e, c) => again(c));
	pi.on("session_shutdown", (event) => {
		if ((event as { reason?: string }).reason !== "reload" && wrote) removeCap(dir, wrote);
	});
	return {
		refresh,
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
