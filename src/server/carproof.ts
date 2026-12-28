import { lstatSync } from "node:fs";
import { dirname, join } from "node:path";
import { boardPath, readBoard, readJsonFile, writerNote, type Board, type BoardStep } from "../train/board.ts";
import { isObject, isoTime, readbackVersion, validateStep } from "../train/spec.ts";
import { specHash, stepFile } from "../trainboard.ts";
import { refusal } from "./carcontext.ts";
import { type GateFile, MAX_SPEC_BYTES, readGate } from "./traingate.ts";

interface Action { step: BoardStep; gate?: GateFile }

/** The current todo, the command frozen for MonitorCreate and the wrapper's last outcome must agree. No version is inferred from a name, message or log. */
function passed(stateDir: string, board: Board, step: BoardStep, gate: GateFile, target: string, version: string): boolean {
	if (step.outcome !== "passed" || step.holds?.target !== target) return false;
	const { project, code: train, app, round } = board;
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
	let redeployedAt: number | undefined;
	for (const { step, gate } of actions.slice(1)) {
		if (gate && (!isoTime(gate.updated) || Date.parse(gate.updated) > verifiedAt)) return false;
		if (step.kind === "rollback") {
			if (redeployedAt === undefined || !gate || Date.parse(gate.updated) > redeployedAt) return false;
		} else if (step.kind === "deploy" && redeployedAt === undefined) {
			if (!gate || !passed(stateDir, board, step, gate, target, version)) return false;
			redeployedAt = Date.parse(gate.since);
		}
	}
	return true;
}

/** The version a deploy-verify step read back, as its frozen spec names it. */
function readVersion(stateDir: string, board: Board, step: BoardStep): string | undefined {
	const read = readJsonFile(stepFile(stateDir, board.project, board.code, step.id), MAX_SPEC_BYTES);
	return read.ok && isObject(read.value) && isObject(read.value.spec) ? readbackVersion(read.value.spec) : undefined;
}

/** Last synchronous check before addState. The open supplies the targets and writer, not the caller or the board. */
export function checkDeployment(stateDir: string, project: string, code: string, app: string, session: string | undefined, targets: string[], version: unknown): void {
	if (version !== undefined && (typeof version !== "string" || version.trim() !== version || (!targets.length && !/^[a-z0-9][a-z0-9._+@/-]*$/i.test(version)) || /[\r\n]|^(none|null|unknown|n[\/-]?a|no[- ]release|merge[- ]only|skipped|pending|latest)\b/i.test(version)))
		throw refusal("sb: landed.version must be the shipped version; for no release omit version and give reason after verifying each required target");
	if (!targets.length && version !== undefined) return;
	const file = boardPath(stateDir, project, code), read = readBoard(file);
	if (!targets.length && !read.ok && read.reason === "cannot read: ENOENT") return;
	if (!read.ok || read.board.app !== app || read.board.writer.session !== session || read.board.steps.some(s => s.round > read.board.round))
		throw refusal(`sb: missing current deploy-verify board for train ${code} (${app}): ${targets.join(", ")}`);
	const board = read.board, gateFile = (id: number) => join(dirname(file), `gate-${id}.json`);
	// No release is a claim about the whole train. A new round needs fresh read-backs but cannot undo a run, even one later marked void.
	if (version === undefined) {
		for (const step of board.steps) {
			if (step.kind !== "deploy" && step.kind !== "rollback") continue;
			if (step.status === "completed" && step.outcome === "void" && !lstatSync(gateFile(step.id), { throwIfNoEntry: false })) continue;
			throw refusal(`sb: landed needs version: train ${code} round ${step.round} ${step.kind} #${step.id} (${step.holds?.target ?? "unspecified target"}) prevents a no-release landing. If never run, complete it void (skipped). If shipped, verify and give the shipped version. After rollback, redeploy and verify or return the car. If mislabeled, call_tower blocked with the evidence; a new round cannot erase a run. Use ci for job status and deploy-verify for read-back`);
		}
	}
	const kinds = version === undefined ? ["deploy-verify"] : ["deploy", "deploy-verify", "rollback"];
	const actions = board.steps.filter(s => s.round === board.round && kinds.includes(s.kind)).sort((a, b) => b.id - a.id)
		.map(step => ({ step, gate: readGate(gateFile(step.id)) }));
	for (const target of targets) {
		const relevant = actions.filter(({ step, gate }) => (!step.holds?.target || step.holds.target === target) && !(step.kind === "rollback" && step.why === "skipped" && step.outcome === "void" && !gate));
		if (version === undefined) {
			// A merge that ships nothing: the train read the target back after it and deployed nothing there, so the target still runs what it ran.
			const ran = relevant.filter(({ step, gate }) => gate || step.outcome !== "void"), at = ran[0] && readVersion(stateDir, board, ran[0].step);
			if (relevant.some(({ step }) => step.status !== "completed") || !at || !current(stateDir, board, ran, target, at))
				throw refusal(`sb: landed needs version: train ${code} has required target ${target}. When the merge ships no version, give reason instead after a deploy-verify of round ${board.round} passed for ${target} at the version it already ran, with no deploy or rollback in any round`);
			continue;
		}
		if (relevant.some(({ step }) => step.status !== "completed") || !current(stateDir, board, relevant, target, version))
			throw refusal(`sb: train ${code} round ${board.round} needs a current deploy-verify for ${target} at ${version}. After rollback, deploy again first or return the car. After restart, rerun deploy-verify. Use holds.target, spec.on {target, version}, run with verify and expect`);
	}
}
