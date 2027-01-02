import { readFileSync } from "node:fs";
import { join } from "node:path";
import { clock } from "./capacity.ts";
import type { Loan, LoanPush } from "./contracts/loan.ts";
import { spanText } from "./linetext.ts";

// His computer on loan (docs/how-it-works.md, "Your Mac is lent"): what an agent asks for, the record in `<state dir>/loan.json`, and how agents read it in the line's status. The sb server alone writes the record (server/loans.ts).

/** The loan as the server keeps it. What is not in `Loan` never leaves this computer's state folder. */
export interface Kept extends Loan {
	/** His yes: turns that ended before it are not the loan's. `since` is later where another loan came first. */ from: number;
	/** How long it was asked for. */ span: number;
	/** What opened it, so the same yes never opens two: `ask:<id>`, `card:<workspace>:<id>`, or `said:<row>`. */ yes: string;
	/** His own words, where he said it in the conversation. */ words?: string;
	/** The pi it lives in, and when that started: another process may have its pid later. */ pid?: number; started?: string;
	/** When its session gave it back while a turn of its own still ran. */ back?: number;
	/** Since when its session is not to be found. */ lost?: number;
	/** Once he was told that it is free: where he has yet to hear it, since a turn began before the notice went out. He is told once for a loan. */ owed?: { mac?: true; phone?: true; to?: string[] };
	/** It began as the one before it ended, and its session has yet to be told. */ greet?: true;
}
/** A notice that is still to go out. */
export type Free = Extract<LoanPush, { kind: "free" }>;
export interface LoanFile {
	v: 1; loan?: Kept;
	/** Those he said yes to while another has it, in that order. */ then: Kept[];
	/** The last yeses that opened a loan: none opens another. */ used?: string[];
	/** For the Mac's own notification centre, and for his phones: `to` names the devices it has yet to reach, all of them without it. */ mac?: Free; phone?: LoanPush; to?: string[];
}
export const loanFileOf = (stateDir: string) => join(stateDir, "loan.json");

const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isKept = (v: unknown): v is Kept => object(v) && typeof v.id === "string" && object(v.who) && typeof v.who.session === "string" && typeof v.who.name === "string" && typeof v.what === "string" && [v.since, v.from, v.span].every(Number.isFinite) && typeof v.yes === "string";
/** The record; empty when there is none or it does not read. */
export function readLoan(stateDir: string): LoanFile {
	try {
		const f = JSON.parse(readFileSync(loanFileOf(stateDir), "utf8")) as Partial<LoanFile> | null;
		if (f?.v === 1) return { ...f, v: 1, loan: isKept(f.loan) ? f.loan : undefined, then: Array.isArray(f.then) ? f.then.filter(isKept) : [], used: Array.isArray(f.used) ? f.used : [] };
	} catch { /* no loan */ }
	return { v: 1, then: [] };
}

/** The lines whose turns use the screen of this computer: `lines.screen` in config.json. */
export function screenLines(stateDir: string): readonly string[] {
	try {
		const names = (JSON.parse(readFileSync(join(stateDir, "config.json"), "utf8").replace(/^\uFEFF/, "")) as { lines?: { screen?: unknown } } | null)?.lines?.screen;
		if (Array.isArray(names)) return names.filter((n): n is string => typeof n === "string");
	} catch { /* the default */ }
	return ["mac-browser"];
}

const still = (l: Kept, now: number) => (l.until === undefined ? "" : l.until > now ? ` until about ${clock(l.until, now)}` : `, due back ${clock(l.until, now)} and not back yet`);
/** What agents read on a screen line while his computer is lent. */
export const lentText = ({ loan: l, then }: LoanFile, now: number): string | undefined =>
	l && !l.ended ? `the boss's Mac is lent to ${l.who.name} for «${l.what}»${still(l, now)}${then.length ? `; next ${then.map((x) => x.who.name).join(", ")}` : ""}` : undefined;
/** How the loan stands, in one line, for a session that has it or had it last: at each of its turns on a screen line, and at the `end` of one. */
export function standsText({ loan: l }: LoanFile, mine: (session: string) => boolean, now: number, end = false): string | undefined {
	if (!l || !mine(l.who.session)) return undefined;
	if (l.ended) return "the loan of the boss's Mac is over: ask again (call_tower boss.mac)";
	if (l.back !== undefined) return "you gave the boss's Mac back, and the loan ends with your last turn";
	const late = l.until !== undefined && l.until <= now;
	return `the boss's Mac is yours${l.until === undefined ? "" : ` until about ${clock(l.until, now)}`}${late ? ", which has passed: `cli.mjs turn lend --by 30m` for more time" : ""}; \`cli.mjs turn back\` when you are done${end ? ", and it ends without your next turn within 5 minutes" : ""}`;
}
/** What a session that joins a screen line is told, unless his Mac is lent to it: whose it is now, and how to borrow it. `mine`: whether a session is this one, its main, or one it took over from. */
export const borrowHint = (f: LoanFile, mine: (session: string) => boolean, now: number): string | undefined =>
	[f.loan, ...f.then].some((l) => l && !l.ended && mine(l.who.session)) ? undefined : `${((lent) => (lent ? `${lent}. ` : ""))(lentText(f, now))}This line is the boss's screen: where he has to leave his Mac to you, ask him with call_tower boss.mac ("80m what for"), and sb tells him when it is free.`;
/** What its borrower is told, once he said yes and whenever it asks. */
export function borrowerText({ loan: l, then }: LoanFile, session: string, now: number): string | undefined {
	const rules = "sb tells him when his Mac is free, so write him nothing about that. The loan ends 5 minutes after your last turn on the screen line, unless your next one runs or could run by then. More time: `cli.mjs turn lend --by 30m`. Done without a turn: `cli.mjs turn back`.";
	if (l && !l.ended && l.who.session === session) return `The boss's Mac is lent to you for «${l.what}»${still(l, now)}${l.back === undefined ? "" : "; you gave it back, and it ends with the turn of yours that still runs"}. ${rules}`;
	const at = then.findIndex((x) => x.who.session === session);
	return at < 0 ? undefined : `The boss said yes, and his Mac is lent to ${[l, ...then.slice(0, at)].filter((x) => x !== undefined).at(-1)!.who.name} now: your ${spanText(then[at]!.span)} for «${then[at]!.what}» begin when that ends, and sb tells you then. ${rules}`;
}
