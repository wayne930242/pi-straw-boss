import { parseSpan } from "./span.ts";

// What an agent asks his computer for, checked (loan.ts). Pure: a wait card is checked by it too (server/waitcard.ts).

export const WHAT_MAX = 80, SPAN_MAX = 12 * 3600_000;
const TICKET = /\b[A-Z][A-Z0-9]{1,9}-\d+\b/;
/** What he would read of a loan, checked; or what is wrong with it. */
export function checkLoan(what: string, span: number | undefined): { what: string; span: number } | string {
	const text = what.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();
	if (span === undefined || span > SPAN_MAX) return "say about how long, such as 80m, 12 hours at most";
	if (!text || Array.from(text).length > WHAT_MAX) return `say what his Mac is for, in one line of at most ${WHAT_MAX} characters`;
	if (TICKET.test(text)) return "say what his Mac is for without a ticket: he reads it on his phone";
	return { what: text, span };
}
/** `mac` of a question to him: `80m screenshots of three mobile pages`. */
export const askOf = (raw: unknown): { what: string; span: number } | string => {
	const m = typeof raw === "string" ? /^\s*(\S+)\s+([\s\S]+)$/.exec(raw) : null;
	return m ? checkLoan(m[2]!, parseSpan(m[1]!)) : 'mac is about how long and what for, such as "80m screenshots of three pages"';
};
