import type { Reply } from "./control.ts";
import { isPiPane } from "./answerpane.ts";
import type { HerdrCall, Pane } from "./herdr.ts";
import type { PlainRef } from "./plainpanes.ts";
import { readTtys, runningOn, type TtyReading } from "./shellidle.ts";

// Closing the plain terminals where nothing runs (docs/specs/2026-12-24-ade.md §4). `look` tells the snapshot which those are, for all of them with one process; it is asked for only while a page listens.
// `close` never goes by that: for each terminal the shell's pid, the pane and what runs there are read again right before Herdr is told to close it. Whatever cannot be read stays open.
//   POST /<token>/api/close/plain {ids}   → {closed: [id], stayed: [{id, error, program?}]}; 409 with the first refusal when none was closed

/** A look older than this says nothing: no page has listened since. */
const FRESH_MS = 15_000;
/** So many terminals are asked for their shell at a time. */
const AT_ONCE = 8, MAX = 200;
type Stay = { id: string; error: "running" | "unread" | "last" | "gone" | "failed"; program?: string };
const WHY: Record<Stay["error"], string> = { running: "Something is running there.", unread: "What runs there could not be read.", last: "It is the last pane of its project.", gone: "That terminal is not open here any more, or it is not a plain one now.", failed: "Herdr did not close it." };

export function createPlainClose({ call, get, read = readTtys, now = Date.now, note }: { call: HerdrCall; /** The pane behind a page's id. */ get(id: string): PlainRef | undefined; read?(shells: number[]): Promise<TtyReading | undefined>; now?(): number; note?(event: string, facts: Record<string, number>): void }) {
	/** Each terminal's shell, by Herdr's terminal id; one Herdr cannot name is asked for again. */
	const shells = new Map<string, number>();
	let idle = new Set<string>(), at = -Infinity, looking = false, queue: Promise<unknown> = Promise.resolve();
	const shellOf = async (pane: string) => {
		const { process_info: info } = (await call("pane.process_info", { pane_id: pane })) as { process_info?: { shell_pid?: unknown } };
		return typeof info?.shell_pid === "number" ? info.shell_pid : 0;
	};
	async function shut(id: string): Promise<Stay | undefined> {
		const ref = get(id), stay = (error: Stay["error"], program?: string): Stay => ({ id, error, ...(program ? { program } : {}) });
		if (!ref?.terminal) return stay("gone");
		const shell = await shellOf(ref.pane).catch(() => 0), { panes = [] } = (await call("pane.list", {})) as { panes?: Pane[] };
		const pane = panes.find((p) => p.pane_id === ref.pane && p.terminal_id === ref.terminal);
		if (!pane || isPiPane(pane) || pane.tokens?.sb_closing) return stay("gone");
		if (panes.filter((p) => p.workspace_id === pane.workspace_id).length < 2) return stay("last"); // Herdr closes a workspace with its last pane
		const program = shell ? runningOn(shell, await read([shell])) : "";
		if (program !== undefined) return stay(program ? "running" : "unread", program);
		await call("pane.close", { pane_id: ref.pane });
		return undefined;
	}
	async function closeAll(ids: string[]): Promise<Reply> {
		const closed: string[] = [], stayed: Stay[] = [];
		for (const id of ids) {
			const stay = await shut(id).catch((): Stay => ({ id, error: "failed" }));
			stay ? stayed.push(stay) : closed.push(id);
		}
		note?.("plain-close", { closed: closed.length, stayed: stayed.length });
		const first = stayed[0];
		return closed.length || !first ? { status: 200, body: { closed, stayed } } : { status: 409, body: { error: first.error, ...(first.program ? { program: first.program } : {}), reason: first.program ? `${first.program} is running there.` : WHY[first.error], closed, stayed } };
	}
	return {
		/** What the last look said of this terminal. */
		idle: ({ terminal }: PlainRef) => terminal !== undefined && now() - at < FRESH_MS && idle.has(terminal),
		/** Reads what runs in these terminals; one look at a time. */
		async look(refs: PlainRef[]): Promise<void> {
			if (looking || process.platform === "win32") return;
			looking = true;
			try {
				const here = refs.flatMap(({ pane, terminal }) => (terminal ? [{ pane, terminal }] : [])), kept = new Set(here.map((r) => r.terminal));
				for (const terminal of shells.keys()) if (!kept.has(terminal)) shells.delete(terminal);
				const fresh = here.filter((r) => !shells.has(r.terminal));
				for (let i = 0; i < fresh.length; i += AT_ONCE) await Promise.all(fresh.slice(i, i + AT_ONCE).map(async (r) => shellOf(r.pane).then((pid) => void (pid && shells.set(r.terminal, pid)), () => {})));
				const known = here.flatMap(({ terminal }) => ((pid) => (pid ? [{ terminal, pid }] : []))(shells.get(terminal)));
				const seen = known.length ? await read(known.map((r) => r.pid)) : undefined;
				idle = new Set(known.filter((r) => runningOn(r.pid, seen) === undefined).map((r) => r.terminal));
				at = now();
				if (seen) for (const { terminal, pid } of known) if (!seen.procs.some((p) => p.pid === pid)) shells.delete(terminal); // Herdr was started again, with new shells
			} finally {
				looking = false;
			}
		},
		/** Closes those of `ids` where nothing runs, one after the other: two presses at once must not take the last two panes of a project. */
		close(ids: unknown): Promise<Reply> {
			if (!Array.isArray(ids) || !ids.length || ids.length > MAX || !ids.every((id) => typeof id === "string")) return Promise.resolve({ status: 400, body: { error: "bad_request", reason: "Terminals are named by their ids." } });
			const done = queue.then(() => closeAll([...new Set(ids as string[])]));
			queue = done.catch(() => {});
			return done;
		},
	};
}
