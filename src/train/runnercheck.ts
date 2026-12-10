// A train step's check registered with pi-todo-ledger as a runner check (its CONTRACT.md, Runner checks; Boss decision 4 of its 2026-12-10 todo-anchor spec): `metadata.sb.spec.check` stays
// the train's own schema, run by the sb server, and the ledger only learns that sb runs it and where the outcome lands, so the close guard reads its phase like any other check's.
// Pure: it rewrites a `todo` call's input in place (pi hands the tool that same object), and refuses a step that names another check.

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** The check every train step carries: the outcome `{ outcome, head?, at }` sb's step writes in `metadata.sb.result`. */
export const RUNNER_CHECK = { runner: "sb", result: "metadata.sb.result" } as const;
const isRunnerCheck = (c: unknown) => isObject(c) && Object.keys(c).length === 2 && c.runner === RUNNER_CHECK.runner && c.result === RUNNER_CHECK.result;
const NOT_OURS = `sb: a train step's check is sb's runner check ${JSON.stringify(RUNNER_CHECK)}, which sb sets: leave check out and say how it passes in metadata.sb.spec.check`;

/** Gives each step a `todo` create makes (one with `metadata.sb`) the runner check, in place; the refusals of a step whose create or update names another check. `isStep` says whether todo `id` of the list is a step. */
export function withRunnerChecks(input: Json, isStep: (id: unknown) => boolean): string[] {
	const hasSb = (t: Json) => isObject(t.metadata) && t.metadata.sb !== undefined && t.metadata.sb !== null;
	if (input.action === "create") {
		const items = Array.isArray(input.tasks) ? input.tasks : [input], batch = Array.isArray(input.tasks);
		return items.flatMap((t, i) => {
			if (!isObject(t) || !hasSb(t)) return [];
			if (t.check === undefined) return void (t.check = { ...RUNNER_CHECK }), [];
			return isRunnerCheck(t.check) ? [] : [batch ? NOT_OURS.replace(/^sb: /, `sb: tasks[${i}]: `) : NOT_OURS];
		});
	}
	// A plain todo of the train's session keeps its own check (the guard lets such todos be, trainguard.ts); a step, or an update that makes one, takes only sb's.
	return input.action === "update" && input.check !== undefined && !isRunnerCheck(input.check) && (hasSb(input) || isStep(input.id)) ? [NOT_OURS] : [];
}

export interface StepPhase { id: number; uid: string; kind: string }
/**
 * Folds a `todo:changed` payload into `shown`, the open steps whose check the ledger reports `shown` (sb's outcome passed while the step is still pending or in progress), by uid. The payload's `phases`
 * name only the tasks that change touched (CONTRACT.md, Event `todo:changed`): a touched uid is added when shown and open and dropped otherwise; an untouched one stays as it was.
 */
export function mergeShown(shown: Map<string, StepPhase>, data: unknown): void {
	if (!isObject(data) || !Array.isArray(data.tasks) || !isObject(data.phases)) return;
	const phases = data.phases, byUid = new Map(data.tasks.flatMap((t) => (isObject(t) && typeof t.uid === "string" ? [[t.uid, t] as const] : [])));
	for (const [uid, phase] of Object.entries(phases)) {
		const t = byUid.get(uid), sb = t && isObject(t.metadata) && isObject(t.metadata.sb) ? t.metadata.sb : undefined;
		if (t && sb && phase === "shown" && Number.isInteger(t.id) && (t.status === "pending" || t.status === "in_progress")) shown.set(uid, { id: t.id as number, uid, kind: String(sb.kind ?? "step") });
		else shown.delete(uid);
	}
}
