import { panes } from "../herdr.ts";
import { OpenLimitError } from "../openlimits.ts";
import type { OpenerEnv, Opened, OpenRequest } from "../opener.ts";
import { readMaxTrains, type TrainId, trainFromToken, trainLabel, trainToken } from "../trainrole.ts";
import { writerAlive } from "../server/traingate.ts";
import { assertSettingsSafe } from "../trust/settings.ts";
import { openRefusal } from "./appsconfig.ts";
import { readTrainboards } from "./board.ts";
import { placeTrains } from "./held.ts";
import { launchApp, trainFolder } from "./launch.ts";
import { retryLine, unusedBoard } from "./preflight.ts";
import { replaceTrain } from "./retry.ts";
import { takeBack, type TrainOpening } from "./takeback.ts";

/** Under the project turn. A replacement pays for the slot it takes over, never another one. */
export async function trainDoor(env: OpenerEnv, train: TrainId, dir: string, input: OpenRequest): Promise<{ back: Opened } | { launchDir: string; kept?: TrainOpening }> {
	const { request, sender, retry } = input;
	if (retryLine(request)) throw new OpenLimitError("Only the original integrator's direct call can retry before assembly");
	const everywhere = await panes(env.run), token = trainToken(train);
	const codes = new Set(everywhere.flatMap(p => {
		const t = trainFromToken(p.tokens?.sb_train);
		return t?.project === train.project ? [t.code] : [];
	}));
	const rows = env.ledger?.entries() ?? [];
	if (!retry && codes.has(train.code)) {
		const sessions = await env.sessions(), held = everywhere.filter(p => p.tokens?.sb_train === token);
		const back = takeBack(rows, train, request, sender, held.map(p => ({ tab: p.tab_id, pane: p.pane_id, session: sessions.find(s => s.herdrLocation?.paneId === p.pane_id)?.id })));
		if ("main" in back) return { back: { ...back, sender, train, repeated: true } };
		throw new OpenLimitError(`The ${trainLabel(train.code)} of project ${train.project} is already open; a code is used once. It is not taken back: ${back.why}`);
	}
	if (env.stateDir && !unusedBoard(env.stateDir, train)) throw new OpenLimitError(`The ${trainLabel(train.code)} of project ${train.project} was already used (its trainboard is kept); a code is used once, so the next train takes a new code`);
	if (!retry && (rows.some(r => r.opened?.train && trainToken(r.opened.train) === token) || env.openedTrain?.(train))) throw new OpenLimitError(`The train ${token} was already opened; an absent pane is not a pre-assembly abort`);
	const max = (env.maxTrains ?? readMaxTrains)(dir);
	if (typeof max !== "number") throw new OpenLimitError(max.refusal);
	const app = launchApp(request), config = (env.appsRefusal ?? openRefusal)(dir, app);
	if (config) throw new OpenLimitError(config);
	const read = env.stateDir ? readTrainboards(env.stateDir, { project: train.project }) : { trains: [], unlisted: [] };
	if (read.unlisted.length) throw new OpenLimitError(`The live trains of project ${train.project} cannot be counted: ${read.unlisted.join("; ")}`);
	if (retry) codes.delete(train.code);
	const held = placeTrains(read.trains, codes, Date.now(), b => writerAlive(b.writer)); // the pid alone may be another process by now
	if (codes.size >= max) throw new OpenLimitError(`Project ${train.project} already has ${codes.size} live train${codes.size === 1 ? "" : "s"} (maxTrains is ${max}${held.size ? `; ${held.size} held train${held.size === 1 ? "" : "s"} count${held.size === 1 ? "s" : ""} for none` : ""}): ${[...codes].sort().join(", ")}; try again when one has finished.`);
	const launchDir = trainFolder(dir, train.project, app);
	if (!retry) return { launchDir };
	await assertSettingsSafe([dir, launchDir]);
	const kept = await replaceTrain(env, train, dir, input);
	if (trainFolder(dir, train.project, app) !== launchDir) throw new OpenLimitError("The app folder changed during retirement");
	return { launchDir, kept };
}
