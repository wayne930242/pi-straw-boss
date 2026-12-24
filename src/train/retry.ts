import type { LedgerRow, Opened, OpenerEnv, OpenRequest } from "../opener.ts";
import { isDeepStrictEqual } from "node:util";
import { readApps, sameAppsFile } from "./appsconfig.ts";
import { departureTargets } from "./targets.ts";
import { OpenLimitError } from "../openlimits.ts";
import { trainToken, type TrainId } from "../trainrole.ts";
import { launchApp } from "./launch.ts";
import { readDeparture } from "./departure.ts";
import { openingFacts } from "./opening.ts";
import { requestKey, unusedBoard, type AbortProof } from "./preflight.ts";
import type { TrainOpening } from "./takeback.ts";

/** Only the local direct route supplies this capability. The tower tool cannot construct it. */
export interface Retry {
	session: string;
	retire(old: Opened, proof: AbortProof): Promise<void>;
	confirm(opened: Opened): Promise<void>;
}

/** The same request on its original opening, not a take-back alias. Read again after the close, before creating the replacement. */
function original(env: OpenerEnv, train: TrainId, dir: string, { sender, request, retry, receipts }: OpenRequest) {
	const key = requestKey(sender, request), token = trainToken(train);
	const rows = env.ledger?.entries().filter(row => row.opened?.train && trainToken(row.opened.train) === token) ?? [];
	const row = rows[0], old = row?.opened, kept = old?.kept, facts = openingFacts(request);
	if (!retry || rows.length !== 1 || row?.key !== key || row.outcome !== "opened" || row.sender !== sender || old?.sender !== sender || old.main !== retry.session || old.repeated || !old.pane || !old.tab || !kept || !isDeepStrictEqual(kept.heads, facts.heads) || kept.base !== facts.base || kept.joined?.length || (env.openedTrain && env.openedTrain(train)?.main !== old.main)) {
		throw new OpenLimitError("Retry needs the exact original manifest and session id, with no other open or later joins");
	}
	if (!env.stateDir || !unusedBoard(env.stateDir, train)) throw new OpenLimitError("Cannot retire a train with board or step evidence");
	const departure = readDeparture(env.stateDir, train.project, train.code), app = launchApp(request), config = readApps(dir);
	if (!departure || "refusal" in departure || departure.project !== train.project || departure.code !== train.code || departure.app !== app || !config.ok || !sameAppsFile(config.file, departure.file)) throw new OpenLimitError("Cannot verify the original departure settings");
	const targets = departureTargets(request, app, app ? departure.apps[app] : undefined, receipts?.(train.project, train.code, sender, facts.heads, app));
	if ("refusal" in targets || !isDeepStrictEqual(targets.deployment, kept.deployment)) throw new OpenLimitError("The cars or deployment requirements no longer match the original departure");
	return { row, old, kept, proof: { train: token, key, sender, pane: old.pane } };
}

export async function replaceTrain(env: OpenerEnv, train: TrainId, dir: string, input: OpenRequest): Promise<TrainOpening> {
	const before = original(env, train, dir, input);
	await input.retry!.retire(before.old, before.proof);
	const after = original(env, train, dir, input);
	if (!isDeepStrictEqual(before.row, after.row)) throw new OpenLimitError("The original open changed during retirement");
	return after.kept;
}

/** The persisted refusal is also the answer to resends. An initial delivery error can add detail; a delivered request must never lose its pane. */
export class UnconfirmedRetry extends OpenLimitError {
	readonly refusal: string;
	readonly sent: boolean;
	constructor(refusal: string, sent = false, detail?: string) {
		super(detail ? `${refusal} ${detail}` : refusal);
		this.refusal = refusal;
		this.sent = sent;
	}
}

/** Reserve the code and replacement identity before sending. Until delivery is confirmed the row refuses replays, including a restart in the middle of the send. */
export async function recordRetry(env: OpenerEnv, dir: string, input: OpenRequest, opened: Opened, send: () => Promise<void>) {
	await input.retry!.confirm(opened);
	const { row: prior, old, proof: { key } } = original(env, opened.train!, dir, input);
	if (!isDeepStrictEqual(old.kept, opened.kept) || opened.main === old.main || prior.retired?.some(r => r.session === opened.main)) throw new Error("The train ledger changed or the new session is not fresh");
	const next: LedgerRow = { ...prior, opened, at: Date.now(), retired: [...(prior.retired ?? []), { session: old.main, pane: old.pane, tab: old.tab, at: prior.at }] };
	const refusal = `The handoff to replacement train session ${opened.main} is not confirmed in the ledger. Check the session status or records; do not resend this train.`;
	const reserved: LedgerRow = { ...next, outcome: "failed", error: refusal };
	const ledger = env.ledger!, current = () => ledger.entries().find(r => r.key === key);
	ledger.put(reserved);
	if (!isDeepStrictEqual(current(), reserved)) throw new Error("Could not persist the replacement train's session");
	let sent = false;
	try {
		await send();
		sent = true;
		if (!isDeepStrictEqual(current(), reserved)) throw new Error("The reservation changed during handoff");
		ledger.put(next);
		if (!isDeepStrictEqual(current(), next)) throw new Error("Could not record delivery");
	} catch (cause) {
		throw new UnconfirmedRetry(refusal, sent, `${sent ? "The request was sent. " : ""}${cause instanceof Error ? cause.message : String(cause)}`);
	}
}
