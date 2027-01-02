// His computer while an agent uses it by agreement, as the pages show it: one line in the snapshot (`net.loan`) until he has seen that it is free again. His page and his paired devices get it, other machines do not.
// Type-only, as snapshot.ts. Every time is in milliseconds. The pages make every sentence from these fields, in his language; a text an agent wrote is drawn as text only.

/** How it ended. After the last three the computer may not be tidied up: the line then goes only when he shuts it. */
export type LoanEnd = 'given-back' | 'turns-done' | 'failed' | 'stopped' | 'session-gone';
/** One loan. Without `ended` the computer is lent, also past `until`. */
export interface Loan {
	/** One loan, also one that took longer. */ id: string;
	who: { session: string; name: string };
	/** What his computer is used for: one short line, without a customer or a ticket. */ what: string;
	since: number;
	/** The end that was agreed first. */ planned?: number;
	/** The expected end, as last said. */ until?: number;
	/** When the end was moved. */ later?: number;
	ended?: {
		at: number; how: LoanEnd;
		/** What still runs, where it is known. */ left?: string;
		/** `how` is the last turn's, and that one ended well, but one before it did not: the computer may not be tidied up, as after a bad `how`, and the line goes only when he shuts it. */ untidy?: true;
		/** Another agent uses the screen now: it is not free, and his seeing it ends nothing. Once that one is done too it is gone, and `at` is that time. */ next?: { name: string; /** Where a press on the line leads, where it is known. */ session?: string; /** When its turn started: the line says "since" from this alone, and no time without it. `at` is the end before it. */ since?: number };
	};
}
/** `POST api/loan/seen`: he has seen that it is free. `at` is the `ended.at` he saw; another loan or another end stays. */
export interface LoanSeen { id: string; at: number }
/** What a push to his phone carries. The service worker words it in the page's language and shows the newest `at` alone. No agent's name: a locked screen shows it. */
export type LoanPush = { loan: string; at: number } & ({ kind: 'free'; ended: number; how: LoanEnd; /** As in `ended`: done at that time, maybe not tidy. */ untidy?: true } | { kind: 'longer'; planned?: number; until: number });
