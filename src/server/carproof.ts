import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { boardPath, readBoard, readJsonFile, writerNote, type Board, type BoardStep } from "../train/board.ts";
import { isObject, isoTime, KINDS, readbackVersion, validateStep } from "../train/spec.ts";
import { specHash, stepFile } from "../trainboard.ts";
import { refusal } from "./carcontext.ts";
import { type GateFile, MAX_SPEC_BYTES, readGate } from "./traingate.ts";

interface Action { step: BoardStep; gate?: GateFile }

/** The current todo, the command frozen for MonitorCreate and the wrapper's last outcome must agree. No version is inferred from a name, message or log. */
function passed(stateDir: string, board: Board, step: BoardStep, gate: GateFile, target: string, version: string): boolean {
	if (step.outcome !== "passed" || step.holds?.target !== target) return false;
	const { project, code: train, app } = board, round = step.round;
	const file = stepFile(stateDir, project, train, step.id), read = readJsonFile(file, MAX_SPEC_BYTES), { writer } = board;
	if (!read.ok || !isObject(read.value) || validateStep(read.value, { status: "in_progress", expect: { project, train, app, round } }).length) return false;
	const sb = read.value, spec = sb.spec;
	if (sb.kind !== step.kind || !isObject(spec) || !isObject(spec.holds) || spec.holds.target !== target || specHash(sb) !== gate.spec) return false;
	if (step.kind === "deploy-verify" && (readbackVersion(spec) !== version || step.proof !== gate.spec)) return false;
	if (isObject(spec.on) && spec.on.target !== undefined && (spec.on.target !== target || spec.on.version !== version)) return false;
	return gate.project === project && gate.app === app && gate.train === train && gate.kind === step.kind && gate.step === step.id &&
		gate.state === "passed" && gate.exit === 0 && isoTime(gate.updated) && isoTime(gate.since) && (step.kind !== "deploy-verify" || Date.parse(writerNote(boardPath(stateDir, project, train), writer)?.started ?? writer.started) <= Date.parse(gate.since)) &&
		Date.parse(gate.since) <= Date.parse(gate.updated) && Date.parse(gate.updated) <= Date.parse(board.updated);
}

/** A pre-created or reopened lower-id step may actually run later. Its outcome must not supersede the read-back (or a redeploy after rollback). */
function current(stateDir: string, board: Board, actions: Action[], target: string, version: string): boolean {
	const latest = actions[0];
	if (!latest?.gate || latest.step.kind !== "deploy-verify" || !passed(stateDir, board, latest.step, latest.gate, target, version)) return false;
	const verifiedAt = Date.parse(latest.gate.since);
	let redeploy: { at: number; round: number } | undefined;
	for (const { step, gate } of actions.slice(1)) {
		if (gate && (!isoTime(gate.updated) || Date.parse(gate.updated) > verifiedAt)) return false;
		if (step.kind === "rollback") {
			// Legacy report checks have no timestamps. Only a later round establishes order.
			if (!redeploy || (gate ? Date.parse(gate.updated) > redeploy.at : step.round >= redeploy.round)) return false;
		} else if (step.kind === "deploy" && !redeploy) {
			if (!gate || !passed(stateDir, board, step, gate, target, version)) return false;
			redeploy = { at: Date.parse(gate.since), round: step.round };
		}
	}
	return true;
}

/** The version a deploy-verify step read back, as its frozen spec names it. */
function readVersion(stateDir: string, board: Board, step: BoardStep): string | undefined {
	const read = readJsonFile(stepFile(stateDir, board.project, board.code, step.id), MAX_SPEC_BYTES);
	return read.ok && isObject(read.value) && isObject(read.value.spec) ? readbackVersion(read.value.spec) : undefined;
}

interface Ride { code: string; session?: string }

/** A finished rollback's row can change. An unrecognized target cannot rule any required target out. */
function rollbackTarget(stateDir: string, board: Board, step: BoardStep, gate: GateFile | undefined, known: Set<string | undefined>) {
	let target = step.holds?.target;
	if (gate) {
		const read = readJsonFile(stepFile(stateDir, board.project, board.code, step.id), MAX_SPEC_BYTES);
		if (!read.ok || !isObject(read.value) || specHash(read.value) !== gate.spec) return undefined;
		const spec = read.value.spec;
		target = isObject(spec) && isObject(spec.holds) && typeof spec.holds.target === "string" ? spec.holds.target : undefined;
	}
	return known.has(target) ? target : undefined;
}

/** The board is editable and capped. A gate remains evidence even when its row is missing or says something else. */
function history(file: string, project: string, code: string, app: string, board?: Board): Map<number, GateFile> {
	const dir = dirname(file), gates = new Map<number, GateFile>();
	let names: string[];
	try { names = readdirSync(dir); } catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return gates;
		throw refusal(`sb: cannot list gates for train ${code}`);
	}
	for (const name of names) {
		if (!name.startsWith("gate-") || !name.endsWith(".json")) continue;
		const gate = readGate(join(dir, name));
		if (!gate || gate.project !== project || gate.train !== code || gate.app !== app || gate.step < 1 || name !== `gate-${gate.step}.json` || !KINDS.some(kind => kind === gate.kind))
			throw refusal(`sb: cannot verify ${name} for train ${code} (${board?.steps.find(s => name === `gate-${s.id}.json`)?.holds?.target ?? app}); restore its gate record before landing`);
		gates.set(gate.step, gate);
	}
	return gates;
}

function stopped(gate?: GateFile): boolean { return gate?.state === "stopped" && gate.notStarted === true; }

function blockers(code: string, board: Board | undefined, gates: Map<number, GateFile>): Map<number, string> {
	const found = new Map<number, string>();
	for (const step of board?.steps ?? []) {
		if (step.kind !== "deploy" && step.kind !== "rollback") continue;
		const gate = gates.get(step.id);
		if (step.status === "completed" && ((!gate && step.outcome === "void") || (gate?.kind === step.kind && stopped(gate) && step.outcome !== "passed"))) continue;
		found.set(step.id, `train ${code} round ${step.round} ${step.kind} #${step.id} (${step.holds?.target ?? "unspecified target"})`);
	}
	for (const [id, gate] of gates) {
		if (gate.kind !== "deploy" && gate.kind !== "rollback" || stopped(gate)) continue;
		if (!found.has(id)) found.set(id, `train ${code} ${gate.kind} #${id}`);
	}
	return found;
}

/** Last synchronous check before addState. The open supplies the targets and writer, not the caller or the board. */
export function checkDeployment(stateDir: string, project: string, code: string, app: string, session: string | undefined, targets: string[], version: unknown, confirmed?: (number | string)[], received: string[] = []): void {
	if (version !== undefined && (typeof version !== "string" || version.trim() !== version || (!targets.length && !/^[a-z0-9][a-z0-9._+@/-]*$/i.test(version)) || /[\r\n]|^(none|null|unknown|n[\/-]?a|no[- ]release|merge[- ]only|skipped|pending|latest)\b/i.test(version)))
		throw refusal("sb: landed.version must be the shipped version; for no release omit version and give reason after verifying each required target");
	if (version !== undefined && !targets.length) return;
	const inspect = (ride: Ride, required: boolean) => {
		const file = boardPath(stateDir, project, ride.code), read = readBoard(file);
		const board = read.ok ? read.board : undefined;
		const problem = !read.ok ? read.reason : read.board.app !== app ? "app mismatch" : read.board.steps.some(s => s.round > read.board.round) ? "round mismatch" : undefined;
		if (required && (problem || !ride.session || board?.writer.session !== ride.session)) throw refusal(`sb: missing current deploy-verify board for train ${ride.code} (${app}): ${targets.join(", ")}`);
		if (problem && problem !== "cannot read: ENOENT") throw refusal(`sb: cannot check train ${ride.code} board: ${problem}`);
		return { board, gates: history(file, project, ride.code, app, board) };
	};
	const { board, gates } = inspect({ code, session }, targets.length > 0);
	if (version === undefined) {
		const runs = new Map<string, string>(), unique = new Map<number, string | undefined>();
		for (const train of new Set([code, ...received])) {
			const ride = train === code ? { board, gates } : inspect({ code: train }, false);
			for (const [id, label] of blockers(train, ride.board, ride.gates)) {
				const name = `${train}#${id}`;
				runs.set(name, `${label} (${name})`);
				unique.set(id, unique.has(id) ? undefined : name);
			}
		}
		const named = new Set(confirmed?.map(id => typeof id === "string" ? id : unique.get(id)));
		const missing = [...runs].filter(([name]) => !named.has(name));
		if (missing.length) throw refusal(`sb: landed needs version: ${missing.map(([, label]) => label).join(", ")}. If never run, complete void (skipped). If shipped, verify the shipped version. After rollback, redeploy and verify or return the car. If mislabeled, call_tower blocked and end; after the pane closes the receiving integrator can give reason and notDeployed {steps, evidence} for every blocking step. Use ci for job status and deploy-verify for each target`);
		if (confirmed && confirmed.length !== runs.size) throw refusal("sb: notDeployed.steps must name only the blocking steps");
	} else {
		for (const [id, gate] of gates) {
			if (gate.kind === "rollback" && !stopped(gate) && !board?.steps.some(s => s.id === id && s.kind === "rollback"))
				throw refusal(`sb: train ${code} has an unresolved rollback #${id}; verify a redeployment before landing`);
		}
	}
	if (!board || !targets.length) return;
	const known = new Set([...targets, ...board.steps.filter(s => s.kind === "deploy-verify").map(s => s.holds?.target)]);
	const steps = board.steps.map(step => {
		if (step.kind !== "rollback" || version === undefined) return step;
		const target = rollbackTarget(stateDir, board, step, gates.get(step.id), known);
		return { ...step, holds: { ...step.holds, target } };
	});
	const actions = steps.filter(s => s.round === board.round && (s.kind === "deploy-verify" || version !== undefined && (s.kind === "deploy" || s.kind === "rollback"))).sort((a, b) => b.id - a.id)
		.map(step => ({ step, gate: gates.get(step.id) }));
	for (const target of targets) {
		const relevant = actions.filter(({ step, gate }) => (!step.holds?.target || step.holds.target === target) && !(step.kind === "rollback" && step.why === "skipped" && step.outcome === "void" && !gate));
		if (version === undefined) {
			// A merge that ships nothing: the train read the target back after it and deployed nothing there, so the target still runs what it ran.
			const ran = relevant.filter(({ step, gate }) => gate || step.outcome !== "void"), at = ran[0] && readVersion(stateDir, board, ran[0].step);
			if (relevant.some(({ step }) => step.status !== "completed") || !at || !current(stateDir, board, ran, target, at))
				throw refusal(`sb: landed needs version: train ${code} has required target ${target}. When the merge ships no version, give reason instead after a deploy-verify of round ${board.round} passed for ${target} at the version it already ran, with no deploy or rollback in any round`);
			continue;
		}
		// Carry only unresolved history: old deploys alone never replace this round's read-back.
		const prior = steps.filter(s => s.round < board.round && (!s.holds?.target || s.holds.target === target) && (s.kind === "rollback" || s.kind === "deploy"))
			.sort((a, b) => b.id - a.id).map(step => ({ step, gate: gates.get(step.id) }))
			.filter(({ step, gate }) => !(step.outcome === "void" && !gate) && !stopped(gate));
		if (prior.some(({ step }) => step.kind === "rollback")) relevant.push(...prior);
		if (relevant.some(({ step }) => step.status !== "completed") || !current(stateDir, board, relevant, target, version))
			throw refusal(`sb: train ${code} round ${board.round} needs a current deploy-verify for ${target} at ${version}. After rollback, redeploy or return the car. A deploy step waiting for the pipeline's deploy job counts. After restart, rerun deploy-verify. Use holds.target, spec.on {target, version}, run with verify and expect`);
	}
}
