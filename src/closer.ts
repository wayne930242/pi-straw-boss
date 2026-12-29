import type { Reply } from "./control.ts";
import { type HerdrRun, panes, type Session, type Sleep } from "./herdr.ts";
import { closeAll } from "./closeall.ts";
import { trainFromToken, trainLabel } from "./trainrole.ts";
import { herdrOperations } from "./terminal/herdr.ts";
import type { BatchCloseOperations } from "./terminal/operations.ts";

// As in /boss close, each session's bridge handles its quit and shutdown clears its tokens. A unit closes its own pane; a batch closes the tab or workspace with any remaining shells and subagents.
// Any refusal, missing answer or session still running after EXIT_MS stops the batch before the tab or workspace closes.
// The session that runs the server is asked last of all, through nothing: closing its tab or base ends it with the rest.
// A session that quit is told to `forget`, so the route an ally run left for a main it opened for a device goes with the main (the operate page's close-unit and close-tab arrive here). A batch tells it once everything quit; a unit's close is answered once accepted, and the wait for the exit and the `forget` run on behind the answer (the operate relay gives up on a request after 20 s, the wait is up to EXIT_MS).
// The tower the sb server runs (a service) has no pi and no bridge: its Quit tower ends the service (towers.ts close: the tab goes, the base's mains become members), and a squad or base closes without asking its identity or the pi of a run in its pane, and ends the service when its tab closes with them.
//   POST /<token>/api/close/unit {key}                 that session quits and closes its pane
//   POST /<token>/api/close/tab {workspace, tab}       every agent in the tab quits, then the tab closes
//   POST /<token>/api/close/base {workspace}           every agent in the workspace quits, then the workspace closes
//   POST /<token>/api/close/plain {ids}                plain terminals where nothing runs (plainclose.ts)
//   POST /<token>/api/close/all {workspace} or {by}    that base, or the base of session `by`, is checked, then closes as above (closeall.ts)

const EXIT_MS = 30_000, JOINED = new Set(["main", "member", "tower"]);
export interface CloserDeps { /** Closes plain terminals by their page ids (plainclose.ts). */ plain?(ids: unknown): Promise<Reply>; terminal?: BatchCloseOperations; /** The sb server's own towers: `of` names the workspace whose service a unit key is the tower of, `owns` says an intercom id is a service's identity, `has` that the service stands in the workspace (every session in its standing pane is then its own: the identity and the pi of a live, event, or hand run), `end` closes the tower as the boss (a service has no pi to ask). */ tower?: { of(key: string): string | undefined; owns(id: string): boolean; has(workspace: string): boolean; end(workspace: string): Promise<{ ok: boolean; error?: string }> }; run: HerdrRun; sleep: Sleep; me(): string; sessions(): Promise<Session[]>; ask(key: string, keepPane: boolean, checkBeforeClose?: boolean): Promise<{ accepted: boolean; reason?: string } | undefined>; check?(key: string): Promise<{ reason?: string } | undefined>; /** A session that quit after it accepted a close, or in a batch that closed: the server drops what it kept for it (an `opened` route of an ally run's main, allyroute.ts). It must not throw. */ forget?(session: string): void; /** A unit's close that went on behind its answer and did not end in a `forget`: for the server's log. It must not throw. */ note?(event: string, facts: Record<string, string | number | boolean | undefined>): void }
const no = (status: number, error: string, reason: string): Reply => ({ status, body: { error, reason } });

export function createCloser({ run, terminal = herdrOperations(run), sleep, me, sessions, ask, check, tower, forget, note, plain }: CloserDeps) {
	let busy = false;
	const name = (s: Session) => s.name ?? s.id.slice(0, 8);

	/** The sessions of `ids` the broker still lists after they were given EXIT_MS to quit. */
	async function exited(ids: Set<string>): Promise<Session[]> {
		for (let waited = 0; waited < EXIT_MS && (await sessions()).some((s) => ids.has(s.id)); waited += 500) await sleep(500);
		return (await sessions()).filter((s) => ids.has(s.id));
	}

	/** `checkBeforeClose`: recheck at quit time for close/all. */
	async function batch(workspace: string, tab?: string, checkBeforeClose = false): Promise<Reply> {
		const here = (await panes(run, workspace)).filter((p) => (!tab || p.tab_id === tab) && JOINED.has(p.tokens?.sb_role ?? ""));
		const trains = (await panes(run, workspace)).filter((p) => (!tab || p.tab_id === tab) && p.tokens?.sb_role === "train");
		// A train is not asked to quit and is not closed behind its back: only the tower closes it (boss_close_main, docs/specs/2026-11-07-train-workers.md §3.3).
		if (trains.length) return no(409, "refused", `Nothing was closed: a train runs here (${trains.map((p) => trainFromToken(p.tokens?.sb_train) ? trainLabel(trainFromToken(p.tokens?.sb_train)!.code) : p.pane_id).join(", ")}); only its tower closes it.`);
		if (!here.length && !(await panes(run, workspace)).some((p) => !tab || p.tab_id === tab)) return no(404, "not_found", tab ? "That squad is not open any more." : "That base is not open any more.");
		// A service stands in its pane with no bridge to ask, and the pi of one of its runs sits there too, under an id of its own: they end with the service, not by a quit.
		const standing = new Set(tower?.has(workspace) ? here.filter((p) => p.tokens?.sb_role === "tower").map((p) => p.pane_id) : []);
		const targets = (await sessions()).filter((s) => s.id !== me() && !tower?.owns(s.id) && !standing.has(s.herdrLocation?.paneId ?? "") && here.some((p) => p.pane_id === s.herdrLocation?.paneId));
		const answers = await Promise.all(targets.map(async (s) => ({ s, r: await ask(s.id, true, checkBeforeClose) })));
		const stuck = answers.filter(({ r }) => !r?.accepted).map(({ s, r }) => `${name(s)}${r?.reason ? ` (${r.reason})` : " (no answer)"}`);
		if (stuck.length) return no(409, "refused", `Nothing was closed: ${stuck.join(", ")} cannot be closed from here. Close them in their terminals first.`);
		const left = await exited(new Set(targets.map((s) => s.id)));
		if (left.length) return no(504, "still_running", `${left.map(name).join(", ")} did not quit within ${EXIT_MS / 1000} s; the ${tab ? "squad" : "base"} stays open.`);
		if (standing.size) {
			const ended = await tower!.end(workspace).catch((e: Error) => ({ ok: false, error: e.message }));
			if (!ended.ok) return no(409, "refused", ended.error ?? "The tower did not close.");
		}
		await (tab ? terminal.closeTab(tab) : terminal.closeWorkspace(workspace)).catch(() => {}); // it may have closed itself with its last pane
		for (const s of targets) forget?.(s.id);
		return { status: 200, body: { closed: targets.length } };
	}

	/** `refresh` reads the net again, so the hub learns of bridges that told it about themselves since (the second round of checks). */
	return async function handle(kind: string, json: Record<string, unknown>, refresh?: () => Promise<unknown>): Promise<Reply> {
		const str = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 200;
		if (kind === "unit") {
			if (!str(json.key)) return no(400, "bad_request", "A unit is named by its key.");
			const workspace = tower?.of(json.key), ended = workspace === undefined ? undefined : await tower!.end(workspace);
			if (ended) return ended.ok ? { status: 200, body: { closing: true } } : no(409, "refused", ended.error ?? "The tower did not close.");
			const r = await ask(json.key, false);
			// An accepted close quits a moment later (closing.ts) and is answered now: the route goes once the main has left the broker's list, behind the answer; a main still listed after EXIT_MS keeps it, and the log says so.
			const key = json.key;
			if (r?.accepted) void exited(new Set([key])).then((left) => (left.length ? note?.("close-unit-listed", { session: key, waitedMs: EXIT_MS }) : forget?.(key))).catch((cause) => note?.("close-unit-forget-failed", { session: key, error: (cause instanceof Error ? cause.message : String(cause)).slice(0, 200) }));
			return r?.accepted ? { status: 200, body: { closing: true } } : no(409, "refused", r?.reason ?? "The session did not answer (it may run an older pi-straw-boss, or be stuck); ask the standing main for a reload pass, or close it in its terminal.");
		}
		if (kind === "plain" && plain) {
			const done = await plain(json.ids);
			await refresh?.();
			return done;
		}
		if (kind === "all") {
			if (!check) return no(404, "not_found", "No such action.");
			if (busy) return no(429, "busy", "Another close is still on its way.");
			busy = true;
			try {
				const quit = (workspace: string) => batch(workspace, undefined, true);
				return await closeAll({ run, sleep, sessions, check, ...(tower ? { service: tower.has } : {}) }, me(), quit, refresh, typeof json.by === "string" ? json.by : undefined, typeof json.workspace === "string" && json.workspace.length <= 200 ? json.workspace : undefined);
			} catch (error) {
				return no(502, "close_failed", (error as Error).message);
			} finally {
				busy = false;
			}
		}
		if (kind !== "tab" && kind !== "base") return no(404, "not_found", "No such action.");
		if (!str(json.workspace) || (kind === "tab" && !str(json.tab))) return no(400, "bad_request", "A squad is named by its workspace and tab, a base by its workspace.");
		if (busy) return no(429, "busy", "Another close is still on its way.");
		busy = true;
		try {
			return await batch(json.workspace, kind === "tab" ? (json.tab as string) : undefined);
		} catch (error) {
			return no(502, "close_failed", (error as Error).message);
		} finally {
			busy = false;
		}
	};
}
