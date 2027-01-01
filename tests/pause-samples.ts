import type { Away, AwayLook, AwayRow, PauseHold } from '../src/contracts/pause.ts';

// Made-up paused work, one row of each kind that the page draws (src/contracts/pause.ts). Times hang on `now`, so that a test moves its clock and not these rows. tests/pause-hold.test.ts holds their fields to what src/away.ts makes.

const HOUR = 3_600_000, DAY = 24 * HOUR;
const row = (session: string, name: string, project: string, more: Partial<AwayRow> & Pick<AwayRow, 'why' | 'until' | 'since'>): AwayRow => ({ kind: 'parked', state: 'waits', status: 'waiting', by: 'sb', session, name, project, workspace: 'wA', ...more });
/** His pause, `ago` before now, over a wait whose latest time is `due` from now. */
const his = (now: number, ago: number, due: number, more: Partial<PauseHold> = {}) => ({ by: 'boss' as const, since: now - ago, hold: { at: now - ago, due: now + due, ...more } });

export const pauseSamples = (now: number) => ({
	/** 等你繼續: no time, so only he continues it. */
	his: row('sample-his', 'Tab manager', 'acme-web', { why: 'Move the tab list', until: now + 28 * DAY, ...his(now, 2 * DAY, 3 * DAY) }),
	/** The same a moment after the press: 正在掛起. */
	stopping: row('sample-stopping', 'Scroll position', 'acme-web', { why: 'Keep the scroll position', until: now + 30 * DAY, ...his(now, 20_000, 3 * DAY, { stopping: true }) }),
	/** 掛起 7 天了, in 要你處理 with 繼續 and 先放著. Two of its waits were met meanwhile. */
	long: row('sample-long', 'Slow save files', 'acme-game', { state: 'long', why: 'Wait for save format 2', until: now + 23 * DAY, ...his(now, 7 * DAY + HOUR, 9 * DAY, { met: [{ what: 'todo:t_aaaaaaaaaa landed', at: now - 3 * DAY }, { what: 'message', at: now - DAY }] }) }),
	/** His own time. */
	timed: row('sample-timed', 'Home page screenshots', 'acme-web', { why: 'Compare the screenshots', until: now + 20 * HOUR, condition: { by: 'time', until: now + 20 * HOUR }, ...his(now, 3 * HOUR, 2 * DAY, { until: now + 20 * HOUR, why: 'not before the demo' }) }),
	/** sb put it away: it waits for other work. */
	link: row('sample-link', 'Convert old save files', 'acme-game', { why: 'Save format 2 (+1)', since: now - DAY, until: now + 9 * DAY, condition: { by: 'work', until: now + 9 * DAY, on: ['Save format 2'] } }),
	/** The work's own clock. */
	clock: row('sample-clock', 'Nightly dependency check', 'acme-web', { by: 'main', why: 'The nightly check — fixed date; no preceding work linked.', since: now - 16 * HOUR, until: now + 8 * HOUR, condition: { by: 'time', until: now + 8 * HOUR } }),
	/** Its time came a few minutes ago, and the device has no room: 等電腦有空位. */
	room: row('sample-room', 'Front end tests', 'acme-web', { by: 'tab', status: 'red', why: 'The test window', since: now - 5 * HOUR, until: now - 4 * 60_000, condition: { by: 'time', until: now - 4 * 60_000 } }),
	/** He pressed 繼續: 正在繼續. */
	waking: row('sample-waking', 'Search index', 'acme-web', { status: 'wake', why: 'Build the index', until: now + 29 * DAY, ...his(now, DAY, 2 * DAY) }),
	/** It could not be opened twice. The pause stands, in 要你處理 with the reason. */
	failed: row('sample-failed', 'Price table', 'acme-shop', { state: 'failed', status: 'failed', error: 'Workspace wA is not open any more', command: "pi --session '/home/acme/sessions/sample.jsonl'", unserved: false, why: 'Check the price table', until: now + 26 * DAY, ...his(now, 4 * DAY, DAY) }),
	/** A wait for an answer of his, as today in 要你處理. */
	answer: row('sample-answer', 'Logo colours', 'acme-web', { state: 'boss', by: 'main', need: 'W7 · Which blue?', why: 'The colour of the logo', since: now - 2 * HOUR, until: now + 2 * DAY, condition: { by: 'answer', until: now + 2 * DAY } }),
} satisfies Record<string, AwayRow>);

/** All of them as the snapshot carries them, in the pane's order, with one tab that closed by itself. */
export function pauseAway(now: number): Away {
	const s = pauseSamples(now);
	return { needs: [s.long, s.failed, s.answer], rows: [s.his, s.waking, s.stopping, s.room, s.clock, s.timed, s.link], room: 1, next: s.clock.until,
		closed: [{ kind: 'closed', session: 'sample-closed', name: 'Login text', project: 'acme-web', workspace: 'wA', why: 'its waits ended and every todo is closed', at: now - 20 * HOUR }] };
}
/** `board/look` of the one after 7 days. */
export const pauseLook = (now: number): AwayLook => ({
	...pauseSamples(now).long, hold: { at: now - 7 * DAY - HOUR, due: now + 9 * DAY, met: [{ what: 'todo:t_aaaaaaaaaa landed', at: now - 3 * DAY, name: 'Update the packer' }, { what: 'message', at: now - DAY }] },
	file: '/home/acme/sessions/sample.jsonl', folder: '/home/acme/game', mail: 1, waits: ['todo:t_bbbbbbbbbb «Save format 2» of save-files'], waitsFor: [{ link: 'todo:t_bbbbbbbbbb', name: 'Save format 2' }],
	answer: 'The old files load. The new format is next.', todos: [{ id: 1, subject: 'Measure the load', status: 'completed' }, { id: 2, subject: 'Convert to format 2', status: 'pending', waitsOn: 'todo:t_bbbbbbbbbb' }],
});
