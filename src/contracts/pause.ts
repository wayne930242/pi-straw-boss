// Paused work as his page shows it (docs/specs/2027-01-01-one-pause.md, sections 2, 3 and 8): a row of `awayOf` (src/away.ts), which the snapshot carries as `net.away`, and what the routes of `board/…` take and answer. The
// terminal and `board_read` read the same rows. Type-only, as snapshot.ts; made-up rows of every kind are in tests/pause-samples.ts. Every time is in milliseconds, and every text a main wrote is drawn as text only.

/** What brings it back by itself (src/waitparking.ts `conditionOf`): his own time, or the work's waits. A row without one waits for him: 等你繼續. */
export interface PauseCondition {
	/** `time`: a clock alone, his or the work's. `work`: other work or a place in a line. `check`: a command that sb runs for it. `answer`: an answer of his. */
	by: 'time' | 'work' | 'check' | 'answer';
	/** With `time`, when it comes back; else the latest time. Once it has passed, the row's `overdue` or `status` says what it waits for now. */
	until: number;
	/** `work` alone: what it waits for, each in words: a todo or an item by its subject, a car by its tickets or its branch. Never a bare sha or uid. With none of the three, the row's `why` says it in the main's words. */
	on?: string[];
	/** The trains it waits for, by their codes. */ trains?: string[];
	/** What nothing here names: the main's own todos that wait for it. None of them is what it waits for. */ unnamed?: string[];
}
/** What was met while his pause lay over it. It woke nothing and is told at 繼續, each once. `what`: `time` (the work's own date came), `message`, `answer` (to its card), `<link> <state>` with a state of
 * `landed`, `dropped`, `returned`, `ambiguous` or `unmet` (nothing here can end it), with the pool item before the link where the wait is a posted item's; else sb's words in English. `name`: the subject behind the link, given by a look alone. */
export interface PauseMet { what: string; at: number; name?: string }
/** His pause. A row without it was paused by sb or by the main, or he closed its tab while its todos waited (`PausedRow.by`). */
export interface PauseHold {
	/** When he pressed. With the session it names the pause: a new press, also one that only sets another time, is a new one. */ at: number;
	/** His own time; the row's `condition` has it too. */ until?: number;
	/** His words for it. */ why?: string;
	/** sb has yet to see that nothing of it runs: 正在掛起, at most a minute for work that was put away before. */ stopping?: true;
	/** He answered the question after 7 days with 先放著: it is not asked again in this pause. */ kept?: true;
	/** The latest time of the wait that lies under his pause. `why` of the row, and `waitsFor` of a look, say what it waits for. */ due: number;
	/** Oldest first, at most 20. */ met?: PauseMet[];
}
/** `waiting`: nothing opens it yet. `wake`: it is on its way back (正在繼續). `red`: its time or wait has come, and it waits for room on the device. `failed`: it could not be opened twice. */
export type PauseStatus = 'waiting' | 'red' | 'wake' | 'failed';
/** What the work board says of a paused main. */
export interface ParkLine {
	/** What he must give, for a wait that needs his answer. Never under his pause. */ need?: string;
	/** What it waits for, in the main's words. */ why: string;
	/** For a page of before: when it comes back at the latest. Under a pause of his without a time it says nothing. Read `condition`. */ until: number;
	status: PauseStatus;
	/** None: it waits for him. */ condition?: PauseCondition;
	hold?: PauseHold;
	/** `failed`: why, and the command that opens it by hand. */ error?: string; command?: string; unserved?: boolean;
	/** The wake's own words, when they say that its wait can no longer be met. */ unmet?: string;
	/** When it should have reopened, once that has passed. Never while his pause holds it. */ overdue?: number;
	/** Nothing opens: memory is critically short. */ critical?: true;
	project?: string; since?: number;
}
/** One paused main. `state`: whether somebody has to act, and why; `long` is his pause with no time after 7 days, 掛起 n 天了, with 先放著. */
export interface AwayRow extends ParkLine {
	kind: 'parked';
	state: 'waits' | 'failed' | 'unmet' | 'overdue' | 'boss' | 'long';
	session: string;
	/** Whose session it is (server/agents.ts), on the page's snapshot. */ agent?: string;
	name: string; project: string; workspace: string;
	/** Since when it is paused: under his pause, when he pressed. Its age is counted from here. */ since: number;
	/** Who paused it: he, sb (every todo waited), the main itself, or he by closing its tab. Every row of `awayOf` has it. */ by?: 'boss' | 'sb' | 'main' | 'tab';
}
/** A tab that wrapped by itself, `at` that time. It is not paused. */
export interface ClosedRow { kind: 'closed'; agent?: string; session: string; name: string; project: string; workspace: string; why: string; at: number }
/**
 * `needs`: those somebody has to act on; they stand in 要你處理 too. `rows`: the others. The pane shows both, 掛起 n counts both, and both are in its order: without a condition first, the oldest first; then by the time they come back.
 * `next`: the next time one of `rows` comes back. `room`: how many of `rows` wait for the device to leave red.
 */
export interface Away { rows: AwayRow[]; needs: AwayRow[]; closed: ClosedRow[]; next?: number; room: number }

/** `board/look`: one of them opened, read from its files without starting or changing anything. */
export interface AwayLook extends Partial<ParkLine> {
	kind: 'parked' | 'closed'; state?: AwayRow['state']; by?: AwayRow['by']; session: string; name: string; project: string; workspace: string; why: string; since: number; folder?: string; file: string;
	/** Its waits as one text each, with the main behind it: `todo:… «Subject» of <main>`. */ waits: string[];
	/** The same waits as the link and its words in `PauseCondition`; `unnamed`: the name is that of its own todo that waits for it. */ waitsFor?: { link: string; name?: string; unnamed?: true }[];
	/** The messages that are kept for it. It reads them when it is continued. */ mail?: number;
	wake?: string; answer?: string; todos: { id: number; subject: string; status: string; waitsOn?: string; until?: string }[];
}

/** `POST board/pause`: 掛起, or another time for one he has paused. `until` is in the future and at most 30 days ahead; without it the work waits for him. `why`: one line of his, at most 300 characters. */
export interface PauseAsk { session: string; until?: number; why?: string }
export interface PauseDone { accepted: true; hold: PauseHold }
/** `POST board/wake`: 繼續 for either kind, and 重新打開 for a tab that closed by itself. `text`: what to do there, at most 2,000 characters. */
export interface WakeAsk { session: string; text?: string }
/** `waiting for room`: only critically short memory holds his press back. */
export interface WakeDone { accepted: true; status: 'asked' | 'waiting for room' | 'already asked' }
/** `POST board/keep`: 先放著, for a row whose `state` is `long`; pressing it again changes nothing. */
export interface KeepAsk { session: string }
export interface KeepDone { accepted: true }
/** `POST board/look`. */
export interface LookAsk { session: string }
export interface LookDone { look: AwayLook }
/**
 * Status 409 of any of them; 400 is `bad_request` with a `reason`. `reason` is English, `why` is for the page's own words:
 * `gone`: nothing paused goes by that session. `running`: its tab is open; a running main cannot be paused yet. `busy`: sb is just opening it or runs its check (sb 正在處理它，一分鐘後再按). `closed`: a tab that wrapped by itself
 * has nothing to pause. `open`: only what he paused can be kept (`board/keep`). Absent: `reason` alone.
 */
export interface PauseRefused { error: 'refused'; reason: string; why?: 'gone' | 'running' | 'busy' | 'closed' | 'open' }
