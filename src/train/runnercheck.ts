// A train step's check registered with pi-todo-ledger as a runner check (its CONTRACT.md, Runner checks; Boss decision 4 of its 2026-12-10 todo-anchor spec): `metadata.sb.spec.check` stays
// the train's own schema, run by the sb server, and the ledger only learns that sb runs it and where the outcome lands, so the close guard reads its phase like any other check's.
// Pure: it rewrites a `todo` call's input in place (pi hands the tool that same object), and refuses a step that names another check.

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** The check every train step carries: the outcome `{ outcome, head?, at }` sb's step writes in `metadata.sb.result`. */
export const RUNNER_CHECK = { runner: "sb", result: "metadata.sb.result" } as const;
const isRunnerCheck = (c: unknown) => isObject(c) && Object.keys(c).length === 2 && c.runner === RUNNER_CHECK.runner && c.result === RUNNER_CHECK.result;
const NOT_OURS = `sb: a train step's check is sb's runner check ${JSON.stringify(RUNNER_CHECK)}, which sb sets: leave check out and say how it passes in metadata.sb.spec.check`;

/** Gives each step a `todo` create makes (one with `metadata.sb`) the runner check, in place; the refusals of a step whose create or update names another check. */
export function withRunnerChecks(input: Json): string[] {
	const isStep = (t: Json) => isObject(t.metadata) && t.metadata.sb !== undefined;
	if (input.action === "create") {
		const items = Array.isArray(input.tasks) ? input.tasks : [input], batch = Array.isArray(input.tasks);
		return items.flatMap((t, i) => {
			if (!isObject(t) || !isStep(t)) return [];
			if (t.check === undefined) return void (t.check = { ...RUNNER_CHECK }), [];
			return isRunnerCheck(t.check) ? [] : [batch ? NOT_OURS.replace(/^sb: /, `sb: tasks[${i}]: `) : NOT_OURS];
		});
	}
	return input.action === "update" && input.check !== undefined && !isRunnerCheck(input.check) ? [NOT_OURS] : [];
}

export interface StepPhase { id: number; uid: string; kind: string }
/** The open steps of a `todo:changed` payload whose check the ledger reports `shown` (its `phases`): sb's outcome passed while the step is still pending or in progress. */
export function shownOpenSteps(data: unknown): StepPhase[] {
	if (!isObject(data) || !Array.isArray(data.tasks) || !isObject(data.phases)) return [];
	const phases = data.phases;
	return data.tasks.flatMap((t): StepPhase[] => {
		if (!isObject(t) || typeof t.uid !== "string" || !Number.isInteger(t.id) || (t.status !== "pending" && t.status !== "in_progress")) return [];
		const sb = isObject(t.metadata) && isObject(t.metadata.sb) ? t.metadata.sb : undefined;
		return sb && phases[t.uid] === "shown" ? [{ id: t.id as number, uid: t.uid, kind: String(sb.kind ?? "step") }] : [];
	});
}
