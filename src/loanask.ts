import type { Locale } from "./locale.ts";
import { parseSpan } from "./span.ts";

// What an agent asks his computer for, checked, and the options he gets (loan.ts). Pure: a wait card is checked by it too (server/waitcard.ts).

export const WHAT_MAX = 80, SPAN_MAX = 12 * 3600_000;
const TICKET = /(?<![A-Za-z0-9])[A-Za-z][A-Za-z0-9]{1,9}-\d+(?![A-Za-z0-9])|#\s?\d/;
/** What he would read of a loan, checked; or what is wrong with it. */
export function checkLoan(what: string, span: number | undefined): { what: string; span: number } | string {
	const text = what.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();
	if (span === undefined || span > SPAN_MAX) return "say about how long, such as 80m, 12 hours at most";
	if (!text || Array.from(text).length > WHAT_MAX) return `say what his Mac is for, in one line of at most ${WHAT_MAX} characters`;
	if (TICKET.test(text.normalize("NFKC"))) return "say what his Mac is for without a ticket (APP-12, #12) or a customer: he reads it on his phone";
	return { what: text, span };
}
/** `mac` of a question to him: `80m screenshots of three mobile pages`. */
export const askOf = (raw: unknown): { what: string; span: number } | string => {
	const m = typeof raw === "string" ? /^\s*(\S+)\s+([\s\S]+)$/.exec(raw) : null;
	return m ? checkLoan(m[2]!, parseSpan(m[1]!)) : 'mac is about how long and what for, such as "80m screenshots of three pages"';
};

/** sb's own options on a question for his computer. `yes` comes first and alone lends it; `no` stands where the agent gives no other. */
export const LEND: Readonly<Record<Locale, { yes: string; no: string }>> = { "zh-TW": { yes: "可以，現在就用", no: "現在不行" }, en: { yes: "Yes, take it now", no: "Not now" } };
export const lends = (option: string | undefined): boolean => Object.values(LEND).some((w) => w.yes === option);
/** The options he gets: sb's that lends, then the agent's. */
export const withLend = <T>(options: readonly T[], label: (option: T) => string, own: { yes: T; no: T }): T[] => { const rest = options.filter((o) => !lends(label(o))); return [own.yes, ...(rest.length ? rest : [own.no])]; };
