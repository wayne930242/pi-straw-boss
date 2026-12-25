import type { Sleep } from "../herdr.ts";
import { sameBegan } from "../procs/proc.ts";
import { rememberStart, sameNow } from "../startof.ts";
import { processReader, type ProcessSource } from "../terminal/herdr-processes.ts";
import type { ProcessFacts } from "../terminal/process-facts.ts";
import { chain, isWrapper, leafOf, type Procs } from "./lineage.ts";
import type { Log } from "./log.ts";
import { isShell, programProcs } from "./standing.ts";
import type { RunRecord } from "./towerrunstore.ts";

// The processes of a tower run's pi (runs.ts): what Herdr lists in its pane, the process table below it, the pi below a wrapper, and the end of a run's processes by signal. Moved out of runs.ts, which holds the runs' lifecycle.

/** A wrapper Herdr lists whose child is not in the process table yet is looked at again, this many times, this far apart. */
const WRAPPER_TRIES = 3, WRAPPER_WAIT_MS = 400;

/** What `reap` reads and marks of a run. */
export interface ProcRun { rec: Pick<RunRecord, "id" | "pane" | "pid" | "started" | "birth" | "via">; unstarted?: true; forced?: boolean }
export interface RunProcsDeps extends ProcessSource { retired?: () => boolean; procs: Procs; sleep: Sleep; alive: (pid: number) => boolean; startOf: (pid: number) => string | undefined; /** The birth of a process (procs/birth.ts); none is read without it. */ birthOf?: (pid: number) => string | undefined; startedLater: (pid: number) => Promise<string | undefined>; /** Whether a start time the table gives is remembered for `startOf` (not when a test supplies its own). */ remember: boolean; kill: (pid: number, signal: NodeJS.Signals) => void; log: Log }

export function createRunProcs(d: RunProcsDeps) {
	const { procs, alive, startOf, birthOf = () => undefined, startedLater, kill, log } = d;
	/** What Herdr lists in the pane's foreground. On Windows that is one process: the wrapper (`cmd.exe /c pi.cmd`) when pi was started through one. */
	const readProcesses = processReader(d);
	const paneInfo = (pane: string) => readProcesses(pane, "missing-on-error");
	const foreground = async (pane: string) => (await paneInfo(pane))?.foreground_processes;
	/**
	 * The boss's programs below the pane's shell in the process table, for a platform whose foreground list shows the shell alone whatever runs under it (Windows; B6 VM round 3b, N1). Not the run's own processes
	 * (those carrying its `--sb-run`, and what they started), the tower prompt (the table marks it, RV10-F003), what the prompt started, the console hosts, or shells. Every process below the shell is named; the notice dedupes and caps the names.
	 */
	const belowShell = async (pane: string, runId: string): Promise<{ pid?: number; name?: string }[] | undefined> => (await scanBelow(pane, runId))?.programs;
	/** The same read, with the nested shells it found below the pane's shell besides (they are no program to name, but a start that Herdr refused as busy has them for its cause). */
	const scanBelow = async (pane: string, runId: string): Promise<{ programs: { pid?: number; name?: string }[]; shells: { pid?: number; name?: string }[]; prompt: boolean } | undefined> => {
		const shell = (await paneInfo(pane))?.shell_pid, table = typeof shell === "number" ? await procs(runId) : undefined;
		// Undefined is a read that failed (no shell PID from Herdr, the process table did not answer); an empty list is a read that found nothing.
		if (typeof shell !== "number" || !table) return undefined;
		const own = (pid: number) => chain(table, pid, shell)?.some((up) => table.find((p) => p.pid === up)?.carries || table.find((p) => p.pid === up)?.prompt) === true;
		const found = table.filter((p) => p.pid !== shell && !/^(conhost|openconsole)(\.exe)?$/i.test(p.name) && chain(table, p.pid, shell) !== undefined && !own(p.pid)).map((p) => ({ pid: p.pid, name: p.name }));
		// A tower prompt below the shell: it is there, or still starting (not polling yet).
		const prompt = table.some((p) => p.prompt && chain(table, p.pid, shell) !== undefined);
		return { programs: programProcs({ foreground_processes: found }), shells: found.filter(isShell), prompt };
	};
	/**
	 * The process Herdr lists for the run: the one whose command line holds the run id, else the one that is pi by its program (`argv0` on macOS), else a pi by its name, else the one named node. It may be a wrapper that started pi (`resolve`).
	 * On Linux Herdr lists pi by `name` alone (the kernel's `comm`: pi's process title) with no `argv0`, and pi's title has overwritten its argv, so the command line is just "pi" and the run id is not in it. A pi found by that name
	 * only is taken when it is the one such process in the pane's foreground, or the foreground process group's leader among several (pi's title leaves no run id in its command line on Linux, so that rule is the only protection there).
	 */
	const procOf = async (pane: string, runId?: string): Promise<number | "empty" | undefined> => {
		const all = await paneInfo(pane), info = all?.foreground_processes;
		if (!Array.isArray(info)) return undefined;
		const named = piByName(all);
		// Two pi by name and no leader: nothing is guessed, the node fallback included.
		const pick = info.find((p) => runId && p.cmdline?.includes(runId)) ?? info.find((p) => p.argv0 === "pi") ?? named.by ?? (named.all.length > 1 ? undefined : info.filter((p) => p.name === "node")[0]);
		// Recovery can release a PID-less start after a positive empty read, never on a failed or ambiguous one.
		return typeof pick?.pid === "number" ? pick.pid : info.every(isShell) ? "empty" : undefined;
	};
	/** A pi Herdr lists by name alone (Linux): the only one in the foreground, or the foreground process group's leader among several. */
	const piByName = (all: ProcessFacts | undefined) => {
		const named = (all?.foreground_processes ?? []).filter((p) => p.name === "pi");
		return { all: named, by: named.length === 1 ? named[0] : named.find((p) => p.pid === all?.foreground_process_group_id) };
	};
	/**
	 * pi's own process for the one Herdr lists. A claim carries pi's PID (a pi cannot be started with any other), and the wrapper (`cmd.exe /c pi.cmd`, a `sh -c` or Volta shim) is a different one, so the
	 * server reads the process table itself and takes the process below the listed one that carries the run id and started after it: the table answers, never a PID or parent that pi reports. A wrapper whose
	 * child is not there yet is asked again; a table that cannot be read leaves the listed process, as before.
	 */
	const resolve = async (listed: number, runId: string): Promise<{ pid: number; started: string | undefined; birth?: string; via?: number[] }> => {
		const born = (pid: number) => ((birth) => (birth ? { birth } : {}))(birthOf(pid));
		for (let attempt = 1; attempt <= WRAPPER_TRIES; attempt++) {
			const table = await procs(runId);
			const hit = table && leafOf(table, listed);
			if (!hit) break;
			const own = hit.pid === listed;
			if (own && attempt < WRAPPER_TRIES && isWrapper(table.find((p) => p.pid === listed)?.name ?? "")) {
				await d.sleep(WRAPPER_WAIT_MS);
				continue;
			}
			if (hit.started && d.remember) rememberStart(hit.pid, hit.started);
			return { pid: hit.pid, started: hit.started ?? (await startedLater(hit.pid)), ...born(hit.pid), ...(hit.via.length ? { via: hit.via } : {}) };
		}
		return { pid: listed, started: await startedLater(listed), ...born(listed) };
	};
	/**
	 * Ends the processes of a run's pi: pi's own first, then the ones between it and the one Herdr lists (a wrapper does not take its child with it). Each PID is verified at this moment, from Herdr's list and a
	 * process table read now, and never taken from a record alone: the recorded pi is signalled only while it is in the table with the birth or the start time recorded and below the process Herdr lists (a reused PID shows
	 * by it, whatever `gone` last said). Without a recorded pi (the start failed, the record is stale), only a listed process whose command line carries `--sb-run <id>` is ended, with the
	 * wrappers down to the pi below it: whatever else the pane holds is not the run's; on Linux, where the command line carries no run id, a run with no recorded pid ends the pane's one pi by name, if the table read shows it. Returns the PIDs signalled.
	 */
	const reap = async (a: ProcRun): Promise<number[]> => {
		const id = a.rec.id, known = a.rec.pid, whole = await paneInfo(a.rec.pane), info = whole?.foreground_processes ?? [];
		const listed = info.flatMap((p) => (typeof p.pid === "number" ? [p.pid] : []));
		const carried = info.flatMap((p) => (typeof p.pid === "number" && p.cmdline?.includes(`--sb-run ${id}`) ? [p.pid] : []));
		if (!listed.length) return [];
		// Linux lists pi by name with no run id in its command line: with no recorded pid, the pane's one pi (or the group's leader) is the run's, as procOf takes it, unless its start did not complete (then the pane's pi is the boss's). A recorded pid that fails verification is never replaced by it: that pi may be another run's or the boss's.
		const byName = a.unstarted || known !== undefined ? undefined : piByName(whole).by?.pid;
		const table = await procs(id);
		const root = known === undefined ? undefined : listed.find((l) => l === known || (a.rec.via ?? []).includes(l));
		let pids: number[] = [];
		if (known !== undefined && root !== undefined) {
			if (table) {
				const row = table.find((p) => p.pid === known), up = chain(table, known, root);
				if (row && up && sameBegan(a.rec, { started: row.started, birth: birthOf(known) }) !== false) pids = up;
			} else if (root === known && alive(known) && ((a.rec.birth ?? a.rec.started) === undefined || sameNow({ ...a.rec, pid: known }, { startOf, birthOf }) === true)) {
				// The table cannot be read: a pi Herdr lists itself is checked against its birth or start time alone, one a wrapper started is not signalled.
				pids = [known];
			}
		}
		if (!pids.length) {
			for (const top of typeof byName === "number" && !carried.includes(byName) ? [...carried, byName] : carried) {
				// A table that was read must still show the listed carrier as the run's (its PID may be another program's by now); only an unreadable table leaves it to Herdr's list.
				// The by-name pi has no run id in its command line, so it needs a row in a table that was read; an unreadable table leaves it alone.
				if (top === byName ? !table?.some((p) => p.pid === top) : table && !table.find((p) => p.pid === top)?.carries) continue;
				const hit = table && leafOf(table, top);
				pids.push(...(hit ? [hit.pid, ...[...hit.via].reverse()] : [top]));
			}
		}
		pids = [...new Set(pids)];
		if (!pids.length) log.line("run-sigterm-none", { run: id, listed: listed.length, table: table ? "read" : "unreadable" });
		if (d.retired?.()) return [];
		for (const pid of pids) {
			log.line("run-sigterm", { run: id, pid });
			a.forced = true;
			try { kill(pid, "SIGTERM"); } catch { /* gone */ }
		}
		return pids;
	};
	return { paneInfo, foreground, belowShell, scanBelow, procOf, piByName, resolve, reap };
}
