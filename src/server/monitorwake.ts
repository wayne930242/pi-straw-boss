import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { closeoutPath, readCloseout } from "../closeout.ts";
import { CONFIRM_MS } from "../dead.ts";
import type { Revived, ReviveRequest } from "../opener.ts";
import { deathKey, type DeadRow, diedText, type Ledger, readLedger, ReviveBusy, ReviveRefused, rowLine, rowName, sessionNotes, updateLedger } from "../revive.ts";
import { line } from "../safetext.ts";

// The one death the code reopens by itself (docs/specs/2026-11-23-tower-revive.md §12, card Q4060): a main that died while a monitor of it ran, once that monitor's result waits for it. pi-todo-monitor keeps the
// result and hands it over at the next start of the session, so all that is missing is the start. The sweep (deadwatch.ts) asks here for each main it finds dead; the opener and its guards do the rest.

/** A finished monitor whose `onDone` or `onSignal` wake has not reached its session (pi-todo-monitor's `PendingMonitorWake`). */
export interface MonitorResult { waitId: string; monitorId: string; description?: string; ended: "completed" | "error" | "timeout" | "lost"; exitCode?: number; at: number }

const ENDS = ["completed", "error", "timeout", "lost"];
const isResult = (x: unknown): x is MonitorResult => {
	const r = x as Partial<MonitorResult> | null;
	return typeof r?.waitId === "string" && typeof r.monitorId === "string" && typeof r.at === "number" && ENDS.includes(String(r.ended));
};
/**
 * Asks the pi-todo-monitor installed beside this package, or in the agent folder (as paths.ts `findIntercom` looks), for the results that wait for a session. Undefined when it cannot say: no package, one without the
 * function (0.3.1 and older), or its own "unknown". An older one is not imported: Node would keep it until the server restarts, past the update that brings the function.
 */
export function monitorResults(env: NodeJS.ProcessEnv = process.env, here = dirname(fileURLToPath(import.meta.url))): (session: string) => Promise<MonitorResult[] | undefined> {
	const agent = env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
	const places = [join(here, "..", "..", "..", "pi-todo-monitor"), join(agent, "npm", "node_modules", "pi-todo-monitor")].map((dir) => join(dir, "dist", "api.js"));
	let ask: ((session: string) => unknown) | undefined;
	return async (session) => {
		if (!ask) {
			const api = places.find((path) => existsSync(path));
			if (!api || !readFileSync(api, "utf8").includes("pendingMonitorWakes")) return undefined;
			ask = ((await import(pathToFileURL(api).href)) as { pendingMonitorWakes?: (session: string) => unknown }).pendingMonitorWakes;
		}
		const found = ask?.(session);
		return Array.isArray(found) ? found.filter(isResult) : undefined;
	};
}

const one = (r: MonitorResult) => {
	const what = `monitor #${line(r.monitorId).slice(0, 8)}${r.description ? ` ${JSON.stringify(line(r.description).slice(0, 80))}` : ""}`, at = new Date(r.at).toISOString(), exit = r.exitCode === undefined ? "" : ` (exit ${r.exitCode})`;
	if (r.ended === "lost") return `${what} lost its runner; its last sign of life was at ${at}`;
	return `${what} ${r.ended === "timeout" ? "was stopped after a time without output" : r.ended === "error" ? "ended with an error" : "ended"}${exit} at ${at}`;
};
const listed = (results: MonitorResult[]) => [...results.slice(0, 3).map(one), ...(results.length > 3 ? [`${results.length - 3} more`] : [])].join("; ");

export interface MonitorWakeDeps {
	stateDir: string;
	now(): number;
	/** `monitorResults`. */
	results?(session: string): Promise<MonitorResult[] | undefined>;
	/** The opener of the workspace's tower: its queue, its lock and every refusal of a revive (reviver.ts). */
	reopen?(workspace: string, request: ReviveRequest): Promise<Revived>;
	notice(workspace: string, text: string, key: string): boolean;
	log(event: string, facts: Record<string, string | number | boolean>): void;
}
export function createMonitorWake(d: MonitorWakeDeps) {
	/** The session files a reopen is under way for. */
	const opening = new Map<string, Promise<void>>();
	/** Why the opener refused a death. The next look tells it, if the main is still dead: what refused may have been a tower run that had just revived it. */
	const refused = new Map<string, { key: string; why: string }>();
	/** By session file, when each runner that the last look saw lost was first seen so. */
	const lost = new Map<string, Map<string, number>>();

	const because = (why: string) => line(why).slice(0, 400).replace(/\.$/, "");
	/** Its work is done, or it was cut off while it closed for good: nothing of it is asked. */
	const over = (row: DeadRow) => {
		const closed = readCloseout(closeoutPath(d.stateDir, row.file));
		return Boolean(row.record.wrapped || (closed && closed.taken?.how !== "reopen"));
	};
	/** One question to pi-todo-monitor for the results that wait for a dead main. `unsure`: all there is reads as a lost runner for less than a minute, so the next look says. */
	async function waiting(row: DeadRow, session = row.session): Promise<MonitorResult[] | "unsure"> {
		const found = (await d.results!(session).catch(() => undefined)) ?? [], now = d.now();
		// pi-todo-monitor's own rule: just after the computer wakes, a live runner reads as lost until its next heartbeat.
		const before = lost.get(row.file), missing = new Map(found.filter((r) => r.ended === "lost").map((r) => [r.waitId, before?.get(r.waitId) ?? now]));
		if (missing.size) lost.set(row.file, missing);
		else lost.delete(row.file);
		const results = found.filter((r) => r.ended !== "lost" || now - missing.get(r.waitId)! >= CONFIRM_MS);
		return found.length && !results.length ? "unsure" : results;
	}
	const told = (ledger: Ledger, results: MonitorResult[]) => results.every((r) => ledger.detections.some((x) => x.results?.includes(r.waitId)));

	/** Tells the tower that a result waits in a main sb does not reopen, once per result. */
	function tell(workspace: string, row: DeadRow, results: MonitorResult[], why: string, text = `${diedText(row, d.now())} A result waits for it: ${listed(results)}. sb did not reopen it by itself: ${because(why)}.`): void {
		const queued = d.notice(workspace, text, `main_died:${row.key}:result`);
		d.log("main-result-waits", { workspace, session: row.session, queued });
		if (!queued) return; // the next look tries again
		updateLedger(d.stateDir, row.file, d.now(), (l) => {
			const ids = results.map((r) => r.waitId), mark = l.detections.find((x) => x.key === row.key);
			if (mark) mark.results = ids;
			else l.detections.push({ key: row.key!, at: d.now(), results: ids });
		});
	}

	async function reopen(workspace: string, row: DeadRow, results: MonitorResult[]): Promise<void> {
		const text = listed(results);
		let done: Revived;
		try {
			done = await d.reopen!(workspace, { session: row.session, reason: line(`sb itself: ${text}`).slice(0, 300), result: { key: row.key!, text } });
		} catch (cause) {
			if (cause instanceof ReviveBusy) return; // another tower is at it: the next look sees what became of it
			const why = (cause as Error).message;
			d.log("main-not-reopened", { workspace, session: row.session, why: line(why).slice(0, 200) });
			if (cause instanceof ReviveRefused) refused.set(row.file, { key: row.key!, why });
			else tell(workspace, row, results, why); // now: the pi that failed changed the file, so the next look finds another death
			return;
		}
		d.log("main-reopened", { workspace, session: row.session });
		const queued = d.notice(workspace, `main_reopened: ${rowName(row)} died, and sb itself reopened the same session in tab ${done.tab}, because a result waited for it: ${text}. It gets the result there. Nothing to decide: do not revive or replace it.`, `main_reopened:${row.key}`);
		if (!queued) d.log("main-reopened-untold", { workspace, session: row.session }); // its queue is full or holds the notice
	}

	return {
		/** One look at a main that is `dead`, with one question to pi-todo-monitor at most. True when the sweep raises nothing more for it: sb reopens it, told of its result, or looks once more first. */
		async look(workspace: string, row: DeadRow, ledger: Ledger, loop: boolean): Promise<boolean> {
			if (!d.results || !d.reopen) return false;
			if (opening.has(row.file)) return true;
			// Its pane was closed (as childdead.ts: a crash leaves the pane): never reopened, so nothing is asked.
			if (!row.stands || over(row)) return false;
			const results = await waiting(row);
			if (results === "unsure") return true;
			if (told(ledger, results)) return false; // none, or told already, at this death or an earlier one
			const no = refused.get(row.file), why = loop ? "it died within 10 minutes of its last revive" : no && no.key === row.key ? no.why : undefined;
			refused.delete(row.file);
			if (why) tell(workspace, row, results, why);
			else opening.set(row.file, reopen(workspace, row, results)
				.catch((cause) => d.log("main-wake-failed", { workspace, session: row.session, why: line((cause as Error).message).slice(0, 200) })) // a notice the disk refused: nobody awaits this, and a rejection nobody takes ends the server
				.finally(() => opening.delete(row.file)));
			return true;
		},
		/**
		 * One look at a main that died and that sb may not revive (`fileRefusal`): never reopened, and with no result waiting only listed, as ever. Its tower hears of a waiting result once per death: no other notice
		 * shows it. A pane closed in Herdr is told of too, since nothing is reopened.
		 */
		async barred(workspace: string, row: DeadRow, was: NonNullable<DeadRow["barred"]>): Promise<void> {
			const key = deathKey(row.file);
			if (!d.results || !key || over(row)) return;
			const ledger = readLedger(d.stateDir, row.file, row.session);
			if (ledger.detections.some((x) => x.key === key && x.results)) return;
			const results = await waiting(row, was.session);
			if (results === "unsure" || told(ledger, results)) return;
			const { name, duty } = sessionNotes(row.file), dead = { ...row, key, verdict: was, ...(name ? { name } : {}), ...(duty ? { kind: duty } : {}) }, why = row.verdict.reason;
			tell(workspace, dead, results, why, `main_died: ${rowLine(dead, d.now())}. A result waits for it: ${listed(results)}. sb does not reopen it, and boss_revive_main refuses it too: ${because(why)}. It gets the result when its session is opened by hand: tell the boss, with the command pi --session ${JSON.stringify(line(row.file))}.`);
		},
		/** Resolves once the reopens under way have ended. */
		settled: async () => { while (opening.size) await Promise.all(opening.values()); },
	};
}
