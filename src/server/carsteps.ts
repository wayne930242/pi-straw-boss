import { createHash } from "node:crypto";
import { poolEnabled, postItemOnce, preparePost, readItems, readPools } from "../pool/store.ts";
import { lineageHead } from "../pool/lineage.ts";
import { isScript } from "../pool/rule.ts";
import { todoSnapshot } from "../peertargets.ts";
import { readRecords } from "../roles.ts";
import { idOfFile } from "../stragglerscan.ts";
import { linksIn, sameLink } from "../todo/handed.ts";
import type { CarFile, StateEntry } from "../train/cars.ts";
import { holdsWork, type Slip } from "./carplace.ts";
import { carLinkOf, type Steps } from "./cartodos.ts";

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
/** One item for one landing, however often it is posted. */
export const stepsItemId = (file: CarFile, entry: StateEntry): string => {
	const digest = createHash("sha256").update(`${file.project}/${file.app}/${file.car.head}/${entry.at}`).digest();
	return `p_${[...digest.subarray(0, 10)].map((b) => BASE32[b % 32]).join("")}`;
};
/** The pool item whose claim rides in this car, or whose todo the car carries when its sender went away before its list said so: the pool opens it again when the car comes back and its holder is gone (poolwatch.ts), so nobody else hands that work out. `by`: the session that has it in its list now, with which it stays while that session is there. */
export function ridingItem(stateDir: string, file: CarFile, slips: readonly Slip[]): { id: string; by?: string } | undefined {
	if (!poolEnabled(stateDir)) return undefined;
	const slip = slips.find((s) => s.life?.file === file);
	for (const { key } of readPools(stateDir)) for (const it of readItems(stateDir, key)) if (it.state === "claimed" && (it.claim?.cars?.some((l) => sameLink(l, carLinkOf(file))) || (it.claim?.uid !== undefined && (slip ? holdsWork(slip, it.claim.uid) : file.todo === it.claim.uid)))) {
		// A claim taken back for a sender whose list has no copy (poolwatch.ts `retake`) ends with the car, whoever is here.
		const { by, imported, cars } = it.claim!;
		return { id: it.id, ...(isScript(by) || (imported === undefined && cars?.length) ? {} : { by: lineageHead(stateDir, by) }) };
	}
	return undefined;
}
/** Whether the sender's list, or that of the session its work went on to, has these steps already: it made them a todo and was gone before the server heard of it. */
export function stepsListed(stateDir: string, { coordinator }: CarFile, { link }: Steps): boolean {
	const head = lineageHead(stateDir, coordinator), file = readRecords(stateDir).find(({ record }) => idOfFile(record.file) === head)?.record.file;
	const list = link && file ? (todoSnapshot(file) as { tasks: { status?: string; source?: unknown }[] } | undefined) : undefined;
	return list?.tasks.some((t) => t.status !== "deleted" && linksIn(t.source).join(" ") === link) ?? false;
}
/** What a sender whose list is closed still had to do after its car landed (docs/specs/2026-12-23-car-settle.md) becomes one pool item of the project its integrator works in; false when the pool is off or cannot take it. */
export function postSteps(stateDir: string, checkout: string | undefined, file: CarFile, entry: StateEntry, { subject, lines }: Steps, by: string, now: number): boolean {
	if (!checkout || !poolEnabled(stateDir)) return false;
	postItemOnce(stateDir, preparePost({ project: checkout, by, name: "straw boss", now, task: { subject, description: lines.join("\n"), metadata: { cwd: checkout } } }, stepsItemId(file, entry)));
	return true;
}
