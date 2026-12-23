// A run that failed for a reason outside its own work is no crash of the tower (docs/how-it-works.md, Failures outside a run). On 2026-11-30 (load 4 to 5.5 per core) runs that could not reach a
// slow sb server, and pis that never claimed, held three towers and the head in ten minutes. Such a failure returns the run's events as a Herdr restart does (flagged, not counted), the service
// waits a growing while before the next run, and the crash rules (three in ten minutes hold the service, two park an event) count only runs that began their work and then failed.

/** `unclaimed`: the run's pi never claimed it (its hello or claim timed out, or it did not start in time). `busy`: the server's watcher found the run lost (no poll for its lost time) while the computer was over
 * its load limit, so the run could not reach a server that answered late. `model`: no call of the run reached the server and its last model call ended in an error, whether its pi then exited, ran to the cap or
 * idled until the server ended it (a provider that failed; a run that only ran long counts). */
export type InfraCause = "unclaimed" | "busy" | "model";
/** Failures of this kind in a row that cost nothing; the next one counts as a crash, so a start that always fails cannot loop for ever. */
export const INFRA_FREE = 5;

export interface RunFacts {
	/** The run's pi is the server's child and never claimed its run. */
	unclaimed: boolean;
	/** The run's calls that reached the server (its tools and tower_done); undefined when not known (a run taken back after a server restart). */
	reached?: number;
	/** The run's model call failed (its last assistant message ended in an error), as the headless child's stream said. */
	modelFailed?: boolean;
	/** The load per core when the server's watcher found the run lost (no poll for its lost time, stretched by the load); undefined when it did not, however long the run was silent before it ended
	 * on its own (review F006). */
	lostAtLoad?: number;
	loadLimit: number;
}
/** Why a failed run was not its own doing; undefined when it counts as a crash. */
export function infraCause(f: RunFacts): InfraCause | undefined {
	if (f.unclaimed) return "unclaimed";
	if (f.lostAtLoad !== undefined && f.lostAtLoad > f.loadLimit) return "busy";
	if (f.reached === 0 && f.modelFailed === true) return "model";
	return undefined;
}

/** The service's wait after such failures: the `n`th in a row, why, and when the next run may start. */
export interface Backoff { n: number; cause: InfraCause; until: number; breaker?: true }
/** The wait after one more such failure: `first` (30 s), doubled each time up to 16 times it; undefined once `INFRA_FREE` came in a row, when this one counts as a crash. */
export function nextBackoff(now: number, cause: InfraCause, first: number, previous?: Backoff, breaker = false): Backoff | undefined {
	// Keep breaker retries separate, but finite: another tower's success may keep the provider from ever being held.
	const n = (Boolean(previous?.breaker) === breaker ? previous?.n ?? 0 : 0) + 1;
	return n > INFRA_FREE ? undefined : { n, cause, until: now + first * 2 ** Math.min(n - 1, 4), ...(breaker ? { breaker: true } : {}) };
}
const WHY: Record<InfraCause, string> = { unclaimed: "its pi did not claim the run in time", busy: "the computer was over its load limit and the sb server did not hear the run", model: "its model call failed before any of its calls reached the sb server" };
/** The tower's notice (the GUI translates it by its start, gui/towermodel.ts). */
export const BACKOFF_TEXT = "A run failed for a reason outside its work: ";
export const backoffText = (b: Backoff) => `${BACKOFF_TEXT}${WHY[b.cause]}. Its events are kept; the next run starts at ${new Date(b.until).toTimeString().slice(0, 5)}${b.breaker ? "" : ` (${b.n} of ${INFRA_FREE} in a row before they count as crashes)`}.`;
