import { handovers, successorOf } from "../peertargets.ts";
import type { Slot } from "./record.ts";
import { answerBossWait, findWait, readMemory, Refused, updateMemory } from "./towermemory.ts";
import { secretShaped } from "./waitcard.ts";
import { cliCommand } from "./version.ts";
import { deliver, failure, type PressDeps, type PressDoor, raiserOf, seenRow } from "./waitpress.ts";

/** `{ op: "sheet-reply", id, text, sheetDigest }`: whether the decision sheet's reply may be queued for its tower. Asked before the event, so a card that changed gets no old words; `waitReply` holds the same row again. */
export function sheetReplyCheck(d: Pick<PressDeps, "slot" | "now" | "autoOn">, workspace: string, json: Record<string, unknown>) {
	try {
		if (d.autoOn?.()) throw new Refused("auto mode started");
		if (typeof json.text !== "string" || secretShaped(json.text)) throw new Refused("your words look like a secret or a key, and they would be sent on. Write them again without that.");
		seenRow(readMemory(d.slot, workspace, d.now()).memory, d.now(), json.id, json.sheetDigest);
		return { status: 200, body: {} };
	} catch (error) { return failure(error); }
}

/** A reply typed in the card box has already reached its tower. The text belongs on the card it answers, not in the log or in a second dialog. */
export async function waitReply(d: PressDeps, workspace: string, json: Record<string, unknown>, via: PressDoor) {
	const text = json.text;
	if (typeof text !== "string" || !text.trim() || text.length > 16_384) return failure(new Refused("No answer text"));
	try {
		const now = d.now(), { value: e } = updateMemory(d.slot, workspace, now, m => {
			if (json.sheetDigest !== undefined) seenRow(m, now, json.id, json.sheetDigest);
			const entry = answerBossWait(m, json.id, now);
			if (!entry.press && entry.card && entry.card.type !== "secret" && !secretShaped(text)) {
				const at = entry.response ? new Date(Math.max(now, Date.parse(entry.response.at) + 1)).toISOString() : entry.answered!;
				entry.response = { text, where: via, at };
			}
			return entry;
		});
		const to = raiserOf(d, e.card?.from?.id);
		if (e.response && !secretShaped(text) && to && !to.startsWith("link:") && !(via === 'ask' && json.asker === to)) await deliver(d, to, `The boss replied to ${e.id} (${e.card!.do}): ${JSON.stringify(text)}${e.card!.mac ? `. No loan of his Mac is recorded for it: if he said yes, ${cliCommand()} turn lend --what "…" --est 80m --words "his whole answer"` : ""}`, e.id);
		return { status: 200, body: { id: e.id } };
	} catch (error) { return failure(error); }
}

/** Only an acknowledgement of the same answer on the bound todo clears the page's pending mark. A reopened card may already have a different answer. */
export function noteWaitAnswer(slot: Slot, workspace: string, now: number, json: Record<string, unknown>) {
	try {
		updateMemory(slot, workspace, now, m => {
			const e = findWait(m, json.id), owner = e.item?.session ?? e.card?.from?.id;
			if (!owner || owner.startsWith("link:") || !e.response || e.response.at !== json.at || successorOf(owner, handovers(slot.stateDir), "") !== json.session) throw new Refused("Not the current answer or its todo");
			// A negative lookup cannot clear an explicit binding. A token match keeps the binding for corrections.
			if (json.noItem !== true || e.item) {
				if (typeof json.item !== 'string' || !/^t_[a-z2-7]{10}$/.test(json.item) || e.item && e.item.uid !== json.item) throw new Refused('Not the current todo');
				e.item ??= { session: owner, uid: json.item };
			}
			e.todoNoted = e.response.at;
		});
		return { status: 200, body: { noted: true } };
	} catch (error) { return failure(error); }
}
