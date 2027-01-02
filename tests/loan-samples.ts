import type { Loan } from '../src/contracts/loan.ts';

// Made-up loans of his computer, one for each state the line draws (src/contracts/loan.ts). Times hang on `now`, so that a test moves its clock and not these.

const MIN = 60_000;

export function loanSamples(now: number) {
	const base = { id: 'loan-sample', who: { session: 'sample-shots', name: '首頁截圖比對' }, what: 'screenshots of three pages', since: now - 62 * MIN };
	const agreed = { planned: now + 20 * MIN, until: now + 20 * MIN };
	return {
		lent: { ...base, ...agreed },
		/** It takes longer than was agreed. */
		later: { ...base, planned: now + 20 * MIN, until: now + 50 * MIN, later: now - 5 * MIN },
		/** Free again. */
		free: { ...base, ...agreed, ended: { at: now - MIN, how: 'given-back' } },
		/** Another agent goes on with it. */
		next: { ...base, ...agreed, ended: { at: now - MIN, how: 'turns-done', next: { name: '圖紙辨識測試', since: now - MIN } } },
		/** Ended early, perhaps not tidied up. */
		early: { ...base, ...agreed, ended: { at: now - 18 * MIN, how: 'stopped', left: 'preview-server' } },
		/** The agreed time passed with no word. */
		late: { ...base, planned: now - 5 * MIN, until: now - 5 * MIN },
	} satisfies Record<string, Loan>;
}
