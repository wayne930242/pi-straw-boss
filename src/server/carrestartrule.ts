import { boardPath, endOf, readBoard, readEnd } from "../train/board.ts";
import { openHeads } from "../train/takeback.ts";
import type { BookDeps, TrainRecord } from "./carcontext.ts";
import { liveForward, type Unconfirmed } from "./carkeep.ts";

export type RestartRule = "landed" | { wait: string } | { why: string } | undefined;

/** A train record can prevent a take-back but never authorize one. Neither a missing board nor an end commit proves that a particular head landed. */
export function trainRestartRule(d: BookDeps, u: Unconfirmed, code: string, train?: TrainRecord): RestartRule {
	const { project, file } = u, { head } = file.car;
	const path = boardPath(d.stateDir, project, code), b = readBoard(path), ending = readEnd(path);
	const open = d.openOf?.(project, code);
	if (!b.ok || b.board.app !== file.app) {
		if (b.ok || b.reason !== "cannot read: ENOENT" || ending.end || ending.problem || open || train) return { wait: "missing, unreadable or mismatched train board" };
	} else {
		const board = b.board, end = endOf(board, ending.end);
		if (ending.problem) return { wait: "unreadable train end beside board" };
		const land = board.steps.findLast(s => s.round === board.round && s.kind === "land" && s.status === "completed" && s.outcome !== "void");
		const landed = end ? end.outcome === "landed" : land && land.outcome !== "failed";
		if (board.removed?.some(c => c.head === head)) return { why: "car dropped from train" };
		if (landed && board.cars.some(c => c.head === head)) return "landed";
		if (!end && !land && (train?.heads.includes(head) || (open?.kept && openHeads(open.kept).includes(head)))) return { wait: "car on open train" };
	}
	if (!u.slip && !liveForward({ at: Date.parse(file.states[0]!.at) }, d.now())) return { why: "receipt expired" };
	return undefined;
}
