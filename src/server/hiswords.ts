import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { lineageOf } from "../pool/lineage.ts";
import { rotatedFrom } from "../rotationmarks.ts";
import type { Said } from "../rules/record.ts";
import { mask, readSaid, saidDir } from "../rules/said.ts";
import type { AskRecord } from "./askstore.ts";
import type { Slot } from "./record.ts";
import { readMemory } from "./towermemory.ts";
import { HEAD_KEY, towerKeys } from "./towerstore.ts";

// What the boss said to a session, wherever he gave it: typed in the conversation or answered in a dialog (rules/said.ts), on a question this server keeps (askstore.ts), or as a reply on its wait card (waitanswer.ts). The one reader of his
// words, for his rules (ruleops.ts) and for a loan of his computer (loans.ts).

export const SAID_MS = 24 * 3_600_000;
export interface Words extends Said { text: string; about?: string; row: string; /** His own words, no pressed option, on a card that asked for his computer. */ mac?: true }

/** His answers on the question cards of these sessions. A card the night rule decided (`ruled`) is not his, and words that an agent wrote down for him (`said`) are no witness of themselves. */
function askRows(dir: string, sessions: ReadonlySet<string>): Words[] {
	let names: string[];
	try { names = readdirSync(dir).filter((n) => /^[0-9a-f]{32}\.json$/.test(n)); } catch { return []; }
	return names.flatMap((name) => {
		let r: AskRecord;
		try { r = JSON.parse(readFileSync(join(dir, name), "utf8")) as AskRecord; } catch { return []; }
		if (r?.state !== "answered" || r.ruled || !r.answer || r.answer.cancel || r.answer.said || !r.asker || !sessions.has(r.asker.session)) return [];
		const { at, replies } = r.answer;
		return (replies ?? []).flatMap((x, i) => {
			const q = r.questions?.[i], row = (text: string | undefined, own = false): Words[] => (text ? [{ via: "answer", at, session: r.asker.session, row: `ask:${r.id}:${i}`, text: mask(text), ...(q ? { about: mask(q.question) } : {}), ...(own && r.mac ? { mac: true } : {}) }] : []);
			return [...(x.choices ?? []).flatMap((c) => row(q?.options[c])), ...row(x.text, !x.choices?.length), ...row(x.note)];
		});
	});
}
/** His replies on the wait cards of these sessions: not a button he pressed, nor words a session wrote down for him. */
function cardRows(slot: Slot, sessions: ReadonlySet<string>, now: number): Words[] {
	return [...towerKeys(slot), HEAD_KEY].flatMap((ws) => readMemory(slot, ws, now).memory.entries.flatMap((e): Words[] => {
		const from = e.card?.from?.id;
		if (!e.response || e.press || e.settled || from === undefined || !sessions.has(from)) return [];
		return [{ via: "answer", at: Date.parse(e.response.at), session: from, row: `card:${ws}:${e.id}:${e.response.at}`, text: mask(e.response.text), about: mask(e.card!.do), ...(e.card!.mac ? { mac: true } : {}) }];
	}));
}
/** What he said to this session and the ones it took over from, in the last 24 hours, newest first. */
export function wordsOf(slot: Slot, session: string, now: number): Words[] {
	const memo = {}, sessions = new Set([session, ...rotatedFrom(slot.stateDir, session)]);
	let files: string[] = [];
	try { files = readdirSync(saidDir(slot.stateDir)).filter((n) => n.endsWith(".jsonl")); } catch { /* nothing said yet */ }
	for (const name of files) {
		const id = name.slice(0, -6);
		if (sessions.has(id)) continue;
		try { if (now - statSync(join(saidDir(slot.stateDir), name)).mtimeMs < SAID_MS && lineageOf(slot.stateDir, id, memo).includes(session)) sessions.add(id); } catch { /* it went */ }
	}
	const said = [...sessions].flatMap((id) => readSaid(slot.stateDir, id).map(({ id: row, ...r }): Words => ({ ...r, session: id, row })));
	return [...said, ...askRows(join(slot.dir, "asks"), sessions), ...cardRows(slot, sessions, now)].filter((r) => now - r.at < SAID_MS && r.at <= now + 60_000).sort((a, b) => b.at - a.at);
}
